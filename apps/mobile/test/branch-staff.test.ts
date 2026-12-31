import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Item, Settings, Warehouse } from '../src/api';
import type { OfficeLink } from '../src/link';
import type { Lang } from '../src/i18n';
import { translate, type Key } from '../src/i18n';
import { forgetOffice, setOfficeScope } from '../src/office-cache';
import { LinkError } from '../src/link';
import { OfficeError } from '../src/answers';
import { askSafeAgain, fillTerms, lacksTerms, lastTerms, ownSafe, sellingTerms } from '../src/own-safe';
import { afterSale, saleEmptied, NEW_SALE, type Sale } from '../src/lists';
import { CollectScreen } from '../src/screens/customers';
import { CartScreen } from '../src/screens/sell';
import { TransferScreen } from '../src/screens/staff/transfer';
import { fromTo } from '../src/direction';
import { staffApi, type Destination } from '../src/staff/api';

// Someone limited to a branch: a sale and a receipt go on a safe of their own (the office refuses them the company's),
// and a transfer goes from their warehouse to any other of the company. Everyone else's stays as it was.

const now = vi.hoisted(() => ({
  states: [] as unknown[], cursor: 0,
  // what a screen asked for (run by the test) and what it was answered
  load: null as (() => Promise<unknown>) | null, data: undefined as unknown, error: null as unknown, loading: false,
  api: {} as Record<string, unknown>, me: {} as object, can: [] as string[], lists: {} as Record<string, unknown>,
  sent: [] as { kind: string; body: Record<string, unknown>; title?: string }[]
}));
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useEffect: () => {}, useRef: (v: unknown) => ({ current: v }),
  useState: (first: unknown) => {
    const i = now.cursor++;
    if (!(i in now.states)) now.states[i] = typeof first === 'function' ? (first as () => unknown)() : first;
    return [now.states[i], (v: unknown) => { now.states[i] = v; }];
  }
}));
vi.mock('react-native', () => ({ View: 'View', Keyboard: { dismiss: () => {} } }));
vi.mock('../src/use-load', () => ({
  useLoad: (load: () => Promise<unknown>) => { now.load = load; return { data: now.data, error: now.error, loading: now.loading, refreshing: false, reload: () => {} }; }
}));
vi.mock('../src/use-sending', () => ({ useSending: () => ({ busy: false, doing: null, sending: (work: () => Promise<void>) => work() }) }));
vi.mock('../src/confirm', () => ({ confirm: async () => true }));
vi.mock('../src/lists', async (original) => ({ ...(await original<typeof import('../src/lists')>()), useLists: () => now.lists }));
vi.mock('../src/ui', async () => {
  const { translate: word } = await import('../src/i18n');
  const { useState } = await import('react');
  const parts = ['Banner', 'Button', 'Card', 'Chip', 'EmptyState', 'ErrorState', 'Field', 'Group', 'IconButton', 'ListItem', 'Screen', 'Section', 'Segmented', 'Skeleton', 'Stepper', 'Txt'];
  const send = async (kind: string, body: Record<string, unknown>, summary?: { title?: string }) => { now.sent.push({ kind, body, ...(summary?.title ? { title: summary.title } : {}) }); return 'sent'; };
  return {
    ...Object.fromEntries(parts.map((p) => [p, p])),
    useNotice: () => useState(null), useShown: () => ({ current: true }),
    useLook: () => ({ lang: 'en', t: (k: Key, v?: Record<string, string | number>) => word('en' as Lang, k, v) }),
    useApp: () => ({
      api: now.api, me: now.me, can: (f: string) => now.can.includes(f), nav: () => {}, go: () => {}, explain: String, queue: send,
      queueFor: async (kind: string, body: Record<string, unknown>, summary?: { title?: string }) => ({ result: await send(kind, body, summary), answer: null })
    })
  };
});

type Node = { type: unknown; props: Record<string, unknown> };
function flatten(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(flatten);
  if (!value || typeof value !== 'object' || !('props' in value)) return [];
  const node = value as Node;
  return [node, ...flatten(node.props.footer), ...flatten(node.props.children)];
}
const draw = (screen: () => unknown) => { now.cursor = 0; return flatten(screen()); };
const press = async (nodes: Node[], label: string) => {
  (nodes.find((n) => n.type === 'Button' && n.props.label === label)!.props.onPress as () => void)();
  await new Promise((done) => setTimeout(done, 0));
};
const names = (en: string) => ({ ar: en, en, ku: en });
const settings: Settings = { companyName: names('Co'), defaultRateX100: 142_000, postingAccounts: { cash: '1811' } };
const OWN = ['1831', '1812', '1813'].map((code) => ({ code, name: names(code) }));
const who = (branchLimited: boolean) => ({ signInRequired: true, user: { id: 'u1', name: 'Las', roles: ['preparer'], permissions: ['entries.prepare', 'sales'], branchLimited } });
const offline = () => Promise.reject(new Error('offline'));

beforeEach(() => {
  now.states = []; now.data = undefined; now.error = null; now.loading = false; now.sent = []; now.api = {}; now.can = ['sale', 'collect', 'figures']; now.me = who(false);
  forgetOffice();
  setOfficeScope('office-1');
});

describe('the safe of a sale and of a receipt', () => {
  it('is the company\'s when the person may use it, else the first of their own, never a bank; with no list, the company\'s', () => {
    expect(ownSafe([...OWN, { code: '1811' }], '1811')).toBe('1811');
    expect(ownSafe(OWN, '1811')).toBe('1812');
    expect(ownSafe([{ code: '1831' }], '1811')).toBe('1811');
    expect(ownSafe([], '1811')).toBe('1811');
  });

  it('is asked of the office only for someone limited to a branch who sees its safes', async () => {
    const moneyAccounts = vi.fn(async () => OWN);
    const api = { settings: async () => settings, moneyAccounts };
    expect(await sellingTerms(api, false, true)).toEqual({ settings, cash: '1811', rateX100: 142_000 });
    expect(await sellingTerms(api, true, false)).toEqual({ settings, cash: '1811', rateX100: 142_000 });
    expect(moneyAccounts).not.toHaveBeenCalled();
    expect(await sellingTerms(api, true, true)).toEqual({ settings, cash: '1812', rateX100: 142_000 });
    // an office of 2.1 names a salesperson's own safe in the settings
    const theirs = { ...settings, postingAccounts: { cash: '1814' } };
    expect(await sellingTerms({ settings: async () => theirs, moneyAccounts }, true, false)).toEqual({ settings: theirs, cash: '1814', rateX100: 142_000 });
    // the office refuses the list: as today
    expect((await sellingTerms({ settings: async () => settings, moneyAccounts: offline }, true, true)).cash).toBe('1811');
  });

  it('is the one read last while the office can\'t be reached, with the rate, for this office alone; never a guess', async () => {
    const api = { settings: async () => settings, moneyAccounts: async () => OWN };
    const away = { settings: offline, moneyAccounts: offline };
    expect(await sellingTerms(away, true, true)).toEqual({ settings: null, cash: '', rateX100: 0 });
    await sellingTerms({ ...api, settings: async () => ({ ...settings, defaultRateX100: 150_500 }) }, true, true);
    expect(await sellingTerms(away, true, true)).toEqual({ settings: null, cash: '1812', rateX100: 150_500 });
    // no longer limited: the company's again
    await sellingTerms(api, false, true);
    expect(await sellingTerms(away, false, true)).toEqual({ settings: null, cash: '1811', rateX100: 142_000 });
    await sellingTerms(api, true, true);
    setOfficeScope('office-2');
    expect(lastTerms()).toEqual({ cash: '', rateX100: 0 });
  });

  it('is filled in when it is sent, if it wasn\'t known when it was made; it waits while the office doesn\'t say', () => {
    const terms = { cash: '1812', rateX100: 150_500 };
    const dinars = { payment: 'cash', cashAccountCode: '', currency: 'IQD', rateX100: 0 };
    expect(lacksTerms(dinars)).toBe(true);
    expect(fillTerms(dinars, terms)).toEqual({ ...dinars, cashAccountCode: '1812' });
    // on credit: no safe, but a dollar sale needs its rate
    const dollars = { payment: 'credit', currency: 'USD', rateX100: 0 };
    expect(fillTerms(dollars, terms)).toEqual({ ...dollars, rateX100: 150_500 });
    expect(() => fillTerms(dinars, { cash: '', rateX100: 0 })).toThrow(LinkError);
    // known already, or another kind of change: as it is
    for (const body of [{ cashAccountCode: '1811', currency: 'USD', rateX100: 142_000 }, { payment: 'credit', currency: 'IQD', rateX100: 0 }, { counts: [] }, null]) {
      expect(lacksTerms(body)).toBe(false);
      expect(fillTerms(body, terms)).toBe(body);
    }
  });

  it('is asked of the office again for one it refused as outside their branches', () => {
    const body = { cashAccountCode: '1811', currency: 'IQD', rateX100: 100 };
    expect(askSafeAgain({ kind: 'sale', error: 'branch_forbidden', body })).toEqual({ ...body, cashAccountCode: '' });
    expect(askSafeAgain({ kind: 'sale', error: 'period_locked', body })).toBeUndefined();
    expect(askSafeAgain({ kind: 'expense', error: 'branch_forbidden', body })).toBeUndefined();
    expect(askSafeAgain({ kind: 'sale', error: 'branch_forbidden', body: { payment: 'credit' } })).toBeUndefined();
  });

  const item: Item = { id: 'i-1', code: 'CH1', name: names('Charger'), barcode: '', unit: 'piece', salePrice: 9000, saleCurrency: 'IQD', qtyMilli: 0 } as unknown as Item;
  it('goes with a sale from the cart', async () => {
    now.lists = { cart: [{ item, qty: 2 }], setCart: () => {}, saleGone: () => {}, customer: null, setCustomer: () => {}, warehouseId: 'w-1', setWarehouseId: () => {}, warehouses: [], saleAs: NEW_SALE, setSaleAs: () => {} };
    now.api = { settings: async () => settings, moneyAccounts: async () => OWN };
    for (const [limited, cash] of [[false, '1811'], [true, '1812']] as const) {
      now.states = []; now.sent = []; now.data = undefined;
      now.me = who(limited);
      draw(CartScreen);
      now.data = await now.load!();
      await press(draw(CartScreen), translate('en', 'sendDraft'));
      expect(now.sent).toMatchObject([{ kind: 'sale', body: { payment: 'cash', cashAccountCode: cash, warehouseId: 'w-1' } }]);
    }
  });

  it('is sent on credit, or as an order, as it was chosen before the customer was', async () => {
    const customer = { id: 'c-1', name: 'Raz' };
    now.api = { settings: async () => settings, moneyAccounts: async () => OWN };
    now.can = ['sale', 'order'];
    for (const [saleAs, kind, body] of [[{ mode: 'sale', payment: 'credit' }, 'sale', { payment: 'credit', partyId: 'c-1' }], [{ mode: 'order', payment: 'cash' }, 'order', { partyId: 'c-1' }]] as const) {
      now.states = []; now.sent = [];
      const kept: unknown[] = [];
      now.lists = { cart: [{ item, qty: 2 }], setCart: () => {}, customer, setCustomer: () => {}, saleGone: (gone: Sale) => kept.push(afterSale({ cart: [{ item, qty: 2 }], customer, saleAs } as unknown as Sale, gone).saleAs), warehouseId: 'w-1', setWarehouseId: () => {}, warehouses: [], saleAs, setSaleAs: () => {} };
      const label = saleAs.mode === 'sale' ? 'sendDraft' : 'sendOrder';
      await press(draw(CartScreen), translate('en', label as Key));
      expect(now.sent).toMatchObject([{ kind, body }]);
      // and the next sale starts anew
      expect(kept).toEqual([NEW_SALE]);
    }
  });

  it('starts anew when the last line is taken off: the next sale isn\'t on credit for this one\'s customer', () => {
    for (const [cart, anew] of [[[{ item, qty: 2 }], true], [[{ item, qty: 2 }, { item: { ...item, id: 'i-2', name: names('Cable') }, qty: 1 }], false]] as const) {
      const set: Record<string, unknown> = {};
      now.lists = { cart, setCart: (c: unknown[]) => { set.lines = c.length; }, customer: { id: 'c-1', name: 'Raz' }, setCustomer: (c: unknown) => { set.customer = c; }, warehouseId: 'w-1', setWarehouseId: () => {}, warehouses: [],
        saleAs: { mode: 'sale', payment: 'credit' }, setSaleAs: (a: unknown) => { set.saleAs = a; },
        saleEmptied: () => Object.assign(set, saleEmptied({ cart: [...cart], customer: null, saleAs: { mode: 'sale', payment: 'credit' } })) };
      now.states = [];
      const bin = draw(CartScreen).find((n) => n.type === 'IconButton' && n.props.label === `${translate('en', 'remove')} Charger`)!;
      (bin.props.onPress as () => void)();
      expect(set).toEqual(anew ? { cart: [], customer: null, saleAs: NEW_SALE } : { lines: 1 });
    }
  });

  it('goes with money received from a customer', async () => {
    now.api = { settings: async () => settings, moneyAccounts: async () => OWN, customer: async () => ({ id: 'c-1', name: 'Raz', accountCode: '161', balance: 50_000 }) };
    for (const [limited, cash] of [[false, '1811'], [true, '1812']] as const) {
      now.states = []; now.sent = []; now.loading = true; now.data = undefined;
      now.me = who(limited);
      const page = () => CollectScreen({ id: 'c-1' });
      draw(page);
      now.data = await now.load!();
      now.loading = false;
      const amount = draw(page).find((n) => n.type === 'Field' && n.props.label === translate('en', 'amount'))!;
      (amount.props.onChangeText as (s: string) => void)('25000');
      await press(draw(page), translate('en', 'collectSend'));
      expect(now.sent).toMatchObject([{ kind: 'receipt', body: { cashAccountCode: cash, currency: 'IQD', items: [{ partyId: 'c-1', amount: 25_000 }] } }]);
    }
  });
});

describe('where a transfer may go', () => {
  const place = (id: string): Destination => ({ id, code: id, name: names(`Store ${id}`) });
  const own = (id: string): Warehouse => ({ ...place(id), active: true });
  const line = { item: { id: 'i-1', code: 'CH1', name: names('Charger'), unit: 'piece' }, qtyMilli: 4000 };
  const lists = (warehouses: Warehouse[], transferWarehouses: { from: string | null; to: string | null } = { from: null, to: null }) => {
    now.lists = { warehouses, transfer: [line], setTransfer: () => {}, transferWarehouses, setTransferWarehouses: (w: object) => { now.lists.transferWarehouses = w; } };
  };
  const chips = (nodes: Node[], title: Key) => {
    const group = nodes.find((n) => n.props.accessibilityLabel === translate('en', title));
    return flatten(group?.props.children).filter((n) => n.type === 'Chip').map((n) => `${String(n.props.label)}${n.props.on ? ' *' : ''}`);
  };
  const needsTwo = (nodes: Node[]) => nodes.some((n) => n.type === 'EmptyState' && n.props.title === translate('en', 'mvNeedsTwo'));

  it('is every warehouse of the company for someone with one warehouse of a branch', async () => {
    lists([own('w-2')]);
    now.api = { transferDestinations: async () => [place('w-1'), place('w-2'), place('w-3')] };
    now.loading = true;
    // until the office has answered: not yet "you need two"
    let nodes = draw(TransferScreen);
    expect([needsTwo(nodes), nodes.some((n) => n.type === 'Skeleton')]).toEqual([false, true]);
    now.data = await now.load!();
    now.loading = false;
    nodes = draw(TransferScreen);
    expect(chips(nodes, 'mvFrom')).toEqual(['Store w-2 *']);
    expect(chips(nodes, 'mvTo')).toEqual(['Store w-1 *', 'Store w-3']);
    await press(nodes, translate('en', 'mvSend'));
    expect(now.sent).toMatchObject([{ kind: 'transfer', title: fromTo('Store w-2', 'Store w-1', false), body: { warehouseId: 'w-2', toWarehouseId: 'w-1' } }]);
    // kept for when the link drops
    now.api = { transferDestinations: offline };
    draw(TransferScreen);
    expect(await now.load!()).toHaveLength(3);
  });

  it('is the phone\'s own list with an older office', async () => {
    const none = () => Promise.reject(new OfficeError(404, 'not_found', null));
    for (const [answer, n] of [[async () => null, 1], [none, 1], [async () => null, 2]] as const) {
      lists([own('w-1'), own('w-2')].slice(0, n));
      now.api = { transferDestinations: answer };
      draw(TransferScreen);
      now.data = await now.load!();
      expect(now.data).toBeNull();
      const nodes = draw(TransferScreen);
      expect(needsTwo(nodes)).toBe(n === 1);
      expect(chips(nodes, 'mvTo')).toEqual(n === 1 ? [] : ['Store w-2 *']);
    }
  });

  it('is not said to need two warehouses while the office can\'t be asked: the reading fails, and is made again', async () => {
    lists([own('w-1')]);
    now.api = { transferDestinations: offline };
    draw(TransferScreen);
    await expect(now.load!()).rejects.toThrow('offline');
    now.error = new LinkError('closed');
    const nodes = draw(TransferScreen);
    expect(needsTwo(nodes)).toBe(false);
    expect(nodes.find((n) => n.type === 'EmptyState')?.props.text).toBe(translate('en', 'needsOnline'));
  });

  it('is never another one than was chosen: none, and nothing to press, until the chosen one is there', async () => {
    lists([own('w-2'), own('w-3')], { from: 'w-2', to: 'w-1' });
    now.loading = true;
    const move = (nodes: Node[]) => nodes.find((n) => n.type === 'Button' && n.props.label === translate('en', 'mvSend'))!;
    let nodes = draw(TransferScreen);
    expect(chips(nodes, 'mvTo')).toEqual(['Store w-3']);
    expect(move(nodes).props.disabled).toBe(true);
    await press(nodes, translate('en', 'mvSend'));
    expect(now.sent).toEqual([]);
    now.loading = false;
    now.data = [place('w-1'), place('w-2'), place('w-3')];
    nodes = draw(TransferScreen);
    expect(chips(nodes, 'mvTo')).toEqual(['Store w-1 *', 'Store w-3']);
    expect(move(nodes).props.disabled).toBe(false);
  });

  it('starts, as before, at the next warehouse of their own', () => {
    // (another branch's comes first in the company's list)
    lists([own('w-2'), own('w-3')]);
    now.data = [place('w-1'), place('w-2'), place('w-3')];
    expect(chips(draw(TransferScreen), 'mvTo')).toEqual(['Store w-1', 'Store w-3 *']);
    lists([own('w-1')]);
    now.data = [place('w-1')];
    expect(needsTwo(draw(TransferScreen))).toBe(true);
  });

  it('is read from the office\'s list; an office without it, or one that refuses the phone, gives none', async () => {
    const answers = [{ s: 200, b: [place('w-1')] }, { s: 404, b: { error: 'not_found' } }, { s: 403, b: { error: 'forbidden', details: { phone: true } } }, { s: 500, b: { error: 'internal' } }];
    const asked: string[] = [];
    const api = staffApi({ request: async (m: string, p: string) => { asked.push(`${m} ${p}`); return answers.shift()!; } } as unknown as OfficeLink);
    expect(await api.transferDestinations()).toEqual([place('w-1')]);
    expect(await api.transferDestinations()).toBeNull();
    expect(await api.transferDestinations()).toBeNull();
    await expect(api.transferDestinations()).rejects.toThrow();
    expect(new Set(asked)).toEqual(new Set(['GET /api/warehouses/destinations']));
  });
});
