import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import type { OutboxState } from './outbox.ts';

// 2.0.3: a copy that has to be updated (a release that asks for it, or an office PC whose Windows app is from before
// 2.0.0): the bar without "Later", the window once a day, and never two windows on one page.

/** Hooks that keep their values between renders and run their effects after each, so a page's life can be played. */
const life = vi.hoisted(() => {
  const all = new Map<string, unknown[]>();
  let slots: unknown[] = [];
  let at = 0;
  let late: (() => void)[] = [];
  const slot = <T,>(make: () => T): [T, number] => {
    const i = at++;
    if (!(i in slots)) slots[i] = make();
    return [slots[i] as T, i];
  };
  return {
    reset: () => { all.clear(); late = []; },
    /** renders one component with the values it had, under its own name */
    render: <T,>(name: string, component: () => T): T => {
      const [outer, outerAt] = [slots, at];
      if (!all.has(name)) all.set(name, []);
      slots = all.get(name)!;
      at = 0;
      try { return component(); } finally { slots = outer; at = outerAt; }
    },
    effects: () => { const run = late; late = []; for (const f of run) f(); },
    useState: (initial: unknown) => {
      const mine = slots;
      const [value, i] = slot(() => (typeof initial === 'function' ? (initial as () => unknown)() : initial));
      return [value, (next: unknown) => { mine[i] = typeof next === 'function' ? (next as (was: unknown) => unknown)(mine[i]) : next; }];
    },
    useRef: (value: unknown) => slot(() => ({ current: value }))[0],
    useEffect: (effect: () => unknown, deps?: unknown[]) => {
      const [was] = slot<{ deps?: unknown[] }>(() => ({}));
      if (was.deps && deps && deps.every((d, n) => Object.is(d, was.deps![n]))) return;
      was.deps = deps ?? [];
      late.push(() => { effect(); });
    }
  };
});
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()), useState: life.useState, useRef: life.useRef, useEffect: life.useEffect
}));
const at = vi.hoisted(() => ({ lang: 'en' as 'ar' | 'en' | 'ku', today: '2027-03-01', outbox: null as unknown, plan: null as unknown }));
vi.mock('../i18n.ts', async (original) => {
  const real = await original<typeof import('../i18n.ts')>();
  return { ...real, useI18n: () => real.makeI18n(at.lang, 'western', () => {}, () => {}) };
});
vi.mock('../components.tsx', () => ({
  ErrorBox: 'ErrorBox', Icon: 'Icon', Modal: 'Modal', useToast: () => () => {}, useData: () => ({ plan: at.plan, permissions: ['admin'], reloadPlan: async () => {} }), useLoad: () => ({ data: null })
}));
vi.mock('./OutboxBanner.tsx', async (original) => ({ ...(await original<typeof import('./OutboxBanner.tsx')>()), useOutbox: () => at.outbox }));
vi.mock('@qasa/core', async (original) => ({ ...(await original<typeof import('@qasa/core')>()), todayIso: () => at.today }));

const { firmUpdate, OLDEST_SUPPORTED_SHELL, updateWindowDue } = await import('./updates.ts');
const { UpdateBanner } = await import('./UpdateBanner.tsx');
const { RequiredUpdateBar, RequiredUpdatePopup, RequiredUpdateWindow } = await import('./RequiredUpdate.tsx');
const { FreeRegistrationPopup } = await import('./FreeRegistration.tsx');
const { UPD_TEXT } = await import('../i18n/updates.ts');
type UpdateState = import('./updates.ts').UpdateState;
type FirmUpdate = import('./updates.ts').FirmUpdate;

type Node = ReactElement<Record<string, unknown>>;
/** Everything a component shows, with this file's own components rendered where they stand. */
function tree(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(tree);
  if (!value || typeof value !== 'object' || !('props' in value)) return [];
  const node = value as Node;
  if (typeof node.type === 'function') return [node, ...tree(life.render(node.type.name, () => (node.type as (props: unknown) => unknown)(node.props)))];
  return [node, ...tree(node.props.children)];
}
const words = (nodes: Node[]) => nodes.flatMap((n) => [n.props.children].flat(2)).filter((c) => typeof c === 'string' || typeof c === 'number').join(' ');
const buttons = (nodes: Node[]) => nodes.filter((n) => n.type === 'button');
const labels = (nodes: Node[]) => buttons(nodes).map((b) => b.props.children);
const press = (nodes: Node[], label: string) => (buttons(nodes).find((b) => b.props.children === label)!.props.onClick as () => void)();

const state = (patch: Partial<UpdateState>): UpdateState => ({
  current: '2.0.3', fromStore: false, development: false, channel: 'stable', status: 'ready', version: '2.0.5', percent: 100, notes: 'x', lastChecked: null, error: null, ...patch
});
const bridge = (now: UpdateState) => {
  const calls: string[] = [];
  const api = {
    get: async () => now, check: async () => { calls.push('check'); return now; }, install: async () => { calls.push('install'); return now; },
    openStore: () => { calls.push('store'); }, setChannel: async () => now, onState: () => () => {}
  };
  vi.stubGlobal('window', { qasaUpdates: api, addEventListener() {}, removeEventListener() {} });
  return calls;
};
const waits = (n: number) => ({ available: true, online: true, sending: false, damaged: false, nextTry: null, entries: Array.from({ length: n }, () => ({ state: 'waiting' })) }) as unknown as OutboxState;
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)';
const agent = (version: string) => `${CHROME} QasaERP/${version} Chrome/140.0.0.0 Electron/44.4.5 Safari/537.36`;
const told = (patch: Partial<UpdateState>) => firmUpdate({ state: state(patch), asked: true }, agent('2.0.3'));

beforeEach(() => {
  life.reset();
  Object.assign(at, { lang: 'en', today: '2027-03-01', outbox: null, plan: null });
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal('document', { activeElement: null, addEventListener() {}, removeEventListener() {} });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('which copy has to be updated', () => {
  it('one a release asks to update; nobody else, and never a Store copy, which the Store updates', () => {
    expect(told({})).toBeNull();
    expect(told({ required: false })).toBeNull();
    expect(told({ required: true })).toEqual({ current: '2.0.3', step: 'restart', version: '2.0.5', percent: 100, failed: false });
    expect(told({ required: true, fromStore: true })).toBeNull();
    expect(told({ required: true, status: 'downloading', percent: 40 })).toMatchObject({ step: 'downloading', percent: 40 });
    expect(told({ required: true, status: 'error' })).toMatchObject({ step: 'check', failed: true });
  });

  it('an office PC whose Windows app is from before 2.0.0, its betas too', () => {
    expect(OLDEST_SUPPORTED_SHELL).toBe('2.0.0');
    for (const current of ['1.0.0', '1.0.3', '1.4.2', '1.6.0', '2.0.0-beta.1', '2.0.0-beta.6']) expect(told({ current }), current).toMatchObject({ current, step: 'restart' });
    for (const current of ['2.0.0', '2.0.1', '2.0.2', '2.0.3', '2.1.0-beta.1']) expect(told({ current }), current).toBeNull();
    for (const status of ['idle', 'none', 'error'] as const) expect(told({ current: '1.6.0', status, version: null }), status).toMatchObject({ step: 'check' });
    expect(told({ current: '1.6.0', status: 'checking' })).toMatchObject({ step: 'checking' });
    // a Store copy of that age can only be sent to the Store
    for (const status of ['idle', 'ready'] as const) expect(told({ current: '1.6.0', fromStore: true, status, version: null })).toMatchObject({ step: 'store' });
  });

  it('knows the apps 0.1.5 to 0.1.8, which tell the page nothing, by their user agent', () => {
    for (const version of ['0.1.5', '0.1.8']) expect(firmUpdate({ state: null, asked: true }, agent(version))).toMatchObject({ current: version, step: 'reopen' });
    expect(firmUpdate({ state: null, asked: true }, agent('2.0.3'))).toBeNull();
    // a browser, the website's demo, and a name that is no version
    expect(firmUpdate({ state: null, asked: true }, `${CHROME} Chrome/140.0.0.0 Safari/537.36`)).toBeNull();
    for (const bad of ['', 'x', '1', '1.0.0<b>']) expect(firmUpdate({ state: null, asked: true }, agent(bad)), bad).toBeNull();
    // an app that answers is asked first: nothing is said until it has
    expect(firmUpdate({ state: null, asked: false }, agent('1.6.0'))).toBeNull();
  });
});

describe('the bar without "Later"', () => {
  const bar = (firm: FirmUpdate | null, page = 'home') => tree(life.render('bar', () => RequiredUpdateBar({ firm: firm!, page })));

  it('says what this PC has and offers what helps now, never "Later" or "Hide"', () => {
    const cases: [FirmUpdate | null, string, unknown[]][] = [
      [told({ required: true }), 'Qasa ERP 2.0.5 is ready to install.', ['Restart to update']],
      [told({ required: true, status: 'downloading', percent: 40 }), 'downloading…', []],
      [told({ current: '1.6.0', status: 'none', version: null }), '', ['Check now']],
      [told({ current: '1.6.0', status: 'checking', version: null }), '', ['Checking…']],
      [told({ current: '1.6.0', status: 'error', version: null }), 'Check the internet connection', ['Check now']],
      [told({ current: '1.6.0', fromStore: true, status: 'idle', version: null }), 'press Update', ['Open the Store page']],
      [firmUpdate({ state: null, asked: true }, agent('0.1.8')), 'Close Qasa ERP on this PC, wait two minutes, then open it again.', []]
    ];
    for (const [firm, sentence, offered] of cases) {
      life.reset();
      const nodes = bar(firm);
      expect(words(nodes)).toContain(`This PC has Qasa ERP ${firm!.current}, which needs to be updated.`);
      expect(words(nodes)).toContain(sentence);
      expect(labels(nodes), firm!.step).toEqual(offered);
      // the same look as the other bars over the page, not printed
      expect(nodes[0]!.props.className).toBe('alert warn no-print');
    }
    expect(words(bar(told({ required: true, status: 'downloading', percent: 40 })))).toContain('40 %');
    expect(buttons(bar(told({ current: '1.6.0', status: 'checking' })))[0]!.props.disabled).toBe(true);
  });

  it('calls only what every Windows app from 1.0.0 on offers', () => {
    const calls = bridge(state({}));
    press(bar(told({ required: true })), 'Restart to update');
    press(bar(told({ current: '1.0.0', status: 'none' })), 'Check now');
    press(bar(told({ current: '1.0.0', fromStore: true })), 'Open the Store page');
    expect(calls).toEqual(['install', 'check', 'store']);
  });

  it('is only words on the till', () => {
    for (const firm of [told({ required: true }), told({ current: '1.6.0', status: 'none' }), told({ current: '1.6.0', fromStore: true }), told({ required: true, status: 'downloading' })]) {
      const nodes = bar(firm, 'pos');
      expect(buttons(nodes)).toHaveLength(0);
      expect(words(nodes)).toContain('needs to be updated');
      expect(words(nodes)).not.toContain('%');
    }
  });

  it('waits for the sales kept on this PC: no restart and no Store page until they are sent, and it says so', () => {
    at.outbox = waits(2);
    for (const firm of [told({ required: true }), told({ current: '1.6.0', fromStore: true })]) {
      expect(buttons(bar(firm))).toHaveLength(0);
      expect(words(bar(firm))).toContain('Let them be sent first, then update.');
    }
    // looking for the update stops nothing
    expect(labels(bar(told({ current: '1.6.0', status: 'none' })))).toEqual(['Check now']);
    at.outbox = { ...waits(1), entries: [{ state: 'refused' }] };
    expect(labels(bar(told({ required: true })))).toEqual(['Restart to update']);
  });

  it('works again when the Windows app answers that nothing was installed (other PCs are at work)', async () => {
    bridge(state({ required: true }));
    const firm = told({ required: true })!;
    press(bar(firm), 'Restart to update');
    expect(words(bar(firm))).toContain('Closing the company file and updating…');
    expect(buttons(bar(firm))[0]!.props.disabled).toBe(true);
    await new Promise((done) => setTimeout(done));
    expect(words(bar(firm))).toContain('is ready to install');
    expect(buttons(bar(firm))[0]!.props.disabled).toBe(false);
  });

  it('and so does the button in Settings → Updates', async () => {
    const calls = bridge(state({}));
    const { UpdateSettings } = await import('./UpdateSettings.tsx');
    const settings = () => tree(life.render('UpdateSettings', UpdateSettings));
    settings();
    life.effects();
    await new Promise((done) => setTimeout(done));
    const restart = () => buttons(settings()).find((b) => b.props.children === 'Restart to update')!;
    expect(restart().props.disabled).toBe(false);
    (restart().props.onClick as () => void)();
    expect(restart().props.disabled).toBe(true);
    await new Promise((done) => setTimeout(done));
    expect([restart().props.disabled, calls]).toEqual([false, ['install']]);
  });

  it('has every text in Arabic, English and Kurdish, with the version in it', () => {
    for (const lang of ['ar', 'en', 'ku'] as const) {
      at.lang = lang;
      life.reset();
      const nodes = bar(told({ required: true }));
      expect(words(nodes), lang).toContain('2.0.3');
      expect(words(nodes), lang).toContain('2.0.5');
      expect(words(nodes)).not.toMatch(/[{}]/);
    }
    for (const [key, texts] of Object.entries(UPD_TEXT).filter(([k]) => k.startsWith('up_firm'))) {
      expect(new Set(texts).size, key).toBe(3);
      for (const text of texts) expect(text, key).not.toMatch(/ـ|'/);
      // Kurdish letters, never the Arabic ones that look alike
      expect(texts[2], key).not.toMatch(/[ىيك]/);
    }
  });
});

describe('the ordinary bar', () => {
  /** the banner once the Windows app has answered */
  async function banner(now: UpdateState, page = 'home') {
    bridge(now);
    const show = () => tree(life.render('UpdateBanner', () => UpdateBanner({ page })));
    show();
    life.effects();
    await new Promise((done) => setTimeout(done));
    return show();
  }

  it('stays as it was for everybody else: What\'s new, Restart to update, Later', async () => {
    const nodes = await banner(state({}));
    expect(labels(nodes)).toEqual(['What’s new', 'Restart to update', 'Later']);
    expect(nodes[0]!.props['aria-live']).toBe('polite');
    life.reset();
    expect(labels(await banner(state({ status: 'downloading', percent: 5 })))).toEqual(['What’s new', 'Hide']);
    life.reset();
    expect(await banner(state({ fromStore: true }))).toHaveLength(0);
    life.reset();
    expect(await banner(state({ status: 'none', version: null }))).toHaveLength(0);
  });

  it('gives way to the firm one, on the page it is on', async () => {
    expect(labels(await banner(state({ required: true })))).toEqual(['Restart to update']);
    life.reset();
    for (const page of ['pos', 'restaurant', 'restaurant-order', 'kitchen']) expect(labels(await banner(state({ current: '1.6.0' }), page)), page).toEqual([]);
  });
});

describe('the window', () => {
  it('is due once a day when the person can update now, never on the till nor while sales wait', () => {
    const o = { page: 'home', waiting: 0, today: '2027-03-02', shownOn: null as string | null };
    const ready = told({ required: true });
    expect(updateWindowDue(ready, o)).toBe(true);
    expect(updateWindowDue(ready, { ...o, shownOn: '2027-03-01' })).toBe(true);
    expect(updateWindowDue(told({ current: '1.6.0', fromStore: true, status: 'idle', version: null }), o)).toBe(true);
    for (const not of [{ page: 'pos' }, { page: 'restaurant' }, { page: 'restaurant-order' }, { page: 'kitchen' }, { waiting: 1 }, { shownOn: '2027-03-02' }]) expect(updateWindowDue(ready, { ...o, ...not }), JSON.stringify(not)).toBe(false);
    for (const status of ['idle', 'checking', 'none', 'error', 'downloading'] as const) expect(updateWindowDue(told({ current: '1.6.0', status }), o), status).toBe(false);
    expect(updateWindowDue(firmUpdate({ state: null, asked: true }, agent('0.1.8')), o)).toBe(false);
    expect(updateWindowDue(null, o)).toBe(false);
  });

  it('has "Restart to update" and "Later"; a double click on what was there before presses neither', async () => {
    const calls = bridge(state({ required: true }));
    let closed = 0;
    const show = (firm: FirmUpdate | null) => tree(life.render('window', () => RequiredUpdateWindow({ firm: firm!, onClose: () => { closed += 1; } })));
    const ready = told({ required: true });
    expect(show(ready)[0]!.props).toMatchObject({ title: 'Update Qasa ERP on this PC', stay: true });
    expect(words(show(ready))).toContain('choose a quiet moment');
    expect(labels(show(ready))).toEqual(['Restart to update', 'Later']);
    expect(buttons(show(ready)).map((b) => b.props.className)).toEqual(['btn primary', 'btn ghost']);
    for (const b of buttons(show(ready))) (b.props.onClick as () => void)();
    expect([closed, calls]).toEqual([0, []]);
    const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 600);
    press(show(ready), 'Later');
    expect([closed, calls]).toEqual([1, []]);
    press(show(ready), 'Restart to update');
    expect(buttons(show(ready)).every((b) => b.props.disabled)).toBe(true);
    // it came back without installing: the window goes, the bar stays
    await new Promise((done) => setTimeout(done));
    expect([closed, calls]).toEqual([2, ['install']]);
    life.reset();
    clock.mockReturnValue(0);
    const store = told({ current: '1.6.0', fromStore: true, status: 'idle', version: null });
    show(store);
    clock.mockReturnValue(600);
    expect(labels(show(store))).toEqual(['Open the Store page', 'Later']);
    press(show(store), 'Open the Store page');
    expect([closed, calls]).toEqual([3, ['install', 'store']]);
    clock.mockRestore();
  });

  it('comes first, and the registration\'s window on a later page: never both, and none over a page in use', async () => {
    const keep = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => keep.get(k) ?? null, setItem: (k: string, v: string) => { keep.set(k, v); } });
    at.plan = { plan: 'free', source: 'free', freeRegistration: { state: 'notice', problem: null, deadline: '2027-03-03', noticeFrom: '2027-02-10', registration: null, viewOnly: false, shiftOpenUntil: null } };
    const now = state({ required: true });
    bridge(now);
    /** one page: which windows show in each render until nothing changes, and the last one's buttons */
    const open = (page: string, ready = true) => {
      const shown: string[][] = [];
      let nodes: Node[] = [];
      for (let i = 0; i < 6; i += 1) {
        nodes = tree(life.render('popup', () => RequiredUpdatePopup({ page, route: page, ready, children: (free) => <FreeRegistrationPopup admin page={page} route={page} ready={free} /> })));
        shown.push(nodes.filter((n) => n.type === 'Modal').map((n) => String(n.props.title)));
        life.effects();
      }
      // never two, not even for one render
      for (const s of shown) expect(s.length, page).toBeLessThan(2);
      return { nodes, title: shown.at(-1)![0] ?? null };
    };
    const close = (nodes: Node[]) => (nodes.find((n) => n.type === 'Modal')!.props.onClose as () => void)();
    // until the Windows app has answered, neither opens
    expect(open('home').title).toBeNull();
    await new Promise((done) => setTimeout(done));
    // another window of the start is open
    expect(open('home', false).title).toBeNull();
    // (an app that opens on the till shows nothing there)
    expect(open('pos').title).toBeNull();
    const first = open('home');
    expect(first.title).toBe('Update Qasa ERP on this PC');
    // the app moved on without an answer: it was not read, so it opens again
    const again = open('sales');
    expect(again.title).toBe('Update Qasa ERP on this PC');
    expect(keep.get('qasa.updateWindow')).toBeUndefined();
    close(again.nodes);
    expect(keep.get('qasa.updateWindow')).toBe('2027-03-01');
    // not on the page that had it, even when another window of the start came and went there
    expect(open('sales').title).toBeNull();
    expect(open('sales', false).title).toBeNull();
    expect(open('sales').title).toBeNull();
    const other = open('items');
    expect(other.title).toBe('Register this PC, free');
    close(other.nodes);
    expect(open('home').title).toBeNull();
    // the next day again, this one first
    at.today = '2027-03-02';
    expect(open('sales').title).toBe('Update Qasa ERP on this PC');
    // sales kept on this PC meanwhile: gone, and the way is free on the next page
    at.outbox = waits(1);
    expect(open('sales').title).toBeNull();
    expect(open('items').title).toBe('Register this PC, free');
  });
});
