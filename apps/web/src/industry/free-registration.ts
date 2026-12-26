import { request, requestQuietly, type PlanStatus } from '../api.ts';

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

/** The registration text out of what was pasted or read from a file: at most what the server takes. */
export const MAX_DOCUMENT = 8000;
