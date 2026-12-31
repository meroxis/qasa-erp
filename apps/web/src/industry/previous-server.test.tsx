import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DatabaseCheck, DatabaseStatus } from '../api.ts';

// 2.1: Settings → Company database says that a server is still updating (not that another PC has it), names a server
// left behind at a failed start, and asks for a backup of a database whose tables will change.

/** Hooks that keep their values between renders and run their effects after each, so a card's life can be played. */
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
type Lang = 'ar' | 'en' | 'ku';
const at = vi.hoisted(() => ({ lang: 'en' as 'ar' | 'en' | 'ku', digits: 'western' as 'western' | 'eastern', modules: ['database'] as string[], place: { kind: 'local' } as unknown }));
vi.mock('../i18n.ts', async (original) => {
  const real = await original<typeof import('../i18n.ts')>();
  return { ...real, useI18n: () => real.makeI18n(at.lang, at.digits, () => {}, () => {}) };
});
vi.mock('../components.tsx', async (original) => ({
  ...(await original<typeof import('../components.tsx')>()), ErrorBox: 'ErrorBox', Icon: 'Icon', useBuildHas: (name: string) => at.modules.includes(name)
}));
vi.mock('./data-place.ts', async (original) => ({ ...(await original<typeof import('./data-place.ts')>()), useDataPlace: () => at.place }));
const server = vi.hoisted(() => ({ status: null as unknown, check: null as unknown, asked: [] as string[], checkedWith: null as unknown }));
vi.mock('../api.ts', async (original) => {
  const real = await original<typeof import('../api.ts')>();
  return {
    ...real,
    api: {
      ...real.api,
      database: async () => { server.asked.push('status'); return server.status; },
      checkDatabase: async (input: unknown) => { server.asked.push('check'); server.checkedWith = input; return server.check; },
      moveDatabase: async (_input: unknown, mode: string) => { server.asked.push(`move ${mode}`); return { restarting: true }; },
      forgetPreviousDatabase: async () => { server.asked.push('forget'); return { ok: true }; }
    }
  };
});

const { DatabaseCard } = await import('../pages/Settings.tsx');
const { PreviousServerHomeNotice, PreviousServerNotice, previousServerAsked } = await import('./PreviousServerNotice.tsx');
const { makeI18n } = await import('../i18n.ts');

type Node = ReactElement<Record<string, unknown>>;
/** Everything a component shows, with this file's own components rendered where they stand. */
function tree(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(tree);
  if (!value || typeof value !== 'object' || !('props' in value)) return [];
  const node = value as Node;
  if (typeof node.type === 'function') return [node, ...tree(life.render(node.type.name, () => (node.type as (props: unknown) => unknown)(node.props)))];
  return [node, ...tree(node.props.children)];
}
const words = (nodes: Node[]) => nodes.flatMap((n) => [n.props.children].flat(3)).filter((c) => typeof c === 'string' || typeof c === 'number').join(' ');
const labels = (nodes: Node[]) => nodes.filter((n) => n.type === 'button').map((b) => String(b.props.children));
const press = (nodes: Node[], label: string) => (nodes.find((n) => n.type === 'button' && n.props.children === label)!.props.onClick as () => void)();
/** The inputs of the form by the name in front of them. */
const field = (nodes: Node[], name: string) => {
  const label = nodes.find((n) => n.type === 'label' && [n.props.children].flat(2).some((c) => (c as Node | null)?.props?.children === name))!;
  return ([label.props.children].flat(2) as Node[]).find((c) => c.type === 'input')!;
};
/** Draws, lets what was asked for arrive, and draws again. */
async function settle(component: () => Node[]): Promise<Node[]> {
  for (let i = 0; i < 4; i++) {
    component();
    life.effects();
    await new Promise((done) => setTimeout(done, 0));
  }
  return component();
}
const card = () => tree(<DatabaseCard />);
const home = (admin = true) => () => tree(<PreviousServerHomeNotice admin={admin} />);
const t = (key: Parameters<ReturnType<typeof makeI18n>['t']>[0], lang: Lang = 'en') => makeI18n(lang, 'western', () => {}, () => {}).t(key);

const PREVIOUS = { host: '192.168.1.30', port: 3307, database: 'qasa', user: 'qasa_app', leftAt: '2026-12-20T08:30:00.000Z' };
const onFile = (more: Partial<DatabaseStatus> = {}): DatabaseStatus => ({ kind: 'file', available: true, server: null, localCopy: null, previous: null, ...more });
const ready = (more: object): DatabaseCheck => ({
  step: 'ready', server: { version: '10.11.20-MariaDB', mariadb: true }, tls: 'verified', state: 'company', company: { name: 'Mer Market', entries: 12, version: 24 }, inUse: false, broadAccount: false, ...more
}) as DatabaseCheck;

let said: string[];
let answer: boolean;
const g = globalThis as unknown as { window?: unknown };
beforeEach(() => {
  life.reset();
  previousServerAsked();
  said = [];
  answer = true;
  Object.assign(at, { lang: 'en', digits: 'western', modules: ['database'], place: { kind: 'local' } });
  Object.assign(server, { status: onFile(), check: null, asked: [], checkedWith: null });
  g.window = { confirm: (text: string) => { said.push(text); return answer; }, location: { hash: '' }, qasaDesktop: {} };
});

describe('the check of a database server', () => {
  async function checked(check: DatabaseCheck, lang: Lang = 'en'): Promise<Node[]> {
    at.lang = lang;
    server.check = check;
    const opened = await settle(card);
    press(opened, t('dbMoveOpen', lang));
    // the form's fields, typed one after another
    for (const [name, value] of [['dbHost', PREVIOUS.host], ['dbUser', PREVIOUS.user], ['dbPassword', 'a-test-password']] as const) {
      (field(card(), t(name, lang)).props.onChange as (e: object) => void)({ target: { value } });
    }
    press(card(), t('dbCheck', lang));
    return settle(card);
  }

  it('says that the server is still updating, and offers no way in until it is done', async () => {
    for (const lang of ['ar', 'en', 'ku'] as const) {
      life.reset();
      const shown = await checked(ready({ inUse: true, updating: true }), lang);
      expect(words(shown)).toContain(t('err_database_updating', lang));
      expect(words(shown)).not.toContain(t('dbInUseNow', lang));
      expect(labels(shown)).not.toContain(t('dbUse', lang));
      expect(labels(shown)).toContain(t('dbCheckAgain', lang));
    }
  });

  it('says that another PC has it when nobody changes its tables, or an older app can\'t tell', async () => {
    for (const more of [{ inUse: true, updating: false }, { inUse: true }]) {
      life.reset();
      const shown = await checked(ready(more));
      expect(words(shown)).toContain(t('dbInUseNow'));
      expect(words(shown)).not.toContain(t('err_database_updating'));
      expect(labels(shown)).not.toContain(t('dbUse'));
    }
  });

  it('asks for a backup of the server\'s database first when the company there is of an older version', async () => {
    const shown = await checked(ready({ updates: true }));
    expect(words(shown)).toContain(t('dbUpdatesFirst'));
    answer = false;
    press(shown, t('dbUse'));
    await settle(card);
    expect(said).toEqual([expect.stringContaining(t('dbUpdatesFirst'))]);
    expect(server.asked).not.toContain('move use');

    // of this version: nothing changes, nothing more is asked
    life.reset();
    said = [];
    const same = await checked(ready({ updates: false }));
    expect(words(same)).not.toContain(t('dbUpdatesFirst'));
    answer = true;
    press(same, t('dbUse'));
    await settle(card);
    expect(said).toHaveLength(1);
    expect(said[0]).not.toContain(t('dbUpdatesFirst'));
    expect(server.asked).toContain('move use');
  });

  it('tells a company that is on its server to back that database up before a new version', async () => {
    server.status = { ...onFile(), kind: 'server', server: { ...PREVIOUS, tls: 'verified', version: '10.11.20-MariaDB', since: PREVIOUS.leftAt } };
    const shown = await settle(card);
    expect(words(shown)).toContain(t('dbBackupBeforeUpdate'));
  });
});

describe('a table that could not be linked on the server', () => {
  it('is said in the words of the Windows app\'s own window at a failed start, but for its button', () => {
    const window = readFileSync(new URL('../../../desktop/src/texts.ts', import.meta.url), 'utf8').split('\n').find((l) => l.includes('dbWhyForeignKey:'))!;
    for (const lang of ['ar', 'en', 'ku'] as const) {
      const text = t('err_database_foreign_key', lang);
      // everything up to the way out, and the log file for support after it
      const what = text.slice(0, text.search(/حاول مجدداً|Try again|دووبارە هەوڵ/)).trim();
      expect(what.length, lang).toBeGreaterThan(80);
      expect(window, lang).toContain(what);
      expect(window, lang).toContain(text.slice(text.lastIndexOf('؛') + 1 || text.lastIndexOf(';') + 1).trim());
      expect(text, lang).not.toMatch(/[«»“”]|Press|اضغط|دابگرە/);
    }
  });
});

describe('the server left behind at a failed start', () => {
  it('is named in the card, and its form opens filled in but for the password', async () => {
    for (const lang of ['ar', 'en', 'ku'] as const) {
      life.reset();
      at.lang = lang;
      server.status = onFile({ previous: PREVIOUS });
      const shown = await settle(card);
      const [before, after] = t('dbPrevious', lang).split('{host}');
      expect(words(shown)).toContain(before);
      expect(words(shown)).toContain(after);
      expect(words(shown)).toContain(PREVIOUS.host);
      press(shown, t('dbPreviousOpen', lang));
      const form = await settle(card);
      const value = (name: Parameters<typeof t>[0]) => field(form, t(name, lang)).props.value;
      expect([value('dbHost'), value('dbPort'), value('dbName'), value('dbUser'), value('dbPassword')]).toEqual([PREVIOUS.host, '3307', 'qasa', 'qasa_app', '']);
      // without a password nothing can be asked of the server yet
      expect(form.find((n) => n.type === 'button' && n.props.children === t('dbCheck', lang))!.props.disabled).toBe(true);
    }
    expect(server.asked).not.toContain('check');
  });

  it('is only named, not offered, where the plan has no database server', async () => {
    server.status = onFile({ available: false, previous: PREVIOUS });
    const shown = await settle(card);
    expect(labels(shown)).toContain(t('dbForget'));
    expect(labels(shown)).not.toContain(t('dbPreviousOpen'));
  });

  it('is forgotten only after a yes, and then the notice goes', async () => {
    server.status = onFile({ previous: PREVIOUS });
    answer = false;
    press(await settle(card), t('dbForget'));
    expect(labels(await settle(card))).toContain(t('dbForget'));
    expect(server.asked).not.toContain('forget');
    expect(said[0]).toContain(PREVIOUS.host);

    answer = true;
    press(card(), t('dbForget'));
    const after = await settle(card);
    expect(server.asked).toContain('forget');
    expect(labels(after)).not.toContain(t('dbForget'));
    // (the rest of the card is as it was)
    expect(labels(after)).toContain(t('dbMoveOpen'));
  });

  it('shows on the home page to an admin in the Windows app, on the PC that has the company', async () => {
    server.status = onFile({ previous: PREVIOUS });
    const shown = await settle(home());
    expect(words(shown)).toContain(PREVIOUS.host);
    expect(server.asked).toEqual(['status']);

    const nothing = async (change: () => void, admin = true) => {
      life.reset();
      server.asked.length = 0;
      change();
      expect(await settle(home(admin))).toHaveLength(1);
      expect(server.asked).toEqual([]);
      Object.assign(at, { modules: ['database'], place: { kind: 'local' } });
      (g.window as { qasaDesktop?: object }).qasaDesktop = {};
    };
    // not to anybody else, nor asked for where it can't be true: a build without the module, a connected PC, a browser
    await nothing(() => {}, false);
    await nothing(() => { at.modules = []; });
    await nothing(() => { at.place = { kind: 'office', host: 'x', relay: false }; });
    await nothing(() => { at.place = null; });
    await nothing(() => { delete (g.window as { qasaDesktop?: object }).qasaDesktop; });
    // and it says nothing when there is no such server
    life.reset();
    server.status = onFile();
    expect(await settle(home())).toHaveLength(1);
  });

  it('leads from the home page to the card with the form open, once', async () => {
    server.status = onFile({ previous: PREVIOUS });
    press(await settle(home()), t('dbPreviousOpen'));
    expect((g.window as { location: { hash: string } }).location.hash).toBe('#/settings/network');
    life.reset();
    expect(field(await settle(card), t('dbHost')).props.value).toBe(PREVIOUS.host);
    // the next visit to Settings is an ordinary one
    life.reset();
    expect(labels(await settle(card))).toContain(t('dbMoveOpen'));
  });

  it('keeps the address in Western digits on a screen with Eastern ones', () => {
    Object.assign(at, { lang: 'ar', digits: 'eastern' });
    const html = renderToStaticMarkup(<div>{tree(<PreviousServerNotice previous={PREVIOUS} onForgotten={() => {}} />).at(1)}</div>);
    expect(html).toContain('<strong class="ltr">192.168.1.30</strong>');
    expect(html).toContain('192.168.1.30:3307 / qasa');
    expect(html).toContain('٢٠/١٢/٢٠٢٦');
  });
});
