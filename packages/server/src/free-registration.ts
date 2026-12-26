import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { addDays, APP_VERSION, isIsoDate, TRIAL_DAYS } from '@qasa/core';
import type { Db } from './db.ts';
import { audit } from './audit.ts';
import { AppError } from './errors.ts';
import { readSetting, writeSetting } from './settings.ts';
import {
  confirmedMachineId, FREE_REGISTRATION_SINCE, freeRegistrationStart, licensingConfig, licensingConfigured, licensingNow, licensingToday,
  pcRecordDirs, unsealedFreeStarts
} from './activation.ts';
import {
  booksKnowAPc, clockDoubtDaysLeft, freeRegistrationDays, noteStartInBooks, pcDoubtDaysLeft, pcToldAgain, runPastDeadline, UNKNOWN_PC
} from './free-registration-days.ts';
import { planStatus, verifyLicenseSignature } from './license.ts';
import type { ApiExtension, ApiRequest } from './routes.ts';

/**
 * The Free plan's registration of this PC (my.qasaerp.com/free). After the free month, a company on the Free plan in
 * the official Windows app registers its PC once, free: the person signs in on the website (one press with a Google
 * account), presses one button there, and the portal signs a small document for this PC ("QREG1.<payload>.<signature>":
 * a number, this PC's hashed id and the day; no name, no email, no end). The app keeps it and never needs the internet
 * for it again. Without it, past the deadline, the company opens to be viewed (read, print, export, back up, sign in,
 * enter a licence, register): never locked, nothing deleted.
 *
 * Who is asked: only the official app (strict mode), only on the Free plan (not in the free month, not with a paid
 * plan), and not a PC on which the portal activated a licence key, even one that has ended since (a known customer;
 * a key that is only stored, never activated on this PC or revoked, exempts nobody). Tests, the
 * website demo, servers run from the source code and phones are never asked.
 *
 * Fail safe: a PC whose id can't be read or whose compiled module is missing only warns, and so does a portal that is
 * down; a PC that can't be told is never view only unless its books already know a PC (an official build told one on
 * them before), and then only after 7 more days of use with the notice. A paid plan, a running free month and an
 * open till shift are never interrupted.
 *
 * Hard to get around (free-registration-days.ts): the first day is also in the books themselves, so deleting the PC's
 * records, the company file's settings or both, a new folder, another Windows user or a backup restored gives no new
 * days; "today" is the latest day known to have been reached, so a clock set back does not hold the deadline off; and
 * the days of use are counted without trusting the date. A PC whose clock is behind what its books saw is told why
 * and has 7 more days of use to put it right (the portal's signed time does it by itself) or to register.
 *
 * How the PC registers (wire protocol 1): the app makes a secret (32 random bytes) that stays in this process's
 * memory, and opens the browser at /free?r=<SHA-256 of "qasa-free|" + secret>. Neither the secret nor the PC's id is
 * ever in an address. While its window waits, the app asks /api/v1/free/claim with the secret and the PC's hashed id;
 * once the person confirmed on the website, the answer is the document. A PC without internet shows a QR code for a
 * phone (the PC's hashed id after the "#", which browsers never send), and takes the document pasted or from a file.
 */

/**
 * An installation that already had books when this version first started: days from that first start. The notice
 * shows on every one of them, so the screen tells from the first day.
 */
export const FREE_REGISTRATION_EXISTING_DAYS = 30;
/** A new installation: the friendly notice shows from this many days before the deadline. */
export const FREE_REGISTRATION_NOTICE_DAYS = 20;
/**
 * Days of use beyond the days from the first start to the deadline before the count alone decides: a clock put right
 * once or twice counts a day more, and nobody with a right clock is ever asked before the date the screen shows.
 */
export const FREE_REGISTRATION_USE_SLACK_DAYS = 3;
/**
 * An open till shift keeps the company working past the deadline for at most this long: by the clock, and as running
 * time of the app (which a clock set to the same hour every morning does not hold back).
 */
export const FREE_REGISTRATION_SHIFT_GRACE_MS = 24 * 3_600_000;
/** The app asks the portal about every 3 seconds while its window waits, for at most 30 minutes (as long as the portal keeps the request). */
export const CLAIM_EVERY_MS = 3000;
export const CLAIM_FOR_MS = 30 * 60_000;
/** After a failed call the next one waits twice as long, up to a minute. */
const CLAIM_BACKOFF_MAX_MS = 60_000;
/** While it waits, the portal may ask for slower calls (Retry-After on its 202): never faster than every 3 seconds, up to a minute. */
const CLAIM_WAITING_MAX_MS = 60_000;
const CLAIM_TIMEOUT_MS = 10_000;

const PREFIX = 'QREG1';
const REGISTRATION_SETTING = 'free_registration';
const REGISTRATION_FILE = 'free-registration.json';
const MACHINE = /^[0-9a-f]{32}$/;

// exactly what the portal signs: {"v":1,"id":"QF-<year>-<6+ digits>","m":<this PC>,"issued":"YYYY-MM-DD"}
const payloadSchema = z.object({
  v: z.literal(1),
  id: z.string().regex(/^QF-\d{4}-\d{6,12}$/),
  m: z.string().regex(MACHINE),
  issued: z.string().refine(isIsoDate)
}).strict();

export interface FreeRegistration { id: string; machine: string; issued: string }

/** The one document in a text: as pasted from a chat (line breaks inside it), or inside a small file with other words. */
function documentIn(text: string): string | null {
  const one = /(?<![A-Za-z0-9_.-])QREG1\.[A-Za-z0-9_-]{8,600}\.[A-Za-z0-9_-]{86}(?![A-Za-z0-9_.-])/;
  return one.exec(text)?.[0] ?? one.exec(text.replace(/\s+/g, ''))?.[0] ?? null;
}

/**
 * Reads a registration the portal signed. Null unless it is "QREG1.<payload>.<signature>", signed with one of Meroxis'
 * keys (official builds check the signature in the compiled module too), with exactly the fields above. A licence key,
 * an activation token or any other signed document is never one: the tag is part of what is signed.
 */
export function readFreeRegistration(text: string): FreeRegistration | null {
  if (typeof text !== 'string' || text.length > 4000) return null;
  const parts = text.replace(/\s+/g, '').split('.');
  if (parts.length !== 3 || parts[0] !== PREFIX || !/^[A-Za-z0-9_-]{8,600}$/.test(parts[1]!) || !/^[A-Za-z0-9_-]{86}$/.test(parts[2]!)) return null;
  try {
    if (!verifyLicenseSignature(`${parts[0]}.${parts[1]}`, parts[2]!)) return null;
    const p = payloadSchema.parse(JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')));
    return { id: p.id, machine: p.m, issued: p.issued };
  } catch {
    return null;
  }
}

// ——— where it is kept: it belongs to the PC ———

function readFile(file: string): Record<string, unknown> {
  try {
    const list = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    return list && typeof list === 'object' && !Array.isArray(list) ? list as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

/** Written to a temporary file first, so a power cut never leaves half a file. A folder that can't be written is a copy fewer. */
function writeFileEntry(dir: string, machine: string, text: string): void {
  try {
    const file = join(dir, REGISTRATION_FILE);
    const list = existsSync(file) ? readFile(file) : {};
    if (list[machine] === text) return;
    list[machine] = text;
    mkdirSync(dir, { recursive: true });
    writeFileSync(file + '.tmp', JSON.stringify(list));
    renameSync(file + '.tmp', file);
  } catch {
    // the other copies and the company file still hold it (the PC's shared folder may hold another Windows user's file)
    try { rmSync(join(dir, REGISTRATION_FILE) + '.tmp', { force: true }); } catch { /* nothing was left */ }
  }
}

/** What was found for this PC, read once for each company and kept until something changes it. */
let known = new WeakMap<Db, { machine: string; registration: FreeRegistration | null }>();
let knownUnder = -1;
/** New settings (another data folder, another PC in a test): nothing found under the old ones counts, nothing waits. */
function fresh(): void {
  if (knownUnder === licensingConfigured()) return;
  knownUnder = licensingConfigured();
  known = new WeakMap();
  pending = null;
}

/**
 * This PC's registration: from the app's own folders (free-registration.json, a copy in each) or from the company
 * file's settings, whichever holds a valid one for this PC. The copies that lack it get it, so a new company file, a
 * restored backup or "start over" keeps it, and so does a company file when the app's folder was emptied.
 */
function registrationOf(db: Db, machine: string): FreeRegistration | null {
  fresh();
  const cached = known.get(db);
  if (cached && cached.machine === machine) return cached.registration;
  const dirs = pcRecordDirs();
  const own = readSetting(db, REGISTRATION_SETTING) ?? null;
  const texts = [...dirs.map((dir) => readFile(join(dir, REGISTRATION_FILE))[machine]), own].filter((t): t is string => typeof t === 'string');
  let found: { text: string; registration: FreeRegistration } | null = null;
  for (const text of new Set(texts)) {
    const registration = readFreeRegistration(text);
    if (registration && registration.machine === machine) {
      found = { text, registration };
      break;
    }
  }
  if (found) keep(db, machine, found.text, own);
  known.set(db, { machine, registration: found?.registration ?? null });
  return found?.registration ?? null;
}

function keep(db: Db, machine: string, text: string, own: string | null = readSetting(db, REGISTRATION_SETTING) ?? null): void {
  for (const dir of pcRecordDirs()) writeFileEntry(dir, machine, text);
  if (own !== text) writeSetting(db, REGISTRATION_SETTING, text);
}

// ——— whether it is needed, and from when ———

export type FreeRegistrationState =
  /** not the official app: nobody is asked, and the screens show nothing */
  | 'off'
  | 'registered'
  /** a licence key was activated on this PC (also one that has ended since): a known customer */
  | 'not_needed'
  /**
   * it can't be told now: this PC's id (a warning; where the books already know a PC, for `pcDaysLeft` more days of
   * use), or its clock, which is behind what the books already saw (a warning for `clockDaysLeft` more days of use,
   * see `problem`)
   */
  | 'unchecked'
  /** before the notice */
  | 'early'
  /** a friendly bar with the date: every day for an installation that had books, the last 20 days for a new one */
  | 'notice'
  /** past the deadline, not registered: the company is viewed, not changed */
  | 'due';

export interface FreeRegistrationStatus {
  state: FreeRegistrationState;
  /**
   * 'clock': this PC's clock is behind the latest day its books saw, or behind the day this version came out. With
   * state 'unchecked' it only warns; with 'due' the time to put it right is over and the books' day counts.
   */
  problem: 'pc' | 'clock' | null;
  /** While the clock only warns: the days of use left, today's included, before the company is view only. */
  clockDaysLeft: number | null;
  /**
   * This PC can't be told (problem 'pc') on books that already know a PC: the days of use left, today's included,
   * before the company can be view only. Null where nothing is asked of a PC that can't be told (books that know none).
   */
  pcDaysLeft: number | null;
  /**
   * With state 'notice' or 'early': the days of use left, today's included, when they will run out before the
   * deadline's date (a clock that was wrong for a while counted days the calendar did not). The screen then says
   * these instead of the date. Null when the date decides.
   */
  useDaysLeft: number | null;
  /** The last day the Free plan works without a registration (a running free month included). */
  deadline: string | null;
  noticeFrom: string | null;
  registration: { id: string; issued: string } | null;
  /** The company can only be viewed now. */
  viewOnly: boolean;
  /** Past the deadline with a till shift open: selling goes on until the shift is closed, at the latest at this time. */
  shiftOpenUntil: string | null;
}

const OFF: FreeRegistrationStatus = { state: 'off', problem: null, clockDaysLeft: null, pcDaysLeft: null, useDaysLeft: null, deadline: null, noticeFrom: null, registration: null, viewOnly: false, shiftOpenUntil: null };

/** What the plan says, as planStatus worked it out (passed in: planStatus itself carries this status). */
export interface PlanFacts {
  source: 'free' | 'license' | 'trial';
  /** a licence key the portal activated on this PC (its token is here), or a 0.1.8 key inside its grace: never a key that is only stored */
  hasLicenceKey: boolean;
  /**
   * that key counts only by the 0.1.8 grace (no token the portal signed for this PC): nothing is asked while it does,
   * but the days of use are counted and the first day is noted like any Free PC's, so the grace hides no day of use
   */
  graceOnly?: boolean;
  trialEnds: string | null;
  trialActive: boolean;
}

/** Books: anything entered. An installation with books when this version first starts gets the longer time. */
function hasBooks(db: Db): boolean {
  for (const table of ['entries', 'journal_entries', 'invoices', 'items', 'parties']) {
    try {
      if (db.prepare(`SELECT 1 AS n FROM ${table} LIMIT 1`).get()) return true;
    } catch { /* a table this edition names otherwise: the others decide */ }
  }
  return false;
}

/** The first moment of the day after `day`, on this PC's clock. */
function endOf(day: string): number {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d + 1).getTime();
}

const dayOfMs = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const daysFromTo = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * The company file holds a registration the portal signed for another PC (these books came from a registered PC):
 * that PC's hashed id, else null.
 */
function registeredElsewhere(db: Db, machine: string): string | null {
  const text = readSetting(db, REGISTRATION_SETTING);
  const registration = text ? readFreeRegistration(text) : null;
  return registration && registration.machine !== machine ? registration.machine : null;
}

/** The days of use allowed from the first day to the deadline, with 3 to spare, less the ones counted: today's included. */
const useDaysLeftOf = (start: { date: string } | null, deadline: string | null, used: number): number =>
  (start && deadline ? daysFromTo(start.date, deadline) : FREE_REGISTRATION_EXISTING_DAYS) + 1 + FREE_REGISTRATION_USE_SLACK_DAYS - used + 1;

/**
 * A PC that can't be told: the compiled module is gone from the installation (a file in the user's own folder), or
 * Windows' id of the PC can't be read. Nothing can be asked of it and it can't register. Where neither the books nor
 * this PC's own records know a PC (no official build ever told one here: a new PC) that only warns, for good. Where they do, the
 * PC was told before and is not now, so the days go on: the first day the books show, the days of use counted in
 * them, and 7 days of use from the day this was first found, with the notice and what to do (install Qasa again:
 * that brings the module back, and the PC then registers). Only after those 7, and past the deadline, is the
 * company view only. A paid plan and a running free month are never touched, an open till shift goes on (24 hours
 * past the deadline, or one more day of use), and nothing is locked.
 */
function unknownPc(db: Db, plan: PlanFacts): FreeRegistrationStatus {
  const warns: FreeRegistrationStatus = { ...OFF, state: 'unchecked', problem: 'pc' };
  if (plan.source !== 'free') return warns;
  // what says a PC was told here before: the books' own log, or this PC's records (new books opened on a PC that
  // was told: a new company, or everything imported into empty books)
  const onRecord = unsealedFreeStarts();
  if (!onRecord.length && !booksKnowAPc(db)) return warns;
  const known = freeRegistrationDays(db, UNKNOWN_PC, () => null);
  const start = [...known.starts, ...onRecord].filter((s) => s.date >= FREE_REGISTRATION_SINCE).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))[0];
  if (!start) return warns;
  const deadline = addDays(start.date, start.hadBooks ? FREE_REGISTRATION_EXISTING_DAYS : TRIAL_DAYS - 1);
  const today = licensingToday();
  const knownDay = known.clockBehind ? dayOfMs(known.knownMs) : today;
  const useDaysLeft = useDaysLeftOf(start, deadline, known.useDays);
  const left = pcDoubtDaysLeft(db);
  const past = knownDay > deadline || useDaysLeft <= 0;
  if (left > 0 || !past) return { ...warns, pcDaysLeft: Math.max(1, left, past ? 0 : Math.min(useDaysLeft, daysFromTo(knownDay, deadline) + 1)) };
  // an open till shift goes on: for 24 hours after the deadline when it is the date that ran out, else (the 7 days,
  // or the count of days of use) for one more day of use
  if (shiftOpen(db)) {
    const until = endOf(deadline) + FREE_REGISTRATION_SHIFT_GRACE_MS;
    if (left === 0 || useDaysLeft === 0) return { ...warns, state: 'due', shiftOpenUntil: new Date(licensingNow() + known.runLeftMs).toISOString() };
    if (left < 0 && useDaysLeft > 0 && Math.max(licensingNow(), known.knownMs) < until) return { ...warns, state: 'due', shiftOpenUntil: new Date(until).toISOString() };
  }
  return { ...warns, state: 'due', viewOnly: true };
}

/**
 * Where this PC stands. No network. Called with every reading of the plan and at every change a view-only company
 * could refuse, so what does not change between two calls is kept (the document once checked, the first start, the
 * days of use).
 */
export function freeRegistrationStatus(db: Db, plan: PlanFacts): FreeRegistrationStatus {
  if (!licensingConfig().strict) return OFF;
  const machine = confirmedMachineId(db);
  const registration = machine ? registrationOf(db, machine) : null;
  if (registration) {
    pcToldAgain(db, machine!);
    return { ...OFF, state: 'registered', registration: { id: registration.id, issued: registration.issued } };
  }
  // a known customer's PC: nothing is counted or noted against it (the first day is noted below once the key is gone)
  if (plan.hasLicenceKey && !plan.graceOnly) {
    if (machine) freeRegistrationStart(db, () => hasBooks(db));
    return { ...OFF, state: 'not_needed' };
  }
  // this PC can't be told: nothing is asked of it unless its books already know a PC, and the page says what to do
  if (!machine) return plan.hasLicenceKey ? { ...OFF, state: 'not_needed' } : unknownPc(db, plan);
  // the use made now is counted first, with what the books and the PC's records know about the time
  const known = freeRegistrationDays(db, machine, () => registeredElsewhere(db, machine));
  const today = licensingToday();
  // the latest day known to have been reached: the clock's, unless the books and the PC's records saw a later one
  const knownDay = known.clockBehind ? dayOfMs(known.knownMs) : today;
  // the first day is this PC's, noted at the first reading of the plan whatever the plan is then (a licence taken off
  // later starts no new days), and the books' own when they were already used by a version that asks
  // (a first day later than everything this PC has seen was written under a wrong clock, confirmed since: it goes)
  const start = freeRegistrationStart(db, () => hasBooks(db), known.starts, dayOfMs(known.knownMs));
  const free = plan.source === 'free';
  // The clock tells the day unless it is behind the first day, or behind the day the first version that asks came out
  // with no first day noted: plainly wrong (a dead clock battery, the app started before Windows set the time, or a
  // clock set back). No first day is noted under such a clock, so setting it right never finds the company view only
  // at once; and its days of use are counted like any other PC's.
  const clockTells = !!start && today >= start.date;
  if (start && clockTells) noteStartInBooks(db, machine, start);
  // a 0.1.8 key that counts only by its grace: nothing is asked while it does, and its days of use were counted above
  if (plan.hasLicenceKey) return { ...OFF, state: 'not_needed' };
  let deadline = start ? addDays(start.date, start.hadBooks ? FREE_REGISTRATION_EXISTING_DAYS : TRIAL_DAYS - 1) : null;
  // a free month that runs longer (started later) is never cut short
  if (deadline && plan.trialEnds && plan.trialEnds > deadline && plan.trialEnds <= addDays(today, TRIAL_DAYS)) deadline = plan.trialEnds;
  // an installation that had books is told on every one of its days; a new one in the last 20 of its month
  const noticeFrom = start && deadline ? (start.hadBooks ? start.date : addDays(deadline, -FREE_REGISTRATION_NOTICE_DAYS)) : null;
  const base = { ...OFF, deadline, noticeFrom };
  const wrongClock = { ...base, problem: 'clock' as const };
  // The days of use, counted whatever the date says: as many as the days from the first one to the deadline, and 3
  // to spare. With the count used up (a clock set back, or to the same day each morning) the count decides.
  const useDaysLeft = useDaysLeftOf(start, deadline, known.useDays);
  // where the count of days of use will run out before the deadline's date, the screen says the days, not the date
  const byCount = clockTells && deadline && useDaysLeft < daysFromTo(knownDay, deadline) + 1 ? Math.max(1, useDaysLeft) : null;
  const notDue = (): FreeRegistrationStatus => (clockTells
    ? { ...base, state: knownDay >= noticeFrom! ? 'notice' : 'early', useDaysLeft: free ? byCount : null }
    : { ...wrongClock, state: 'unchecked' });
  // a paid plan and a running free month are never interrupted
  if (!free) return notDue();
  const byDate = clockTells && today > deadline!;
  const over = byDate ? base : wrongClock;
  // The count decides first, whatever the date and an open till shift say: a clock set every morning to the day after
  // the deadline, with a shift kept open, uses its days up like any other.
  if (useDaysLeft < 0) return { ...over, state: 'due', viewOnly: true };
  // an open till shift goes on until it is closed, for one more day of use at most
  const shiftGoesOn = (): FreeRegistrationStatus => ({ ...over, state: 'due', shiftOpenUntil: new Date(licensingNow() + known.runLeftMs).toISOString() });
  if (useDaysLeft === 0) return shiftOpen(db) ? shiftGoesOn() : { ...over, state: 'due', viewOnly: true };
  if (byDate) {
    // A till shift open over the deadline: the sale under way and the ones after it go on until the shift is closed,
    // for 24 hours after the deadline by the clock and for no more than 24 hours of running time (the clock can be
    // set to the same hour every morning; the running time can't).
    const until = endOf(deadline!) + FREE_REGISTRATION_SHIFT_GRACE_MS;
    if (Math.max(licensingNow(), known.knownMs) < until && shiftOpen(db)) {
      const ranLeft = FREE_REGISTRATION_SHIFT_GRACE_MS - runPastDeadline(db, machine, deadline!);
      if (ranLeft > 0) return { ...base, state: 'due', shiftOpenUntil: new Date(Math.min(until, licensingNow() + ranLeft)).toISOString() };
    }
    return { ...base, state: 'due', viewOnly: true };
  }
  if (deadline && knownDay > deadline) {
    // The clock is behind a day this PC's books already saw, and by that day the time is over. It may have been wrong
    // (ahead) once and be right now: said, with what puts it right, for 7 more days of use. Then the books' day
    // counts: a clock set back never holds the deadline off for longer than that.
    const left = clockDoubtDaysLeft(db, machine);
    if (left > 0) return { ...wrongClock, state: 'unchecked', clockDaysLeft: Math.min(left, useDaysLeft) };
    return left === 0 && shiftOpen(db) ? shiftGoesOn() : { ...wrongClock, state: 'due', viewOnly: true };
  }
  if (!clockTells) return { ...wrongClock, state: 'unchecked', clockDaysLeft: useDaysLeft };
  return notDue();
}

function shiftOpen(db: Db): boolean {
  try {
    return !!db.prepare("SELECT 1 AS n FROM pos_shifts WHERE status = 'open' LIMIT 1").get();
  } catch {
    return false;
  }
}

/** The company open on this PC can only be viewed until the PC is registered (the Windows app asks at each change). */
export function freeRegistrationViewOnly(db: Db): boolean {
  try {
    return licensingConfig().strict && planStatus(db).freeRegistration.viewOnly;
  } catch {
    // whatever can't be read just now is never a reason to refuse work
    return false;
  }
}

// ——— registering ———

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
/** "ABCD-1234": the first 8 hex characters, in capitals, shown in the app and on the website's page. */
export const checkCode = (hash: string): string => `${hash.slice(0, 4)}-${hash.slice(4, 8)}`.toUpperCase();
/** The request id the browser carries: nothing about the secret or the PC can be worked out from it. */
export const requestIdOf = (secret: string): string => sha(`qasa-free|${secret}`);
/** The check code of the way without internet, from the PC's hashed id. */
export const pcCheckCode = (machine: string): string => checkCode(sha(`qasa-free-pc|${machine}`));

interface Pending {
  /** stays in this process's memory: never stored, logged or sent to the page */
  secret: string;
  rid: string;
  machine: string;
  startedAt: number;
  /** no call to the portal before this time */
  nextAt: number;
  failures: number;
  calling: Promise<ClaimAnswer> | null;
}
let pending: Pending | null = null;

const portal = () => licensingConfig().portalUrl.replace(/\/$/, '');

function mustBeAble(db: Db): string {
  if (!licensingConfig().strict) throw new AppError(409, 'free_registration_off');
  const machine = confirmedMachineId(db);
  if (!machine) throw new AppError(409, 'free_registration_pc_unknown');
  return machine;
}

export interface StartAnswer {
  state: 'waiting' | 'registered';
  /** the address the browser opens (my.qasaerp.com/free?r=…) */
  url: string | null;
  /** shown here and on the website's page, so the person sees it is their own PC */
  check: string | null;
  waitMs: number;
  /** when the app stops asking */
  until: string | null;
}

/** Begins a registration: a new secret (any earlier one is forgotten) and the address to open in the browser. */
export function startFreeRegistration(db: Db): StartAnswer {
  fresh();
  const machine = mustBeAble(db);
  if (registrationOf(db, machine)) return { state: 'registered', url: null, check: null, waitMs: 0, until: null };
  const secret = randomBytes(32).toString('base64url');
  const rid = requestIdOf(secret);
  const now = Date.now();
  pending = { secret, rid, machine, startedAt: now, nextAt: now + CLAIM_EVERY_MS, failures: 0, calling: null };
  return { state: 'waiting', url: `${portal()}/free?r=${rid}`, check: checkCode(rid), waitMs: CLAIM_EVERY_MS, until: new Date(now + CLAIM_FOR_MS).toISOString() };
}

export type ClaimState =
  | 'registered'
  /** not confirmed on the website yet */
  | 'waiting'
  /** the portal could not be reached, or answered wrongly: tried again, more slowly */
  | 'offline'
  /** nothing is waiting (never started, cancelled, or the app was restarted) */
  | 'none'
  /** the 30 minutes are over, or the website's confirmation ran out */
  | 'expired'
  /** the account has registered its 10 PCs of the year */
  | 'pc_limit'
  /** the confirmation was used for another PC */
  | 'used'
  /** the portal answered with something that is no registration of this PC */
  | 'failed';
export interface ClaimAnswer { state: ClaimState; waitMs: number }

const done = (state: ClaimState): ClaimAnswer => {
  pending = null;
  return { state, waitMs: 0 };
};

async function claimOnce(db: Db, p: Pending, user: string): Promise<ClaimAnswer> {
  const again = (state: 'waiting' | 'offline', waitMs: number): ClaimAnswer => {
    p.nextAt = Date.now() + waitMs;
    return { state, waitMs };
  };
  const failed = (): ClaimAnswer => {
    p.failures += 1;
    return again('offline', Math.min(CLAIM_BACKOFF_MAX_MS, CLAIM_EVERY_MS * 2 ** p.failures));
  };
  let res: Response;
  try {
    res = await (licensingConfig().fetch ?? fetch)(`${portal()}/api/v1/free/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ secret: p.secret, machine: p.machine, app: APP_VERSION }),
      // never follows the portal elsewhere with the secret
      redirect: 'error',
      signal: AbortSignal.timeout(CLAIM_TIMEOUT_MS)
    });
  } catch {
    return failed();
  }
  let data: Record<string, unknown> = {};
  try {
    const body = (await res.json()) as unknown;
    if (body && typeof body === 'object' && !Array.isArray(body)) data = body as Record<string, unknown>;
  } catch { /* not JSON: judged by the status below */ }
  // cancelled or started again while the portal answered: this answer belongs to nothing
  if (pending !== p) return { state: 'none', waitMs: 0 };
  if (res.status === 200) {
    const text = typeof data.registration === 'string' ? data.registration : '';
    const registration = readFreeRegistration(text);
    if (!registration || registration.machine !== p.machine) return done('failed');
    store(db, p.machine, text.replace(/\s+/g, ''), registration, user, 'online');
    return done('registered');
  }
  if (res.status === 202) {
    p.failures = 0;
    // the portal slows the waiting PCs down under load with Retry-After (seconds); without one, every 3 seconds
    const seconds = Number(res.headers.get('retry-after'));
    return again('waiting', Number.isFinite(seconds) && seconds > 0 ? Math.min(CLAIM_WAITING_MAX_MS, Math.max(CLAIM_EVERY_MS, seconds * 1000)) : CLAIM_EVERY_MS);
  }
  if (res.status === 410) return done('expired');
  if (res.status === 409) return done(data.error === 'pc_limit' ? 'pc_limit' : data.error === 'used' ? 'used' : 'failed');
  if (res.status === 429) {
    const seconds = Number(res.headers.get('retry-after'));
    return again('waiting', Math.min(5 * 60_000, Math.max(CLAIM_EVERY_MS, Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 60_000)));
  }
  return failed();
}

/**
 * Asked by the waiting window about every 3 seconds: one call to the portal at most each time, none sooner than the
 * portal or the last failure allows, none after 30 minutes. Stops by itself when the window stops asking.
 */
export async function claimFreeRegistration(db: Db, user: string): Promise<ClaimAnswer> {
  const machine = mustBeAble(db);
  if (registrationOf(db, machine)) return done('registered');
  const p = pending;
  if (!p || p.machine !== machine) return { state: 'none', waitMs: 0 };
  const now = Date.now();
  if (now - p.startedAt > CLAIM_FOR_MS) return done('expired');
  if (p.calling) return p.calling;
  if (now < p.nextAt) return { state: p.failures ? 'offline' : 'waiting', waitMs: p.nextAt - now };
  p.calling = claimOnce(db, p, user).finally(() => { p.calling = null; });
  return p.calling;
}

/** The window was closed: the secret is forgotten. */
export function cancelFreeRegistration(): void {
  pending = null;
}

function store(db: Db, machine: string, text: string, registration: FreeRegistration, user: string, how: 'online' | 'document'): void {
  keep(db, machine, text);
  known.set(db, { machine, registration });
  audit(db, user, 'register', 'free_registration', registration.id, { how, machine: machine.slice(0, 8) });
}

/** The way without internet: the document the website showed on the phone, pasted or opened from a file here. */
export function enterFreeRegistration(db: Db, input: string, user: string): FreeRegistration {
  const machine = mustBeAble(db);
  const text = documentIn(input);
  const registration = text ? readFreeRegistration(text) : null;
  if (!text || !registration) throw new AppError(400, 'free_registration_invalid');
  // signed, but for another PC (the code of another PC was typed on the website)
  if (registration.machine !== machine) throw new AppError(409, 'free_registration_other_pc');
  store(db, machine, text, registration, user, 'document');
  pending = null;
  return registration;
}

/** What the screen of the way without internet shows: this PC's hashed id, its check code and the address for a phone. */
export function offlineRegistrationCode(db: Db): { code: string; check: string; url: string } | null {
  if (!licensingConfig().strict) return null;
  const machine = confirmedMachineId(db);
  if (!machine) return null;
  const check = pcCheckCode(machine);
  // after the "#": a browser never sends it to the server, so it is in no address the portal or a log sees
  return { code: machine, check, url: `${portal()}/free#m=${machine}&c=${check.replace('-', '')}` };
}

const user = (req: ApiRequest, actorOf: (req: ApiRequest) => { name: string }) => actorOf(req).name;

/**
 * The routes. Reading where the PC stands is for everyone signed in (the bar and the view-only texts); the PC's code
 * and every change are the admin's (a change not listed in `rules` needs one).
 */
export const freeRegistrationApi: ApiExtension = {
  routes(db, { actorOf }) {
    return [
      {
        method: 'GET', path: '/api/plan/free-registration',
        handler: async (req) => {
          const admin = actorOf(req).permissions.includes('admin');
          const status = planStatus(db).freeRegistration;
          return { ...status, offline: admin && status.state !== 'off' && status.state !== 'registered' ? offlineRegistrationCode(db) : null };
        }
      },
      { method: 'POST', path: '/api/plan/free-registration/start', handler: async (req) => { actorOf(req); return startFreeRegistration(db); } },
      { method: 'POST', path: '/api/plan/free-registration/claim', handler: async (req) => claimFreeRegistration(db, user(req, actorOf)) },
      { method: 'POST', path: '/api/plan/free-registration/cancel', handler: async (req) => { actorOf(req); cancelFreeRegistration(); return { ok: true }; } },
      {
        method: 'POST', path: '/api/plan/free-registration/document',
        handler: async (req) => {
          const body = z.object({ document: z.string().min(1).max(8000) }).safeParse(req.body);
          if (!body.success) throw new AppError(400, 'free_registration_invalid');
          const registration = enterFreeRegistration(db, body.data.document, user(req, actorOf));
          return { id: registration.id, issued: registration.issued };
        }
      }
    ];
  }
};
