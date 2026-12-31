import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { api } from '../api.ts';
import { DataContext } from '../components.tsx';
import { I18nContext, makeI18n } from '../i18n.ts';
import { StockDocEditor, StockDocs } from './StockDocs.tsx';

// There is no browser here: the page is worked by hand. The hooks keep their state between two calls of the component,
// and its boxes and buttons are found in the tree it returns (as in wholesale.test.tsx).
const hand = vi.hoisted(() => ({ at: 0, state: [] as unknown[], contexts: new Map<unknown, unknown>(), data: {} as Record<string, unknown>, went: [] as string[] }));
vi.mock('react', async (original) => {
  const value = (v: unknown, was?: unknown) => (typeof v === 'function' ? (v as (was: unknown) => unknown)(was) : v);
  return {
    ...(await original<typeof import('react')>()),
    useState: (first: unknown) => {
      const i = hand.at++;
      if (!(i in hand.state)) hand.state[i] = value(first);
      return [hand.state[i], (next: unknown) => { hand.state[i] = value(next, hand.state[i]); }];
    },
    useEffect: (run: () => void) => { run(); },
    useMemo: (make: () => unknown) => make(),
    useContext: (c: never) => hand.contexts.get(c)
  };
});
vi.mock('../components.tsx', async (original) => ({
  ...(await original<typeof import('../components.tsx')>()),
  useToast: () => () => {},
  useLoad: (load: () => unknown) => ({ data: Object.entries(hand.data).find(([call]) => String(load).includes(`.${call}(`))?.[1] ?? null, error: null, loading: false, reload: () => {} })
}));
vi.mock('../router.ts', async (original) => ({ ...(await original<typeof import('../router.ts')>()), go: (path: string) => { hand.went.push(path); } }));

type Node = ReactElement<Record<string, unknown>>;
function flatten(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(flatten);
  if (!value || typeof value !== 'object' || !('props' in value)) return [];
  return [value as Node, ...flatten((value as Node).props.children)];
}
function open<P>(component: (props: P) => unknown, props: P, permissions: string[]) {
  hand.state = [];
  hand.contexts = new Map<unknown, unknown>([[I18nContext, makeI18n('en', 'western', () => {}, () => {})], [DataContext, { accounts: [], permissions, plan: null, reloadAccounts: async () => {} }]]);
  const see = () => { hand.at = 0; return flatten(component(props)); };
  see();
  return see;
}
const warehouse = (id: string) => ({ id, code: id.toUpperCase(), name: { ar: id, en: id, ku: id }, active: true });

beforeEach(() => {
  hand.data = { items: [], stockDocs: [], warehouses: ['main', 'erbil'].map(warehouse), transferDestinations: ['main', 'erbil'].map(warehouse) };
  hand.went = [];
  vi.restoreAllMocks();
});

describe('the two warehouses of a transfer (2.1)', () => {
  const transfer = (permissions = ['admin']) => {
    const see = open(StockDocEditor, { kind: 'transfer' as const }, permissions);
    const selects = () => see().filter((n) => n.type === 'select');
    return {
      shown: () => selects().slice(0, 2).map((n) => n.props.value),
      offered: (at: number) => flatten(selects()[at]!.props.children).filter((n) => n.type === 'option').map((n) => n.props.value),
      choose: (at: number, id: string) => (selects()[at]!.props.onChange as (e: object) => void)({ target: { value: id } }),
      save: async () => { (see().find((n) => n.type === 'button' && n.props.children === 'Save as draft')!.props.onClick as () => void)(); await new Promise((done) => setTimeout(done)); }
    };
  };

  it('sends what "To" shows after "From" took its warehouse: with two warehouses it can’t be chosen again (fault 21)', async () => {
    const made = vi.spyOn(api, 'createStockDoc').mockResolvedValue({ id: 'd1' } as never);
    const doc = transfer();
    expect(doc.shown()).toEqual(['main', 'erbil']);
    doc.choose(0, 'erbil');
    expect(doc.shown()).toEqual(['erbil', 'main']);
    expect(doc.offered(1)).toEqual(['main']);
    await doc.save();
    expect(made.mock.calls[0]![0]).toMatchObject({ kind: 'transfer', warehouseId: 'erbil', toWarehouseId: 'main' });
    expect(hand.went).toEqual(['stock-doc/d1']);
  });

  it('keeps the "To" someone chose while "From" is another one', () => {
    hand.data.warehouses = hand.data.transferDestinations = ['main', 'erbil', 'basra'].map(warehouse);
    const doc = transfer();
    doc.choose(1, 'basra');
    doc.choose(0, 'erbil');
    expect(doc.shown()).toEqual(['erbil', 'basra']);
  });

  it('lets someone limited to one branch send from their warehouse to any other (fault 24)', async () => {
    hand.data.warehouses = [warehouse('erbil')];
    const made = vi.spyOn(api, 'createStockDoc').mockResolvedValue({ id: 'd1' } as never);
    const link = () => open(StockDocs, {}, ['stock'])().filter((n) => n.type === 'a').map((n) => n.props.href);
    expect(link()).toContain('#/new-stock-doc/transfer');
    const doc = transfer(['stock']);
    expect([doc.offered(0), doc.offered(1)]).toEqual([['erbil'], ['main']]);
    await doc.save();
    expect(made.mock.calls[0]![0]).toMatchObject({ warehouseId: 'erbil', toWarehouseId: 'main' });
    // a company with one warehouse still has nothing to send to
    hand.data.transferDestinations = [warehouse('erbil')];
    expect(link()).not.toContain('#/new-stock-doc/transfer');
  });

  it('asks an older office PC, which has no list of destinations, for the person’s own warehouses', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      const path = new URL(String(url), 'http://x').pathname;
      asked.push(path);
      const old = path.endsWith('/destinations');
      return new Response(JSON.stringify(old ? { error: 'not_found' } : [warehouse('main'), { ...warehouse('old'), active: false }]), { status: old ? 404 : 200, headers: { 'content-type': 'application/json' } });
    });
    try {
      expect((await api.transferDestinations()).map((w) => w.id)).toEqual(['main']);
    } finally { vi.unstubAllGlobals(); }
    expect(asked).toEqual(['/api/warehouses/destinations', '/api/warehouses']);
  });
});
