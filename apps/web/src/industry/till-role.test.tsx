import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';

// 2.0.3: an admin is shown which cashiers can't sell since an update, and gives them the till. When the window opens,
// what it sends, that it stays silent on an older office server, and that it never shares the screen with another one.

/** Hooks that keep their values between renders and run their effects after each, so a page's life can be played. */
const life = vi.hoisted(() => {
  const all = new Map<string, unknown[]>();
  let slots: unknown[] = [];
  let at = 0;
  let late: (() => void)[] = [];
  let changed = false;
  const slot = <T,>(make: () => T): [T, number] => {
    const i = at++;
    if (!(i in slots)) slots[i] = make();
    return [slots[i] as T, i];
  };
  const same = (a: unknown[] | undefined, b: unknown[] | undefined) => !!a && !!b && b.every((d, n) => Object.is(d, a[n]));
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
    /** a component that is no longer shown forgets everything */
    keep: (shown: Set<string>) => { for (const name of all.keys()) if (!shown.has(name)) all.delete(name); },
    effects: () => { const run = late; late = []; for (const f of run) f(); return run.length; },
    changed: () => { const was = changed; changed = false; return was; },
    useState: (initial: unknown) => {
      const mine = slots;
      const [value, i] = slot(() => (typeof initial === 'function' ? (initial as () => unknown)() : initial));
      return [value, (next: unknown) => {
        const now = typeof next === 'function' ? (next as (was: unknown) => unknown)(mine[i]) : next;
        if (!Object.is(now, mine[i])) changed = true;
        mine[i] = now;
      }];
    },
    useRef: (value: unknown) => slot(() => ({ current: value }))[0],
    useMemo: (make: () => unknown, deps: unknown[]) => {
      const [was] = slot<{ deps?: unknown[]; value?: unknown }>(() => ({}));
      if (!same(was.deps, deps)) Object.assign(was, { deps, value: make() });
      return was.value;
    },
    useEffect: (effect: () => unknown, deps?: unknown[]) => {
      const [was] = slot<{ deps?: unknown[] }>(() => ({}));
      if (same(was.deps, deps)) return;
      was.deps = deps ?? [];
      late.push(() => { effect(); });
    }
  };
});
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()), useState: life.useState, useRef: life.useRef, useEffect: life.useEffect, useMemo: life.useMemo
}));
const at = vi.hoisted(() => ({
  today: '2027-03-01', plan: null as unknown, toasts: [] as string[], windowsApp: false, viewOnly: false,
  /** what the office's server answers: the list, or an error */
  users: [] as unknown, refuse: null as unknown, asked: 0, sent: [] as unknown[],
  /** what the Windows app says of its updates */
  updates: null as unknown
}));
vi.mock('../api.ts', async (original) => ({
  ...(await original<typeof import('../api.ts')>()),
  requestQuietly: async (_method: string, url: string) => {
    if (url !== '/api/users/till-role') throw new Error(url);
    at.asked += 1;
    if (at.users instanceof Error) throw at.users;
    return { users: at.users };
  },
  request: async (method: string, url: string, body: unknown) => {
    if (url === '/api/companies/state') return { viewOnly: at.viewOnly };
    if (method !== 'POST' || url !== '/api/users/till-role') throw new Error(url);
    at.sent.push(body);
    if (at.refuse) { const e = at.refuse; at.refuse = null; throw e; }
    return { ok: true };
  }
}));
vi.mock('../i18n.ts', async (original) => {
  const real = await original<typeof import('../i18n.ts')>();
  return { ...real, useI18n: () => real.makeI18n('en', 'western', () => {}, () => {}) };
});
vi.mock('../components.tsx', () => ({
  ErrorBox: 'ErrorBox', Icon: 'Icon', Modal: 'Modal', useToast: () => (text: string) => { at.toasts.push(text); },
  useData: () => ({ plan: at.plan, permissions: ['admin'], reloadPlan: async () => {} }), useLoad: () => ({ data: null })
}));
vi.mock('./OutboxBanner.tsx', async (original) => ({ ...(await original<typeof import('./OutboxBanner.tsx')>()), useOutbox: () => null }));
vi.mock('./updates.ts', async (original) => ({ ...(await original<typeof import('./updates.ts')>()), useUpdatesAsked: () => ({ state: at.updates, asked: true }) }));
vi.mock('./companies-api.ts', async (original) => ({ ...(await original<typeof import('./companies-api.ts')>()), canSwitchCompanies: () => at.windowsApp }));
vi.mock('@qasa/core', async (original) => ({ ...(await original<typeof import('@qasa/core')>()), todayIso: () => at.today }));

const { useState } = await import('react');
const { ApiError } = await import('../api.ts');
const { tillRoleDue } = await import('./till-role.ts');
const { TILL_ROLE_TEXT } = await import('../i18n/till-role.ts');
const { RequiredUpdatePopup } = await import('./RequiredUpdate.tsx');
const { FreeRegistrationPopup } = await import('./FreeRegistration.tsx');
const { TillRoleNotice } = await import('./TillRole.tsx');

type Node = ReactElement<Record<string, unknown>>;
const LAS = { id: 'u-las', name: 'Las', username: 'las' };
const RAZ = { id: 'u-raz', name: 'Raz', username: 'raz' };

/** What the page mounts, as App.tsx does it: the window of a copy that has to be updated, this one, the registration's. */
const where = { admin: true, page: 'home', ready: true };
function Page() {
  const [taken, setTaken] = useState(false);
  const { admin, page, ready } = where;
  return (
    <RequiredUpdatePopup page={page} route={page} ready={ready}>
      {(free) => [
        <TillRoleNotice key="1" admin={admin} page={page} route={page} ready={free} onOpenChange={setTaken} />,
        <FreeRegistrationPopup key="2" admin={admin} page={page} route={page} ready={free && !taken} />
      ]}
    </RequiredUpdatePopup>
  );
}

/** Everything the page shows, with the components rendered where they stand. */
function tree(value: unknown, shown: Set<string>): Node[] {
  if (Array.isArray(value)) return value.flatMap((v) => tree(v, shown));
  if (!value || typeof value !== 'object' || !('props' in value)) return [];
  const node = value as Node;
  if (typeof node.type !== 'function') return [node, ...tree(node.props.children, shown)];
  shown.add(node.type.name);
  return tree(life.render(node.type.name, () => (node.type as (props: unknown) => unknown)(node.props)), shown);
}
/** The windows on the screen at each render until nothing changes any more, and the last screen itself. */
async function settle(): Promise<Node[]> {
  for (let i = 0; i < 40; i += 1) {
    const shown = new Set(['Page']);
    const nodes = tree(life.render('Page', Page), shown);
    life.keep(shown);
    // never two windows, not for a moment either
    expect(titles(nodes).length).toBeLessThanOrEqual(1);
    const ran = life.effects();
    for (let n = 0; n < 10; n += 1) await Promise.resolve();
    if (!life.changed() && !ran) return nodes;
  }
  throw new Error('the page never settles');
}
const titles = (nodes: Node[]) => nodes.filter((n) => n.type === 'Modal').map((n) => n.props.title);
const open = async (page: string) => { where.page = page; return titles(await settle()); };
const button = (nodes: Node[], label: string) => nodes.find((n) => n.type === 'button' && n.props.children === label)!;
/** Presses a button, by default a while after the window opened. */
const press = async (nodes: Node[], label: string, afterMs = 1000) => { now += afterMs; (button(nodes, label).props.onClick as () => void)(); return settle(); };
const ticks = (nodes: Node[]) => nodes.filter((n) => n.type === 'input');
const TITLE = TILL_ROLE_TEXT.trl_title[1];
const REGISTER = 'Register this PC, free';
const [GIVE, NOT_NOW, NEVER] = [TILL_ROLE_TEXT.trl_give[1], TILL_ROLE_TEXT.trl_notNow[1], TILL_ROLE_TEXT.trl_never[1]];

let now = 0;
let kept: Map<string, string>;
beforeEach(() => {
  life.reset();
  Object.assign(at, { today: '2027-03-01', plan: { plan: 'pro' }, toasts: [], windowsApp: false, viewOnly: false, users: [LAS, RAZ], refuse: null, asked: 0, sent: [], updates: null });
  Object.assign(where, { admin: true, page: 'home', ready: true });
  kept = new Map();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); } });
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal('document', { activeElement: null, addEventListener() {}, removeEventListener() {} });
  vi.spyOn(performance, 'now').mockImplementation(() => now);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

// (this file's first tests close no window: "Not now" is also kept for the run of the app)
describe('when the window opens', () => {
  it('for an admin, once the windows of the start are done, never on the till or on Users', async () => {
    where.ready = false;
    expect(await open('home')).toEqual([]);
    where.ready = true;
    expect(await open('home')).toEqual([TITLE]);
    expect(await open('pos')).toEqual([]);
    expect(await open('users')).toEqual([]);
    expect(await open('invoices')).toEqual([TITLE]);
    // one question to the server for all of these pages
    expect(at.asked).toBe(1);
  });

  it('for nobody else, who is not asked about on the server either', async () => {
    where.admin = false;
    expect(await open('home')).toEqual([]);
    expect(at.asked).toBe(0);
  });

  it('for nobody to ask about, on an office server from before 2.0.3 (404), or on one that does not answer: silent', async () => {
    for (const users of [[], new ApiError(404, 'not_found', null), new ApiError(403, 'forbidden', null), new TypeError('Failed to fetch'), undefined]) {
      life.reset();
      at.users = users;
      expect(await open('home'), String(users)).toEqual([]);
    }
    expect(at.toasts).toEqual([]);
  });

  it('not in a company that is view only, where the answer would be refused', async () => {
    Object.assign(at, { windowsApp: true, viewOnly: true });
    expect(await open('home')).toEqual([]);
    life.reset();
    at.viewOnly = false;
    expect(await open('home')).toEqual([TITLE]);
    life.reset();
    at.plan = { plan: 'free', freeRegistration: { state: 'due', viewOnly: true } };
    expect(await open('home')).toEqual([]);
  });

  it('is decided by who is asked about, the page and the day', () => {
    const o = { page: 'home', today: '2027-03-01', viewOnly: false, later: null };
    expect(tillRoleDue([LAS], o)).toBe(true);
    expect(tillRoleDue([], o)).toBe(false);
    for (const not of [{ page: 'pos' }, { page: 'restaurant' }, { page: 'restaurant-order' }, { page: 'kitchen' }, { page: 'users' }, { viewOnly: true }, { later: { day: '2027-03-01', ids: [LAS.id] } }]) expect(tillRoleDue([LAS], { ...o, ...not }), JSON.stringify(not)).toBe(false);
    // put off yesterday, or today for somebody else only
    for (const later of [{ day: '2027-02-28', ids: [LAS.id] }, { day: '2027-03-01', ids: [RAZ.id] }]) expect(tillRoleDue([LAS], { ...o, later }), JSON.stringify(later)).toBe(true);
  });
});

describe('what it says and sends', () => {
  it('names everybody with a tick, sends who has one, and puts the others away', async () => {
    where.page = 'home';
    let nodes = await settle();
    expect(nodes.find((n) => n.type === 'Modal')!.props.stay).toBe(true);
    expect(nodes.filter((n) => n.type === 'strong').map((n) => n.props.children)).toEqual(['Las', 'Raz']);
    expect(ticks(nodes).map((n) => n.props.checked)).toEqual([true, true]);
    // one green button, and none that has the keyboard as the window opens
    expect(nodes.filter((n) => n.type === 'button').map((n) => [n.props.children, n.props.className, n.props.type, 'autoFocus' in n.props])).toEqual([
      [GIVE, 'btn primary', 'button', false], [NOT_NOW, 'btn', 'button', false], [NEVER, 'btn subtle', 'button', false]
    ]);
    const tick = (i: number, checked: boolean) => { (ticks(nodes)[i]!.props.onChange as (e: unknown) => void)({ target: { checked } }); return settle(); };
    nodes = await tick(0, false);
    nodes = await tick(1, false);
    expect(button(nodes, GIVE).props.disabled).toBe(true);
    nodes = await tick(0, true);
    expect(ticks(nodes).map((n) => n.props.checked)).toEqual([true, false]);
    nodes = await press(nodes, GIVE);
    expect(at.sent).toEqual([{ give: [LAS.id], leave: [RAZ.id] }]);
    expect(at.toasts).toEqual([TILL_ROLE_TEXT.trl_given[1]]);
    expect(titles(nodes)).toEqual([]);
    expect(await open('invoices')).toEqual([]);
  });

  it('“Don’t ask again” gives nobody the till and puts all of them away', async () => {
    await press(await settle(), NEVER);
    expect(at.sent).toEqual([{ give: [], leave: [LAS.id, RAZ.id] }]);
    expect(at.toasts).toEqual([]);
    expect(await open('invoices')).toEqual([]);
  });

  it('does nothing on the second click of a double click made on what was here before', async () => {
    const nodes = await settle();
    for (const label of [GIVE, NOT_NOW, NEVER]) await press(nodes, label, 166);
    expect(at.sent).toEqual([]);
    expect(titles(await settle())).toEqual([TITLE]);
    expect(kept.size).toBe(0);
  });

  it('shows a refusal and keeps the window; when somebody answered meanwhile, it shows the list as it is now', async () => {
    at.refuse = new ApiError(409, 'company_view_only', null);
    let nodes = await press(await settle(), GIVE);
    expect(nodes.find((n) => n.type === 'ErrorBox')!.props.error).toMatchObject({ code: 'company_view_only' });
    expect(button(nodes, GIVE).props.disabled).toBe(false);

    at.refuse = new ApiError(409, 'till_role_changed', null);
    at.users = [RAZ];
    nodes = await press(nodes, GIVE);
    expect(nodes.find((n) => n.type === 'ErrorBox')!.props.error).toMatchObject({ code: 'till_role_changed' });
    expect(nodes.filter((n) => n.type === 'strong').map((n) => n.props.children)).toEqual(['Raz']);

    at.refuse = new ApiError(409, 'till_role_changed', null);
    at.users = [];
    nodes = await press(nodes, GIVE);
    expect(titles(nodes)).toEqual([]);
    expect(at.toasts).toEqual([TILL_ROLE_TEXT.trl_answered[1]]);
  });
});

describe('one window on a page', () => {
  const notice = { plan: 'free', freeRegistration: { state: 'notice', deadline: '2027-03-02', viewOnly: false } };

  it('the registration’s window waits for this one, and comes with the next page', async () => {
    at.plan = notice;
    const nodes = await settle();
    expect(titles(nodes)).toEqual([TITLE]);
    // answered here: nothing else opens on the same page
    expect(titles(await press(nodes, GIVE))).toEqual([]);
    at.users = [];
    expect(await open('invoices')).toEqual([REGISTER]);
  });

  it('the registration’s window is not held up where this one has nothing to say', async () => {
    at.plan = notice;
    at.users = new ApiError(404, 'not_found', null);
    expect(await open('home')).toEqual([REGISTER]);
  });

  it('this one comes first again on the page after Users, where only the registration’s may open', async () => {
    at.plan = notice;
    expect(await open('users')).toEqual([REGISTER]);
    expect(await open('invoices')).toEqual([TITLE]);
    expect(await open('pos')).toEqual([]);
    expect(await open('users')).toEqual([REGISTER]);
  });

  it('and waits itself for the window of a copy that has to be updated', async () => {
    at.updates = { current: '2.0.3', fromStore: false, status: 'ready', version: '2.0.5', percent: 100, error: null, required: true };
    const nodes = await settle();
    expect(titles(nodes)).toHaveLength(1);
    expect(titles(nodes)).not.toEqual([TITLE]);
    (nodes.find((n) => n.type === 'Modal')!.props.onClose as () => void)();
    expect(titles(await settle())).toEqual([]);
    expect(await open('invoices')).toEqual([TITLE]);
  });
});

// last: "Not now" is remembered for the run of the app
describe('“Not now”', () => {
  it('asks again on the next day, with the list as it is then', async () => {
    const nodes = await settle();
    expect(titles(await press(nodes, NOT_NOW))).toEqual([]);
    expect(at.sent).toEqual([]);
    expect(await open('invoices')).toEqual([]);
    expect(JSON.parse(kept.get('qasa.tillRole.later')!)).toEqual({ day: '2027-03-01', ids: [LAS.id, RAZ.id] });
    expect(at.asked).toBe(1);
    // the app stayed open over night, and Las was given the till at another PC meanwhile
    at.today = '2027-03-02';
    at.users = [RAZ];
    where.page = 'home';
    const next = await settle();
    expect(titles(next)).toEqual([TITLE]);
    expect(next.filter((n) => n.type === 'strong').map((n) => n.props.children)).toEqual(['Raz']);
    expect(at.asked).toBe(2);
    // Escape is "Not now"
    (next.find((n) => n.type === 'Modal')!.props.onClose as () => void)();
    expect(titles(await settle())).toEqual([]);
    expect(await open('invoices')).toEqual([]);
  });
});

describe('in the app itself', () => {
  const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

  it('stands between the window of a copy that has to be updated and the registration’s, which waits for it', () => {
    const start = app.indexOf('<RequiredUpdatePopup');
    const windows = app.slice(start, app.indexOf('</RequiredUpdatePopup>', start));
    expect(windows).toContain("<TillRoleNotice admin={isAdmin} page={page ?? ''} route={route.join('/')} ready={free} onOpenChange={setTillRoleOpen} />");
    expect(windows).toContain("<FreeRegistrationPopup admin={isAdmin} page={page ?? ''} route={route.join('/')} ready={free && !tillRoleOpen} />");
    expect(windows.indexOf('<TillRoleNotice')).toBeLessThan(windows.indexOf('<FreeRegistrationPopup'));
    // each of the three once, and nowhere else
    for (const name of ['RequiredUpdatePopup', 'TillRoleNotice', 'FreeRegistrationPopup']) expect(app.split(`<${name} `).length - 1, name).toBe(1);
  });

  it('a cashier who is already signed in gets the till with the next page, without signing in again', () => {
    expect(app).toContain("const noTillYet = !!mine && mine.includes('sales') && !mine.includes('pos') && !mine.includes('admin');");
    expect(app).toContain('if (noTillYet) void reloadMe();\n  }, [noTillYet, openRoute, reloadMe]);');
  });
});

describe('the texts', () => {
  it('are there in Arabic, English and Kurdish, each its own, with the letters Kurdish is written with', () => {
    for (const [key, [ar, en, ku]] of Object.entries(TILL_ROLE_TEXT)) {
      expect(new Set([ar, en, ku]).size, key).toBe(3);
      expect(ar, key).toMatch(/[\u0600-\u06ff]/);
      expect(en, key).not.toMatch(/[\u0600-\u06ff]|'/);
      expect(ku, key).toMatch(/[\u0600-\u06ff]/);
      expect(ku, key).not.toMatch(/[يكىة]/);
    }
  });
});
