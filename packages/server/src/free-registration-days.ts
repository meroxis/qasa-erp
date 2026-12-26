import { addDays, APP_VERSION, isIsoDate } from '@qasa/core';
import type { Db } from './db.ts';
import { audit } from './audit.ts';
import { readSetting, writeSetting } from './settings.ts';
import {
  CLOCK_AGREES, CLOCK_SLACK, forgetFreeRegistrationStart, FREE_REGISTRATION_SINCE, licensingConfig, licensingConfigured, licensingNow, licensingRunMs, licensingToday, readSealedSetting,
  signedPortalTime, writeSealedSetting, type FreeStart
} from './activation.ts';

/**
 * What the Free plan's registration (free-registration.ts) knows about time on this PC, kept so that deleting a
 * record, copying the company or setting the clock does not hold its deadline off.
 *
 * The books say it themselves. The company file's log (audit_log) takes new entries only: the database refuses to edit
 * or delete one, whatever asks. A version that asks for the registration writes there, under 'free_registration':
 *   'first_day'    the day it first ran on these books (and whether there were books then), once for each PC
 *   'use_day'      one entry for each day the app was really used while the PC was not registered
 *   'clock_doubt'  the day of use on which the PC's clock was first found behind what the books had already seen
 * An older version (2.0.2) writes none of these, so a shop that updates late, with books of any age, has none and
 * gets its full days; books that hold them were already used by a version that asks, wherever they are opened next
 * and whatever was deleted around them. Entries added by hand can only bring a deadline nearer (the earliest start,
 * the highest count and the earliest doubt count).
 *
 * The latest day known to have been reached is the latest of: the PC's clock, the latest time this PC saw while such
 * a version ran (sealed in the company file), the time of the latest entry the books' log took since such a version
 * first ran on them, and the portal's signed time. What older versions left behind says nothing: a shop whose clock
 * was wrong for a day years ago is not held to it. Days
 * of use are counted without trusting the date: a day is counted when the date is later than the last one counted,
 * or when the app has run for 25 hours since (measured by a counter that only goes forward), so a clock set back, or
 * set to the same day every morning, still uses its days up.
 */

/** A PC whose clock is behind what its books already saw only warns for this many more days of use, then the books win. */
export const FREE_REGISTRATION_CLOCK_GRACE_DAYS = 7;
/**
 * Under a right clock the date changes within 24 hours of running: 25 hours without a later date is a day of use.
 * (Not less: a PC that is never switched off runs 24 hours on every date, and would be counted two days for one.)
 */
export const USE_DAY_RUN_MS = 25 * 3_600_000;
/** No more days are counted (or written to the log) past this: every rule has long decided by then. */
const USE_DAYS_MAX = 120;
/**
 * What changed is written when a day is counted, else at most this often, and when the app closes
 * (saveFreeRegistrationDays): closing the app every few minutes does not keep its running time from being counted.
 */
const SAVE_RUN_MS = 60_000;
const SAVE_HIGH_MS = 3_600_000;

const USE_SETTING = 'free_registration_use';
/** The same count on a PC that can't be told (its seal can't be made or would be another PC's): kept apart, unsealed. */
const USE_SETTING_UNKNOWN = 'free_registration_use_pc';
/** The id a PC that can't be told is counted under: no entry of the books' log is its own. */
export const UNKNOWN_PC = '';
const CLOCK_SETTING = 'free_registration_clock';
const ENTITY = 'free_registration';
/** In place of a deadline: the running time past it counts as used whatever the deadline is (the sealed count was removed). */
const ANY_DEADLINE = 'any';
const WHO = 'Qasa ERP';

interface Days {
  machine: string;
  /** the books hold a registration the portal signed for another PC (they came from a registered PC): that PC's short id */
  registeredPc: string | null;
  /** days of use counted so far */
  n: number;
  /** the latest date a day was counted on */
  lastDate: string | null;
  /** running time since the last day was counted */
  runMs: number;
  /** the latest time this PC's clock showed while the app ran */
  highMs: number;
  savedRunMs: number;
  savedHighMs: number;
  lastRun: number | null;
  /** running time since the last question that was not yet added to the time past a deadline */
  newRunMs: number;
  /** running time counted while the deadline `overOf` was past (an open till shift goes on for a limited running time) */
  overMs: number;
  overOf: string;
  savedOverMs: number;
  /** entries of the books' log up to this one say nothing about the time any more (the portal confirmed the clock since) */
  okAuditId: number;
  /** the latest time the portal signed for this PC that was ahead of its clock */
  portalMs: number;
  /** the time of the latest entry in the books' log (after okAuditId), as it was when the company was opened */
  booksMs: number;
  starts: { start: FreeStart; mine: boolean }[];
  /** the count of days of use when the clock was first found behind the books (null: not in doubt since the last confirmation) */
  doubtFrom: number | null;
  /** the count of days of use when the PC was first found untellable on books that know a PC (null: never) */
  pcDoubtFrom: number | null;
}

let days = new WeakMap<Db, Days>();
let daysUnder = -1;

const short = (machine: string) => machine.slice(0, 8);
const dayOf = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const wholeNumber = (text: string | undefined): number => {
  const n = Number(text);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
};

function details(text: unknown): Record<string, unknown> {
  try {
    // (a database server may hand the stored JSON back already read)
    const value = typeof text === 'string' ? JSON.parse(text) as unknown : text;
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

const useSetting = (db: Db, machine: string): string | null => {
  if (machine !== UNKNOWN_PC) return readSealedSetting(db, USE_SETTING, 'freeuse');
  const stored = readSetting(db, USE_SETTING_UNKNOWN);
  return stored && /^[0-9a-z|:-]{1,120}$/.test(stored) ? stored : null;
};

/**
 * `registeredPc`: the hashed id of the PC a registration in the company file was signed for, when that is another PC
 * (the books came from a registered PC), else null. What that registered PC wrote in the log does not count here:
 * every other PC's entries do, so a PC after it gets its own 30 days once, and a third id gets no new ones.
 */
function load(db: Db, machine: string, registeredPc: () => string | null): Days {
  if (daysUnder !== licensingConfigured()) {
    daysUnder = licensingConfigured();
    days = new WeakMap();
  }
  const cached = days.get(db);
  if (cached && cached.machine === machine) return cached;
  const unknown = machine === UNKNOWN_PC;
  const registered = unknown ? null : registeredPc();
  const registeredShort = registered ? short(registered) : null;
  const [okId, portal] = (unknown ? '' : readSealedSetting(db, CLOCK_SETTING, 'freeclock') ?? '').split('|');
  const kept = useSetting(db, machine);
  const [n, lastDate, runMs, highMs, overMs, overOf] = (kept ?? '').split('|');
  const state: Days = {
    machine, registeredPc: registered,
    n: wholeNumber(n), lastDate: lastDate && isIsoDate(lastDate) ? lastDate : null, runMs: wholeNumber(runMs), highMs: wholeNumber(highMs),
    savedRunMs: wholeNumber(runMs), savedHighMs: wholeNumber(highMs), lastRun: null,
    newRunMs: 0, overMs: wholeNumber(overMs), overOf: overOf && (isIsoDate(overOf) || overOf === ANY_DEADLINE) ? overOf : '', savedOverMs: wholeNumber(overMs),
    okAuditId: wholeNumber(okId), portalMs: wholeNumber(portal), booksMs: 0, starts: [], doubtFrom: null, pcDoubtFrom: null
  };
  // what the books say: every entry a version that asks wrote there (a few dozen rows at most)
  let useRows = 0;
  let ownUseRows = 0;
  try {
    const rows = db.prepare("SELECT id, action, details FROM audit_log WHERE entity = 'free_registration' ORDER BY id").all() as { id: number; action: string; details: unknown }[];
    for (const row of rows) {
      const d = details(row.details);
      const mine = !unknown && d.m === short(machine);
      // the PC can't be told since this day of use (never ended: the entry stays)
      if (row.action === 'pc_doubt') {
        const from = wholeNumber(String(d.n));
        state.pcDoubtFrom = state.pcDoubtFrom === null ? from : Math.min(state.pcDoubtFrom, from);
        continue;
      }
      // told again since, as a registered PC (pcToldAgain): that time is over, and a later one has its own 7 days
      if (row.action === 'pc_told') {
        state.pcDoubtFrom = null;
        continue;
      }
      // Books that came from a registered PC start the days of the PC after it: what the registered PC itself wrote
      // there does not count. Every other PC's entries do, this one's and any before it, so changing this PC's id
      // again starts no new days.
      if (registeredShort && !mine && d.m === registeredShort) continue;
      if (row.action === 'first_day' && typeof d.day === 'string' && isIsoDate(d.day)) state.starts.push({ start: { date: d.day, hadBooks: d.books === true }, mine });
      else if (row.action === 'use_day') {
        useRows += 1;
        if (mine) ownUseRows += 1;
      }
      else if (row.action === 'clock_doubt' && mine && Number(row.id) > state.okAuditId) {
        const from = wholeNumber(String(d.n));
        state.doubtFrom = state.doubtFrom === null ? from : Math.min(state.doubtFrom, from);
      }
    }
    state.booksMs = booksHigh(db, state.okAuditId);
  } catch { /* a log that can't be read says nothing: the PC's own records still do */ }
  state.n = Math.min(USE_DAYS_MAX, Math.max(state.n, useRows));
  // This PC counted days on these books, and its sealed count is gone or was edited: the running time past a deadline
  // that it held is not started again by removing it (an open till shift then goes on by the count of days only).
  if (kept === null && ownUseRows > 0) {
    state.overOf = ANY_DEADLINE;
    state.overMs = Number.MAX_SAFE_INTEGER / 4;
  }
  days.set(db, state);
  return state;
}

function save(db: Db, state: Days): void {
  try {
    const value = `${state.n}|${state.lastDate ?? '-'}|${Math.floor(state.runMs)}|${Math.floor(state.highMs)}|${Math.floor(state.overMs)}|${state.overOf || '-'}`;
    if (state.machine === UNKNOWN_PC) writeSetting(db, USE_SETTING_UNKNOWN, value);
    else writeSealedSetting(db, USE_SETTING, 'freeuse', value);
    state.savedRunMs = state.runMs;
    state.savedHighMs = state.highMs;
    state.savedOverMs = state.overMs;
  } catch { /* kept in memory; the next change writes it */ }
}

/**
 * Writes what was counted since the last save (the app is closing). Without it, a person who closes the app before
 * the next save loses nothing but the count of that running time, every time.
 */
export function saveFreeRegistrationDays(db: Db): void {
  const state = days.get(db);
  if (!state || !licensingConfig().strict) return;
  if (state.runMs !== state.savedRunMs || state.highMs !== state.savedHighMs || state.overMs !== state.savedOverMs) save(db, state);
}

export interface DaysKnown {
  /** days on which the app was really used on this PC while it was not registered */
  useDays: number;
  /** the latest moment known to have been reached, whatever the clock says now */
  knownMs: number;
  /** the PC's clock is behind that moment by more than a day */
  clockBehind: boolean;
  /** the first days the books themselves show (a version that asks wrote them there) */
  starts: FreeStart[];
  /** running time left before the next day of use is counted without a later date */
  runLeftMs: number;
}

/**
 * Counts the use made now and tells what is known. Called at every reading of the plan while this PC is asked for a
 * registration: all of it is kept in memory, and written when a day is counted, else every ten minutes of running.
 */
export function freeRegistrationDays(db: Db, machine: string, registeredPc: () => string | null): DaysKnown {
  const state = load(db, machine, registeredPc);
  const now = licensingNow();
  const today = licensingToday();
  const run = licensingRunMs();
  if (state.lastRun !== null && run > state.lastRun) {
    state.runMs += run - state.lastRun;
    state.newRunMs += run - state.lastRun;
  }
  state.lastRun = run;
  if (state.n < USE_DAYS_MAX) {
    let count = false;
    if (!state.lastDate || today > state.lastDate) {
      state.lastDate = today;
      count = true;
    } else if (today < addDays(state.lastDate, -1)) {
      // the date went back: counted from here on (never a second day for the one already counted)
      state.lastDate = today;
      save(db, state);
    }
    if (count || state.runMs >= USE_DAY_RUN_MS) {
      state.n += 1;
      state.runMs = 0;
      if (now > state.highMs) state.highMs = now;
      save(db, state);
      try {
        audit(db, WHO, 'use_day', 'free_registration', null, { n: state.n, day: today, m: short(machine), v: APP_VERSION });
      } catch { /* the sealed count still holds it */ }
    }
  }
  if (now > state.highMs) state.highMs = now;
  if (state.runMs - state.savedRunMs >= SAVE_RUN_MS || state.highMs - state.savedHighMs >= SAVE_HIGH_MS) save(db, state);
  const knownMs = Math.max(now, state.highMs, state.booksMs, state.portalMs);
  return {
    useDays: state.n, knownMs, clockBehind: knownMs > now + CLOCK_SLACK,
    starts: state.starts.map((s) => s.start), runLeftMs: Math.max(0, USE_DAY_RUN_MS - state.runMs)
  };
}

/**
 * The running time counted while the deadline `deadline` was past (asked only then, with a till shift open): the
 * shift goes on for a limited running time as well as a limited time by the clock, so a clock set to the same hour
 * every morning does not keep it open. Another deadline (a free month started later) starts from nothing.
 */
export function runPastDeadline(db: Db, machine: string, deadline: string): number {
  const state = days.get(db);
  if (!state || state.machine !== machine) return 0;
  if (state.overOf === ANY_DEADLINE) return state.overMs;
  if (state.overOf !== deadline) {
    state.overOf = deadline;
    state.overMs = 0;
  } else {
    state.overMs += state.newRunMs;
  }
  state.newRunMs = 0;
  if (state.overMs - state.savedOverMs >= SAVE_RUN_MS || (state.overMs === 0 && state.savedOverMs !== 0)) save(db, state);
  return state.overMs;
}

/** The days of use counted on these books so far, as last counted (nothing is counted by asking). */
export function useDaysCounted(db: Db): number {
  return days.get(db)?.n ?? 0;
}

/** Whether the books' log holds a first day: an official build did tell a PC on these books, whichever PC it was. */
export function booksKnowAPc(db: Db): boolean {
  try {
    return !!db.prepare("SELECT 1 AS n FROM audit_log WHERE entity = 'free_registration' AND action = 'first_day' LIMIT 1").get();
  } catch {
    return false;
  }
}

/**
 * This PC can't be told (the compiled module is gone, or Windows' id can't be read) on books that know a PC. Returns
 * the days of use left on which this only warns, counted from the day of use it was first found on (an entry in the
 * books' log: restarting, or deleting a setting, does not start them again).
 */
export function pcDoubtDaysLeft(db: Db): number {
  const state = days.get(db);
  if (!state || state.machine !== UNKNOWN_PC) return FREE_REGISTRATION_CLOCK_GRACE_DAYS;
  if (state.pcDoubtFrom === null) {
    state.pcDoubtFrom = state.n;
    try {
      audit(db, WHO, 'pc_doubt', 'free_registration', null, { n: state.n, day: licensingToday(), v: APP_VERSION });
    } catch { /* counted in memory until the app closes */ }
  }
  return FREE_REGISTRATION_CLOCK_GRACE_DAYS - (state.n - state.pcDoubtFrom);
}

let toldAgain = new WeakMap<Db, number>();

/**
 * A registered PC is told (the module is back after Qasa was installed again, say). If the books hold a time it could
 * not be told, that time is closed with an entry, so that another one, months later, has its own 7 days of notice
 * again. Only for a registered PC: one that is not gets no new 7 days by putting the module back and taking it away.
 * Looked up once for each company while the settings stay.
 */
export function pcToldAgain(db: Db, machine: string): void {
  if (toldAgain.get(db) === licensingConfigured()) return;
  toldAgain.set(db, licensingConfigured());
  try {
    const last = db.prepare("SELECT action FROM audit_log WHERE entity = 'free_registration' AND action IN ('pc_doubt', 'pc_told') ORDER BY id DESC LIMIT 1").get() as { action?: string } | undefined;
    if (last?.action === 'pc_doubt') audit(db, WHO, 'pc_told', 'free_registration', null, { day: licensingToday(), m: short(machine), v: APP_VERSION });
  } catch { /* nothing to close, or it can't be read now: asked again after the next start */ }
}

/** The books' own entry of the first day on this PC: written once for each PC and day, whatever else was noted. */
export function noteStartInBooks(db: Db, machine: string, start: FreeStart): void {
  const state = days.get(db);
  if (!state || state.machine !== machine || start.date < FREE_REGISTRATION_SINCE) return;
  if (state.starts.some((s) => s.mine && s.start.date === start.date)) return;
  state.starts.push({ start, mine: true });
  try {
    audit(db, WHO, 'first_day', 'free_registration', null, { day: start.date, books: start.hadBooks, m: short(machine), v: APP_VERSION });
  } catch { /* the sealed records still hold the day */ }
}

/**
 * The PC's clock is behind what the books already saw. Returns the days of use left on which this only warns: the
 * count starts with the day of use it was first found on (written to the books' log, so removing a setting does not
 * start it again), and ends for good when the portal confirms the clock (notePortalTime).
 */
export function clockDoubtDaysLeft(db: Db, machine: string): number {
  const state = days.get(db);
  if (!state || state.machine !== machine) return FREE_REGISTRATION_CLOCK_GRACE_DAYS;
  if (state.doubtFrom === null) {
    state.doubtFrom = state.n;
    try {
      audit(db, WHO, 'clock_doubt', 'free_registration', null, { n: state.n, day: licensingToday(), known: dayOf(Math.max(state.highMs, state.booksMs, state.portalMs)), m: short(machine), v: APP_VERSION });
    } catch { /* counted in memory until the app closes */ }
  }
  return FREE_REGISTRATION_CLOCK_GRACE_DAYS - (state.n - state.doubtFrom);
}

/**
 * The portal's time, signed for one request of this PC (the usage ping's answer: activation.ts signedPortalTime; a
 * plain Date header, an unsigned time or one signed for another request counts for nothing). When this PC's clock
 * agrees with it, the clock is right whatever the records say: a clock that was once wrongly ahead left them ahead,
 * and they are put right here (the latest time seen starts again from now, and the log's older entries no longer say
 * anything about the time). When the portal's time is ahead of the clock, the clock is behind for certain: that
 * time is kept as reached. Returns true when it changed something.
 */
export function notePortalTime(db: Db, timeHeader: string | null | undefined, nonce: string, signatureHeader?: string | null): boolean {
  if (!licensingConfig().strict || !timeHeader) return false;
  const portal = signedPortalTime(timeHeader, nonce, signatureHeader);
  if (portal === null) return false;
  const now = licensingNow();
  const state = days.get(db);
  let [okId, portalMs] = (readSealedSetting(db, CLOCK_SETTING, 'freeclock') ?? '').split('|').map(wholeNumber) as [number, number];
  okId ||= 0;
  portalMs ||= 0;
  if (Math.abs(now - portal) <= CLOCK_AGREES) {
    const high = Math.max(state?.highMs ?? 0, state?.booksMs ?? 0, portalMs, booksHigh(db, okId), wholeNumber((readSealedSetting(db, USE_SETTING, 'freeuse') ?? '').split('|')[3]));
    if (high <= now + CLOCK_SLACK) return false;
    const last = (db.prepare('SELECT MAX(id) AS id FROM audit_log').get() as { id?: number | null } | undefined)?.id ?? 0;
    writeSealedSetting(db, CLOCK_SETTING, 'freeclock', `${Number(last)}|0`);
    forgetFreeRegistrationStart(db);
    if (state) {
      Object.assign(state, { okAuditId: Number(last), portalMs: 0, booksMs: 0, highMs: now, doubtFrom: null });
      save(db, state);
    } else {
      const [n, lastDate, runMs, , overMs, overOf] = (readSealedSetting(db, USE_SETTING, 'freeuse') ?? '').split('|');
      if (n !== undefined && n !== '') writeSealedSetting(db, USE_SETTING, 'freeuse', `${wholeNumber(n)}|${lastDate || '-'}|${wholeNumber(runMs)}|${Math.floor(now)}|${wholeNumber(overMs)}|${overOf || '-'}`);
    }
    return true;
  }
  if (portal > now && portal > portalMs) {
    writeSealedSetting(db, CLOCK_SETTING, 'freeclock', `${okId}|${Math.floor(portal)}`);
    if (state) state.portalMs = portal;
    return true;
  }
  return false;
}

/**
 * The time of the latest entry the books' log took since a version that asks first ran on them (its own first entry
 * there), and after the entry `afterId`. Entries older versions wrote say nothing about the time.
 */
function booksHigh(db: Db, afterId: number): number {
  // the log is stamped by the system's clock: a clock handed in apart from it (tests) can't be compared with it
  if (licensingConfig().now) return 0;
  try {
    const first = (db.prepare("SELECT MIN(id) AS id FROM audit_log WHERE entity = 'free_registration'").get() as { id?: number | null } | undefined)?.id;
    if (first === null || first === undefined) return 0;
    const at = (db.prepare('SELECT MAX(at) AS at FROM audit_log WHERE id > ?').get(Math.max(afterId, Number(first) - 1)) as { at?: string | null } | undefined)?.at;
    const ms = at ? Date.parse(at) : NaN;
    return Number.isFinite(ms) ? ms : 0;
  } catch {
    return 0;
  }
}
