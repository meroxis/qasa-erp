import { expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { makeI18n, type Key } from './i18n.ts';
import { asksBusinessType } from './industry/CompanyViewOnly.tsx';
import { FREE_REGISTRATION_TEXT } from './i18n/free-registration.ts';
import {
  askCardToBegin, clockDaysLeft, freeRegistrationBar, freeRegistrationPopup, isCheckCode, isOfflineRegistrationUrl, isRegistrationUrl, nextAskMs, notePopupShown, popupShownOn,
  showsRegistrationCard, stillWaiting, takeCardBegin, type FreeRegistrationView
} from './industry/free-registration.ts';

// The Free plan's registration of this PC on the screens: which bar shows (never two), what the Plans page's card
// offers in each state, which addresses the page may open, and the texts in Arabic, English and Kurdish.

const LANGS = ['ar', 'en', 'ku'] as const;
const i18nOf = (l: (typeof LANGS)[number]) => makeI18n(l, 'western', () => {}, () => {});
const view = (patch: Partial<FreeRegistrationView>): FreeRegistrationView => ({
  state: 'early', problem: null, deadline: '2027-03-10', noticeFrom: '2027-02-18', registration: null, viewOnly: false, shiftOpenUntil: null, ...patch
});
const at = { admin: true, page: 'home', today: '2027-03-01', hiddenOn: null, companyLimit: false };

it('shows one bar at most, and none before the last 20 days, once registered, or where nothing is asked', () => {
  for (const state of ['off', 'registered', 'not_needed', 'early'] as const) expect(freeRegistrationBar(view({ state }), at), state).toBeNull();
  expect(freeRegistrationBar(null, at)).toBeNull();
  // a server from before the registration existed leaves it out of the plan
  expect(freeRegistrationBar(undefined, at)).toBeNull();
  expect(freeRegistrationBar(view({ state: 'unchecked', problem: 'pc' }), at)).toBeNull();
});

it('shows the friendly note with the date to the admin, away from the Plans page, and lets it be put away for the day', () => {
  const notice = view({ state: 'notice' });
  expect(freeRegistrationBar(notice, at)).toEqual({ kind: 'notice', deadline: '2027-03-10' });
  expect(freeRegistrationBar(notice, { ...at, admin: false })).toBeNull();
  expect(freeRegistrationBar(notice, { ...at, page: 'plans' })).toBeNull();
  expect(freeRegistrationBar(notice, { ...at, hiddenOn: '2027-03-01' })).toBeNull();
  // back the next day
  expect(freeRegistrationBar(notice, { ...at, hiddenOn: '2027-02-28' })).toEqual({ kind: 'notice', deadline: '2027-03-10' });
  expect(freeRegistrationBar(view({ state: 'unchecked', problem: 'clock' }), at)).toEqual({ kind: 'clock', daysLeft: null });
  expect(freeRegistrationBar(view({ state: 'unchecked', problem: 'clock' }), { ...at, hiddenOn: '2027-03-01' })).toBeNull();
});

it('opens the note as a window once, the first time it shows, and once a day on the last 3 days', () => {
  const notice = view({ state: 'notice', deadline: '2027-03-31', noticeFrom: '2027-03-01' });
  const o = { admin: true, page: 'home', today: '2027-03-01', hiddenOn: null, shownOn: null };
  expect(freeRegistrationPopup(notice, o)).toEqual({ deadline: '2027-03-31', daysLeft: null, last: false });
  // every day of the 31, opened once on each day the app is used: which days show it
  const days: string[] = [];
  let shownOn: string | null = null;
  for (let day = 1; day <= 31; day += 1) {
    const today = `2027-03-${String(day).padStart(2, '0')}`;
    for (const page of ['home', 'invoices', 'home']) {
      if (freeRegistrationPopup(notice, { ...o, today, page, shownOn })) { days.push(today); shownOn = today; }
    }
  }
  expect(days).toEqual(['2027-03-01', '2027-03-29', '2027-03-30', '2027-03-31']);
  expect(freeRegistrationPopup(notice, { ...o, today: '2027-03-29', shownOn: '2027-03-01' })).toEqual({ deadline: '2027-03-31', daysLeft: null, last: true });
  // first shown on one of the last days: not twice on that day
  expect(freeRegistrationPopup(notice, { ...o, today: '2027-03-30', shownOn: '2027-03-30' })).toBeNull();
  // the days of use left decide where they are what is shown
  expect(freeRegistrationPopup(view({ state: 'notice', deadline: '2027-03-31', useDaysLeft: 3 }), { ...o, shownOn: '2027-02-20' })).toEqual({ deadline: null, daysLeft: 3, last: true });
  expect(freeRegistrationPopup(view({ state: 'notice', deadline: '2027-03-31', useDaysLeft: 4 }), { ...o, shownOn: '2027-02-20' })).toBeNull();
});

it('never opens that window on the till, for anybody but the admin, on the Plans page, on a day the note was put away, or without a note', () => {
  const o = { admin: true, page: 'home', today: '2027-03-09', hiddenOn: null, shownOn: null };
  const notice = view({ state: 'notice' });
  expect(freeRegistrationPopup(notice, o)).not.toBeNull();
  for (const not of [{ page: 'pos' }, { page: 'restaurant' }, { page: 'restaurant-order' }, { page: 'kitchen' }, { page: 'plans' }, { admin: false }, { hiddenOn: '2027-03-09' }]) expect(freeRegistrationPopup(notice, { ...o, ...not }), JSON.stringify(not)).toBeNull();
  for (const state of ['off', 'registered', 'not_needed', 'early'] as const) expect(freeRegistrationPopup(view({ state }), o), state).toBeNull();
  // view only and an open shift have their own bars, on every page; a wrong date and a PC that can't be told are no reason to register now
  for (const patch of [{ state: 'due', viewOnly: true }, { state: 'due', shiftOpenUntil: '2027-03-12T00:00:00.000Z' }, { state: 'unchecked', problem: 'clock', clockDaysLeft: 2 }, { state: 'unchecked', problem: 'pc', pcDaysLeft: 2 }] as const) {
    expect(freeRegistrationPopup(view(patch), o), JSON.stringify(patch)).toBeNull();
  }
  expect(freeRegistrationPopup(undefined, o)).toBeNull();
});

it('remembers that the window was shown even where nothing can be stored, and starts the card only right after the press', () => {
  // (no localStorage in this test at all: the day is still held until the app closes)
  expect(popupShownOn()).toBeNull();
  notePopupShown('2027-03-01');
  expect(popupShownOn()).toBe('2027-03-01');
  // a full storage that still holds an older day does not bring it back on every page
  vi.stubGlobal('localStorage', { getItem: () => '2027-02-01', setItem: () => { throw new Error('full'); } });
  notePopupShown('2027-03-02');
  expect(popupShownOn()).toBe('2027-03-02');
  vi.unstubAllGlobals();
  expect(takeCardBegin()).toBe(false);
  askCardToBegin(1_000);
  expect(takeCardBegin(1_500)).toBe(true);
  // once only, and not minutes later on another visit to the page
  expect(takeCardBegin(1_600)).toBe(false);
  askCardToBegin(1_000);
  expect(takeCardBegin(60_000)).toBe(false);
  expect(takeCardBegin(1_500)).toBe(false);
});

it('shows the note on every day of a company that already had books: from the first day, not the last 20', () => {
  // the server says 'notice' from the first day for such a company (noticeFrom is its first day)
  const first = view({ state: 'notice', deadline: '2027-03-31', noticeFrom: '2027-03-01' });
  expect(freeRegistrationBar(first, at)).toEqual({ kind: 'notice', deadline: '2027-03-31' });
  for (const today of ['2027-03-01', '2027-03-15', '2027-03-31']) expect(freeRegistrationBar(first, { ...at, today })).toEqual({ kind: 'notice', deadline: '2027-03-31' });
  // put away for the day, back the next
  expect(freeRegistrationBar(first, { ...at, hiddenOn: '2027-03-01' })).toBeNull();
  expect(freeRegistrationBar(first, { ...at, today: '2027-03-02', hiddenOn: '2027-03-01' })).toEqual({ kind: 'notice', deadline: '2027-03-31' });
});

it('says when the PC\'s date is set too early, with the days of use left, and that registering puts it right', () => {
  const warned = view({ state: 'unchecked', problem: 'clock', clockDaysLeft: 7 });
  expect(freeRegistrationBar(warned, at)).toEqual({ kind: 'clock', daysLeft: 7 });
  expect(freeRegistrationBar(warned, { ...at, admin: false })).toBeNull();
  // a number that is no count of days is not shown
  for (const bad of [0, -1, 1.5, 5000, Number.NaN, '7' as unknown as number, undefined]) {
    expect(freeRegistrationBar(view({ state: 'unchecked', problem: 'clock', clockDaysLeft: bad as number }), at), String(bad)).toEqual({ kind: 'clock', daysLeft: null });
  }
  expect(clockDaysLeft({ clockDaysLeft: 3 })).toBe(3);
  // past that time the company is view only, like any other that waits for its registration
  expect(freeRegistrationBar(view({ state: 'due', problem: 'clock', viewOnly: true }), { ...at, admin: false })).toEqual({ kind: 'viewOnly' });
  for (const l of LANGS) {
    const i18n = i18nOf(l);
    expect(i18n.t('fr_clockDays', { n: 7 })).toContain('7');
    expect(i18n.t('fr_clockDays', { n: 7 })).not.toContain('{n}');
  }
  const en = i18nOf('en');
  expect(en.t('fr_clockDays', { n: 7 })).toMatch(/Set the PC’s date and time right.*register this PC now.*free.*without internet.*Days of use left: 7/);
  expect(en.t('fr_clockDue')).toMatch(/view only.*date is set too early.*Register this PC.*Nothing was deleted/);
  // only the text without a count still says nothing is restricted meanwhile
  expect(en.t('fr_clock')).toContain('Nothing is restricted meanwhile');
});

it('quotes the website\'s button exactly as the website writes it, in each language', () => {
  expect(i18nOf('ar').t('fr_googleHint')).toContain('«استخدام قاصة على هذا الحاسوب»');
  expect(i18nOf('ku').t('fr_googleHint')).toContain('«بەکارهێنانی قاسە لەسەر ئەم کۆمپیوتەرە»');
  expect(i18nOf('en').t('fr_googleHint')).toContain('“Use Qasa on this PC”');
  expect(i18nOf('ku').t('fr_check')).toBe('کۆدی پشکنین');
});

it('tells everyone at the PC that the company is view only, on every page, and that can\'t be put away', () => {
  const due = view({ state: 'due', viewOnly: true });
  for (const o of [at, { ...at, admin: false }, { ...at, page: 'plans' }, { ...at, hiddenOn: '2027-03-01' }]) expect(freeRegistrationBar(due, o)).toEqual({ kind: 'viewOnly' });
  // a till shift still open: selling goes on, and the bar says until when
  const shift = view({ state: 'due', shiftOpenUntil: '2027-03-12T00:00:00.000Z' });
  expect(freeRegistrationBar(shift, { ...at, admin: false, hiddenOn: '2027-03-01' })).toEqual({ kind: 'shift', until: '2027-03-12T00:00:00.000Z' });
  // a company past the plan's company limit has that bar, and only that one
  expect(freeRegistrationBar(due, { ...at, companyLimit: true })).toBeNull();
  expect(freeRegistrationBar(shift, { ...at, companyLimit: true })).toBeNull();
});

it('shows the card only where a registration exists or can be asked for', () => {
  expect(showsRegistrationCard(undefined)).toBe(false);
  expect(showsRegistrationCard(view({ state: 'off' }))).toBe(false);
  expect(showsRegistrationCard(view({ state: 'not_needed' }))).toBe(false);
  for (const state of ['registered', 'unchecked', 'early', 'notice', 'due'] as const) expect(showsRegistrationCard(view({ state })), state).toBe(true);
});

it('opens only the portal\'s registration page, with a request id and nothing else in the address', () => {
  const rid = 'a1'.repeat(32);
  expect(isRegistrationUrl(`https://my.qasaerp.com/free?r=${rid}`)).toBe(true);
  for (const bad of [
    `http://my.qasaerp.com/free?r=${rid}`, `https://my.qasaerp.com.evil.example/free?r=${rid}`, `https://evil.example/free?r=${rid}`, `https://my.qasaerp.com:8443/free?r=${rid}`,
    `https://user@my.qasaerp.com/free?r=${rid}`, `https://my.qasaerp.com/free/x?r=${rid}`, `https://my.qasaerp.com/login?r=${rid}`, `https://my.qasaerp.com/free?r=${rid}&next=//evil.example`,
    `https://my.qasaerp.com/free?r=${rid.slice(2)}`, `https://my.qasaerp.com/free?r=${rid.toUpperCase()}`, `https://my.qasaerp.com/free?r=${rid}#m=x`, `https://my.qasaerp.com/free?s=${rid}`,
    `javascript:alert(1)//my.qasaerp.com/free?r=${rid}`, 'https://my.qasaerp.com/free', '', null, 7
  ]) expect(isRegistrationUrl(bad), String(bad)).toBe(false);
  const m = '0f'.repeat(16);
  expect(isOfflineRegistrationUrl(`https://my.qasaerp.com/free#m=${m}&c=ABCD1234`)).toBe(true);
  for (const bad of [`https://my.qasaerp.com/free?m=${m}&c=ABCD1234`, `https://my.qasaerp.com/free?x=1#m=${m}&c=ABCD1234`, `https://evil.example/free#m=${m}&c=ABCD1234`,
    `https://my.qasaerp.com/free#m=${m}`, `https://my.qasaerp.com/free#m=${m}&c=abcd1234`, `http://my.qasaerp.com/free#m=${m}&c=ABCD1234`, null]) {
    expect(isOfflineRegistrationUrl(bad), String(bad)).toBe(false);
  }
  expect(isCheckCode('ABCD-1234')).toBe(true);
  for (const bad of ['abcd-1234', 'ABCD1234', 'ABCD-12345', 'GHIJ-1234', '<b>AB-12</b>', null]) expect(isCheckCode(bad), String(bad)).toBe(false);
});

it('asks again as often as the server says, never faster than once a second, and stops when there is nothing to wait for', () => {
  expect(nextAskMs({ waitMs: 3000 })).toBe(3000);
  expect(nextAskMs({ waitMs: 0 })).toBe(1000);
  expect(nextAskMs({ waitMs: -5 })).toBe(1000);
  expect(nextAskMs({ waitMs: 90_000 })).toBe(90_000);
  expect(nextAskMs({ waitMs: 86_400_000 })).toBe(300_000);
  expect(nextAskMs({ waitMs: Number.NaN })).toBe(3000);
  expect(nextAskMs({ waitMs: 'soon' as unknown as number })).toBe(3000);
  expect(['waiting', 'offline'].map((s) => stillWaiting(s as 'waiting'))).toEqual([true, true]);
  expect((['registered', 'none', 'expired', 'pc_limit', 'used', 'failed'] as const).map(stillWaiting)).toEqual([false, false, false, false, false, false]);
});

it('says every text in Arabic, English and Kurdish, with the same blanks in each', () => {
  const blanks = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  for (const [key, texts] of Object.entries(FREE_REGISTRATION_TEXT)) {
    expect(texts, key).toHaveLength(3);
    expect(new Set(texts).size, key).toBe(3);
    for (const text of texts) expect(text.trim().length, key).toBeGreaterThan(3);
    expect(blanks(texts[0]), key).toEqual(blanks(texts[1]));
    expect(blanks(texts[2]), key).toEqual(blanks(texts[1]));
    // Arabic and Kurdish are written in their own letters, English in its own
    expect(texts[0], key).toMatch(/[\u0600-\u06FF]/);
    expect(texts[2], key).toMatch(/[\u0600-\u06FF]/);
    expect(texts[1], key).not.toMatch(/[\u0600-\u06FF]/);
  }
  for (const l of LANGS) {
    const i18n = i18nOf(l);
    expect(i18n.t('fr_deadline', { d: i18n.date('2027-03-10') })).not.toContain('{d}');
    expect(i18n.t('fr_registeredHelp', { id: 'QF-2027-000001', d: i18n.date('2027-01-10') })).toContain('QF-2027-000001');
  }
});

it('is honest about what is sent, and never says the books are locked or deleted', () => {
  const en = i18nOf('en');
  expect(en.t('fr_sent')).toMatch(/hashed id of this PC/);
  expect(en.t('fr_sent')).toMatch(/version/);
  expect(en.t('fr_sent')).toMatch(/name and email/);
  // the books may be on the company's own database server or in its cloud backup, so "never leave this PC" was not true
  expect(en.t('fr_sent')).toContain('Your books are kept on your own PCs or your own database server, and Meroxis cannot read them.');
  for (const lang of ['ar', 'en', 'ku'] as const) expect(i18nOf(lang).t('lg_privacyNote').length).toBeGreaterThan(20);
  for (const lang of ['ar', 'en', 'ku'] as const) expect(i18nOf(lang).t('fr_sent')).toContain(i18nOf(lang).t('lg_privacyNote'));
  expect(en.t('fr_intro')).toMatch(/free/);
  expect(en.t('fr_intro')).toMatch(/never needs the internet/);
  expect(en.t('fr_due')).toMatch(/viewed, printed, exported and backed up/);
  expect(en.t('fr_due')).toMatch(/Nothing was deleted/);
  expect(en.t('fr_checkHelp')).toMatch(/same code/);
  // the refusal names the registration, not the number of companies
  expect(en.t('err_free_registration_required')).toMatch(/isn’t registered/);
  expect(en.t('err_free_registration_required')).not.toMatch(/company limit/);
  for (const l of LANGS) {
    const i18n = i18nOf(l);
    for (const key of ['err_free_registration_required', 'err_free_registration_invalid', 'err_free_registration_other_pc', 'err_free_registration_pc_unknown', 'err_free_registration_off'] as Key[]) {
      expect(i18n.t(key), `${l} ${key}`).not.toBe(key);
    }
  }
  // texts that were true before and would not be now
  expect(en.t('v_onePc')).toBe('One PC, free registration');
  expect(en.t('trialHelp')).toMatch(/register this PC once, free/);
  for (const l of ['ar', 'ku'] as const) expect(i18nOf(l).t('trialHelp')).not.toBe(en.t('trialHelp'));
});

// ——— the screens, rendered without a browser: hooks are simple stand-ins and the tree is walked as plain elements ———

const shown = vi.hoisted(() => ({
  plan: null as unknown, permissions: ['admin'] as string[] | undefined, companyLimit: false, hiddenOn: null as string | null
}));
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useState: <T,>(initial: T | (() => T)) => [typeof initial === 'function' ? (initial as () => T)() : initial, () => {}],
  useEffect: () => {}, useMemo: <T,>(make: () => T) => make(), useRef: <T,>(value: T) => ({ current: value })
}));
vi.mock('./i18n.ts', async (original) => {
  const real = await original<typeof import('./i18n.ts')>();
  return { ...real, useI18n: () => real.makeI18n('en', 'western', () => {}, () => {}) };
});
vi.mock('./components.tsx', () => ({
  ErrorBox: 'ErrorBox', Icon: 'Icon', Modal: 'Modal', useToast: () => () => {},
  useData: () => ({ plan: shown.plan, permissions: shown.permissions, reloadPlan: async () => {} }),
  useLoad: () => ({ data: { viewOnly: shown.companyLimit } })
}));
const went = vi.hoisted(() => [] as string[]);
vi.mock('./router.ts', () => ({ href: (s: string) => `#/${s}`, go: (s: string) => { went.push(s); } }));
vi.mock('./industry/companies-api.ts', () => ({ canSwitchCompanies: () => true, companiesApi: { state: async () => ({ viewOnly: false }) } }));
vi.mock('./industry/free-registration.ts', async (original) => ({
  ...(await original<typeof import('./industry/free-registration.ts')>()), noticeHiddenOn: () => shown.hiddenOn, hideNoticeFor: () => {}
}));
vi.mock('@qasa/core', async (original) => ({ ...(await original<typeof import('@qasa/core')>()), todayIso: () => '2027-03-01' }));

const { FreeRegistrationBar, FreeRegistrationCard, FreeRegistrationWindow } = await import('./industry/FreeRegistration.tsx');

type Node = ReactElement<Record<string, unknown>>;
function flatten(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(flatten);
  if (!value || typeof value !== 'object' || !('props' in value)) return [];
  const node = value as Node;
  return [node, ...flatten(node.props.children)];
}
/** Renders components of this file's own (the card's second way) where the tree names them. */
function tree(value: unknown): Node[] {
  return flatten(value).flatMap((n) => (typeof n.type === 'function' ? [n, ...tree((n.type as (props: unknown) => unknown)(n.props))] : [n]));
}
const text = (nodes: Node[]) => JSON.stringify(nodes.map((n) => n.props.children));
const planWith = (patch: Partial<FreeRegistrationView>) => ({ plan: 'free', source: 'free', freeRegistration: view(patch) });

it('the card: one big button, the deadline with its date, what is sent, and the second way without internet', () => {
  shown.plan = planWith({ state: 'notice' });
  shown.permissions = ['admin'];
  const nodes = tree(FreeRegistrationCard());
  const buttons = nodes.filter((n) => n.type === 'button');
  expect(buttons).toHaveLength(1);
  expect(text(buttons)).toContain('Register with Google');
  expect(text(nodes)).toContain('Register this PC, free');
  expect(text(nodes)).toContain('Please register by');
  expect(text(nodes)).toContain('2027');
  expect(text(nodes)).toContain('hashed id of this PC');
  expect(nodes.filter((n) => n.type === 'details')).toHaveLength(1);
  expect(text(nodes)).toContain('This PC has no internet');
  // nothing waits before the button is pressed: no check code, no secret, no link
  expect(nodes.filter((n) => n.type === 'a')).toHaveLength(0);
});

it('the card: past the deadline says view only and nothing deleted; registered says so, with no button left', () => {
  shown.plan = planWith({ state: 'due', viewOnly: true });
  const due = tree(FreeRegistrationCard());
  expect(text(due)).toContain('The time to register ended on');
  expect(text(due)).toContain('Nothing was deleted');
  expect(due.filter((n) => n.type === 'button')).toHaveLength(1);
  shown.plan = planWith({ state: 'registered', deadline: null, noticeFrom: null, registration: { id: 'QF-2027-000042', issued: '2027-01-10' } });
  const done = tree(FreeRegistrationCard());
  expect(text(done)).toContain('This PC is registered');
  expect(text(done)).toContain('QF-2027-000042');
  expect(done.filter((n) => n.type === 'button' || n.type === 'details' || n.type === 'textarea')).toHaveLength(0);
});

it('the card: only an admin registers; a PC that can\'t be told is asked nothing; a licensed PC and the demo see no card', () => {
  shown.plan = planWith({ state: 'notice' });
  shown.permissions = ['sales'];
  const other = tree(FreeRegistrationCard());
  expect(text(other)).toContain('Only an admin can register this PC');
  expect(other.filter((n) => n.type === 'button' || n.type === 'details')).toHaveLength(0);
  shown.permissions = ['admin'];
  shown.plan = planWith({ state: 'unchecked', problem: 'pc', deadline: null, noticeFrom: null });
  const unknown = tree(FreeRegistrationCard());
  expect(text(unknown)).toContain('can’t tell which PC this is');
  expect(unknown.filter((n) => n.type === 'button' || n.type === 'details')).toHaveLength(0);
  shown.plan = planWith({ state: 'unchecked', problem: 'clock' });
  expect(text(tree(FreeRegistrationCard()))).toContain('date looks wrong (it is set too early)');
  // with the days of use left when they are counted, and the way to register stays on the card
  shown.plan = planWith({ state: 'unchecked', problem: 'clock', clockDaysLeft: 5 });
  const warned = tree(FreeRegistrationCard());
  expect(text(warned)).toContain('Days of use left: 5');
  expect(text(warned.filter((n) => n.type === 'button'))).toContain('Register with Google');
  // view only because of the date: said as what it is, never as a date that has passed
  shown.plan = planWith({ state: 'due', problem: 'clock', viewOnly: true });
  const late = tree(FreeRegistrationCard());
  expect(text(late)).toContain('this PC’s date is set too early');
  expect(text(late)).not.toContain('The time to register ended on');
  expect(text(late.filter((n) => n.type === 'button'))).toContain('Register with Google');
  for (const state of ['off', 'not_needed'] as const) {
    shown.plan = planWith({ state });
    expect(FreeRegistrationCard()).toBeNull();
  }
  shown.plan = { plan: 'free', source: 'free' };
  expect(FreeRegistrationCard()).toBeNull();
  shown.plan = null;
  expect(FreeRegistrationCard()).toBeNull();
});

it('the bar: view only with the way to register for the admin, and "ask your admin" for the others', () => {
  shown.plan = planWith({ state: 'due', viewOnly: true });
  shown.companyLimit = false;
  const admin = flatten(FreeRegistrationBar({ admin: true, page: 'home' }));
  expect(text(admin)).toContain('view only until this PC is registered');
  expect(admin.filter((n) => n.type === 'a').map((a) => a.props.href)).toEqual(['#/plans']);
  expect(admin.filter((n) => n.type === 'button')).toHaveLength(0);
  const cashier = flatten(FreeRegistrationBar({ admin: false, page: 'pos' }));
  expect(text(cashier)).toContain('Ask your admin');
  expect(cashier.filter((n) => n.type === 'a')).toHaveLength(0);
  // the company limit's bar shows instead: never two bars
  shown.companyLimit = true;
  expect(FreeRegistrationBar({ admin: true, page: 'home' })).toBeNull();
  shown.companyLimit = false;
});

it('the bar: the note has the date and can be put away for the day', () => {
  shown.plan = planWith({ state: 'notice' });
  shown.hiddenOn = null;
  const nodes = flatten(FreeRegistrationBar({ admin: true, page: 'home' }));
  expect(text(nodes)).toContain('Please register this PC, free, by');
  expect(nodes.filter((n) => n.type === 'button')).toHaveLength(1);
  expect(text(nodes.filter((n) => n.type === 'button'))).toContain('Remind me tomorrow');
  shown.hiddenOn = '2027-03-01';
  expect(FreeRegistrationBar({ admin: true, page: 'home' })).toBeNull();
  shown.hiddenOn = null;
  expect(FreeRegistrationBar({ admin: false, page: 'home' })).toBeNull();
  shown.plan = planWith({ state: 'early' });
  expect(FreeRegistrationBar({ admin: true, page: 'home' })).toBeNull();
});

it('the window: the date, "Register with Google" that goes on to the card by itself, and "Later"', () => {
  let closed = 0;
  const nodes = flatten(FreeRegistrationWindow({ popup: { deadline: '2027-03-31', daysLeft: null, last: false }, onClose: () => { closed += 1; } }));
  expect(nodes[0]!.props.title).toBe('Register this PC, free');
  expect(text(nodes)).toContain('Please register by');
  expect(text(nodes)).toContain('Nothing is ever deleted');
  // what is sent is said before the button is pressed, as on the card
  expect(text(nodes)).toContain('hashed id of this PC');
  // a press beside it does not close it: it opens by itself, maybe under a click
  expect(nodes[0]!.props.stay).toBe(true);
  const buttons = nodes.filter((n) => n.type === 'button');
  expect(buttons).toHaveLength(2);
  // the second click of a double click on what was there before: nothing is pressed
  for (const b of buttons) (b.props.onClick as () => void)();
  expect([closed, went.length, takeCardBegin()]).toEqual([0, 0, false]);
  const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 600);
  expect(text(buttons)).toContain('Later');
  (buttons[1]!.props.onClick as () => void)();
  expect([closed, went.length, takeCardBegin()]).toEqual([1, 0, false]);
  (buttons[0]!.props.onClick as () => void)();
  expect([closed, went, takeCardBegin()]).toEqual([2, ['plans'], true]);
  clock.mockRestore();
  // on the last days in the warning's colour; with the days of use left where those count
  expect(flatten(FreeRegistrationWindow({ popup: { deadline: '2027-03-31', daysLeft: null, last: true }, onClose: () => {} })).some((n) => n.props.className === 'alert warn')).toBe(true);
  expect(text(flatten(FreeRegistrationWindow({ popup: { deadline: null, daysLeft: 2, last: true }, onClose: () => {} })))).toContain('Days of use left: 2');
});

it('says the days of use left instead of the date when they will run out before it', () => {
  const counted = view({ state: 'notice', useDaysLeft: 4 });
  expect(freeRegistrationBar(counted, at)).toEqual({ kind: 'noticeDays', daysLeft: 4 });
  expect(freeRegistrationBar(counted, { ...at, admin: false })).toBeNull();
  expect(freeRegistrationBar(counted, { ...at, hiddenOn: '2027-03-01' })).toBeNull();
  // the date decides for everybody else, and a number that is no count of days is not shown
  for (const none of [null, undefined, 0, -2, 2.5, 4000]) {
    expect(freeRegistrationBar(view({ state: 'notice', useDaysLeft: none as number }), at), String(none)).toEqual({ kind: 'notice', deadline: '2027-03-10' });
  }
  for (const l of LANGS) {
    const { t } = i18nOf(l);
    for (const key of ['fr_barNoticeDays', 'fr_deadlineDays'] as Key[]) {
      expect(t(key, { n: 4 }), `${l} ${key}`).toContain('4');
      expect(t(key, { n: 4 })).not.toContain('{');
    }
  }
});

it('tells a PC that can no longer be told what to do and how many days of use are left, and never offers it a registration it can\'t make', () => {
  // books that know no PC: nothing is asked, no bar (as before)
  expect(freeRegistrationBar(view({ state: 'unchecked', problem: 'pc', pcDaysLeft: null }), at)).toBeNull();
  const told = view({ state: 'unchecked', problem: 'pc', pcDaysLeft: 7, deadline: null });
  expect(freeRegistrationBar(told, at)).toEqual({ kind: 'pc', daysLeft: 7 });
  expect(freeRegistrationBar(told, { ...at, admin: false })).toBeNull();
  expect(freeRegistrationBar(told, { ...at, page: 'plans' })).toBeNull();
  // past its days: view only, told to everyone, with what lifts it (installing again, then registering)
  const due = view({ state: 'due', problem: 'pc', viewOnly: true, deadline: null });
  expect(freeRegistrationBar(due, { ...at, admin: false, page: 'plans', hiddenOn: '2027-03-01' })).toEqual({ kind: 'viewOnlyPc' });
  expect(freeRegistrationBar(due, { ...at, companyLimit: true })).toBeNull();
  expect(showsRegistrationCard(told)).toBe(true);
  for (const l of LANGS) {
    const { t } = i18nOf(l);
    for (const key of ['fr_pcDays', 'fr_pcDue', 'fr_barViewOnlyPc', 'err_free_registration_pc_unknown'] as Key[]) {
      const text = t(key, { n: 7 });
      expect(text, `${l} ${key}`).toContain('qasaerp.com');
      expect(text, `${l} ${key}`).toContain('Microsoft');
      expect(text).not.toContain('{');
    }
    expect(t('fr_pcDays' as Key, { n: 7 })).toContain('7');
    expect(t('a_pc_doubt' as Key).length).toBeGreaterThan(3);
  }
  // every text of the registration is there in the three languages
  for (const [key, texts] of Object.entries(FREE_REGISTRATION_TEXT)) {
    expect(texts, key).toHaveLength(3);
    for (const text of texts) expect(text.trim().length, key).toBeGreaterThan(1);
  }
});

it('offers a licence key beside the registration when the company is view only', () => {
  expect(i18nOf('en').t('fr_barViewOnlyText' as Key)).toContain('licence key');
  expect(i18nOf('ar').t('fr_barViewOnlyText' as Key)).toContain('مفتاح ترخيص');
  expect(i18nOf('ku').t('fr_barViewOnlyText' as Key)).toContain('کلیلی مۆڵەت');
});

it('the first question of a company never stands in front of the way to register', () => {
  const first = { admin: true, businessTypes: null, needsRegistration: false, pastLimit: false };
  expect(asksBusinessType(first)).toBe(true);
  // a new company, or one started over, on a PC past its deadline: its answer would be refused, and the question would
  // cover the bar and the Plans page with "Register this PC"
  expect(asksBusinessType({ ...first, needsRegistration: true })).toBe(false);
  // past the plan's company limit the same: the way to the licence and to the other companies stays open
  expect(asksBusinessType({ ...first, pastLimit: true })).toBe(false);
  // not known yet: not asked before it is
  expect(asksBusinessType({ ...first, pastLimit: undefined })).toBe(false);
  expect(asksBusinessType({ ...first, admin: false })).toBe(false);
  expect(asksBusinessType({ ...first, businessTypes: ['trade'] })).toBe(false);
  // settings not read yet
  expect(asksBusinessType({ ...first, businessTypes: undefined })).toBe(false);
});
