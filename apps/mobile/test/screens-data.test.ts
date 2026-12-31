import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OfficeError, type CountSession, type Item, type OfficeApi, type Warehouse } from '../src/api';
import { LinkError } from '../src/link';
import { translate, type Key } from '../src/i18n';
import { afterSale, NEW_SALE, type Arrival, type Sale, type SaleAs } from '../src/lists';
import { forgetOffice, setOfficeScope } from '../src/office-cache';
import type { OutboxItem } from '../src/outbox';
import { sendItem } from '../src/send';
import { CountScreen } from '../src/screens/items';
import { CartScreen } from '../src/screens/sell';
import { ReceiveOrderScreen } from '../src/screens/staff/receive';

// What two screens send when the link is slow or gone (phone app 1.3): a count goes into the open count of its own
// warehouse, also after the page was opened again without the link; what is added to an arrival while another part of it
// is on its way stays on the list.

const now = vi.hoisted(() => ({
  states: [] as unknown[], cursor: 0, loads: [] as (() => Promise<unknown>)[], data: [] as unknown[], at: 0,
  api: {} as Record<string, unknown>, can: [] as string[], lists: {} as Record<string, unknown>, state: 'online', result: 'sent',
  sent: [] as { kind: string; body: unknown; target?: string }[], during: null as (() => void) | null, refusal: null as Error | null, apart: [] as unknown[]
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
vi.mock('react-native', () => ({ View: 'View', Image: 'Image', Alert: {}, Keyboard: {}, Pressable: 'Pressable' }));
vi.mock('expo-camera', () => ({ CameraView: 'CameraView', useCameraPermissions: () => [null, () => {}] }));
vi.mock('expo-image-manipulator', () => ({ ImageManipulator: {}, SaveFormat: {} }));
vi.mock('expo-image-picker', () => ({}));
vi.mock('../src/screens/scanner', () => ({}));
vi.mock('../src/staff/files', () => ({ deleteTemporary: () => {} }));
vi.mock('../src/use-load', () => ({
  useLoad: (load: () => Promise<unknown>) => { const i = now.at++; now.loads[i] = load; return { data: now.data[i], error: null, loading: false, refreshing: false, reload: () => {} }; }
}));
vi.mock('../src/use-sending', () => ({ useSending: () => ({ busy: false, doing: null, sending: (work: () => Promise<void>) => work() }) }));
vi.mock('../src/lists', async (original) => ({ ...(await original<typeof import('../src/lists')>()), useLists: () => now.lists }));
vi.mock('../src/ui', async () => {
  const { translate: word } = await import('../src/i18n');
  const { useState } = await import('react');
  const queue = async (kind: string, body: unknown, _s: unknown, target?: string, apart?: () => boolean) => {
    now.during?.();
    if (now.refusal) { now.apart.push(apart?.()); throw now.refusal; }
    now.sent.push({ kind, body, ...(target ? { target } : {}) });
    return now.result;
  };
  return new Proxy({
    useNotice: () => useState(null), useShown: () => ({ current: true }),
    useLook: () => ({ lang: 'en', t: (k: Key, v?: Record<string, string | number>) => word('en', k, v) }),
    useApp: () => ({ api: now.api, me: null, state: now.state, outbox: [], can: (f: string) => now.can.includes(f), nav: () => {}, go: () => {}, explain: String, toast: () => {}, queue, queueFor: async (...a: Parameters<typeof queue>) => ({ result: await queue(...a), answer: null }) })
  } as Record<string, unknown>, { get: (o, k) => (k in o ? o[k as string] : k === 'then' ? undefined : String(k)), has: () => true });
});

type Node = { type: unknown; props: Record<string, unknown> };
function flatten(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(flatten);
  if (!value || typeof value !== 'object' || !('props' in value)) return [];
  const node = value as Node;
  return [node, ...flatten(node.props.footer), ...flatten(node.props.children)];
}
const draw = (screen: () => unknown) => { now.cursor = 0; now.at = 0; return flatten(screen()); };
const button = (nodes: Node[], label: Key) => nodes.find((n) => n.type === 'Button' && n.props.label === translate('en', label))!;
const names = (en: string) => ({ ar: en, en, ku: en });
const item = (id: string) => ({ id, code: id.toUpperCase(), name: names(id), barcode: '', unit: 'piece', salePrice: 1000, saleCurrency: 'IQD', qtyMilli: 0 }) as unknown as Item;
const store = (id: string): Warehouse => ({ id, code: id, name: names(id), active: true });
const settle = () => new Promise((done) => setTimeout(done, 0));

beforeEach(() => {
  Object.assign(now, { states: [], loads: [], data: [], api: {}, can: [], lists: {}, state: 'online', result: 'sent', sent: [], during: null });
  forgetOffice();
  setOfficeScope('office-1');
});

describe('a count', () => {
  const session = { id: 'count-1', lines: [] } as unknown as CountSession;
  const page = async () => { draw(CountScreen); now.data[0] = await now.loads[0]!(); return draw(CountScreen); };
  const start = (warehouseId: string) => {
    now.can = ['countSession'];
    now.lists = { saleAs: NEW_SALE, warehouses: [store('w-1'), store('w-2')], warehouseId, setWarehouseId: () => {}, count: [{ item: item('lamb'), qty: 14 }], setCount: () => {} };
  };
  const away = async () => { throw new LinkError('closed'); };

  it('goes into the open count although the page was opened again without the link', async () => {
    start('w-1');
    now.api = { openCount: async () => session };
    await page();
    now.states = []; now.data = []; now.state = 'offline'; now.result = 'queued'; now.api = { openCount: away };
    (button(await page(), 'sendCount').props.onPress as () => void)();
    await settle();
    expect(now.sent).toMatchObject([{ kind: 'countSession', target: 'count-1' }]);
    // finished on the PC before it gets there: the same quantities go as a list for the admin, and it says so
    const asked: unknown[] = [];
    const over = (code: string) => ({
      countInto: async (id: string, body: unknown) => { asked.push([id, body]); throw new OfficeError(409, code, null); },
      sendCount: async (body: unknown, key: string) => { asked.push([key, body]); return { id: 'list-1' }; }
    }) as unknown as OfficeApi;
    const kept = { ...now.sent[0]!, id: 'key-1' } as unknown as OutboxItem;
    expect(await sendItem(over('action_not_allowed'), kept, async () => null)).toEqual({ id: 'list-1', asList: true });
    expect(asked).toEqual([
      ['count-1', { counts: [{ itemId: 'lamb', countedMilli: 14_000 }] }],
      ['key-1', { warehouseId: 'w-1', lines: [{ itemId: 'lamb', code: 'LAMB', name: 'lamb', qty: 14 }] }]
    ]);
    await expect(sendItem(over('forbidden'), kept, async () => null)).rejects.toThrow('forbidden');
    // one kept by an older app has no list with it: refused, as before
    const { list: _, ...old } = kept.body as { list: unknown };
    await expect(sendItem(over('action_not_allowed'), { ...kept, body: old }, async () => null)).rejects.toThrow('action_not_allowed');
  });

  it('says it goes as a list of its own when it isn\'t known whether one is open', async () => {
    start('w-1');
    now.state = 'offline'; now.result = 'queued'; now.api = { openCount: away };
    (button(await page(), 'sendCount').props.onPress as () => void)();
    await settle();
    expect(now.sent).toMatchObject([{ kind: 'count' }]);
    const said = draw(CountScreen).find((n) => n.type === 'Screen')?.props.notice as { kind: string; text: string } | null;
    expect(said?.kind).toBe('warn');
    expect(said?.text).toContain(translate('en', 'countAsList'));
  });

  it('never goes into the open count of the warehouse chosen before', async () => {
    start('w-1');
    now.api = { openCount: async (id: string) => (id === 'w-1' ? session : null) };
    await page();
    // another warehouse chosen, its answer not here yet
    now.lists.warehouseId = 'w-2';
    expect(button(draw(CountScreen), 'sendCount').props.disabled).toBe(true);
    (button(await page(), 'sendCount').props.onPress as () => void)();
    await settle();
    expect(now.sent).toMatchObject([{ kind: 'count' }]);
  });
});

describe('the next sale, begun while the last one is on its way', () => {
  type Who = { id: string; name: string } | null;
  const las = { id: 'c-1', name: 'Las' };
  const raz = { id: 'c-2', name: 'Raz' };
  /** the sale of a lamb is sent; `meanwhile` is what the person does before the answer; what the screen holds then */
  async function after(customer: Who, saleAs: SaleAs, meanwhile: (set: { customer(c: Who): void; saleAs(a: SaleAs): void; lines(l: unknown[]): void }) => void) {
    const kept = { cart: [{ item: item('lamb'), qty: 1 }] as unknown[], customer, saleAs };
    now.can = ['sale', 'order'];
    now.lists = {
      warehouses: [store('w-1')], warehouseId: 'w-1', ...kept, now: () => ({ sale: kept, transfer: [], transferWarehouses: { from: null, to: null } }),
      saleGone: (gone: Sale, whole: Sale['cart']) => { Object.assign(kept, afterSale(kept as unknown as Sale, gone, whole)); }
    };
    now.data[0] = { settings: null, cash: '1811', rateX100: 142_000 };
    now.during = () => meanwhile({ customer: (c) => { kept.customer = c; }, saleAs: (a) => { kept.saleAs = a; }, lines: (l) => { kept.cart = [...l, ...kept.cart]; } });
    (button(draw(CartScreen), 'sendDraft').props.onPress as () => void)();
    await settle();
    expect(now.sent).toHaveLength(now.refusal ? 0 : 1);
    return kept;
  }

  it('keeps its customer and how it is paid (it was sent as a cash sale, without a word)', async () => {
    const rice = { item: item('rice'), qty: 1 };
    const next: SaleAs = { mode: 'sale', payment: 'credit' };
    const kept = await after(null, NEW_SALE, (set) => { set.lines([rice]); set.saleAs(next); set.customer(raz); });
    expect(kept).toEqual({ cart: [rice], customer: raz, saleAs: next });
  });

  it('takes nothing of the last one: neither its customer nor its credit', async () => {
    expect(await after(las, { mode: 'sale', payment: 'credit' }, () => {})).toEqual({ cart: [], customer: null, saleAs: NEW_SALE });
    // only the customer was chosen anew
    now.sent = []; now.states = [];
    now.data = [];
    expect(await after(null, NEW_SALE, (set) => set.customer(raz))).toEqual({ cart: [], customer: raz, saleAs: NEW_SALE });
  });

  it('is never made one with a sale the office refused meanwhile: that one waits apart, with its own customer', async () => {
    const rice = { item: item('rice'), qty: 1 };
    const lamb = { item: item('lamb'), qty: 1 };
    const credit: SaleAs = { mode: 'sale', payment: 'credit' };
    now.refusal = new OfficeError(400, 'validation', [{ code: 'inactive_item', line: 1 }]);
    try {
      const kept = await after(las, credit, (set) => { set.lines([rice]); set.customer(raz); });
      expect(kept).toEqual({ cart: [rice], customer: raz, saleAs: credit });
      expect(now.apart).toEqual([true]);
      expect(JSON.stringify(now.states)).toContain('Las: refused by the PC, and kept apart under Waiting to send.');
      // nothing begun meanwhile: it is still the sale on the screen, to be put right
      now.apart = []; now.states = []; now.data = [];
      expect(await after(las, credit, () => {})).toEqual({ cart: [lamb], customer: las, saleAs: credit });
      expect(now.apart).toEqual([false]);
      expect(JSON.stringify(now.states)).not.toContain('kept apart');
    } finally {
      now.refusal = null; now.apart = [];
    }
  });

  it('never turns into a cash sale by itself: begun under "On credit" it stays on credit, and asks for its customer', async () => {
    const rice = { item: item('rice'), qty: 1 };
    const credit: SaleAs = { mode: 'sale', payment: 'credit' };
    // the customer chosen, "On credit" already standing there from the last one
    expect(await after(las, credit, (set) => { set.lines([rice]); set.customer(raz); })).toEqual({ cart: [rice], customer: raz, saleAs: credit });
    now.sent = []; now.states = []; now.data = [];
    expect(await after(las, credit, (set) => set.customer(raz))).toEqual({ cart: [], customer: raz, saleAs: credit });
    // only the item scanned: the last one's customer doesn't get it, nor does the cash box
    now.sent = []; now.states = []; now.data = [];
    expect(await after(las, credit, (set) => set.lines([rice]))).toEqual({ cart: [rice], customer: null, saleAs: credit });
  });
});

describe('what arrived of an order', () => {
  it('keeps a line added while the others are on their way', async () => {
    const line = (id: string) => ({ item: { id, code: id, name: names(id), unit: 'piece' }, qtyMilli: 2000 });
    let arrival: Arrival = { orderId: 'o-1', lines: [line('lamb')] };
    now.lists = {
      warehouses: [store('w-1')], get arrival() { return arrival; },
      setArrival: (a: Arrival | ((n: Arrival) => Arrival)) => { arrival = typeof a === 'function' ? a(arrival) : a; }
    };
    now.data[0] = {
      id: 'o-1', number: 'PO-1', status: 'sent', currency: 'IQD', receipts: [], warehouse: null, party: { id: 'p-1', name: 'Raz' },
      lines: ['lamb', 'rice'].map((id, i) => ({ seq: i + 1, itemId: id, itemCode: id, itemName: names(id), unit: 'piece', qtyMilli: 5000, remainingMilli: 5000, receivedMilli: 0 }))
    };
    now.during = () => { arrival = { orderId: 'o-1', lines: [line('rice'), ...arrival!.lines] }; };
    const page = () => ReceiveOrderScreen({ id: 'o-1' });
    (button(draw(page), 'rcvSend').props.onPress as () => void)();
    await settle();
    expect(now.sent).toHaveLength(1);
    expect(arrival!.lines.map((l) => l.item.id)).toEqual(['rice']);
  });
});
