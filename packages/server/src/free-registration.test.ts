import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { addDays, APP_VERSION } from '@qasa/core';
import { buildApp, configureViewOnly } from './app.ts';
import { openDatabase, type Db } from './db.ts';
import { configureLicensing, FREE_REGISTRATION_SINCE, keyHash, machineId, newTimeNonce, readActivationToken, resetLicensingForTests, settleBackgroundCheck } from './activation.ts';
import { notePortalTime } from './free-registration-days.ts';
import { planStatus, readLicenseKey, setLicensePublicKeyForTests } from './license.ts';
import {
  checkCode, CLAIM_EVERY_MS, CLAIM_FOR_MS, freeRegistrationViewOnly, pcCheckCode, readFreeRegistration, requestIdOf
} from './free-registration.ts';
import { deleteSetting, readSetting, writeSetting } from './settings.ts';
import { resetNativeForTests, setNativeForTests } from './native-licence.ts';
import { resetLoginThrottle } from './auth.ts';

// The Free plan's registration of this PC (free-registration.ts, wire protocol 1): who is asked and from when, the
// one-press way through the browser, the way without internet, where the document is kept, and that nothing but a
// missing registration past the deadline ever switches a company to view only.

const DAY = 86_400_000;
const START = Date.parse('2027-01-10T09:00:00Z');
let pair: { privateKey: KeyObject; publicKey: KeyObject };
let db: Db;
let app: FastifyInstance;
let dir: string;
let copyDir: string;
let guid: string | null;

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const signedWith = (key: KeyObject, prefix: string, payload: object) => {
  const body = `${prefix}.${b64(payload)}`;
  return `${body}.${sign(null, Buffer.from(body), key).toString('base64url')}`;
};
const signed = (prefix: string, payload: object) => signedWith(pair.privateKey, prefix, payload);
const iso = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const today = () => iso(Date.now());
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const registrationFor = (machine: string, id = 'QF-2027-000001') => signed('QREG1', { v: 1, id, m: machine, issued: today() });

/** A stand-in for my.qasaerp.com/api/v1/free/claim, as wire protocol 1 says it answers. */
const portal = {
  online: true,
  /** rid → the customer pressed "Use Qasa on this PC" */
  confirmed: new Set<string>(),
  /** rid → the machine that claimed it */
  claimed: new Map<string, string>(),
  expired: false,
  pcLimit: false,
  rateLimited: 0,
  /** seconds in the Retry-After of a 202 (the real portal sends 3; under load it may send more), 0 for none */
  waitingRetryAfter: 0,
  /** answers 200 with this text instead of a real registration */
  answerWith: null as string | null,
  status: 0,
  calls: [] as { url: string; body: Record<string, unknown>; redirect: unknown }[]
};

const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body)) as Record<string, string>;
  portal.calls.push({ url: String(url), body, redirect: init?.redirect });
  if (!portal.online) throw new TypeError('fetch failed');
  const json = (data: object, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });
  if (new URL(String(url)).pathname !== '/api/v1/free/claim') return json({ error: 'not_found' }, 404);
  if (portal.status) return new Response('<html>down</html>', { status: portal.status });
  if (portal.rateLimited) return json({ error: 'rate_limited' }, 429, { 'retry-after': String(portal.rateLimited) });
  const rid = sha(`qasa-free|${body.secret}`);
  if (portal.expired) return json({ error: 'expired' }, 410);
  if (!portal.confirmed.has(rid)) return json({ state: 'waiting' }, 202, portal.waitingRetryAfter ? { 'retry-after': String(portal.waitingRetryAfter) } : {});
  if (portal.pcLimit) return json({ error: 'pc_limit' }, 409);
  const by = portal.claimed.get(rid);
  if (by && by !== body.machine) return json({ error: 'used' }, 409);
  portal.claimed.set(rid, body.machine!);
  return json({ registration: portal.answerWith ?? registrationFor(body.machine!) });
}) as typeof fetch;

const headers = { 'x-qasa-client': '1', 'x-qasa-user': 'Mer' };
const post = (url: string, payload: object = {}, h: Record<string, string> = headers) => app.inject({ method: 'POST', url, headers: h, payload });
const get = (url: string, h: Record<string, string> = headers) => app.inject({ method: 'GET', url, headers: h });
const status = () => planStatus(db).freeRegistration;
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
const ridOf = (url: string) => new URL(url).searchParams.get('r')!;

function configure(patch: Parameters<typeof configureLicensing>[0] = {}) {
  configureLicensing({
    strict: true, dataDir: dir, markerDirs: [copyDir], portalUrl: 'https://portal.test', machineGuid: () => guid, now: () => Date.now(), fetch: fakeFetch, ...patch
  });
}

/** Something entered: the installation "had books" when this version first started. */
async function enterAnItem(code = 'TEA') {
  const made = await post('/api/items', { code, name: { ar: 'شاي', en: 'Tea', ku: 'چا' }, unit: 'piece', salePrice: 2_500, saleCurrency: 'IQD' });
  expect(made.statusCode, made.body).toBe(201);
  // (the Windows app reads the plan as it starts: the first day of this version is noted then)
  status();
  return made.json().id as string;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START);
  resetLoginThrottle();
  pair = generateKeyPairSync('ed25519');
  setLicensePublicKeyForTests(pair.publicKey.export({ format: 'jwk' }).x!);
  guid = '6f1c1b6e-3a59-4c1f-9d7e-0b2f4c9a1e11';
  dir = mkdtempSync(join(tmpdir(), 'qasa-free-reg-'));
  copyDir = mkdtempSync(join(tmpdir(), 'qasa-free-reg-copy-'));
  Object.assign(portal, { online: true, confirmed: new Set(), claimed: new Map(), expired: false, pcLimit: false, rateLimited: 0, waitingRetryAfter: 0, answerWith: null, status: 0, calls: [] });
  configure();
  db = openDatabase(':memory:');
  app = buildApp(db);
});

afterEach(async () => {
  await settleBackgroundCheck();
  configureViewOnly(null);
  await app.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
  rmSync(copyDir, { recursive: true, force: true });
  resetLicensingForTests();
  resetNativeForTests();
  vi.useRealTimers();
});

describe('who is asked for a registration, and from when', () => {
  it('asks nobody outside the official app: tests, the demo, servers run from the source code', async () => {
    resetLicensingForTests();
    setLicensePublicKeyForTests(pair.publicKey.export({ format: 'jwk' }).x!);
    await enterAnItem();
    later(400 * DAY);
    expect(status()).toEqual({ state: 'off', problem: null, clockDaysLeft: null, pcDaysLeft: null, useDaysLeft: null, deadline: null, noticeFrom: null, registration: null, viewOnly: false, shiftOpenUntil: null });
    expect(freeRegistrationViewOnly(db)).toBe(false);
    expect((await post('/api/plan/free-registration/start')).json()).toMatchObject({ error: 'free_registration_off' });
    expect((await get('/api/plan/free-registration')).json()).toMatchObject({ state: 'off', offline: null });
    expect(portal.calls).toEqual([]);
  });

  it('gives a new installation until its free month ends, with the notice in the last 20 days', async () => {
    expect((await post('/api/plan/trial')).statusCode).toBe(200);
    const deadline = addDays(today(), 29);
    expect(planStatus(db)).toMatchObject({ source: 'trial', trialEnds: deadline, freeRegistration: { state: 'early', deadline, noticeFrom: addDays(deadline, -20), viewOnly: false } });
    later(8 * DAY);
    expect(status().state).toBe('early');
    later(1 * DAY);
    expect(status()).toMatchObject({ state: 'notice', deadline, viewOnly: false });
    later(20 * DAY);
    // the last day of the free month: still everything
    expect(planStatus(db)).toMatchObject({ source: 'trial', freeRegistration: { state: 'notice', viewOnly: false } });
    later(1 * DAY);
    expect(planStatus(db)).toMatchObject({ source: 'free', freeRegistration: { state: 'due', deadline, viewOnly: true } });
    expect(freeRegistrationViewOnly(db)).toBe(true);
  });

  it('gives a new installation that never started its month 30 days from its first start', () => {
    const deadline = addDays(today(), 29);
    expect(status()).toMatchObject({ state: 'early', deadline });
    later(29 * DAY);
    expect(status()).toMatchObject({ state: 'notice', viewOnly: false });
    later(1 * DAY);
    expect(status()).toMatchObject({ state: 'due', viewOnly: true });
  });

  it('never cuts short a free month started later', async () => {
    const first = today();
    later(25 * DAY);
    expect((await post('/api/plan/trial')).statusCode).toBe(200);
    const ends = addDays(today(), 29);
    expect(planStatus(db)).toMatchObject({ source: 'trial', freeRegistration: { state: 'early', deadline: ends } });
    expect(ends > addDays(first, 29)).toBe(true);
    later(29 * DAY);
    expect(planStatus(db)).toMatchObject({ source: 'trial', freeRegistration: { state: 'notice', viewOnly: false } });
    later(1 * DAY);
    expect(status()).toMatchObject({ state: 'due', viewOnly: true });
  });

  it('gives an installation that already had books 30 days from the first start of this version, and tells it on every one of them', async () => {
    await enterAnItem();
    const first = today();
    const deadline = addDays(first, 30);
    // the notice from the very first day: the screen tells an existing shop at once
    expect(status()).toMatchObject({ state: 'notice', deadline, noticeFrom: first, viewOnly: false });
    later(15 * DAY);
    expect(status()).toMatchObject({ state: 'notice', deadline, viewOnly: false });
    later(15 * DAY);
    // the last day: still everything
    expect(status()).toMatchObject({ state: 'notice', viewOnly: false });
    expect(freeRegistrationViewOnly(db)).toBe(false);
    later(1 * DAY);
    expect(status()).toMatchObject({ state: 'due', viewOnly: true, deadline, problem: null });
  });

  it('never asks a PC on which a licence key was activated, also when the licence has ended since (a known customer)', async () => {
    await enterAnItem();
    const payload = { v: 1, id: 'QP-2027-0001', plan: 'pro', to: 'Mer', issued: today(), expires: addDays(today(), 30) };
    const key = signed('QASA1', payload);
    expect((await post('/api/plan/license', { key })).statusCode).toBe(200);
    // the portal activated it on this PC: its token names this PC and this key
    writeSetting(db, 'activation_token', signed('QACT1', {
      v: 1, lic: payload.id, key: keyHash(key), machine: machineId(db), plan: 'pro', expires: payload.expires, issued: today(), checkBy: addDays(today(), 30)
    }));
    writeSetting(db, 'activation_checked', new Date().toISOString());
    expect(planStatus(db)).toMatchObject({ plan: 'pro', activation: { state: 'active' }, freeRegistration: { state: 'not_needed', viewOnly: false, deadline: null } });
    later(400 * DAY);
    // long ended and long without a check-in: the plan is Free, and nothing is asked
    expect(planStatus(db)).toMatchObject({ plan: 'free', license: { state: 'expired' }, activation: { state: 'stale' }, freeRegistration: { state: 'not_needed', viewOnly: false, deadline: null } });
    expect(freeRegistrationViewOnly(db)).toBe(false);
    // the key taken off: asked like anyone, from the PC's own first day
    expect((await app.inject({ method: 'DELETE', url: '/api/plan/license', headers })).statusCode).toBe(200);
    expect(status()).toMatchObject({ state: 'due', viewOnly: true });
  });

  it('asks a PC whose licence key is only stored: never activated here, activated on another PC, or revoked', async () => {
    await enterAnItem();
    const deadline = status().deadline;
    // a key Meroxis signed for someone, pasted into Plans on this PC and never activated (its seats are full, or it leaked)
    const payload = { v: 1, id: 'QP-2027-0002', plan: 'pro', to: 'Las', issued: today(), expires: addDays(today(), 365) };
    const key = signed('QASA1', payload);
    expect((await post('/api/plan/license', { key })).statusCode).toBe(200);
    expect(planStatus(db)).toMatchObject({ plan: 'free', activation: { state: 'needs_activation', inGrace: false }, freeRegistration: { state: 'notice', deadline } });
    later(31 * DAY);
    expect(planStatus(db)).toMatchObject({ plan: 'free', license: { state: 'active' }, freeRegistration: { state: 'due', deadline, viewOnly: true } });
    expect(freeRegistrationViewOnly(db)).toBe(true);
    // the same key with the token of the PC it was activated on (the company file was copied from there)
    const token = (machine: string) => signed('QACT1', {
      v: 1, lic: payload.id, key: keyHash(key), machine, plan: 'pro', expires: payload.expires, issued: today(), checkBy: addDays(today(), 30)
    });
    writeSetting(db, 'activation_token', token('b'.repeat(32)));
    expect(planStatus(db)).toMatchObject({ plan: 'free', activation: { state: 'needs_activation' }, freeRegistration: { state: 'due', viewOnly: true } });
    // a token for this PC but for another key
    writeSetting(db, 'activation_token', signed('QACT1', {
      v: 1, lic: payload.id, key: 'c'.repeat(32), machine: machineId(db), plan: 'pro', expires: payload.expires, issued: today(), checkBy: addDays(today(), 30)
    }));
    expect(status()).toMatchObject({ state: 'due', viewOnly: true });
    // activated here: not asked
    writeSetting(db, 'activation_token', token(machineId(db)));
    expect(planStatus(db)).toMatchObject({ plan: 'pro', freeRegistration: { state: 'not_needed', viewOnly: false } });
    // the portal revoked it (a check-in said so and took the token): asked again
    deleteSetting(db, 'activation_token');
    writeSetting(db, 'activation_revoked', JSON.stringify({ key: keyHash(key), reason: 'revoked', at: new Date().toISOString() }));
    expect(planStatus(db)).toMatchObject({ plan: 'free', activation: { state: 'revoked' }, freeRegistration: { state: 'due', viewOnly: true } });
    // registering lifts it, as for any Free PC
    const started = (await post('/api/plan/free-registration/start')).json();
    portal.confirmed.add(ridOf(started.url));
    later(CLAIM_EVERY_MS);
    expect((await post('/api/plan/free-registration/claim')).json()).toEqual({ state: 'registered', waitMs: 0 });
    expect(status()).toMatchObject({ state: 'registered', viewOnly: false });
  });

  it('does not ask a PC whose key from 0.1.8 still counts while the app activates it, and asks it once that time is over', async () => {
    // held before this company's first start in the official app, issued before activation existed, never activated
    const key = signed('QASA1', { v: 1, id: 'QP-2026-0003', plan: 'pro', to: 'Raz', issued: '2026-10-01', expires: null });
    writeSetting(db, 'license_key', key);
    expect(planStatus(db)).toMatchObject({ plan: 'pro', activation: { state: 'needs_activation', inGrace: true }, freeRegistration: { state: 'not_needed', viewOnly: false } });
    later(29 * DAY);
    expect(planStatus(db)).toMatchObject({ plan: 'pro', freeRegistration: { state: 'not_needed' } });
    later(1 * DAY);
    // the 30 days are over and the key was never activated: a Free PC, asked from its own first day
    expect(planStatus(db)).toMatchObject({ plan: 'free', activation: { inGrace: false }, freeRegistration: { state: 'due', viewOnly: true } });
  });

  it('keeps the first day with the PC: a new company file, a restored backup and "start over" get no new days', async () => {
    await enterAnItem();
    const deadline = status().deadline;
    later(10 * DAY);
    // a new, empty company file on the same PC
    const other = openDatabase(':memory:');
    try {
      expect(planStatus(other).freeRegistration).toMatchObject({ state: 'notice', deadline });
      // the company file's own record removed or edited by hand: the PC's record still says the day
      deleteSetting(db, 'free_registration_from');
      configure();
      expect(status().deadline).toBe(deadline);
      writeSetting(db, 'free_registration_from', `${today()}|new.AAAA`);
      configure();
      expect(status().deadline).toBe(deadline);
      // one copy of the PC's record deleted: the other folder and the company file keep it, and it is written again
      rmSync(join(dir, 'trial-used.json'), { force: true });
      configure();
      expect(status().deadline).toBe(deadline);
      expect(readFileSync(join(dir, 'trial-used.json'), 'utf8')).toContain('freereg|');
    } finally {
      other.close();
    }
  });

  it('gives no new days on another PC to books a version that asks already used there: the books say the day themselves', async () => {
    await enterAnItem();
    const first = status().deadline;
    later(20 * DAY);
    // the same company file, opened on another PC (its seals are the old PC's, and this PC has no record at all)
    guid = '0a0a0a0a-1111-2222-3333-444444444444';
    rmSync(dir, { recursive: true, force: true });
    rmSync(copyDir, { recursive: true, force: true });
    configure();
    expect(status()).toMatchObject({ state: 'notice', deadline: first, viewOnly: false });
    later(11 * DAY);
    expect(status()).toMatchObject({ state: 'due', deadline: first, viewOnly: true });
  });

  it('notes no first day while the clock is behind the day this version came out: set right, the days start then', async () => {
    // an old PC with a dead clock battery starts Qasa at login, before Windows set the time
    vi.setSystemTime(Date.parse('2019-01-01T09:00:00Z'));
    await enterAnItem();
    expect(today() < FREE_REGISTRATION_SINCE).toBe(true);
    expect(status()).toMatchObject({ state: 'unchecked', problem: 'clock', deadline: null, viewOnly: false });
    expect(freeRegistrationViewOnly(db)).toBe(false);
    expect(readSetting(db, 'free_registration_from')).toBeUndefined();
    expect(existsSync(join(dir, 'trial-used.json')) ? readFileSync(join(dir, 'trial-used.json'), 'utf8') : '').not.toContain('freereg|');
    // five minutes later Windows has set the time: not view only at once, but the full days with the notice
    vi.setSystemTime(Date.parse('2027-02-01T09:05:00Z'));
    const deadline = addDays(today(), 30);
    expect(status()).toMatchObject({ state: 'notice', problem: null, deadline, noticeFrom: today(), viewOnly: false });
    expect(freeRegistrationViewOnly(db)).toBe(false);
    expect(readSetting(db, 'free_registration_from')).toContain(`${today()}|books.`);
    // and from then on as for everyone
    later(30 * DAY);
    expect(status()).toMatchObject({ state: 'notice', viewOnly: false });
    later(1 * DAY);
    expect(status()).toMatchObject({ state: 'due', deadline, viewOnly: true });
  });

  it('does not count a first day in the future (written while the clock was wrong) once the portal has confirmed the clock', async () => {
    later(3650 * DAY);
    expect(status().deadline).toBe(addDays(today(), 29));
    vi.setSystemTime(START);
    configure();
    // the clock is right again, but nothing says so yet: it is behind everything this PC noted. A warning, no more
    expect(status()).toMatchObject({ state: 'unchecked', problem: 'clock', viewOnly: false });
    expect(freeRegistrationViewOnly(db)).toBe(false);
    // the portal's signed time agrees with the clock: the day in the future is replaced by today
    const nonce = newTimeNonce();
    const time = new Date().toISOString();
    expect(notePortalTime(db, `${time}.${sign(null, Buffer.from(`time|${time}|${nonce}`), pair.privateKey).toString('base64url')}`, nonce)).toBe(true);
    expect(status()).toMatchObject({ state: 'early', problem: null, deadline: addDays(today(), 29), viewOnly: false });
    expect(readSetting(db, 'free_registration_from')).toContain(`${today()}|new.`);
  });
});

describe('fail safe: a problem warns, it never switches to view only', () => {
  it('a PC whose Windows id cannot be read is asked nothing', async () => {
    await enterAnItem();
    guid = null;
    configure();
    later(400 * DAY);
    expect(status()).toMatchObject({ state: 'unchecked', problem: 'pc', viewOnly: false });
    expect(freeRegistrationViewOnly(db)).toBe(false);
    expect((await post('/api/plan/free-registration/start')).json()).toMatchObject({ error: 'free_registration_pc_unknown' });
    expect((await post('/api/plan/free-registration/document', { document: registrationFor('0'.repeat(32)) })).json()).toMatchObject({ error: 'free_registration_pc_unknown' });
    expect((await get('/api/plan/free-registration')).json()).toMatchObject({ state: 'unchecked', offline: null });
  });

  it('an official build whose compiled module is missing is asked nothing', async () => {
    await enterAnItem();
    setNativeForTests(null);
    configure({ requireNative: true });
    later(400 * DAY);
    expect(status()).toMatchObject({ state: 'unchecked', problem: 'pc', viewOnly: false });
    expect(freeRegistrationViewOnly(db)).toBe(false);
  });

  it('a clock found behind what the books saw warns first, with the days left to put it right, and never switches at once', async () => {
    await enterAnItem();
    later(40 * DAY);
    expect(status()).toMatchObject({ state: 'due', viewOnly: true });
    // back before the deadline: the latest time this PC saw is ahead of its clock
    later(-20 * DAY);
    expect(status()).toMatchObject({ state: 'unchecked', problem: 'clock', clockDaysLeft: 7, viewOnly: false });
    expect(freeRegistrationViewOnly(db)).toBe(false);
    // the clock put right: asked again, as before
    later(20 * DAY);
    expect(status()).toMatchObject({ state: 'due', viewOnly: true, problem: null });
  });

  it('a company file whose record of the clock is another PC\'s says nothing about this PC\'s clock', async () => {
    await enterAnItem();
    later(70 * DAY);
    writeSetting(db, 'clock_high', `${Date.now() + 400 * DAY}.forged`);
    expect(status()).toMatchObject({ state: 'due', problem: null, viewOnly: true });
    // and it is left as it was: the trial's own watch still reads it as edited
    expect(readSetting(db, 'clock_high')).toContain('.forged');
  });

  it('a portal that is down keeps the window waiting and changes nothing', async () => {
    portal.online = false;
    const started = (await post('/api/plan/free-registration/start')).json();
    expect(started.state).toBe('waiting');
    later(CLAIM_EVERY_MS);
    expect((await post('/api/plan/free-registration/claim')).json()).toEqual({ state: 'offline', waitMs: 2 * CLAIM_EVERY_MS });
    expect(status()).toMatchObject({ state: 'early', viewOnly: false });
  });

  it('whatever cannot be read is no reason to refuse work', () => {
    const closed = openDatabase(':memory:');
    closed.close();
    expect(freeRegistrationViewOnly(closed)).toBe(false);
  });
});

describe('registering with one press (the browser, then the app asks by itself)', () => {
  it('opens the website with a request id only, shows the same check code, and finishes once the person confirmed', async () => {
    const res = await post('/api/plan/free-registration/start');
    expect(res.statusCode).toBe(200);
    const started = res.json() as { state: string; url: string; check: string; waitMs: number; until: string };
    expect(started).toMatchObject({ state: 'waiting', waitMs: CLAIM_EVERY_MS, until: new Date(Date.now() + CLAIM_FOR_MS).toISOString() });
    const url = new URL(started.url);
    expect(`${url.origin}${url.pathname}`).toBe('https://portal.test/free');
    const rid = ridOf(started.url);
    expect([...url.searchParams.keys()]).toEqual(['r']);
    expect(url.hash).toBe('');
    expect(rid).toMatch(/^[0-9a-f]{64}$/);
    expect(started.check).toBe(`${rid.slice(0, 4)}-${rid.slice(4, 8)}`.toUpperCase());
    expect(started.check).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}$/);
    // the PC's id is in no address
    expect(started.url).not.toContain(machineId(db));

    // not sooner than 3 seconds after the start, and one call each time
    expect((await post('/api/plan/free-registration/claim')).json()).toEqual({ state: 'waiting', waitMs: CLAIM_EVERY_MS });
    expect(portal.calls).toHaveLength(0);
    later(CLAIM_EVERY_MS);
    expect((await post('/api/plan/free-registration/claim')).json()).toEqual({ state: 'waiting', waitMs: CLAIM_EVERY_MS });
    expect(portal.calls).toHaveLength(1);
    const call = portal.calls[0]!;
    expect(call.url).toBe('https://portal.test/api/v1/free/claim');
    expect(Object.keys(call.body).sort()).toEqual(['app', 'machine', 'secret']);
    expect(call.body).toMatchObject({ machine: machineId(db), app: APP_VERSION });
    const secret = String(call.body.secret);
    // 32 random bytes, base64url without padding; the request id is its hash, as the portal works it out
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(secret, 'base64url')).toHaveLength(32);
    expect(requestIdOf(secret)).toBe(rid);
    expect(sha(`qasa-free|${secret}`)).toBe(rid);
    expect(call.redirect).toBe('error');
    // asked again at once: no second call
    expect((await post('/api/plan/free-registration/claim')).json()).toMatchObject({ state: 'waiting' });
    expect(portal.calls).toHaveLength(1);

    portal.confirmed.add(rid);
    later(CLAIM_EVERY_MS);
    expect((await post('/api/plan/free-registration/claim')).json()).toEqual({ state: 'registered', waitMs: 0 });
    expect(status()).toEqual({ state: 'registered', problem: null, clockDaysLeft: null, pcDaysLeft: null, useDaysLeft: null, deadline: null, noticeFrom: null, registration: { id: 'QF-2027-000001', issued: today() }, viewOnly: false, shiftOpenUntil: null });
    // the secret was never given to the page, stored or written to the audit log
    for (const body of [res.body, (await get('/api/plan/free-registration')).body, (await get('/api/plan')).body, (await get('/api/audit')).body]) expect(body).not.toContain(secret);
    for (const row of db.prepare('SELECT value FROM settings').all() as { value: string }[]) expect(row.value).not.toContain(secret);
    expect(readFileSync(join(dir, 'free-registration.json'), 'utf8')).not.toContain(secret);
    expect((await get('/api/audit')).json()[0]).toMatchObject({ action: 'register', entity: 'free_registration', entityId: 'QF-2027-000001' });
    // done: nothing more is asked of the portal
    later(CLAIM_EVERY_MS);
    expect((await post('/api/plan/free-registration/claim')).json()).toEqual({ state: 'registered', waitMs: 0 });
    expect((await post('/api/plan/free-registration/start')).json()).toMatchObject({ state: 'registered', url: null });
    expect(portal.calls).toHaveLength(2);
  });

  it('lifts view only at once, for good, and never needs the internet again', async () => {
    await enterAnItem();
    later(61 * DAY);
    configureViewOnly(() => freeRegistrationViewOnly(db) && 'free_registration_required');
    const refused = await post('/api/items', { code: 'B', name: { ar: 'ب', en: 'B', ku: 'ب' }, unit: 'piece', salePrice: 1, saleCurrency: 'IQD' });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({ error: 'free_registration_required', details: null });
    // reading, signing in and the registration itself still pass
    expect((await get('/api/items')).statusCode).toBe(200);
    const started = (await post('/api/plan/free-registration/start')).json();
    portal.confirmed.add(ridOf(started.url));
    later(CLAIM_EVERY_MS);
    expect((await post('/api/plan/free-registration/claim')).json().state).toBe('registered');
    expect((await post('/api/items', { code: 'B', name: { ar: 'ب', en: 'B', ku: 'ب' }, unit: 'piece', salePrice: 1, saleCurrency: 'IQD' })).statusCode).toBe(201);
    portal.online = false;
    later(3650 * DAY);
    configure();
    expect(status()).toMatchObject({ state: 'registered', viewOnly: false });
    expect(portal.calls).toHaveLength(1);
  });

  it('waits longer after each failure, as long as the portal asks, and stops after 30 minutes, as long as the portal keeps the request', async () => {
    await post('/api/plan/free-registration/start');
    portal.status = 502;
    later(CLAIM_EVERY_MS);
    expect((await post('/api/plan/free-registration/claim')).json()).toEqual({ state: 'offline', waitMs: 6000 });
    expect((await post('/api/plan/free-registration/claim')).json()).toEqual({ state: 'offline', waitMs: 6000 });
    expect(portal.calls).toHaveLength(1);
    later(6000);
    expect((await post('/api/plan/free-registration/claim')).json()).toEqual({ state: 'offline', waitMs: 12_000 });
    later(12_000);
    expect((await post('/api/plan/free-registration/claim')).json()).toEqual({ state: 'offline', waitMs: 24_000 });
    later(24_000);
    expect((await post('/api/plan/free-registration/claim')).json()).toEqual({ state: 'offline', waitMs: 48_000 });
    later(48_000);
    expect((await post('/api/plan/free-registration/claim')).json()).toEqual({ state: 'offline', waitMs: 60_000 });
    expect(portal.calls).toHaveLength(5);
    // too many requests: as long as the portal says
    portal.status = 0;
    portal.rateLimited = 90;
    later(60_000);
    expect((await post('/api/plan/free-registration/claim')).json()).toEqual({ state: 'waiting', waitMs: 90_000 });
    later(30_000);
    expect(portal.calls).toHaveLength(6);
    expect((await post('/api/plan/free-registration/claim')).json()).toMatchObject({ state: 'offline', waitMs: 60_000 });
    expect(portal.calls).toHaveLength(6);
    // back to every 3 seconds once the portal answers
    portal.rateLimited = 0;
    later(60_000);
    expect((await post('/api/plan/free-registration/claim')).json()).toEqual({ state: 'waiting', waitMs: CLAIM_EVERY_MS });
    later(CLAIM_FOR_MS);
    expect((await post('/api/plan/free-registration/claim')).json()).toEqual({ state: 'expired', waitMs: 0 });
    expect((await post('/api/plan/free-registration/claim')).json()).toEqual({ state: 'none', waitMs: 0 });
    expect(portal.calls).toHaveLength(7);
  });

  it('asks more slowly while it waits when the portal says so: never faster than every 3 seconds, a minute at most', async () => {
    const started = (await post('/api/plan/free-registration/start')).json();
    // under load the portal's 202 carries Retry-After: 10
    portal.waitingRetryAfter = 10;
    later(CLAIM_EVERY_MS);
    expect((await post('/api/plan/free-registration/claim')).json()).toEqual({ state: 'waiting', waitMs: 10_000 });
    // the window asks again sooner: no call to the portal before the 10 seconds are over
    later(CLAIM_EVERY_MS);
    expect((await post('/api/plan/free-registration/claim')).json()).toEqual({ state: 'waiting', waitMs: 7000 });
    expect(portal.calls).toHaveLength(1);
    later(7000);
    // the portal's usual 3 seconds, and a number below them: every 3 seconds
    portal.waitingRetryAfter = 3;
    expect((await post('/api/plan/free-registration/claim')).json()).toEqual({ state: 'waiting', waitMs: CLAIM_EVERY_MS });
    portal.waitingRetryAfter = 1;
    later(CLAIM_EVERY_MS);
    expect((await post('/api/plan/free-registration/claim')).json()).toEqual({ state: 'waiting', waitMs: CLAIM_EVERY_MS });
    // a very long wait is cut to a minute, so a wrong header never stops a PC from finishing
    portal.waitingRetryAfter = 86_400;
    later(CLAIM_EVERY_MS);
    expect((await post('/api/plan/free-registration/claim')).json()).toEqual({ state: 'waiting', waitMs: 60_000 });
    expect(portal.calls).toHaveLength(4);
    // confirmed meanwhile: the next call, when it is due, brings the registration
    portal.confirmed.add(ridOf(started.url));
    later(60_000);
    expect((await post('/api/plan/free-registration/claim')).json()).toEqual({ state: 'registered', waitMs: 0 });
    expect(portal.calls).toHaveLength(5);
  });

  it('says what the portal refused: run out, the account\'s PCs of the year, used for another PC', async () => {
    for (const [set, state] of [[{ expired: true }, 'expired'], [{ pcLimit: true }, 'pc_limit']] as const) {
      Object.assign(portal, { expired: false, pcLimit: false }, set);
      const started = (await post('/api/plan/free-registration/start')).json();
      portal.confirmed.add(ridOf(started.url));
      later(CLAIM_EVERY_MS);
      expect((await post('/api/plan/free-registration/claim')).json()).toEqual({ state, waitMs: 0 });
      // the secret is forgotten: nothing is asked again until the person starts again
      expect((await post('/api/plan/free-registration/claim')).json()).toEqual({ state: 'none', waitMs: 0 });
    }
    Object.assign(portal, { expired: false, pcLimit: false });
    const started = (await post('/api/plan/free-registration/start')).json();
    portal.confirmed.add(ridOf(started.url));
    portal.claimed.set(ridOf(started.url), 'f'.repeat(32));
    later(CLAIM_EVERY_MS);
    expect((await post('/api/plan/free-registration/claim')).json()).toEqual({ state: 'used', waitMs: 0 });
    expect(status().state).toBe('early');
  });

  it('takes nothing from the portal that is not a registration of this PC', async () => {
    const other = generateKeyPairSync('ed25519');
    const mine = machineId(db);
    const answers = [
      'nonsense',
      // signed by someone else
      signedWith(other.privateKey, 'QREG1', { v: 1, id: 'QF-2027-000002', m: mine, issued: today() }),
      // for another PC
      registrationFor('a'.repeat(32)),
      // a licence key and an activation token, signed by Meroxis' own key
      signed('QASA1', { v: 1, id: 'QF-2027-000002', m: mine, issued: today() }),
      signed('QACT1', { v: 1, id: 'QF-2027-000002', m: mine, issued: today() })
    ];
    for (const answer of answers) {
      portal.answerWith = answer;
      const started = (await post('/api/plan/free-registration/start')).json();
      portal.confirmed.add(ridOf(started.url));
      later(CLAIM_EVERY_MS);
      expect((await post('/api/plan/free-registration/claim')).json(), answer.slice(0, 12)).toEqual({ state: 'failed', waitMs: 0 });
      expect(status().state).toBe('early');
    }
    expect(existsSync(join(dir, 'free-registration.json'))).toBe(false);
  });

  it('forgets the secret when the window is closed or another try starts', async () => {
    const first = (await post('/api/plan/free-registration/start')).json();
    const second = (await post('/api/plan/free-registration/start')).json();
    expect(ridOf(second.url)).not.toBe(ridOf(first.url));
    portal.confirmed.add(ridOf(first.url));
    later(CLAIM_EVERY_MS);
    // only the second secret is asked about
    expect((await post('/api/plan/free-registration/claim')).json().state).toBe('waiting');
    expect(requestIdOf(String(portal.calls[0]!.body.secret))).toBe(ridOf(second.url));
    expect((await post('/api/plan/free-registration/cancel')).json()).toEqual({ ok: true });
    later(CLAIM_EVERY_MS);
    expect((await post('/api/plan/free-registration/claim')).json()).toEqual({ state: 'none', waitMs: 0 });
    expect(portal.calls).toHaveLength(1);
  });
});

describe('the way without internet', () => {
  it('shows this PC\'s code after the # of the address, with a check code of its own', async () => {
    const machine = machineId(db);
    const view = (await get('/api/plan/free-registration')).json();
    const check = pcCheckCode(machine);
    expect(check).toBe(checkCode(sha(`qasa-free-pc|${machine}`)));
    expect(check).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}$/);
    expect(view.offline).toEqual({ code: machine, check, url: `https://portal.test/free#m=${machine}&c=${check.replace('-', '')}` });
    const url = new URL(view.offline.url);
    // nothing of it is sent to the server: no query, everything after the #
    expect(url.search).toBe('');
    expect(url.pathname).toBe('/free');
  });

  it('takes the document pasted, broken over lines by a chat app, or inside a small file', async () => {
    const machine = machineId(db);
    const document = registrationFor(machine, 'QF-2027-000777');
    const broken = document.replace(/(.{40})/g, '$1\n');
    for (const text of [document, `  ${document}\r\n`, broken, `Qasa ERP registration\r\n\r\n${document}\r\n\r\nKeep this file.`]) {
      deleteSetting(db, 'free_registration');
      rmSync(join(dir, 'free-registration.json'), { force: true });
      rmSync(join(copyDir, 'free-registration.json'), { force: true });
      configure();
      const res = await post('/api/plan/free-registration/document', { document: text });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toEqual({ id: 'QF-2027-000777', issued: today() });
      expect(status()).toMatchObject({ state: 'registered', registration: { id: 'QF-2027-000777' } });
    }
    expect(portal.calls).toEqual([]);
  });

  it('refuses anything else, and says when a document is another PC\'s', async () => {
    const machine = machineId(db);
    const other = generateKeyPairSync('ed25519');
    const good = { v: 1, id: 'QF-2027-000001', m: machine, issued: today() };
    const invalid = [
      'QREG1.e30.AAAA',
      signedWith(other.privateKey, 'QREG1', good),
      // the tag is part of what is signed: a licence key, an activation token, a relay document or a time are none
      signed('QASA1', good), signed('QACT1', good), signed('QREL1', good), signed('QREG2', good),
      registrationFor(machine).replace('QREG1.', 'QASA1.'),
      // exactly the fields of the protocol: nothing more, nothing less, nothing of another kind
      signed('QREG1', { ...good, name: 'Mer' }), signed('QREG1', { ...good, expires: null }), signed('QREG1', { ...good, v: 2 }),
      signed('QREG1', { v: 1, id: good.id, m: machine }), signed('QREG1', { ...good, id: 'QL-2027-0001' }), signed('QREG1', { ...good, id: 'QF-2027-00001' }),
      signed('QREG1', { ...good, m: machine.toUpperCase() }), signed('QREG1', { ...good, issued: '2027-02-30' }), signed('QREG1', [good]),
      // a signature cut short, or one more part
      registrationFor(machine).slice(0, -2), `${registrationFor(machine)}.x`
    ];
    for (const document of invalid) {
      const res = await post('/api/plan/free-registration/document', { document });
      expect(res.statusCode, document.slice(0, 30)).toBe(400);
      expect(res.json()).toMatchObject({ error: 'free_registration_invalid' });
    }
    for (const body of [{}, { document: '' }, { document: 7 }, { document: 'x'.repeat(8001) }]) {
      expect((await post('/api/plan/free-registration/document', body)).json()).toMatchObject({ error: 'free_registration_invalid' });
    }
    const elsewhere = await post('/api/plan/free-registration/document', { document: registrationFor('b'.repeat(32)) });
    expect(elsewhere.statusCode).toBe(409);
    expect(elsewhere.json()).toMatchObject({ error: 'free_registration_other_pc' });
    expect(status().state).toBe('early');
    expect(readSetting(db, 'free_registration')).toBeUndefined();
  });

  it('a registration is never a licence key or an activation token, and the other way round', () => {
    const machine = machineId(db);
    const document = registrationFor(machine);
    expect(readFreeRegistration(document)).toEqual({ id: 'QF-2027-000001', machine, issued: today() });
    expect(readLicenseKey(document)).toBeNull();
    expect(readActivationToken(document)).toBeNull();
    const key = signed('QASA1', { v: 1, id: 'QP-2027-0001', plan: 'pro', to: 'Mer', issued: today(), expires: null });
    expect(readLicenseKey(key)).not.toBeNull();
    expect(readFreeRegistration(key)).toBeNull();
    expect(readFreeRegistration(key.replace('QASA1.', 'QREG1.'))).toBeNull();
    expect(readFreeRegistration('x'.repeat(5000))).toBeNull();
  });

  it('checks the signature in the compiled module too, in an official build', () => {
    const machineOf = () => 'c'.repeat(32);
    const x = pair.publicKey.export({ format: 'jwk' }).x!;
    const addon = (agrees: boolean) => ({
      verifyEd25519: () => agrees, verifyLicence: () => null, verifyActivation: () => null, publicKeys: () => [x], activationKeys: () => [x],
      machineId: machineOf, seal: (data: string) => `${Buffer.from(data).toString('base64url')}.tag`, open: (sealed: string) => Buffer.from(sealed.split('.')[0]!, 'base64url').toString(),
      integrity: () => null, verifyIntegrity: () => false
    });
    const document = registrationFor(machineOf());
    setNativeForTests(addon(true));
    configure({ requireNative: true });
    expect(readFreeRegistration(document)).not.toBeNull();
    setNativeForTests(addon(false));
    configure({ requireNative: true });
    expect(readFreeRegistration(document)).toBeNull();
  });
});

describe('where the registration is kept: it belongs to the PC', () => {
  async function register() {
    const document = registrationFor(machineId(db), 'QF-2027-000042');
    expect((await post('/api/plan/free-registration/document', { document })).statusCode).toBe(200);
    return document;
  }

  it('a new company file, a restored backup and "start over" on the same PC keep it', async () => {
    const document = await register();
    const machine = machineId(db);
    expect(JSON.parse(readFileSync(join(dir, 'free-registration.json'), 'utf8'))).toEqual({ [machine]: document });
    expect(JSON.parse(readFileSync(join(copyDir, 'free-registration.json'), 'utf8'))).toEqual({ [machine]: document });
    expect(readSetting(db, 'free_registration')).toBe(document);
    // a company file that never heard of it (new, or a backup from before the registration)
    const other = openDatabase(':memory:');
    try {
      later(400 * DAY);
      expect(planStatus(other).freeRegistration).toMatchObject({ state: 'registered', registration: { id: 'QF-2027-000042' }, viewOnly: false });
      // and it holds a copy from now on
      expect(readSetting(other, 'free_registration')).toBe(document);
    } finally {
      other.close();
    }
  });

  it('comes back from the company file when the app\'s folders were emptied, and from one folder when the other was', async () => {
    const document = await register();
    rmSync(join(dir, 'free-registration.json'));
    rmSync(join(copyDir, 'free-registration.json'));
    configure();
    expect(status().state).toBe('registered');
    expect(readFileSync(join(dir, 'free-registration.json'), 'utf8')).toContain(document);
    deleteSetting(db, 'free_registration');
    rmSync(join(dir, 'free-registration.json'));
    configure();
    expect(status().state).toBe('registered');
    expect(readSetting(db, 'free_registration')).toBe(document);
    // a file that no longer reads is as if it were not there
    writeFileSync(join(dir, 'free-registration.json'), '{ broken');
    configure();
    expect(status().state).toBe('registered');
  });

  it('counts on no other PC: the company file copied there is asked like any other', async () => {
    await enterAnItem();
    await register();
    guid = '0a0a0a0a-1111-2222-3333-444444444444';
    configure();
    // (books that came from a registered PC: this PC has its own 30 days from its first start with them, no registration)
    expect(status()).toMatchObject({ state: 'notice', registration: null, deadline: addDays(today(), 30), viewOnly: false });
    later(31 * DAY);
    expect(status()).toMatchObject({ state: 'due', viewOnly: true });
    // an edited copy in the PC's own file counts as nothing either
    writeFileSync(join(dir, 'free-registration.json'), JSON.stringify({ [machineId(db)]: readSetting(db, 'free_registration') }));
    configure();
    expect(status()).toMatchObject({ state: 'due', viewOnly: true });
  });
});

describe('an open till shift at the deadline', () => {
  const shift = async () => {
    const itemId = await enterAnItem('SUGAR');
    const warehouseId = (await get('/api/warehouses')).json()[0].id as string;
    const doc = await post('/api/stock-docs', { kind: 'opening', date: today(), warehouseId, counterAccountCode: '21', lines: [{ itemId, qtyMilli: 50_000, unitCost: 1_500 }] });
    expect((await post(`/api/stock-docs/${doc.json().id}/post`)).statusCode).toBe(200);
    const opened = await post('/api/pos/shifts', { register: 'Counter 1', cashAccountCode: '1811', warehouseId, openingCash: 0 });
    expect(opened.statusCode, opened.body).toBe(201);
    return { id: opened.json().id as string, sale: { currency: 'IQD', lines: [{ itemId, qtyMilli: 1_000, unitPrice: 2_500 }] } };
  };

  it('goes on selling until it is closed, then the company is view only', async () => {
    configureViewOnly(() => freeRegistrationViewOnly(db) && 'free_registration_required');
    await enterAnItem();
    const deadline = status().deadline!;
    // the last evening: a shift is opened, and midnight passes
    vi.setSystemTime(new Date(`${deadline}T22:00:00`).getTime());
    const open = await shift();
    vi.setSystemTime(new Date(`${addDays(deadline, 1)}T00:30:00`).getTime());
    const until = new Date(new Date(`${addDays(deadline, 2)}T00:00:00`).getTime()).toISOString();
    expect(status()).toMatchObject({ state: 'due', viewOnly: false, shiftOpenUntil: until });
    const sold = await post(`/api/pos/shifts/${open.id}/sales`, open.sale);
    expect(sold.statusCode, sold.body).toBe(201);
    // closed: from now on view only, and the next sale is refused as a whole
    const closed = await post(`/api/pos/shifts/${open.id}/close`, { countedCash: 2_500 });
    expect(closed.statusCode, closed.body).toBe(200);
    expect(status()).toMatchObject({ state: 'due', viewOnly: true, shiftOpenUntil: null });
    expect((await post('/api/pos/shifts', { register: 'Counter 1', cashAccountCode: '1811', warehouseId: 'x', openingCash: 0 })).json()).toMatchObject({ error: 'free_registration_required' });
    expect(Number((db.prepare("SELECT COUNT(*) AS n FROM invoices WHERE kind = 'sale'").get() as { n: number }).n)).toBe(1);
  });

  it('for 24 hours at most; after that the shift can still be closed, and nothing else', async () => {
    configureViewOnly(() => freeRegistrationViewOnly(db) && 'free_registration_required');
    await enterAnItem();
    const deadline = status().deadline!;
    vi.setSystemTime(new Date(`${deadline}T22:00:00`).getTime());
    const open = await shift();
    vi.setSystemTime(new Date(`${addDays(deadline, 1)}T23:59:00`).getTime());
    expect(status()).toMatchObject({ viewOnly: false });
    vi.setSystemTime(new Date(`${addDays(deadline, 2)}T00:00:01`).getTime());
    expect(status()).toMatchObject({ state: 'due', viewOnly: true, shiftOpenUntil: null });
    const refused = await post(`/api/pos/shifts/${open.id}/sales`, open.sale);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: 'free_registration_required' });
    expect(Number((db.prepare("SELECT COUNT(*) AS n FROM invoices WHERE kind = 'sale'").get() as { n: number }).n)).toBe(0);
    const closed = await post(`/api/pos/shifts/${open.id}/close`, { countedCash: 0 });
    expect(closed.statusCode, closed.body).toBe(200);
    expect(closed.json()).toMatchObject({ status: 'closed' });
  });
});

describe('who may register', () => {
  it('only an admin; the others read where the PC stands, without its code', async () => {
    expect((await post('/api/plan/trial')).statusCode).toBe(200);
    const ownerId = (await get('/api/users')).json()[0].id;
    expect((await post(`/api/users/${ownerId}/password`, { password: 'admin-pass-123' })).statusCode).toBe(200);
    expect((await post('/api/users', { username: 'las', name: 'Las', password: 'las-pass-123', roles: ['sales'] })).statusCode).toBe(201);
    expect((await app.inject({ method: 'PUT', url: '/api/auth/signin', payload: { on: true }, headers })).statusCode).toBe(200);
    const session = async (username: string) => {
      const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: `${username}-pass-123` }, headers: { 'x-qasa-client': '1' } });
      expect(res.statusCode, res.body).toBe(200);
      return { cookie: String(res.headers['set-cookie']).split(';')[0]!, 'x-qasa-client': '1' };
    };
    const las = await session('las');
    const admin = await session('admin');
    for (const route of ['start', 'claim', 'cancel', 'document']) {
      expect((await post(`/api/plan/free-registration/${route}`, { document: registrationFor(machineId(db)) }, las)).statusCode, route).toBe(403);
      expect((await post(`/api/plan/free-registration/${route}`, {}, { 'x-qasa-client': '1' })).statusCode, route).toBe(401);
    }
    expect(status().state).toBe('early');
    const seen = (await get('/api/plan/free-registration', las)).json();
    expect(seen).toMatchObject({ state: 'early', offline: null });
    expect(JSON.stringify(seen)).not.toContain(machineId(db));
    expect((await get('/api/plan/free-registration', admin)).json().offline.code).toBe(machineId(db));
    expect((await get('/api/plan/free-registration', { 'x-qasa-client': '1' })).statusCode).toBe(401);
    expect((await post('/api/plan/free-registration/start', {}, admin)).json().state).toBe('waiting');
  });
});
