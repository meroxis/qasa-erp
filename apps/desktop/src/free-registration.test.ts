import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp, configureLicensing, configureViewOnly, machineId, openDatabase, planStatus, readSetting, type Db } from '@qasa/server';
import { resetLicensingForTests } from '../../../packages/server/src/activation.ts';
import { setLicensePublicKeyForTests } from '../../../packages/server/src/license.ts';
import { companyApi, CARRIED_SETTINGS } from './company-api.ts';
import { companyDirOf, MAIN_COMPANY, readRegistry, rememberNo, viewOnlyReason } from './companies.ts';
import { trialMarkerDirs } from './server-process.ts';
import { isAllowedExternal } from './external-links.ts';

// The Free plan's registration of this PC in the Windows app: the server process asks at each change why the open
// company is view only (viewOnlyReason, as startServer wires it), for the first company too, with the registration's
// own error; registering lifts it at once; and the registration stays with the PC through a new company file.

const DAY = 86_400_000;
const headers = { 'x-qasa-client': '1', 'x-qasa-user': 'Mer' };
const item = (code: string) => ({ code, name: { ar: 'شاي', en: 'Tea', ku: 'چا' }, unit: 'piece', salePrice: 2_500, saleCurrency: 'IQD' });
let pair: { privateKey: KeyObject; publicKey: KeyObject };
let dir: string;
let local: string;
let db: Db;
let app: ReturnType<typeof buildApp>;
let switched: string[];

const registrationFor = (machine: string) => {
  const d = new Date();
  const issued = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const body = `QREG1.${Buffer.from(JSON.stringify({ v: 1, id: 'QF-2027-000123', m: machine, issued })).toString('base64url')}`;
  return `${body}.${sign(null, Buffer.from(body), pair.privateKey).toString('base64url')}`;
};

/** The app's own server of the company `id`, wired as server-process.ts wires it. */
function start(id = MAIN_COMPANY) {
  const folder = join(companyDirOf(dir, id), 'data');
  mkdirSync(folder, { recursive: true });
  db = openDatabase(join(folder, 'qasa.sqlite'));
  const open = db;
  const viewOnly = () => {
    try {
      return viewOnlyReason(readRegistry(dir), id, planStatus(open));
    } catch {
      return false;
    }
  };
  configureViewOnly(viewOnly);
  app = buildApp(db, {
    extensions: [companyApi({
      db, userDataDir: dir, currentId: id, log: () => {}, limit: () => planStatus(open).limits.companies, viewOnly: () => viewOnly() === true,
      makeCompanyFile: (file, prepare) => { const made = openDatabase(file); try { prepare(made); } finally { made.close(); } },
      chooseFolder: async () => null,
      switchTo: (to) => { switched.push(to); },
      random: () => new Uint8Array([1, 2, 3, 4])
    })]
  });
}
async function stop() {
  await app.close();
  db.close();
}
const post = (url: string, payload: object = {}) => app.inject({ method: 'POST', url, headers, payload });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.parse('2027-01-10T09:00:00Z'));
  pair = generateKeyPairSync('ed25519');
  setLicensePublicKeyForTests(pair.publicKey.export({ format: 'jwk' }).x!);
  dir = mkdtempSync(join(tmpdir(), 'qasa-free-desktop-'));
  local = mkdtempSync(join(tmpdir(), 'qasa-free-desktop-local-'));
  switched = [];
  // as startServer does (strict, the app's folder and %LOCALAPPDATA%\Qasa ERP), with a PC and a clock of the test's own
  configureLicensing({
    strict: true, dataDir: dir, markerDirs: trialMarkerDirs({ userDataDir: dir, localDataDir: local }).slice(1),
    machineGuid: () => '6f1c1b6e-3a59-4c1f-9d7e-0b2f4c9a1e11', now: () => Date.now(), fetch: (async () => { throw new TypeError('no network in this test'); }) as typeof fetch
  });
  start();
});

afterEach(async () => {
  await stop();
  configureViewOnly(null);
  resetLicensingForTests();
  rmSync(dir, { recursive: true, force: true });
  rmSync(local, { recursive: true, force: true });
  vi.useRealTimers();
});

describe('why a company opens to be viewed', () => {
  const list = (ids: string[]) => ({ current: MAIN_COMPANY, list: ids.map((id, i) => ({ id, name: `C${i}`, createdAt: '2026-11-01T00:00:00.000Z' })) });
  const plan = (companies: number | null, due: boolean) => ({ limits: { companies }, freeRegistration: { viewOnly: due } });

  it('names the company limit before the registration, and the registration for the first company too', () => {
    const r = list([MAIN_COMPANY, 'c00000002']);
    expect(viewOnlyReason(r, MAIN_COMPANY, plan(1, false))).toBe(false);
    expect(viewOnlyReason(r, MAIN_COMPANY, plan(1, true))).toBe('free_registration_required');
    expect(viewOnlyReason(r, 'c00000002', plan(1, false))).toBe(true);
    // registering would not lift the limit: the limit is what the person is told
    expect(viewOnlyReason(r, 'c00000002', plan(1, true))).toBe(true);
    expect(viewOnlyReason(r, 'c00000002', plan(3, true))).toBe('free_registration_required');
    // a plan read from a server that never heard of the registration
    expect(viewOnlyReason(r, MAIN_COMPANY, { limits: { companies: 1 } })).toBe(false);
  });
});

describe('asking at every change, under load', () => {
  it('reads the plan once a second while nothing is view only, and every time while something is', () => {
    let asked = 0;
    let answer: boolean | 'free_registration_required' = false;
    let now = 1_000_000;
    const check = rememberNo(() => { asked += 1; return answer; }, 1000, () => now);
    for (let i = 0; i < 500; i++) expect(check()).toBe(false);
    expect(asked).toBe(1);
    now += 999;
    expect(check()).toBe(false);
    expect(asked).toBe(1);
    now += 1;
    // the deadline passed in the meantime: known within the second
    answer = 'free_registration_required';
    expect(check()).toBe('free_registration_required');
    expect(asked).toBe(2);
    // a yes is never kept: asked at each change, so registering lifts it at the very next one
    expect(check()).toBe('free_registration_required');
    expect(check()).toBe('free_registration_required');
    expect(asked).toBe(4);
    answer = false;
    expect(check()).toBe(false);
    expect(asked).toBe(5);
    expect(check()).toBe(false);
    expect(asked).toBe(5);
    // the company limit's yes is not kept either
    answer = true;
    now += 1000;
    expect(check()).toBe(true);
    expect(check()).toBe(true);
    expect(asked).toBe(7);
    // a clock set back does not stretch the time a no is kept
    answer = false;
    expect(check()).toBe(false);
    now -= 86_400_000;
    expect(check()).toBe(false);
    expect(asked).toBe(9);
  });
});

describe('the Windows app, on the Free plan past the time to register', () => {
  it('opens the first company to be viewed with the registration\'s own error, and works again the moment the PC is registered', async () => {
    // (a new installation: 30 days from its first start)
    expect((await post('/api/items', item('TEA'))).statusCode).toBe(201);
    expect(planStatus(db).freeRegistration).toMatchObject({ state: 'early', viewOnly: false });
    vi.setSystemTime(Date.now() + 15 * DAY);
    // the last 20 days of a new installation: a notice, and nothing is refused
    expect(planStatus(db).freeRegistration.state).toBe('notice');
    expect((await post('/api/items', item('SUGAR'))).statusCode).toBe(201);
    vi.setSystemTime(Date.now() + 15 * DAY);
    const refused = await post('/api/items', item('RICE'));
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({ error: 'free_registration_required', details: null });
    // not the bar about too many companies
    expect((await app.inject({ url: '/api/companies/state', headers })).json()).toEqual({ viewOnly: false });
    // reading, another company's switch, and the plan still answer
    expect((await app.inject({ url: '/api/items', headers })).json()).toHaveLength(2);
    expect((await app.inject({ url: '/api/plan', headers })).json().freeRegistration).toMatchObject({ state: 'due', viewOnly: true });
    // registered (the document brought to a PC without internet): no restart, no internet
    const entered = await post('/api/plan/free-registration/document', { document: registrationFor(machineId(db)) });
    expect(entered.statusCode, entered.body).toBe(200);
    expect((await post('/api/items', item('RICE'))).statusCode).toBe(201);
    // kept with the PC, in the app's folder and in the copy's folder
    for (const folder of [dir, local]) expect(readFileSync(join(folder, 'free-registration.json'), 'utf8')).toContain('QREG1.');
  });

  it('keeps the registration for a new company file on this PC (start over, a restored backup), and after the app starts again', async () => {
    expect((await post('/api/items', item('TEA'))).statusCode).toBe(201);
    planStatus(db);
    expect((await post('/api/plan/free-registration/document', { document: registrationFor(machineId(db)) })).statusCode).toBe(200);
    // the licence settings are what a new company carries; the registration needs no carrying: it is the PC's
    expect(CARRIED_SETTINGS as readonly string[]).not.toContain('free_registration');
    vi.setSystemTime(Date.now() + 400 * DAY);
    await stop();
    // (new settings, as a start of the server process makes them)
    configureLicensing({ dataDir: dir });
    // an empty company file in the place of the old one
    rmSync(join(dir, 'data'), { recursive: true, force: true });
    start();
    expect(readSetting(db, 'free_registration')).toBeUndefined();
    expect(planStatus(db).freeRegistration).toMatchObject({ state: 'registered', viewOnly: false, registration: { id: 'QF-2027-000123' } });
    expect((await post('/api/items', item('TEA'))).statusCode).toBe(201);
    expect(readSetting(db, 'free_registration')).toContain('QREG1.');
    expect(existsSync(join(dir, 'free-registration.json'))).toBe(true);
  });

  it('opens the browser only at the portal\'s own address', async () => {
    const started = (await post('/api/plan/free-registration/start')).json() as { url: string };
    expect(started.url).toMatch(/^https:\/\/my\.qasaerp\.com\/free\?r=[0-9a-f]{64}$/);
    expect(isAllowedExternal(started.url)).toBe(true);
    const offline = (await app.inject({ url: '/api/plan/free-registration', headers })).json().offline as { url: string };
    expect(offline.url).toMatch(/^https:\/\/my\.qasaerp\.com\/free#m=[0-9a-f]{32}&c=[0-9A-F]{8}$/);
    expect(isAllowedExternal(offline.url)).toBe(true);
    await post('/api/plan/free-registration/cancel');
  });
});

describe('strict mode in the Windows app', () => {
  const here = new URL('.', import.meta.url);
  const source = (name: string) => readFileSync(new URL(name, here), 'utf8');

  it('is switched on with a fixed value: no environment variable, switch or file of the user\'s turns it off', () => {
    const server = source('server-process.ts');
    const calls = [...server.matchAll(/configureLicensing\(([^)]*)\)/g)].map((m) => m[1]!);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/^\{ strict: true, /);
    // the only environment variable the server process touches is the one it sets itself, to the addon beside app.asar
    const env = [...server.matchAll(/process\.env\.([A-Za-z_]+)/g)].map((m) => m[1]);
    expect([...new Set(env)]).toEqual(['QASA_NATIVE_LICENCE']);
    expect(server).toMatch(/if \(existsSync\(addon\)\) process\.env\.QASA_NATIVE_LICENCE = addon;\s*else delete process\.env\.QASA_NATIVE_LICENCE;/);
    // the view-only check is wired once, to the plan as it is read at each change, and nothing unwires it
    expect([...server.matchAll(/configureViewOnly\(/g)]).toHaveLength(1);
    expect(server).not.toMatch(/configureViewOnly\(null\)/);
    // the main process and the server process read no variable that names a mode
    for (const name of ['main.ts', 'server-process.ts']) {
      expect(source(name), name).not.toMatch(/process\.env\.(QASA_DEMO|QASA_DEV|QASA_STRICT|QASA_NO_LICEN[CS]E|NODE_ENV)/);
    }
  });

  it('has no demo mode: the sample data is the website demo\'s and the source-run server\'s, never the app\'s', () => {
    for (const name of ['main.ts', 'server-process.ts', 'company-api.ts']) {
      expect(source(name), name).not.toMatch(/seedDemo|seed-demo|demo-data|QASA_DEMO/);
    }
  });
});
