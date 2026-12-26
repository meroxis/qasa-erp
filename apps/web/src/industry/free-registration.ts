import { daysBetween } from '@qasa/core';
import { request, requestQuietly, type PlanStatus } from '../api.ts';
import { sellingPage } from '../selling-pages.ts';

/**
 * The Free plan's registration of this PC, as the app's own server tells it (packages/server free-registration.ts):
 * what the page asks, which bar shows, and the addresses the page may open. No screen here (FreeRegistration.tsx).
 */
export type FreeRegistrationView = NonNullable<PlanStatus['freeRegistration']>;
export interface OfflineCode { code: string; check: string; url: string }
export interface StartAnswer { state: 'waiting' | 'registered'; url: string | null; check: string | null; waitMs: number; until: string | null }
export type ClaimState = 'registered' | 'waiting' | 'offline' | 'none' | 'expired' | 'pc_limit' | 'used' | 'failed';
export interface ClaimAnswer { state: ClaimState; waitMs: number }

export const freeRegistrationApi = {
  /** Where this PC stands; `offline` (this PC's code for the way without internet) only for an admin. */
  view: () => request<FreeRegistrationView & { offline: OfflineCode | null }>('GET', '/api/plan/free-registration'),
  start: () => request<StartAnswer>('POST', '/api/plan/free-registration/start', {}),
  /** asked every few seconds while the card waits: no busy bar for it */
  claim: () => requestQuietly<ClaimAnswer>('POST', '/api/plan/free-registration/claim', {}),
  cancel: () => requestQuietly<{ ok: true }>('POST', '/api/plan/free-registration/cancel', {}),
  enter: (document: string) => request<{ id: string; issued: string }>('POST', '/api/plan/free-registration/document', { document })
};

/** The portal, exactly: the only site the registration ever opens. */
const PORTAL_HOST = 'my.qasaerp.com';

/**
 * The address the browser opens to register: https://my.qasaerp.com/free?r=<64 hex> and nothing else in it. The app's
 * own server makes it; the page still opens no other address, whatever a server (an office PC's, say) answers.
 */
export function isRegistrationUrl(target: unknown): target is string {
  if (typeof target !== 'string') return false;
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return false;
  }
  return url.protocol === 'https:' && url.hostname === PORTAL_HOST && url.port === '' && url.username === '' && url.password === ''
    && url.pathname === '/free' && url.hash === '' && /^\?r=[0-9a-f]{64}$/.test(url.search);
}

/** The address of the way without internet (in the QR code): everything after the "#", which no server is sent. */
export function isOfflineRegistrationUrl(target: unknown): target is string {
  if (typeof target !== 'string') return false;
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return false;
  }
  return url.protocol === 'https:' && url.hostname === PORTAL_HOST && url.port === '' && url.username === '' && url.password === ''
    && url.pathname === '/free' && url.search === '' && /^#m=[0-9a-f]{32}&c=[0-9A-F]{8}$/.test(url.hash);
}

/** A check code as people read it: "ABCD-1234". Anything else is not shown. */
export const isCheckCode = (value: unknown): value is string => typeof value === 'string' && /^[0-9A-F]{4}-[0-9A-F]{4}$/.test(value);

/** How long the card waits before it asks again: what the server says, never under a second or over five minutes. */
export function nextAskMs(answer: Pick<ClaimAnswer, 'waitMs'>): number {
  const ms = Number(answer.waitMs);
  return Math.min(300_000, Math.max(1000, Number.isFinite(ms) ? ms : 3000));
}

/** Whether the card goes on asking after this answer. */
export const stillWaiting = (state: ClaimState): boolean => state === 'waiting' || state === 'offline';

export type FreeBar =
  /** the company can only be viewed until the PC is registered */
  | { kind: 'viewOnly' }
  /** the same, on a PC that can't be told: it can't register until Qasa is installed again */
  | { kind: 'viewOnlyPc' }
  /** past the deadline, a till shift still open: selling goes on until it is closed, at the latest `until` */
  | { kind: 'shift'; until: string }
  /** a friendly note with the date (every day for a company that had books, the last 20 for a new one), put away for the day */
  | { kind: 'notice'; deadline: string }
  /** the same note, with the days of use left instead of the date (they will run out before it) */
  | { kind: 'noticeDays'; daysLeft: number }
  /** this PC can't be told any more, on books that know a PC: nothing is restricted yet, the admin is told what to do and the days of use left */
  | { kind: 'pc'; daysLeft: number }
  /** the PC's date is set too early: nothing is restricted yet, the admin is told, with the days of use left when they are counted */
  | { kind: 'clock'; daysLeft: number | null }
  | null;

/**
 * The one bar the registration shows over the pages, or none. Never two: a company past the plan's company limit has
 * that bar instead (registering would not lift it). The notice and the clock warning are the admin's (who can act on
 * them), not on the Plans page (its card says it) and not again on a day they were put away; view only is told to
 * everyone at the PC, on every page, and can't be put away.
 */
export function freeRegistrationBar(
  registration: FreeRegistrationView | null | undefined,
  o: { admin: boolean; page: string; today: string; hiddenOn: string | null; companyLimit: boolean }
): FreeBar {
  if (!registration || o.companyLimit) return null;
  if (registration.viewOnly) return { kind: registration.problem === 'pc' ? 'viewOnlyPc' : 'viewOnly' };
  if (registration.state === 'due' && registration.shiftOpenUntil) return { kind: 'shift', until: registration.shiftOpenUntil };
  if (!o.admin || o.page === 'plans' || o.hiddenOn === o.today) return null;
  const useDays = daysOf(registration.useDaysLeft);
  if (registration.state === 'notice' && useDays !== null) return { kind: 'noticeDays', daysLeft: useDays };
  if (registration.state === 'notice' && registration.deadline) return { kind: 'notice', deadline: registration.deadline };
  const pcDays = daysOf(registration.pcDaysLeft);
  if (registration.state === 'unchecked' && registration.problem === 'pc' && pcDays !== null) return { kind: 'pc', daysLeft: pcDays };
  if (registration.state === 'unchecked' && registration.problem === 'clock') return { kind: 'clock', daysLeft: clockDaysLeft(registration) };
  return null;
}

/** The note opens as a window too on each of this many last days (the last day itself is one of them). */
export const POPUP_LAST_DAYS = 3;

/** What the window says: the date (or the days of use left, as the bar does), and whether these are the last days. */
export type FreePopup = { deadline: string; daysLeft: null; last: boolean } | { deadline: null; daysLeft: number; last: boolean };

/**
 * Whether the friendly note opens as a window as well, over the page that just opened: once, the first time this PC
 * shows the note, and once a day on the last 3 days. The bar is easy to pass over for a month, and what follows it is a
 * shop that can't sell. Only where the bar shows its note (so: the admin, not on the Plans page, not on a day it was
 * put away), and never on the till, where it would stand in the way of a sale. View only has its bar on every page.
 */
export function freeRegistrationPopup(
  registration: FreeRegistrationView | null | undefined,
  o: { admin: boolean; page: string; today: string; hiddenOn: string | null; shownOn: string | null }
): FreePopup | null {
  if (sellingPage(o.page)) return null;
  const bar = freeRegistrationBar(registration, { ...o, companyLimit: false });
  if (bar?.kind !== 'notice' && bar?.kind !== 'noticeDays') return null;
  const left = bar.kind === 'noticeDays' ? bar.daysLeft : daysBetween(o.today, bar.deadline) + 1;
  const last = left <= POPUP_LAST_DAYS;
  if (o.shownOn !== null && (!last || o.shownOn === o.today)) return null;
  return bar.kind === 'noticeDays' ? { deadline: null, daysLeft: bar.daysLeft, last } : { deadline: bar.deadline, daysLeft: null, last };
}

/** The days of use left while the PC's date only warns: a whole number from 1, else none is shown. */
export function clockDaysLeft(registration: Pick<FreeRegistrationView, 'clockDaysLeft'>): number | null {
  return daysOf(registration.clockDaysLeft);
}

/** A count of days as the screens show one: a whole number from 1, else nothing. */
export function daysOf(n: unknown): number | null {
  return typeof n === 'number' && Number.isInteger(n) && n > 0 && n < 1000 ? n : null;
}

/** Whether the Plans page shows the registration card at all: only where a registration exists or can be asked for. */
export function showsRegistrationCard(registration: FreeRegistrationView | null | undefined): boolean {
  return !!registration && registration.state !== 'off' && registration.state !== 'not_needed';
}

const HIDDEN_KEY = 'qasa.freeRegistration.later';
export function noticeHiddenOn(): string | null {
  try { return localStorage.getItem(HIDDEN_KEY); } catch { return null; }
}
export function hideNoticeFor(day: string): void {
  try { localStorage.setItem(HIDDEN_KEY, day); } catch { /* shown again next time */ }
}

const POPUP_KEY = 'qasa.freeRegistration.popup';
/** kept here too: where nothing can be stored the window still opens once, not on every page */
let popupDay: string | null = null;
/** The last day somebody saw the window and closed it on this PC, or null when nobody did. */
export function popupShownOn(): string | null {
  // (what this run of the app knows comes first: a full storage may still hold an older day)
  if (popupDay !== null) return popupDay;
  try { return localStorage.getItem(POPUP_KEY); } catch { return null; }
}
export function notePopupShown(day: string): void {
  popupDay = day;
  try { localStorage.setItem(POPUP_KEY, day); } catch { /* popupDay holds it until the app closes */ }
}

/**
 * "Register with Google" was pressed in the window: the card on the Plans page starts by itself when it opens, within
 * a few seconds of the press (a page that kept the person where they were must not start it later on).
 */
const BEGIN_WITHIN_MS = 10_000;
let beginPressed = 0;
export function askCardToBegin(now = Date.now()): void { beginPressed = now; }
export function takeCardBegin(now = Date.now()): boolean {
  const fresh = beginPressed > 0 && now >= beginPressed && now - beginPressed < BEGIN_WITHIN_MS;
  beginPressed = 0;
  return fresh;
}

/** The registration text out of what was pasted or read from a file: at most what the server takes. */
export const MAX_DOCUMENT = 8000;
