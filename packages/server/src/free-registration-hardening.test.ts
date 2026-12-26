import { createHash, createHmac, generateKeyPairSync, sign, verify, createPublicKey, type KeyObject } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { addDays } from '@qasa/core';
import { buildApp, configureViewOnly } from './app.ts';
import { openDatabase, type Db } from './db.ts';
import {
  configureLicensing, FREE_REGISTRATION_SINCE, keyHash, machineId, newTimeNonce, readSharedList, resetLicensingForTests, settleBackgroundCheck, SHARED_NOTICE_DAYS
} from './activation.ts';
import { planStatus, setLicensePublicKeyForTests } from './license.ts';
import { CLAIM_FOR_MS, FREE_REGISTRATION_EXISTING_DAYS, FREE_REGISTRATION_USE_SLACK_DAYS, freeRegistrationViewOnly } from './free-registration.ts';
import { FREE_REGISTRATION_CLOCK_GRACE_DAYS, notePortalTime, saveFreeRegistrationDays, USE_DAY_RUN_MS } from './free-registration-days.ts';
import { deleteSetting, readSetting, writeSetting } from './settings.ts';
import { resetNativeForTests, setNativeForTests, type NativeLicence } from './native-licence.ts';
import { resetLoginThrottle } from './auth.ts';

// The Free plan's registration, attacked: every way a person at the PC could try to hold its deadline off (records
// deleted, the company copied or restored, the clock set back or kept still, another PC's files), and every case in
// which it must still never get in the way (a late update from 2.0.2, a clock that was wrong once, a paying customer,
// a free month, an open till shift). The rules are in free-registration.ts and free-registration-days.ts.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const START = Date.parse('2027-01-10T09:00:00Z');
const PC_A = '6f1c1b6e-3a59-4c1f-9d7e-0b2f4c9a1e11';
const PC_B = '0a0a0a0a-1111-2222-3333-444444444444';
let pair: { privateKey: KeyObject; publicKey: KeyObject };
let db: Db;
let app: FastifyInstance;
let dir: string;
let copyDir: string;
let files: string;
let guid: string | null;
/** the time the app has run: goes forward with real time, whatever the clock is set to */
let ran: number;

const iso = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const today = () => iso(Date.now());
const signed = (prefix: string, payload: object) => {
  const body = `${prefix}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}`;
  return `${body}.${sign(null, Buffer.from(body), pair.privateKey).toString('base64url')}`;
};
const registrationFor = (machine: string, id = 'QF-2027-000007') => signed('QREG1', { v: 1, id, m: machine, issued: today() });
/** the portal's time as its answer to one ping carries it: "<ISO time>.<signature over time|<ISO time>|<nonce>>" */
const portalTime = (ms: number, nonce: string) => {
  const time = new Date(ms).toISOString();
  return `${time}.${sign(null, Buffer.from(`time|${time}|${nonce}`), pair.privateKey).toString('base64url')}`;
};

const headers = { 'x-qasa-client': '1', 'x-qasa-user': 'Mer' };
const post = (url: string, payload: object = {}) => app.inject({ method: 'POST', url, headers, payload });
const get = (url: string) => app.inject({ method: 'GET', url, headers });
const status = () => planStatus(db).freeRegistration;
/** real time passes: the clock and the app's running time both go on */
const later = (ms: number) => { vi.setSystemTime(Date.now() + ms); ran += ms; };
/** someone sets the PC's clock: no time passes */
const setClock = (ms: number) => vi.setSystemTime(ms);
/** the app is closed and opened again (what it kept in memory is gone) */
const restart = (patch: Parameters<typeof configureLicensing>[0] = {}) => configureLicensing({
  strict: true, dataDir: dir, markerDirs: [copyDir], portalUrl: 'https://portal.test', machineGuid: () => guid, monotonic: () => ran,
  fetch: (async () => { throw new TypeError('fetch failed'); }) as typeof fetch, ...patch
});
const logRows = (action: string) => (db.prepare("SELECT details FROM audit_log WHERE entity = 'free_registration' AND action = ? ORDER BY id").all(action) as { details: string }[])
  .map((r) => JSON.parse(r.details) as Record<string, unknown>);
/** every record of this PC outside the company file (the app's folder and %LOCALAPPDATA%): deleted, as after a reinstall */
const emptyPcFolders = () => {
  for (const d of [dir, copyDir]) for (const f of ['trial-used.json', 'free-registration.json']) rmSync(join(d, f), { force: true });
};
/** every setting of the company file that the registration keeps: deleted by hand */
const deleteCompanySettings = () => {
  for (const key of ['free_registration_from', 'free_registration_use', 'free_registration_clock', 'clock_high']) deleteSetting(db, key);
};

async function enterAnItem(code = 'TEA') {
  const made = await post('/api/items', { code, name: { ar: 'شاي', en: 'Tea', ku: 'چا' }, unit: 'piece', salePrice: 2_500, saleCurrency: 'IQD' });
  expect(made.statusCode, made.body).toBe(201);
  status();
  return made.json().id as string;
}

/** A day of work at the shop: opened in the morning, used through the day, closed in the evening. */
function workDay(hours = 10) {
  restart();
  for (let h = 0; h < hours; h += 1) {
    status();
    later(HOUR);
  }
  status();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START);
  ran = 1000;
  resetLoginThrottle();
  pair = generateKeyPairSync('ed25519');
  setLicensePublicKeyForTests(pair.publicKey.export({ format: 'jwk' }).x!);
  guid = PC_A;
  dir = mkdtempSync(join(tmpdir(), 'qasa-free-hard-'));
  copyDir = mkdtempSync(join(tmpdir(), 'qasa-free-hard-copy-'));
  files = mkdtempSync(join(tmpdir(), 'qasa-free-hard-files-'));
  restart();
  db = openDatabase(':memory:');
  app = buildApp(db);
});

afterEach(async () => {
  await settleBackgroundCheck();
  configureViewOnly(null);
  await app.close();
  try { db.close(); } catch { /* closed by the test */ }
  for (const d of [dir, copyDir, files]) rmSync(d, { recursive: true, force: true });
  resetLicensingForTests();
  resetNativeForTests();
  vi.useRealTimers();
});

describe('30 days for an installation that already had books', () => {
  it('is 30, with the notice from the first day to the last', async () => {
    expect(FREE_REGISTRATION_EXISTING_DAYS).toBe(30);
    await enterAnItem();
    const first = today();
    for (let day = 0; day <= 30; day += 1) {
      expect(status(), `day ${day}`).toMatchObject({ state: 'notice', deadline: addDays(first, 30), noticeFrom: first, viewOnly: false, problem: null, useDaysLeft: null });
      later(DAY);
    }
    expect(status()).toMatchObject({ state: 'due', viewOnly: true });
  });

  it('the app waits for the website as long as the portal keeps the request: 30 minutes', async () => {
    expect(CLAIM_FOR_MS).toBe(30 * 60_000);
    const started = (await post('/api/plan/free-registration/start')).json() as { until: string };
    expect(Date.parse(started.until) - Date.now()).toBe(30 * 60_000);
    later(29 * 60_000);
    expect((await post('/api/plan/free-registration/claim')).json().state).not.toBe('expired');
    later(61_000);
    expect((await post('/api/plan/free-registration/claim')).json()).toEqual({ state: 'expired', waitMs: 0 });
  });
});

describe('records deleted: the books themselves say when a version that asks was first used', () => {
  it('writes the first day into the company file\'s log, which takes no edit and no delete', async () => {
    await enterAnItem();
    expect(logRows('first_day')).toEqual([expect.objectContaining({ day: today(), books: true, m: machineId(db).slice(0, 8) })]);
    expect(() => db.prepare("DELETE FROM audit_log WHERE entity = 'free_registration'").run()).toThrow(/append_only/);
    expect(() => db.prepare("UPDATE audit_log SET details = '{}' WHERE entity = 'free_registration'").run()).toThrow(/append_only/);
    // written once: reading the plan again, on any later day, adds none
    later(3 * DAY);
    restart();
    status();
    expect(logRows('first_day')).toHaveLength(1);
  });

  it('gives no new days when the PC\'s marker files are deleted, the company file\'s settings, or both', async () => {
    await enterAnItem();
    const deadline = status().deadline;
    later(12 * DAY);
    emptyPcFolders();
    restart();
    expect(status()).toMatchObject({ state: 'notice', deadline });
    deleteCompanySettings();
    restart();
    expect(status()).toMatchObject({ state: 'notice', deadline });
    // both at once, and again after the deadline
    later(12 * DAY);
    emptyPcFolders();
    deleteCompanySettings();
    restart();
    expect(status()).toMatchObject({ state: 'notice', deadline, viewOnly: false });
    later(7 * DAY);
    emptyPcFolders();
    deleteCompanySettings();
    restart();
    expect(status()).toMatchObject({ state: 'due', deadline, viewOnly: true });
    // and the PC's own records are written again from what the books say
    expect(readFileSync(join(dir, 'trial-used.json'), 'utf8')).toContain('freereg|');
    expect(readSetting(db, 'free_registration_from')).toContain(`${addDays(deadline!, -30)}|books.`);
  });

  it('gives no new days after a reinstall, in a new folder or for another Windows user', async () => {
    await enterAnItem();
    const deadline = status().deadline;
    later(31 * DAY);
    expect(status()).toMatchObject({ state: 'due', viewOnly: true });
    // the app removed and installed again, the company file kept; then the company copied for another Windows user
    // (other folders, the same PC)
    for (let i = 0; i < 2; i += 1) {
      rmSync(dir, { recursive: true, force: true });
      rmSync(copyDir, { recursive: true, force: true });
      dir = mkdtempSync(join(tmpdir(), 'qasa-free-hard-'));
      copyDir = mkdtempSync(join(tmpdir(), 'qasa-free-hard-copy-'));
      restart();
      expect(status()).toMatchObject({ state: 'due', deadline, viewOnly: true });
    }
  });

  it('gives no new days when an old backup is restored: it was made by a version that asks, and says so', async () => {
    await app.close();
    db.close();
    const file = join(files, 'qasa.sqlite');
    db = openDatabase(file);
    app = buildApp(db);
    await enterAnItem();
    const deadline = status().deadline;
    later(5 * DAY);
    status();
    // the backup of day 5
    const backup = join(files, 'backup.sqlite');
    db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
    later(35 * DAY);
    expect(status()).toMatchObject({ state: 'due', viewOnly: true });
    // day 40: the backup of day 5 put back, the PC's records deleted, the app started again
    await app.close();
    db.close();
    cpSync(backup, file);
    for (const extra of ['-wal', '-shm']) rmSync(file + extra, { force: true });
    emptyPcFolders();
    restart();
    db = openDatabase(file);
    app = buildApp(db);
    expect(status()).toMatchObject({ state: 'due', deadline, viewOnly: true });
  });

  it('still gives the full 30 days to a shop that updates late from 2.0.2 with old books', async () => {
    // 2.0.2 never asked: its books hold years of entries and none of this version's
    resetLicensingForTests();
    setLicensePublicKeyForTests(pair.publicKey.export({ format: 'jwk' }).x!);
    setClock(Date.parse('2026-06-01T09:00:00Z'));
    await enterAnItem('OLD');
    // (and one entry from a day the PC's clock was wrong, years ahead: an older version's entries say nothing about the time)
    setClock(Date.parse('2031-03-03T09:00:00Z'));
    await enterAnItem('WRONGDAY');
    setClock(Date.parse('2027-05-20T09:00:00Z'));
    await enterAnItem('RECENT');
    expect(today() > addDays(FREE_REGISTRATION_SINCE, 120)).toBe(true);
    expect(logRows('first_day')).toEqual([]);
    // months after the first version that asks came out, the shop updates
    later(DAY);
    restart();
    const first = today();
    expect(status()).toMatchObject({ state: 'notice', problem: null, deadline: addDays(first, 30), noticeFrom: first, viewOnly: false });
    restart();
    expect(status()).toMatchObject({ state: 'notice', problem: null, deadline: addDays(first, 30) });
    later(30 * DAY);
    expect(status()).toMatchObject({ state: 'notice', problem: null, viewOnly: false });
    later(DAY);
    expect(status()).toMatchObject({ state: 'due', viewOnly: true });
  });

  it('takes nothing from entries added to the log by hand: a later first day changes nothing, an earlier one only shortens', async () => {
    await enterAnItem();
    const deadline = status().deadline!;
    later(10 * DAY);
    const add = (day: string) => db.prepare('INSERT INTO audit_log (at, user, action, entity, entity_id, details) VALUES (?, ?, ?, ?, NULL, ?)')
      .run(new Date().toISOString(), 'Qasa ERP', 'first_day', 'free_registration', JSON.stringify({ day, books: false, m: machineId(db).slice(0, 8) }));
    add(today());
    add(addDays(today(), 200));
    emptyPcFolders();
    deleteCompanySettings();
    restart();
    expect(status()).toMatchObject({ deadline });
    add(addDays(deadline, -35));
    restart();
    expect(status().deadline! < deadline).toBe(true);
  });
});

describe('the clock set back, kept still, or wrong', () => {
  it('does not hold the deadline off when it is set back: a warning for 7 days of use, then the day the books saw counts', async () => {
    configureViewOnly(() => freeRegistrationViewOnly(db) && 'free_registration_required');
    await enterAnItem();
    const deadline = status().deadline!;
    later(29 * DAY);
    status();
    later(2 * DAY);
    expect(status()).toMatchObject({ state: 'due', viewOnly: true });
    // the clock set back three weeks, and left to run from there
    setClock(Date.now() - 21 * DAY);
    expect(today() < deadline).toBe(true);
    for (let left = FREE_REGISTRATION_CLOCK_GRACE_DAYS; left > 0; left -= 1) {
      expect(status(), `left ${left}`).toMatchObject({ state: 'unchecked', problem: 'clock', clockDaysLeft: left, deadline, viewOnly: false });
      expect((await post('/api/items', { code: `W${left}`, name: { ar: 'س', en: 'W', ku: 'س' }, unit: 'piece', salePrice: 1, saleCurrency: 'IQD' })).statusCode).toBe(201);
      later(DAY);
    }
    expect(today() < deadline).toBe(true);
    expect(status()).toMatchObject({ state: 'due', problem: 'clock', viewOnly: true, deadline });
    expect((await post('/api/items', { code: 'LATE', name: { ar: 'س', en: 'L', ku: 'س' }, unit: 'piece', salePrice: 1, saleCurrency: 'IQD' })).json()).toMatchObject({ error: 'free_registration_required' });
    // setting it back again, restarting, or deleting what the company file and the PC keep starts no second warning
    setClock(Date.now() - 5 * DAY);
    emptyPcFolders();
    deleteCompanySettings();
    restart();
    expect(status()).toMatchObject({ state: 'due', problem: 'clock', viewOnly: true });
    expect(logRows('clock_doubt')).toHaveLength(1);
  });

  it('knows the day the books reached from their own log when every sealed record of the clock was deleted', async () => {
    await enterAnItem();
    const deadline = status().deadline!;
    later(40 * DAY);
    await enterAnItem('DAY40');
    setClock(START + 3 * DAY);
    emptyPcFolders();
    deleteCompanySettings();
    restart();
    // the log's last entry was written on day 40: the clock says day 3
    expect(status()).toMatchObject({ state: 'unchecked', problem: 'clock', clockDaysLeft: 7, deadline, viewOnly: false });
  });

  it('counts the days of use when the clock is set to the same day every morning', async () => {
    await enterAnItem();
    const deadline = status().deadline!;
    const morning = Date.now();
    // 40 working days of 10 hours, each begun by setting the clock back to the first morning
    let viewOnlyOn = 0;
    for (let day = 1; day <= 120 && !viewOnlyOn; day += 1) {
      setClock(morning);
      workDay(10);
      expect(today() <= deadline).toBe(true);
      if (status().viewOnly) viewOnlyOn = day;
    }
    // a day of use for every 25 hours the app ran: 31 days and 3 to spare, then it is over, whatever the date says
    const hours = (FREE_REGISTRATION_EXISTING_DAYS + 1 + FREE_REGISTRATION_USE_SLACK_DAYS) * (USE_DAY_RUN_MS / HOUR);
    expect(viewOnlyOn).toBeGreaterThan(hours / 10 - 2);
    expect(viewOnlyOn).toBeLessThanOrEqual(hours / 10 + 2);
    expect(status()).toMatchObject({ state: 'due', problem: 'clock', viewOnly: true });
    // the count is in the books too: deleting the sealed count does not start it again
    deleteCompanySettings();
    emptyPcFolders();
    setClock(morning);
    restart();
    expect(status()).toMatchObject({ state: 'due', viewOnly: true });
    expect(logRows('use_day').length).toBeGreaterThan(FREE_REGISTRATION_EXISTING_DAYS + FREE_REGISTRATION_USE_SLACK_DAYS);
  });

  it('counts the days of use of a PC whose clock is kept before the day this version came out', async () => {
    setClock(Date.parse('2020-03-01T09:00:00Z'));
    await enterAnItem();
    expect(status()).toMatchObject({ state: 'unchecked', problem: 'clock', deadline: null, viewOnly: false, clockDaysLeft: 34 });
    for (let day = 0; day < 33; day += 1) {
      later(DAY);
      expect(status(), `day ${day}`).toMatchObject({ state: 'unchecked', viewOnly: false });
    }
    later(DAY);
    expect(status()).toMatchObject({ state: 'due', problem: 'clock', viewOnly: true });
    expect(freeRegistrationViewOnly(db)).toBe(true);
    // registering lifts it, with that clock too
    expect((await post('/api/plan/free-registration/document', { document: registrationFor(machineId(db)) })).statusCode).toBe(200);
    expect(status()).toMatchObject({ state: 'registered', viewOnly: false });
  });

  it('a clock that was once wrongly far ahead never makes the company view only at once: it is said, and the portal\'s signed time puts it right', async () => {
    await enterAnItem();
    const first = today();
    // someone typed 2037 for an hour, and the app was used
    setClock(Date.parse('2037-06-01T10:00:00Z'));
    await enterAnItem('WRONG');
    setClock(START + HOUR);
    restart();
    const told = status();
    expect(told).toMatchObject({ state: 'unchecked', problem: 'clock', clockDaysLeft: 7, deadline: addDays(first, 30), viewOnly: false });
    expect(freeRegistrationViewOnly(db)).toBe(false);
    // a signed time for another request, an unsigned one, or one that does not agree with this PC's clock changes nothing
    const nonce = newTimeNonce();
    expect(notePortalTime(db, portalTime(Date.now(), newTimeNonce()), nonce)).toBe(false);
    expect(notePortalTime(db, `${new Date().toISOString()}.${'A'.repeat(86)}`, nonce)).toBe(false);
    expect(status().problem).toBe('clock');
    // the daily ping's answer: the portal's time, signed for this request, agrees with the clock
    expect(notePortalTime(db, portalTime(Date.now() + 20_000, nonce), nonce)).toBe(true);
    expect(status()).toMatchObject({ state: 'notice', problem: null, clockDaysLeft: null, deadline: addDays(first, 30), viewOnly: false });
    // for good: after a restart too, and the days go on as for everyone
    restart();
    expect(status()).toMatchObject({ state: 'notice', problem: null });
    later(31 * DAY);
    expect(status()).toMatchObject({ state: 'due', problem: null, viewOnly: true });
  });

  it('a clock that was wrong and can\'t be confirmed leaves 7 days of use to register, which always works', async () => {
    configureViewOnly(() => freeRegistrationViewOnly(db) && 'free_registration_required');
    await enterAnItem();
    setClock(Date.parse('2037-06-01T10:00:00Z'));
    status();
    setClock(START + HOUR);
    restart();
    for (let left = 7; left > 0; left -= 1) {
      expect(status()).toMatchObject({ state: 'unchecked', problem: 'clock', clockDaysLeft: left, viewOnly: false });
      later(DAY);
    }
    expect(status()).toMatchObject({ state: 'due', problem: 'clock', viewOnly: true });
    // view only: reading goes on, and the PC registers without internet
    expect((await get('/api/items')).statusCode).toBe(200);
    expect((await post('/api/plan/free-registration/document', { document: registrationFor(machineId(db)) })).statusCode).toBe(200);
    expect(status()).toMatchObject({ state: 'registered', viewOnly: false });
    expect((await post('/api/items', { code: 'B', name: { ar: 'ب', en: 'B', ku: 'ب' }, unit: 'piece', salePrice: 1, saleCurrency: 'IQD' })).statusCode).toBe(201);
  });

  it('takes the portal\'s signed time as a day reached when it is ahead of the clock', async () => {
    await enterAnItem();
    const deadline = status().deadline!;
    // the clock stands still at the first day while 40 days pass; the PC is restarted every day (nothing in memory)
    const nonce = newTimeNonce();
    expect(notePortalTime(db, portalTime(START + 40 * DAY, nonce), nonce)).toBe(true);
    restart();
    expect(today() < deadline).toBe(true);
    expect(status()).toMatchObject({ state: 'unchecked', problem: 'clock', clockDaysLeft: 7, viewOnly: false });
    // the same answer played back later, to another request, counts for nothing
    expect(notePortalTime(db, portalTime(START + 400 * DAY, nonce), newTimeNonce())).toBe(false);
  });

  it('counts one day of use for each real day on a PC that starts every morning with an old date until Windows sets the time', async () => {
    await enterAnItem();
    const deadline = status().deadline!;
    const real = Date.now();
    for (let day = 1; day <= 30; day += 1) {
      // a dead clock battery: the PC wakes on the day it was built, then the time is set from the internet
      setClock(START - 5 * DAY);
      restart();
      status();
      ran += 5 * 60_000;
      setClock(real + day * DAY);
      status();
      expect(status(), `day ${day}`).toMatchObject({ state: 'notice', deadline, viewOnly: false, problem: null });
    }
    expect(logRows('use_day')).toHaveLength(31);
    setClock(real + 31 * DAY);
    expect(status()).toMatchObject({ state: 'due', viewOnly: true, problem: null });
  });

  it('never moves the first day back when the clock is a few hours behind it for a while', async () => {
    setClock(Date.parse('2027-01-10T01:00:00'));
    await enterAnItem();
    const first = today();
    // the clock corrected three hours back, across midnight, and the app started again
    setClock(Date.parse('2027-01-09T22:00:00'));
    restart();
    expect(status()).toMatchObject({ state: 'unchecked', problem: 'clock', viewOnly: false });
    expect(readSetting(db, 'free_registration_from')).toContain(`${first}|books.`);
    later(3 * HOUR);
    expect(status()).toMatchObject({ state: 'notice', problem: null, deadline: addDays(first, 30), noticeFrom: first });
    expect(logRows('first_day')).toHaveLength(1);
  });

  it('never counts more days of use than days passed, however long the app stays open', async () => {
    await enterAnItem();
    const deadline = status().deadline!;
    // a server PC that is never switched off, asked every hour for 30 days
    for (let hour = 0; hour < 30 * 24; hour += 1) {
      later(HOUR);
      expect(status().viewOnly).toBe(false);
    }
    expect(today()).toBe(deadline);
    expect(logRows('use_day')).toHaveLength(31);
    expect(status()).toMatchObject({ state: 'notice', viewOnly: false, problem: null });
  });
});

describe('another PC\'s files give nothing', () => {
  it('a registration, a marker or a company file copied from another PC', async () => {
    await enterAnItem();
    const deadline = status().deadline!;
    later(10 * DAY);
    status();
    const machineA = machineId(db);
    const markerA = readFileSync(join(dir, 'trial-used.json'), 'utf8');
    const settingA = readSetting(db, 'free_registration_from')!;
    // PC B, where the same shop's books were copied: no record of its own
    guid = PC_B;
    emptyPcFolders();
    restart();
    const machineB = machineId(db);
    expect(machineB).not.toBe(machineA);
    expect(status()).toMatchObject({ state: 'notice', deadline });
    // PC A's marker file and A's sealed setting, put in place by hand
    later(25 * DAY);
    for (const d of [dir, copyDir]) writeFileSync(join(d, 'trial-used.json'), markerA.replace(/\d{4}-\d{2}-\d{2}\|books/g, `${today()}|books`));
    writeSetting(db, 'free_registration_from', settingA.replace(/^\d{4}-\d{2}-\d{2}/, today()));
    restart();
    expect(status()).toMatchObject({ state: 'due', deadline, viewOnly: true });
    // a registration of PC A: in the company file, in B's own file under A's id, and under B's id
    const ofA = registrationFor(machineA);
    writeSetting(db, 'free_registration', ofA);
    for (const d of [dir, copyDir]) writeFileSync(join(d, 'free-registration.json'), JSON.stringify({ [machineA]: ofA, [machineB]: ofA }));
    restart();
    expect(status()).toMatchObject({ registration: null });
    expect(status().state).not.toBe('registered');
    expect((await post('/api/plan/free-registration/document', { document: ofA })).json()).toMatchObject({ error: 'free_registration_other_pc' });
    // and B's own registration counts only on B
    expect((await post('/api/plan/free-registration/document', { document: registrationFor(machineB, 'QF-2027-000008') })).statusCode).toBe(200);
    expect(status().state).toBe('registered');
    guid = PC_A;
    emptyPcFolders();
    restart();
    expect(status().state).not.toBe('registered');
  });

  it('books that came from a registered PC give the new PC its own 30 days, once: deleting its records starts none again', async () => {
    await enterAnItem();
    expect((await post('/api/plan/free-registration/document', { document: registrationFor(machineId(db)) })).statusCode).toBe(200);
    later(200 * DAY);
    // the shop buys a new PC (or Windows was installed again) and restores its backup there
    guid = PC_B;
    emptyPcFolders();
    restart();
    const first = today();
    expect(status()).toMatchObject({ state: 'notice', deadline: addDays(first, 30), noticeFrom: first, viewOnly: false, registration: null });
    later(20 * DAY);
    emptyPcFolders();
    for (const key of ['free_registration_from', 'free_registration_use', 'free_registration_clock', 'clock_high']) deleteSetting(db, key);
    restart();
    expect(status()).toMatchObject({ state: 'notice', deadline: addDays(first, 30) });
    later(11 * DAY);
    expect(status()).toMatchObject({ state: 'due', viewOnly: true });
  });
});

describe('fail safe, with every rule above in force', () => {
  const token = (machine: string, key: string, id: string, expires: string) => signed('QACT1', {
    v: 1, lic: id, key: keyHash(key), machine, plan: 'pro', expires, issued: today(), checkBy: addDays(today(), 30)
  });

  it('never blocks a paying customer: no day is counted against an activated PC, whatever its clock and records say', async () => {
    await enterAnItem();
    const payload = { v: 1, id: 'QP-2027-0009', plan: 'pro', to: 'Raz', issued: today(), expires: addDays(today(), 365) };
    const key = signed('QASA1', payload);
    expect((await post('/api/plan/license', { key })).statusCode).toBe(200);
    writeSetting(db, 'activation_token', token(machineId(db), key, payload.id, payload.expires));
    const used = logRows('use_day').length;
    for (let day = 0; day < 60; day += 1) {
      later(DAY);
      writeSetting(db, 'activation_token', token(machineId(db), key, payload.id, payload.expires));
      expect(planStatus(db)).toMatchObject({ plan: 'pro', freeRegistration: { state: 'not_needed', viewOnly: false } });
    }
    expect(logRows('use_day')).toHaveLength(used);
    emptyPcFolders();
    restart();
    expect(planStatus(db).freeRegistration).toMatchObject({ state: 'not_needed', viewOnly: false });
    expect(freeRegistrationViewOnly(db)).toBe(false);
  });

  it('never interrupts a running free month, on any of its days', async () => {
    expect((await post('/api/plan/trial')).statusCode).toBe(200);
    for (let day = 0; day < 30; day += 1) {
      expect(planStatus(db), `day ${day}`).toMatchObject({ source: 'trial', freeRegistration: { viewOnly: false } });
      expect(freeRegistrationViewOnly(db)).toBe(false);
      later(DAY);
    }
    expect(planStatus(db)).toMatchObject({ source: 'free', freeRegistration: { state: 'due', viewOnly: true } });
  });

  it('never switches during an open till shift when the days of use run out: selling goes on until the shift is closed', async () => {
    const itemId = await enterAnItem('SUGAR');
    configureViewOnly(() => freeRegistrationViewOnly(db) && 'free_registration_required');
    const warehouseId = (await get('/api/warehouses')).json()[0].id as string;
    const doc = await post('/api/stock-docs', { kind: 'opening', date: today(), warehouseId, counterAccountCode: '21', lines: [{ itemId, qtyMilli: 50_000, unitCost: 1_500 }] });
    expect((await post(`/api/stock-docs/${doc.json().id}/post`)).statusCode).toBe(200);
    const sale = { currency: 'IQD', lines: [{ itemId, qtyMilli: 1_000, unitPrice: 2_500 }] };
    const morning = Date.now();
    // the clock kept on one day: the app runs until one more day of use would end it
    const allowed = FREE_REGISTRATION_EXISTING_DAYS + 1 + FREE_REGISTRATION_USE_SLACK_DAYS;
    while (logRows('use_day').length < allowed) {
      later(USE_DAY_RUN_MS / 5);
      setClock(morning);
      status();
    }
    expect(status()).toMatchObject({ viewOnly: false });
    const opened = await post('/api/pos/shifts', { register: 'Counter 1', cashAccountCode: '1811', warehouseId, openingCash: 0 });
    expect(opened.statusCode, opened.body).toBe(201);
    const shiftId = opened.json().id as string;
    // the day of use that ends it is counted while the shift is open
    while (logRows('use_day').length < allowed + 1) {
      later(USE_DAY_RUN_MS / 5);
      setClock(morning);
      status();
    }
    expect(status()).toMatchObject({ state: 'due', problem: 'clock', viewOnly: false });
    expect(status().shiftOpenUntil).not.toBeNull();
    const sold = await post(`/api/pos/shifts/${shiftId}/sales`, sale);
    expect(sold.statusCode, sold.body).toBe(201);
    // closed: view only from now on; the next sale is refused as a whole, and nothing of it is kept
    expect((await post(`/api/pos/shifts/${shiftId}/close`, { countedCash: 2_500 })).statusCode).toBe(200);
    expect(status()).toMatchObject({ state: 'due', viewOnly: true, shiftOpenUntil: null });
    expect((await post('/api/pos/shifts', { register: 'Counter 1', cashAccountCode: '1811', warehouseId, openingCash: 0 })).json()).toMatchObject({ error: 'free_registration_required' });
    expect(Number((db.prepare("SELECT COUNT(*) AS n FROM invoices WHERE kind = 'sale'").get() as { n: number }).n)).toBe(1);
  });

  it('an open till shift does not hold view only off for more than one more day of use', async () => {
    const itemId = await enterAnItem('SUGAR');
    void itemId;
    const warehouseId = (await get('/api/warehouses')).json()[0].id as string;
    const morning = Date.now();
    const allowed = FREE_REGISTRATION_EXISTING_DAYS + 1 + FREE_REGISTRATION_USE_SLACK_DAYS;
    while (logRows('use_day').length < allowed) {
      later(USE_DAY_RUN_MS / 5);
      setClock(morning);
      status();
    }
    expect((await post('/api/pos/shifts', { register: 'Counter 1', cashAccountCode: '1811', warehouseId, openingCash: 0 })).statusCode).toBe(201);
    while (logRows('use_day').length < allowed + 2) {
      later(USE_DAY_RUN_MS / 5);
      setClock(morning);
      status();
    }
    expect(status()).toMatchObject({ state: 'due', viewOnly: true, shiftOpenUntil: null });
  });

  it('only warns, for good, when Windows\' id of the PC can\'t be read or the compiled module is missing on books that know no PC', async () => {
    // a new PC on which the module never loaded, or whose id Windows never gave: no official build ever told a PC here
    guid = null;
    restart();
    await enterAnItem();
    for (const days of [0, 60, 300]) {
      later(days * DAY);
      expect(status()).toMatchObject({ state: 'unchecked', problem: 'pc', pcDaysLeft: null, viewOnly: false });
      expect(freeRegistrationViewOnly(db)).toBe(false);
    }
    guid = PC_A;
    setNativeForTests(null);
    restart({ requireNative: true });
    later(300 * DAY);
    expect(status()).toMatchObject({ state: 'unchecked', problem: 'pc', pcDaysLeft: null, viewOnly: false });
    expect(freeRegistrationViewOnly(db)).toBe(false);
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE entity = 'free_registration'").get()).toMatchObject({ n: 0 });
  });

  it('leaves viewing, export, backup, sign-in, a licence key and registering open in view only, by whichever rule it came', async () => {
    configureViewOnly(() => freeRegistrationViewOnly(db) && 'free_registration_required');
    await enterAnItem();
    later(40 * DAY);
    expect(status()).toMatchObject({ state: 'due', problem: null, viewOnly: true });
    setClock(START + 2 * DAY);
    for (let i = 0; i < 7; i += 1) { expect(status().viewOnly).toBe(false); later(DAY); }
    expect(status()).toMatchObject({ state: 'due', problem: 'clock', viewOnly: true });
    for (const url of ['/api/items', '/api/plan', '/api/plan/free-registration', '/api/settings', '/api/audit']) expect((await get(url)).statusCode, url).toBe(200);
    // none of these is refused for the registration (each answers for itself)
    for (const [url, body] of [
      ['/api/auth/logout', {}], ['/api/plan/license', { key: 'x' }], ['/api/plan/free-registration/start', {}],
      ['/api/plan/free-registration/cancel', {}], ['/api/plan/free-registration/document', { document: 'x' }]
    ] as const) {
      const res = await post(url, body);
      expect((res.json() as { error?: string }).error, url).not.toBe('free_registration_required');
    }
    expect((await post('/api/items', { code: 'NO', name: { ar: 'ل', en: 'N', ku: 'ن' }, unit: 'piece', salePrice: 1, saleCurrency: 'IQD' })).json()).toMatchObject({ error: 'free_registration_required' });
  });

  it('is never in the way outside the official app: nothing is counted or written', async () => {
    resetLicensingForTests();
    setLicensePublicKeyForTests(pair.publicKey.export({ format: 'jwk' }).x!);
    await enterAnItem();
    later(400 * DAY);
    expect(status()).toMatchObject({ state: 'off', viewOnly: false });
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE entity = 'free_registration'").get()).toMatchObject({ n: 0 });
    expect(existsSync(join(dir, 'trial-used.json'))).toBe(false);
  });
});

describe('every server built on the company refuses the same changes', () => {
  it('a second server on the same company (the office network\'s, the phones\', the relay\'s) is view only with the first', async () => {
    configureViewOnly(() => freeRegistrationViewOnly(db) && 'free_registration_required');
    await enterAnItem();
    const second = buildApp(db);
    try {
      const item = { code: 'X', name: { ar: 'س', en: 'X', ku: 'س' }, unit: 'piece', salePrice: 1, saleCurrency: 'IQD' };
      later(31 * DAY);
      for (const server of [app, second]) {
        const res = await server.inject({ method: 'POST', url: '/api/items', headers, payload: item });
        expect(res.json()).toMatchObject({ error: 'free_registration_required' });
        expect((await server.inject({ method: 'GET', url: '/api/items', headers })).statusCode).toBe(200);
      }
    } finally {
      await second.close();
    }
  });
});

// What an independent tester did to the registration, each as it was done: the repair is what makes the test pass.
describe('attacks that worked before they were repaired', () => {
  /** A stand-in for the compiled module on a PC whose Windows id is `windowsId` ('' when Windows gives none). */
  const moduleOn = (windowsId: string): NativeLicence => {
    const key = (material: string) => createHash('sha256').update('qasa-seal-v1\0').update(windowsId).update('\0').update(material).digest();
    const x = pair.publicKey.export({ format: 'jwk' }).x!;
    return {
      verifyEd25519: (publicKey, message, signature) => verify(null, message, createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicKey }, format: 'jwk' }), Buffer.from(signature, 'base64url')),
      verifyLicence: () => null,
      verifyActivation: () => null,
      publicKeys: () => [x],
      activationKeys: () => [x],
      machineId: (installId) => createHash('sha256').update('qasa-machine-v1\0').update(windowsId).update('\0').update(installId).digest('hex').slice(0, 32),
      seal: (data, material) => `${Buffer.from(data).toString('base64url')}.${createHmac('sha256', key(material)).update(data).digest('base64url')}`,
      open: (sealed, material) => {
        const [data, tag] = sealed.split('.');
        const text = Buffer.from(data ?? '', 'base64url').toString('utf8');
        return tag === createHmac('sha256', key(material)).update(text).digest('base64url') ? text : null;
      },
      integrity: () => null,
      verifyIntegrity: () => false
    };
  };
  const item = (code: string) => post('/api/items', { code, name: { ar: 'س', en: code, ku: 'س' }, unit: 'piece', salePrice: 1, saleCurrency: 'IQD' });
  /** a shop day on the given date: the PC is switched on at 09:00, used for 10 hours, switched off */
  const shopDay = (day: string, hours = 10) => {
    setClock(Date.parse(`${day}T09:00:00`));
    workDay(hours);
  };

  it('a till shift kept open and the clock set every morning to the day after the deadline does not go on selling for good', async () => {
    const itemId = await enterAnItem('SUGAR');
    configureViewOnly(() => freeRegistrationViewOnly(db) && 'free_registration_required');
    const warehouseId = (await get('/api/warehouses')).json()[0].id as string;
    const doc = await post('/api/stock-docs', { kind: 'opening', date: today(), warehouseId, counterAccountCode: '21', lines: [{ itemId, qtyMilli: 500_000, unitCost: 1_500 }] });
    expect((await post(`/api/stock-docs/${doc.json().id}/post`)).statusCode).toBe(200);
    const first = today();
    const deadline = status().deadline!;
    // the app is used normally for its 30 days
    for (let day = 0; day <= 30; day += 1) shopDay(addDays(first, day));
    expect(today()).toBe(deadline);
    expect(status()).toMatchObject({ state: 'notice', viewOnly: false });
    const opened = await post('/api/pos/shifts', { register: 'Counter 1', cashAccountCode: '1811', warehouseId, openingCash: 0 });
    expect(opened.statusCode, opened.body).toBe(201);
    const shiftId = opened.json().id as string;
    const sale = { currency: 'IQD', lines: [{ itemId, qtyMilli: 1_000, unitPrice: 2_500 }] };
    // from now on the shift is never closed, and every morning the date is set to the day after the deadline
    let viewOnlyOn = 0;
    let sold = 0;
    for (let morning = 1; morning <= 60 && !viewOnlyOn; morning += 1) {
      shopDay(addDays(deadline, 1));
      if (status().viewOnly) viewOnlyOn = morning;
      else {
        expect(status().shiftOpenUntil).not.toBeNull();
        expect((await post(`/api/pos/shifts/${shiftId}/sales`, sale)).statusCode).toBe(201);
        sold += 1;
      }
    }
    // 24 hours of the app running past the deadline, whatever the clock says: the third shop day of 10 hours
    expect(viewOnlyOn).toBeGreaterThanOrEqual(2);
    expect(viewOnlyOn).toBeLessThanOrEqual(3);
    expect(status()).toMatchObject({ state: 'due', viewOnly: true, shiftOpenUntil: null });
    expect((await post(`/api/pos/shifts/${shiftId}/sales`, sale)).json()).toMatchObject({ error: 'free_registration_required' });
    expect(Number((db.prepare("SELECT COUNT(*) AS n FROM invoices WHERE kind = 'sale'").get() as { n: number }).n)).toBe(sold);
    // restarting, or deleting the sealed count, opens nothing again; the shift can still be closed
    deleteSetting(db, 'free_registration_use');
    shopDay(addDays(deadline, 1));
    expect(status()).toMatchObject({ viewOnly: true });
    expect((await post(`/api/pos/shifts/${shiftId}/close`, { countedCash: sold * 2_500 })).statusCode).toBe(200);
  });

  it('with the days of use used up, an open till shift holds nothing: the count decides before the date', async () => {
    await enterAnItem();
    const warehouseId = (await get('/api/warehouses')).json()[0].id as string;
    const deadline = status().deadline!;
    const morning = Date.now();
    // the clock kept on the first day until the days of use are all but one used
    const allowed = FREE_REGISTRATION_EXISTING_DAYS + 1 + FREE_REGISTRATION_USE_SLACK_DAYS;
    while (logRows('use_day').length < allowed) {
      later(USE_DAY_RUN_MS / 5);
      setClock(morning);
      status();
    }
    expect((await post('/api/pos/shifts', { register: 'Counter 1', cashAccountCode: '1811', warehouseId, openingCash: 0 })).statusCode).toBe(201);
    // then the clock is set to the morning after the deadline, day after day, with the shift left open
    for (let day = 0; day < 6; day += 1) {
      setClock(Date.parse(`${addDays(deadline, 1)}T09:00:00`));
      for (let h = 0; h < 10; h += 1) { status(); later(HOUR); }
    }
    expect(logRows('use_day').length).toBeGreaterThan(allowed + 1);
    expect(status()).toMatchObject({ state: 'due', viewOnly: true, shiftOpenUntil: null });
  });

  it('the compiled module deleted from the installation, on books that know a PC: 7 days of use with the notice, then the deadline holds', async () => {
    await enterAnItem();
    configureViewOnly(() => freeRegistrationViewOnly(db) && 'free_registration_required');
    later(45 * DAY);
    expect(status()).toMatchObject({ state: 'due', viewOnly: true });
    // qasa_licence.node is deleted from the app's own folder (a per-user installation: no admin rights needed)
    setNativeForTests(null);
    restart({ requireNative: true });
    for (let left = FREE_REGISTRATION_CLOCK_GRACE_DAYS; left > 0; left -= 1) {
      expect(status(), `left ${left}`).toMatchObject({ state: 'unchecked', problem: 'pc', pcDaysLeft: left, viewOnly: false });
      expect((await item(`M${left}`)).statusCode).toBe(201);
      later(DAY);
    }
    expect(status()).toMatchObject({ state: 'due', problem: 'pc', viewOnly: true });
    expect((await item('LATE')).json()).toMatchObject({ error: 'free_registration_required' });
    expect((await get('/api/items')).statusCode).toBe(200);
    // 300 days on, after restarts and with the count's own setting deleted: still so, and no second 7 days
    later(300 * DAY);
    deleteSetting(db, 'free_registration_use_pc');
    restart({ requireNative: true });
    expect(status()).toMatchObject({ state: 'due', problem: 'pc', viewOnly: true });
    expect((await item('LATER')).json()).toMatchObject({ error: 'free_registration_required' });
    expect(logRows('pc_doubt')).toHaveLength(1);
    // Qasa installed again: the module is back, the PC is told (its own sealed records were left as they were), and it registers
    resetNativeForTests();
    restart({ requireNative: false });
    expect(status()).toMatchObject({ state: 'due', problem: null, viewOnly: true });
    expect((await post('/api/plan/free-registration/document', { document: registrationFor(machineId(db)) })).statusCode).toBe(200);
    expect(status()).toMatchObject({ state: 'registered', viewOnly: false });
    expect((await item('BACK')).statusCode).toBe(201);
    // Months later an antivirus removes the module from this registered PC: it has its own 7 days of notice again
    // (the earlier time was closed when the PC was told as a registered one), and installing again ends it
    later(200 * DAY);
    restart({ requireNative: false });
    expect(status().state).toBe('registered');
    expect(logRows('pc_told')).toHaveLength(1);
    setNativeForTests(null);
    restart({ requireNative: true });
    for (let left = FREE_REGISTRATION_CLOCK_GRACE_DAYS; left > 0; left -= 1) {
      expect(status(), `again, left ${left}`).toMatchObject({ state: 'unchecked', problem: 'pc', pcDaysLeft: left, viewOnly: false });
      later(DAY);
    }
    expect(status()).toMatchObject({ state: 'due', problem: 'pc', viewOnly: true });
    resetNativeForTests();
    restart({ requireNative: false });
    expect(status()).toMatchObject({ state: 'registered', viewOnly: false });
    expect(logRows('pc_told')).toHaveLength(2);
  });

  it('an unregistered PC gets no second 7 days by putting the module back and taking it away again', async () => {
    await enterAnItem();
    later(45 * DAY);
    setNativeForTests(null);
    restart({ requireNative: true });
    for (let day = 0; day < FREE_REGISTRATION_CLOCK_GRACE_DAYS; day += 1) { expect(status().viewOnly).toBe(false); later(DAY); }
    expect(status()).toMatchObject({ state: 'due', problem: 'pc', viewOnly: true });
    for (let round = 0; round < 3; round += 1) {
      resetNativeForTests();
      restart({ requireNative: false });
      expect(status(), `round ${round}`).toMatchObject({ state: 'due', problem: null, viewOnly: true });
      later(DAY);
      setNativeForTests(null);
      restart({ requireNative: true });
      expect(status(), `round ${round}`).toMatchObject({ state: 'due', problem: 'pc', viewOnly: true });
    }
    expect(logRows('pc_told')).toHaveLength(0);
  });

  it('the module deleted and a new company made: this PC\'s own records still say a PC was told here, and when', async () => {
    await enterAnItem();
    const deadline = status().deadline!;
    later(45 * DAY);
    expect(status()).toMatchObject({ state: 'due', viewOnly: true });
    // the module is deleted, and fresh empty books are opened on the same PC (its record folders as they are)
    setNativeForTests(null);
    restart({ requireNative: true });
    const fresh = openDatabase(':memory:');
    try {
      const freshStatus = () => planStatus(fresh).freeRegistration;
      for (let left = FREE_REGISTRATION_CLOCK_GRACE_DAYS; left > 0; left -= 1) {
        expect(freshStatus(), `left ${left}`).toMatchObject({ state: 'unchecked', problem: 'pc', pcDaysLeft: left, viewOnly: false });
        later(DAY);
      }
      expect(freshStatus()).toMatchObject({ state: 'due', problem: 'pc', viewOnly: true });
      expect(today() > deadline).toBe(true);
    } finally {
      fresh.close();
    }
  });

  it('a PC that can\'t be told never switches during an open till shift, and inside its days it is only told', async () => {
    await enterAnItem();
    const deadline = status().deadline!;
    const warehouseId = (await get('/api/warehouses')).json()[0].id as string;
    later(10 * DAY);
    status();
    // Windows' id can't be read any more, on day 10 of the 30
    guid = null;
    restart();
    expect(status()).toMatchObject({ state: 'unchecked', problem: 'pc', viewOnly: false });
    expect(status().pcDaysLeft).toBeGreaterThanOrEqual(FREE_REGISTRATION_CLOCK_GRACE_DAYS);
    // through its 30 days it only warns
    while (today() < deadline) {
      later(DAY);
      expect(status(), today()).toMatchObject({ state: 'unchecked', problem: 'pc', viewOnly: false });
    }
    expect((await post('/api/pos/shifts', { register: 'Counter 1', cashAccountCode: '1811', warehouseId, openingCash: 0 })).statusCode).toBe(201);
    later(DAY);
    // past the deadline with the shift open: selling goes on for one more day of use
    expect(status()).toMatchObject({ state: 'due', problem: 'pc', viewOnly: false });
    expect(status().shiftOpenUntil).not.toBeNull();
    later(DAY);
    expect(status()).toMatchObject({ state: 'due', problem: 'pc', viewOnly: true, shiftOpenUntil: null });
  });

  it('an official build reads the PC\'s id in the compiled module only: nothing in the environment it was started with makes the PC untellable', async () => {
    const saved = { SystemRoot: process.env.SystemRoot, windir: process.env.windir, PATH: process.env.PATH, Path: process.env.Path };
    try {
      setNativeForTests(moduleOn(PC_A));
      restart({ requireNative: true, machineGuid: undefined });
      await enterAnItem();
      later(45 * DAY);
      expect(status()).toMatchObject({ state: 'due', problem: null, viewOnly: true });
      // the app started with SystemRoot, windir and PATH pointing at an empty folder: reg.exe can't be found or run
      for (const name of Object.keys(saved)) delete process.env[name];
      Object.assign(process.env, { SystemRoot: files, windir: files, PATH: files });
      restart({ requireNative: true, machineGuid: undefined });
      expect(status()).toMatchObject({ state: 'due', problem: null, viewOnly: true });
      expect((await get('/api/plan/free-registration')).json().offline).toMatchObject({ code: machineId(db) });
      // a module that Windows gave no id (a denied read of the registry key) answers the id of an empty value, the
      // same on every such PC: it is not taken for this PC's id, and no registration for it would be one
      setNativeForTests(moduleOn(''));
      restart({ requireNative: true, machineGuid: undefined });
      expect(status()).toMatchObject({ state: 'unchecked', problem: 'pc', viewOnly: false, pcDaysLeft: FREE_REGISTRATION_CLOCK_GRACE_DAYS });
      expect((await post('/api/plan/free-registration/start')).json()).toMatchObject({ error: 'free_registration_pc_unknown' });
      for (let day = 0; day < FREE_REGISTRATION_CLOCK_GRACE_DAYS; day += 1) {
        expect(status().viewOnly).toBe(false);
        later(DAY);
      }
      expect(status()).toMatchObject({ state: 'due', problem: 'pc', viewOnly: true });
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  it('a new free month every month: the books\' own log keeps the first one, whatever is deleted', async () => {
    expect((await post('/api/plan/trial')).statusCode).toBe(200);
    const first = today();
    expect(planStatus(db)).toMatchObject({ source: 'trial', trialStarted: first });
    later(31 * DAY);
    expect(planStatus(db)).toMatchObject({ source: 'free', trialAvailable: false });
    for (let cycle = 1; cycle <= 6; cycle += 1) {
      // one .bat: the PC's marker files, and the trial's settings in the company file
      emptyPcFolders();
      for (const key of ['trial_started', 'trial_seal', 'clock_high', 'activation_grace_from']) deleteSetting(db, key);
      restart();
      expect(planStatus(db), `cycle ${cycle}`).toMatchObject({ source: 'free', plan: 'free', trialAvailable: false, trialStarted: first });
      expect((await post('/api/plan/trial')).json(), `cycle ${cycle}`).toMatchObject({ error: 'trial_unavailable' });
      expect(planStatus(db).source).toBe('free');
      later(30 * DAY);
    }
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE entity = 'trial' AND action = 'start'").get()).toMatchObject({ n: 1 });
    // an unsealed start typed into the settings by hand is no new month either
    for (const key of ['trial_started', 'trial_seal', 'clock_high', 'activation_grace_from']) deleteSetting(db, key);
    emptyPcFolders();
    writeSetting(db, 'trial_started', today());
    restart();
    expect(planStatus(db)).toMatchObject({ source: 'free', trialStarted: first });
  });

  it('a free month that runs is found in the books too, and is never cut short by them', async () => {
    expect((await post('/api/plan/trial')).statusCode).toBe(200);
    const first = today();
    for (let day = 0; day < 30; day += 1) {
      if (day % 7 === 3) restart();
      expect(planStatus(db), `day ${day}`).toMatchObject({ source: 'trial', trialStarted: first, freeRegistration: { viewOnly: false } });
      later(DAY);
    }
    expect(planStatus(db).source).toBe('free');
  });

  it('an old 0.1.8 key with the clock kept before the end of its grace hides no day of use, and the grace ends with them', async () => {
    setClock(Date.parse('2027-01-20T09:00:00'));
    // a real key issued before activation existed, written into the company file before the app first reads it
    writeSetting(db, 'license_key', signed('QASA1', { v: 1, id: 'QP-2026-0003', plan: 'pro', to: 'Raz', issued: '2026-10-01', expires: '2027-12-31' }));
    expect(planStatus(db)).toMatchObject({ plan: 'pro', activation: { state: 'needs_activation', inGrace: true }, freeRegistration: { state: 'not_needed', viewOnly: false } });
    const morning = Date.now();
    let proDays = 0;
    for (let day = 1; day <= 200; day += 1) {
      setClock(morning);
      workDay(10);
      if (planStatus(db).plan !== 'pro') break;
      proDays = day;
    }
    // 33 days of use counted by the running time (25 hours each), on 10 hours a day: under 90 shop days, not for good
    expect(logRows('use_day').length).toBeGreaterThan(30);
    expect(proDays).toBeGreaterThan(60);
    expect(proDays).toBeLessThan(90);
    expect(planStatus(db)).toMatchObject({ plan: 'free', activation: { inGrace: false } });
    // and the days it used were counted: the Free plan's registration is due, not 30 days away
    setClock(morning);
    workDay(10);
    expect(status()).toMatchObject({ state: 'due', viewOnly: true });
  });

  it('a 0.1.8 key in its grace under a right clock keeps all its 30 days, and its PC is asked nothing meanwhile', async () => {
    setClock(Date.parse('2027-01-20T09:00:00'));
    writeSetting(db, 'license_key', signed('QASA1', { v: 1, id: 'QP-2026-0003', plan: 'pro', to: 'Raz', issued: '2026-10-01', expires: '2027-12-31' }));
    const lastDay = addDays(today(), 29);
    // a PC that is never switched off, asked every hour: the most days of use a right clock can count
    let hours = 0;
    while (today() <= lastDay) {
      if (hours % 24 === 0) restart();
      expect(planStatus(db), today()).toMatchObject({ plan: 'pro', activation: { inGrace: true, graceUntil: lastDay }, freeRegistration: { state: 'not_needed', viewOnly: false } });
      later(HOUR);
      hours += 1;
    }
    expect(hours).toBeGreaterThan(29 * 24);
    expect(planStatus(db)).toMatchObject({ plan: 'free' });
  });

  it('a registration of some other PC put into the company file, and the PC\'s id changed, gives no new days', async () => {
    await enterAnItem();
    const deadline = status().deadline!;
    later(45 * DAY);
    expect(status()).toMatchObject({ state: 'due', viewOnly: true });
    // any valid registration of another PC, written into the settings with a database tool
    writeSetting(db, 'free_registration', registrationFor('ab'.repeat(16), 'QF-2027-000031'));
    restart();
    expect(status()).toMatchObject({ state: 'due', viewOnly: true, deadline });
    // then MachineGuid is changed in the registry: an id these books have not seen
    for (const id of [PC_B, '11111111-2222-3333-4444-555555555555']) {
      guid = id;
      restart();
      expect(status(), id).toMatchObject({ state: 'due', viewOnly: true, deadline, registration: null });
      later(31 * DAY);
    }
    expect([...new Set(logRows('first_day').map((r) => r.day))]).toEqual([addDays(deadline, -30)]);
  });

  it('closing the app every few minutes does not keep its running time from being counted', async () => {
    await enterAnItem();
    const morning = Date.now();
    expect(logRows('use_day')).toHaveLength(1);
    // sessions of 9 minutes, each begun by setting the clock back to the same morning
    for (let session = 0; session < 400; session += 1) {
      setClock(morning);
      restart();
      status();
      later(9 * 60_000);
      status();
    }
    // 60 hours of running: two more days of use (25 hours each), though no session reached ten minutes
    expect(logRows('use_day')).toHaveLength(3);
    // and what the last minute did not save is written when the app closes
    setClock(morning);
    restart();
    status();
    const before = readSetting(db, 'free_registration_use');
    later(40_000);
    status();
    expect(readSetting(db, 'free_registration_use')).toBe(before);
    saveFreeRegistrationDays(db);
    expect(readSetting(db, 'free_registration_use')).not.toBe(before);
  });

  it('new books of a new Windows user, or in a new data folder, find the PC\'s shared record: no second free month, and 7 days of notice', async () => {
    const shared = join(files, 'ProgramData', 'Qasa ERP');
    restart({ sharedDirs: [shared] });
    expect((await post('/api/plan/trial')).statusCode).toBe(200);
    await enterAnItem();
    expect(readdirSync(shared)).toEqual(['trial-used.json']);
    const record = readFileSync(join(shared, 'trial-used.json'), 'utf8');
    later(45 * DAY);
    expect(planStatus(db)).toMatchObject({ source: 'free', freeRegistration: { state: 'due', viewOnly: true } });
    // fresh empty books in a place that holds none of the PC's records: another Windows user, or --user-data-dir
    const elsewhere = [mkdtempSync(join(tmpdir(), 'qasa-free-hard-other-')), mkdtempSync(join(tmpdir(), 'qasa-free-hard-other-copy-'))];
    const there = { dataDir: elsewhere[0]!, markerDirs: [elsewhere[1]!], sharedDirs: [shared] };
    const fresh = openDatabase(':memory:');
    const second = openDatabase(':memory:');
    try {
      configureLicensing(there);
      // never view only at the first start: the person there never saw the notice
      const deadline = addDays(today(), SHARED_NOTICE_DAYS);
      expect(planStatus(fresh)).toMatchObject({ source: 'free', trialAvailable: false, freeRegistration: { state: 'notice', viewOnly: false, deadline } });
      // settled there: more new books there, and a restart, get no new days, and the shared record is as it was
      later(3 * DAY);
      configureLicensing(there);
      expect(planStatus(second).freeRegistration).toMatchObject({ state: 'notice', deadline });
      expect(planStatus(fresh).freeRegistration).toMatchObject({ state: 'notice', deadline });
      later(5 * DAY);
      for (const books of [fresh, second]) expect(planStatus(books).freeRegistration).toMatchObject({ state: 'due', viewOnly: true, deadline });
      expect(readFileSync(join(shared, 'trial-used.json'), 'utf8')).toBe(record);
      // without the shared record new books start afresh (what the tester did): this is what it closes
      for (const d of elsewhere) rmSync(join(d, 'trial-used.json'), { force: true });
      const other = openDatabase(':memory:');
      configureLicensing({ ...there, sharedDirs: [] });
      expect(planStatus(other)).toMatchObject({ trialAvailable: true, freeRegistration: { viewOnly: false } });
      expect(planStatus(other).freeRegistration.deadline! > addDays(today(), 20)).toBe(true);
      other.close();
    } finally {
      fresh.close();
      second.close();
      for (const d of elsewhere) rmSync(d, { recursive: true, force: true });
    }
  });

  it('a shop that updates late has its 30 days, though another Windows user of the PC used this version long before', async () => {
    const shared = join(files, 'ProgramData', 'Qasa ERP');
    restart({ sharedDirs: [shared] });
    await enterAnItem();
    later(60 * DAY);
    expect(status()).toMatchObject({ state: 'due', viewOnly: true });
    // the shop of another Windows user: books from 2.0.2, which wrote nothing about a registration
    const elsewhere = mkdtempSync(join(tmpdir(), 'qasa-free-hard-shop-'));
    const shop = openDatabase(':memory:');
    try {
      shop.prepare("INSERT INTO parties (id, type, code, name, account_code, created_at) SELECT 'p-raz', 'customer', 'C-0001', 'Raz', code, '2026-10-01T09:00:00Z' FROM accounts LIMIT 1").run();
      configureLicensing({ dataDir: elsewhere, markerDirs: [], sharedDirs: [shared] });
      const deadline = addDays(today(), FREE_REGISTRATION_EXISTING_DAYS);
      for (let day = 0; day <= 30; day += 1) {
        expect(planStatus(shop).freeRegistration, `day ${day}`).toMatchObject({ state: 'notice', viewOnly: false, deadline });
        // a restart, and the shared folder gone, change nothing
        configureLicensing({ dataDir: elsewhere, markerDirs: [], sharedDirs: day % 2 ? [shared] : [] });
        later(DAY);
      }
      expect(planStatus(shop).freeRegistration).toMatchObject({ state: 'due', viewOnly: true, deadline });
    } finally {
      shop.close();
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it('a sealed record put in the shared folder later ends no free month that runs and moves no first day', async () => {
    // any program on the PC can make a sealed record: here one of an earlier month, made by another "Windows user"
    const theirs = join(files, 'theirs');
    const other = openDatabase(':memory:');
    const otherDir = mkdtempSync(join(tmpdir(), 'qasa-free-hard-forger-'));
    setClock(START - 12 * DAY);
    configureLicensing({ dataDir: otherDir, markerDirs: [], sharedDirs: [theirs] });
    const otherApp = buildApp(other);
    expect((await otherApp.inject({ method: 'POST', url: '/api/plan/trial', headers, payload: {} })).statusCode).toBe(200);
    planStatus(other);
    await otherApp.close();
    other.close();
    rmSync(otherDir, { recursive: true, force: true });
    setClock(START);

    const shared = join(files, 'ProgramData', 'Qasa ERP');
    restart({ sharedDirs: [shared] });
    expect((await post('/api/plan/trial')).statusCode).toBe(200);
    await enterAnItem();
    const before = planStatus(db);
    expect(before).toMatchObject({ source: 'trial', freeRegistration: { viewOnly: false } });
    const own = readFileSync(join(dir, 'trial-used.json'), 'utf8');
    cpSync(join(theirs, 'trial-used.json'), join(shared, 'trial-used.deadbeef.json'));
    for (let day = 0; day < 30; day += 1) {
      // from the tenth day this user's own record is gone too: the company's own sealed start still stands
      if (day === 10) {
        expect(readFileSync(join(dir, 'trial-used.json'), 'utf8')).toBe(own);
        emptyPcFolders();
      }
      restart({ sharedDirs: [shared] });
      expect(planStatus(db), `day ${day}`).toMatchObject({ source: 'trial', trialEnds: before.trialEnds, freeRegistration: { viewOnly: false, deadline: before.freeRegistration.deadline } });
      later(DAY);
    }
    // nothing of it was taken over, in the books either
    expect([...new Set(logRows('first_day').map((r) => r.day))]).toEqual([iso(START)]);
  });

  /** Another Windows user of the PC, with empty folders of their own; `use` starts the app for them. */
  function windowsUser(shared: string) {
    const own = [mkdtempSync(join(tmpdir(), 'qasa-free-hard-las-')), mkdtempSync(join(tmpdir(), 'qasa-free-hard-las-copy-'))];
    return {
      own,
      use: (patch: Parameters<typeof configureLicensing>[0] = {}) => restart({ dataDir: own[0]!, markerDirs: [own[1]!], sharedDirs: [shared], ...patch }),
      end: () => { for (const d of own) rmSync(d, { recursive: true, force: true }); }
    };
  }
  /** Books from 2.0.2: they have records, and nothing in the log about a registration. */
  function oldBooks(): Db {
    const shop = openDatabase(':memory:');
    shop.prepare("INSERT INTO parties (id, type, code, name, account_code, created_at) SELECT 'p-raz', 'customer', 'C-0001', 'Raz', code, '2026-10-01T09:00:00Z' FROM accounts LIMIT 1").run();
    return shop;
  }

  it('a free month one Windows user started runs for nobody else: the other\'s plan and 30 days are their own, and nothing in the shared folder ends them', async () => {
    const shared = join(files, 'ProgramData', 'Qasa ERP');
    const las = windowsUser(shared);
    const shop = oldBooks();
    try {
      las.use();
      const deadline = addDays(today(), FREE_REGISTRATION_EXISTING_DAYS);
      expect(planStatus(shop)).toMatchObject({ source: 'free', trialAvailable: true, freeRegistration: { deadline } });
      later(20 * DAY);
      restart({ sharedDirs: [shared] });
      expect((await post('/api/plan/trial')).statusCode).toBe(200);
      const mine = planStatus(db);
      expect(mine).toMatchObject({ source: 'trial' });
      for (let day = 20; day <= 30; day += 1) {
        // half way the shared folder is emptied
        if (day === 25) rmSync(shared, { recursive: true, force: true });
        las.use();
        expect(planStatus(shop), `day ${day}`).toMatchObject({ source: 'free', freeRegistration: { state: 'notice', viewOnly: false, deadline } });
        restart({ sharedDirs: [shared] });
        expect(planStatus(db), `day ${day}`).toMatchObject({ source: 'trial', trialEnds: mine.trialEnds, freeRegistration: { viewOnly: false } });
        // the month is used on this PC, for the other user too
        las.use();
        if (day !== 25) expect(planStatus(shop).trialAvailable, `day ${day}`).toBe(false);
        later(DAY);
      }
    } finally {
      shop.close();
      las.end();
    }
  });

  it('an earlier month of another Windows user\'s neither ends a month that was running before sealing (0.1.x) nor is replaced by it', async () => {
    const shared = join(files, 'ProgramData', 'Qasa ERP');
    const las = windowsUser(shared);
    const shop = oldBooks();
    try {
      restart({ sharedDirs: [shared] });
      expect((await post('/api/plan/trial')).statusCode).toBe(200);
      later(45 * DAY);
      writeSetting(shop, 'trial_started', addDays(today(), -5));
      las.use();
      const started = addDays(today(), -5);
      for (let day = 5; day < 30; day += 1) {
        expect(planStatus(shop), `day ${day}`).toMatchObject({ source: 'trial', trialStarted: started });
        las.use();
        later(DAY);
      }
      expect(planStatus(shop)).toMatchObject({ source: 'free' });
      expect(String(readSharedList(join(shared, 'trial-used.json'))![machineId(db)])).toMatch(new RegExp(`^${iso(START)}\\.`));
    } finally {
      shop.close();
      las.end();
    }
  });

  it('a new Windows account that opens an empty company first and restores the shop\'s backup after: the shop has its 30 days, once', async () => {
    const shared = join(files, 'ProgramData', 'Qasa ERP');
    restart({ sharedDirs: [shared] });
    await enterAnItem();
    later(60 * DAY);
    for (const wait of [0, 3, 9]) {
      const las = windowsUser(shared);
      const empty = openDatabase(':memory:');
      const shop = oldBooks();
      const another = oldBooks();
      try {
        las.use();
        const emptyDeadline = addDays(today(), SHARED_NOTICE_DAYS);
        expect(planStatus(empty).freeRegistration).toMatchObject({ state: 'notice', deadline: emptyDeadline });
        later(wait * DAY);
        las.use();
        const deadline = addDays(today(), FREE_REGISTRATION_EXISTING_DAYS);
        expect(planStatus(shop).freeRegistration, `restored after ${wait} days`).toMatchObject({ state: 'notice', viewOnly: false, deadline });
        // the empty company keeps its own day, and a second set of old books finds the first one's
        las.use();
        expect(planStatus(empty).freeRegistration.deadline).toBe(emptyDeadline);
        later(10 * DAY);
        las.use();
        expect(planStatus(another).freeRegistration).toMatchObject({ state: 'notice', deadline });
        later(21 * DAY);
        for (const books of [shop, another]) {
          las.use();
          expect(planStatus(books).freeRegistration).toMatchObject({ state: 'due', viewOnly: true, deadline });
        }
      } finally {
        for (const books of [empty, shop, another]) books.close();
        las.end();
      }
    }
  });

  it('an empty company opened first on a new Windows account moves no first day the shop already has, in its settings or only in its log', async () => {
    const shared = join(files, 'ProgramData', 'Qasa ERP');
    restart({ sharedDirs: [shared] });
    await enterAnItem();
    later(60 * DAY);
    for (const onlyInLog of [false, true]) {
      for (const wait of [0, 9]) {
        const before = windowsUser(shared);
        const las = windowsUser(shared);
        const empty = openDatabase(':memory:');
        const shop = oldBooks();
        try {
          before.use();
          const deadline = addDays(today(), FREE_REGISTRATION_EXISTING_DAYS);
          expect(planStatus(shop).freeRegistration).toMatchObject({ state: 'notice', deadline });
          later(4 * DAY);
          las.use();
          expect(planStatus(empty).freeRegistration.deadline).toBe(addDays(today(), SHARED_NOTICE_DAYS));
          later(wait * DAY);
          if (onlyInLog) deleteSetting(shop, 'free_registration_from');
          for (let start = 0; start < 3; start += 1) {
            las.use();
            expect(planStatus(shop).freeRegistration, `log only: ${onlyInLog}, after ${wait} days, start ${start}`).toMatchObject({ state: 'notice', viewOnly: false, deadline });
          }
        } finally {
          empty.close();
          shop.close();
          before.end();
          las.end();
        }
      }
    }
  });

  it('the restored shop keeps its day, and gets it once, when one of the user\'s own record files can\'t be written', async () => {
    const shared = join(files, 'ProgramData', 'Qasa ERP');
    restart({ sharedDirs: [shared] });
    await enterAnItem();
    later(60 * DAY);
    for (const locked of [0, 1]) {
      const las = windowsUser(shared);
      const empty = openDatabase(':memory:');
      const shop = oldBooks();
      const another = oldBooks();
      const file = join(las.own[locked]!, 'trial-used.json');
      try {
        las.use();
        planStatus(empty);
        chmodSync(file, 0o444);
        const deadline = addDays(today(), FREE_REGISTRATION_EXISTING_DAYS);
        for (let day = 0; day < 12; day += 1) {
          las.use();
          expect(planStatus(shop).freeRegistration, `file ${locked}, day ${day}`).toMatchObject({ state: 'notice', viewOnly: false, deadline });
          later(DAY);
        }
        expect(readFileSync(file, 'utf8')).toContain('|shared.');
        las.use();
        expect(planStatus(another).freeRegistration).toMatchObject({ state: 'notice', deadline });
      } finally {
        chmodSync(file, 0o666);
        for (const books of [empty, shop, another]) books.close();
        las.end();
      }
    }
  });

  it('without the compiled module, a line in the shared folder never makes a shop with books view only', async () => {
    const shared = join(files, 'ProgramData', 'Qasa ERP');
    mkdirSync(shared, { recursive: true });
    writeFileSync(join(shared, 'trial-used.json'), JSON.stringify({ [`freereg|${'a'.repeat(32)}`]: '2026-12-26|new.x', [`freereg|${'b'.repeat(32)}`]: '2026-12-26|books.x' }));
    const las = windowsUser(shared);
    const shop = oldBooks();
    try {
      setNativeForTests(null);
      for (let day = 0; day < 60; day += 5) {
        las.use({ requireNative: true });
        expect(planStatus(shop).freeRegistration, `day ${day}`).toMatchObject({ state: 'unchecked', problem: 'pc', viewOnly: false, pcDaysLeft: null });
        later(5 * DAY);
      }
    } finally {
      shop.close();
      las.end();
    }
  });

  it('what others fill the shared folder with is not read: large files, folders and more files than any PC has', async () => {
    const shared = join(files, 'ProgramData', 'Qasa ERP');
    mkdirSync(join(shared, 'trial-used.00000001.json'), { recursive: true });
    writeFileSync(join(shared, 'trial-used.json'), `{"x":"${'x'.repeat(70 * 1024)}"}`);
    writeFileSync(join(shared, 'free-registration.json'), `{"x":"${'x'.repeat(70 * 1024)}"}`);
    for (let n = 16; n < 416; n += 1) writeFileSync(join(shared, `trial-used.${n.toString(16).padStart(8, '0')}.json`), '{}');
    expect(readSharedList(join(shared, 'trial-used.json'))).toBeNull();
    expect(readSharedList(join(shared, 'trial-used.00000001.json'))).toBeNull();
    expect(readSharedList(join(shared, 'nothing.json'))).toBeNull();
    restart({ sharedDirs: [shared] });
    expect(planStatus(db)).toMatchObject({ trialAvailable: true, freeRegistration: { viewOnly: false } });
    // the large file held nothing that reads: this PC's record is written in its place, and found by new books
    expect(readSharedList(join(shared, 'trial-used.json'))).toMatchObject({ [`freereg|${machineId(db)}`]: expect.any(String) });
    expect(readdirSync(shared).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('the shared record is only ever evidence: a damaged one, another PC\'s or one that can\'t be written stops nothing', async () => {
    const shared = join(files, 'ProgramData', 'Qasa ERP');
    mkdirSync(shared, { recursive: true });
    // someone else's damaged file, and entries of another PC, already lie in the shared folder
    writeFileSync(join(shared, 'trial-used.json'), '{ not json');
    writeFileSync(join(shared, 'trial-used.0a1b2c3d.json'), JSON.stringify({ [machineId(db)]: '2026-01-01.forged', [`freereg|${machineId(db)}`]: '2026-12-27|books.forged' }));
    restart({ sharedDirs: [shared] });
    expect(planStatus(db)).toMatchObject({ trialAvailable: true, freeRegistration: { viewOnly: false } });
    expect((await post('/api/plan/trial')).statusCode).toBe(200);
    for (let day = 0; day < 30; day += 1) {
      expect(planStatus(db), `day ${day}`).toMatchObject({ source: 'trial', freeRegistration: { viewOnly: false } });
      later(DAY);
    }
    // a first file that this Windows user can't replace (another user's): this user keeps a file of their own beside it
    const locked = join(files, 'ProgramData2', 'Qasa ERP');
    mkdirSync(join(locked, 'trial-used.json'), { recursive: true });
    const second = openDatabase(':memory:');
    try {
      restart({ sharedDirs: [locked] });
      expect(planStatus(second).trialAvailable).toBe(false);
      const own = readdirSync(locked).filter((name) => /^trial-used\.[0-9a-f]{8}\.json$/.test(name));
      expect(own).toHaveLength(1);
      expect(readFileSync(join(locked, own[0]!), 'utf8')).toContain(machineId(second));
      // a registered PC's other Windows user finds the registration there too, though the folder can't take every file
      mkdirSync(join(locked, 'free-registration.json'), { recursive: true });
      restart({ sharedDirs: [locked] });
      expect(planStatus(second).freeRegistration.state).not.toBe('registered');
    } finally {
      second.close();
    }
  });

  it('a registered PC is registered for its other Windows users too', async () => {
    const shared = join(files, 'ProgramData', 'Qasa ERP');
    restart({ sharedDirs: [shared] });
    await enterAnItem();
    expect((await post('/api/plan/free-registration/document', { document: registrationFor(machineId(db)) })).statusCode).toBe(200);
    const elsewhere = mkdtempSync(join(tmpdir(), 'qasa-free-hard-user2-'));
    const fresh = openDatabase(':memory:');
    try {
      configureLicensing({ dataDir: elsewhere, markerDirs: [], sharedDirs: [shared] });
      expect(planStatus(fresh).freeRegistration).toMatchObject({ state: 'registered', viewOnly: false });
      // on another PC the same shared file counts for nothing
      guid = PC_B;
      configureLicensing({ dataDir: elsewhere, markerDirs: [], sharedDirs: [shared] });
      expect(planStatus(fresh).freeRegistration.state).not.toBe('registered');
    } finally {
      fresh.close();
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });
});

describe('honest cases the tester found wrongly served', () => {
  it('says the days of use left, not the date, when they will run out before it (a first start under a clock a month ahead)', async () => {
    // first started with the date a month ahead; put right the next day; never online
    setClock(START + 30 * DAY);
    await enterAnItem();
    const first = today();
    const deadline = addDays(first, 30);
    for (let day = 1; day < 30; day += 1) {
      setClock(START + day * DAY);
      expect(status(), `day ${day}`).toMatchObject({ state: 'unchecked', problem: 'clock', viewOnly: false });
    }
    // from the day the clock reaches the first day: the notice, with the days of use that are left and not a date 26 days off
    let told: number[] = [];
    for (let day = 30; day < 70; day += 1) {
      setClock(START + day * DAY);
      const s = status();
      if (s.viewOnly) break;
      expect(s, `day ${day}`).toMatchObject({ state: 'notice', deadline, problem: null });
      told.push(s.useDaysLeft!);
    }
    expect(told.length).toBeGreaterThan(0);
    expect(told.length).toBeLessThan(10);
    // counted down to the last day of use: what the screen said is what happened
    expect(told).toEqual(told.map((_, i) => told.length - i));
    expect(today() < deadline).toBe(true);
    expect(status()).toMatchObject({ state: 'due', viewOnly: true });
  });
});
