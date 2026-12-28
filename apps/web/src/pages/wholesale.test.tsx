import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BUSINESS_FEATURE, BUSINESS_TYPES, PLANS } from '@qasa/core';
import { api, ApiError } from '../api.ts';
import { DataContext, ErrorBox, errorMessages, SearchCombo } from '../components.tsx';
import { I18nContext, isKey, makeI18n } from '../i18n.ts';
import { NAV } from '../nav.ts';
import { WHOLESALE_TEXT } from '../i18n/wholesale.ts';
import { BatchPick } from '../industry/BatchFields.tsx';
import { fxApi } from '../industry/fx-api.ts';
import { pricesApi } from '../industry/prices-api.ts';
import { wholesaleApi, type OrderLineView, type OrderView, type RepView, type ShortDatedLine } from '../industry/wholesale-api.ts';
import {
  CollectForm, DeliverWindow, FreeQuantities, HandOverForm, LicenceChip, licenceState, lineBatches, OrderActions, OrderForm, orderLines, orderPrice, orderReady, orderRows, OrderWindow, Settings,
  ShortDatedWindow, shortDatedLines, splitState, vanMoveBody, VanMoveForm, Vans, wholesaleTabsFor, WHOLESALE_TABS
} from './Wholesale.tsx';

// There is no browser here. A window is either rendered to plain markup, or worked by hand: while `hand.on` the hooks
// keep their state between two calls of the component, and its buttons are found in the tree it returns.
const hand = vi.hoisted(() => ({ on: false, at: 0, state: [] as unknown[], contexts: new Map<unknown, unknown>(), data: {} as Record<string, unknown>, errors: {} as Record<string, unknown> }));
vi.mock('react', async (original) => {
  const real = await original<typeof import('react')>();
  const value = (v: unknown, was?: unknown) => (typeof v === 'function' ? (v as (was: unknown) => unknown)(was) : v);
  return {
    ...real,
    useState: (first: unknown) => {
      if (!hand.on) return real.useState(first);
      const i = hand.at++;
      if (!(i in hand.state)) hand.state[i] = value(first);
      return [hand.state[i], (next: unknown) => { hand.state[i] = value(next, hand.state[i]); }];
    },
    useEffect: (run: () => void, deps?: unknown[]) => { if (hand.on) run(); else real.useEffect(run, deps); },
    useMemo: (make: () => unknown, deps: unknown[]) => (hand.on ? make() : real.useMemo(make, deps)),
    useRef: (first: unknown) => {
      if (!hand.on) return real.useRef(first);
      const i = hand.at++;
      if (!(i in hand.state)) hand.state[i] = { current: first };
      return hand.state[i];
    },
    useContext: (c: never) => (hand.on ? hand.contexts.get(c) : real.useContext(c))
  };
});
vi.mock('../components.tsx', async (original) => ({
  ...(await original<typeof import('../components.tsx')>()),
  useToast: () => () => {},
  // what a page loads, by the name of the call ("items", "parties", …)
  useLoad: (load: () => unknown) => ({ data: Object.entries(hand.data).find(([call]) => String(load).includes(`.${call}(`))?.[1] ?? null, error: Object.entries(hand.errors).find(([call]) => String(load).includes(`.${call}(`))?.[1] ?? null, loading: false, reload: () => {} })
}));

// who a controlled medicine goes to: what a delivery asked about, and what was answered (null: the question was closed)
const controlled = vi.hoisted(() => ({ asked: [] as { lines: { lineNo: number; itemId: string }[]; buyer: string | null; partyLicenceNo: string | null }[], answer: [] as { lineNo: number; patient: string }[] | null, refused: 0, forgotten: 0 }));
vi.mock('../industry/PharmacyPrompts.tsx', async (original) => ({
  ...(await original<typeof import('../industry/PharmacyPrompts.tsx')>()),
  useControlledBefore: () => ({
    dialog: null, ask: async (sale: (typeof controlled.asked)[number]) => { controlled.asked.push(sale); return controlled.answer; }, refresh: () => {}, refused: () => { controlled.refused++; }, forget: () => { controlled.forgotten++; }
  })
}));

const LANGS = ['ar', 'en', 'ku'] as const;
const i18n = Object.fromEntries(LANGS.map((l) => [l, makeI18n(l, 'western', () => {}, () => {})])) as Record<(typeof LANGS)[number], ReturnType<typeof makeI18n>>;
const data = { accounts: [], permissions: ['admin'], plan: null } as never;
const html = (node: ReactNode, lang: (typeof LANGS)[number] = 'en') =>
  renderToStaticMarkup(<I18nContext.Provider value={i18n[lang]}><DataContext.Provider value={data}>{node}</DataContext.Provider></I18nContext.Provider>);

type Node = ReactElement<Record<string, unknown>>;
function flatten(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(flatten);
  if (!value || typeof value !== 'object' || !('props' in value)) return [];
  return [value as Node, ...flatten((value as Node).props.children)];
}
/** Works a component by hand: `see()` is what it shows now, in English. `who`: what the company and the person signed in are. */
function open<P>(component: (props: P) => unknown, props: P, who: object = data) {
  hand.state = [];
  hand.contexts = new Map<unknown, unknown>([[I18nContext, i18n.en], [DataContext, who]]);
  const see = () => {
    hand.on = true;
    hand.at = 0;
    try { return flatten(component(props)); } finally { hand.on = false; }
  };
  const part = (type: unknown) => see().filter((n) => n.type === type);
  const button = (label: string) => see().find((n) => n.type === 'button' && n.props.children === label);
  return { see, part, button, press: async (label: string) => { (button(label)!.props.onClick as () => void)(); await new Promise((done) => setTimeout(done)); } };
}

const name = (text: string) => ({ ar: text, en: text, ku: text });
const line = (patch: Partial<OrderLineView>): OrderLineView => ({
  lineNo: 1, itemId: 'med', itemCode: 'MED', itemName: name('Medicine'), qtyMilli: 10_000, unit: null, unitQtyMilli: null, unitPrice: 4_000, amount: 40_000, trackBatches: true, ...patch
});
const order = (patch: Partial<OrderView>): OrderView => ({
  id: 'o1', number: 'SO-2026-00001', repId: null, repName: null, partyId: 'shop', partyName: 'Shop B', date: '2026-11-20', warehouseId: 'main', currency: 'IQD', rateX100: 100, status: 'approved',
  total: 40_000, limitCheck: 'ok', overrideBy: null, overrideReason: null, approvedBy: 'Las', approvedAt: '2026-11-20T09:00:00.000Z', invoiceId: null, invoiceNumber: null, notes: '', createdBy: 'Raz',
  createdAt: '2026-11-20T08:00:00.000Z', lines: [line({})], actions: ['deliver', 'cancel'], partyLicenceNo: null, partyLicenceExpiry: null, licence: 'ok', ...patch
});
const withFree = [line({}), line({ lineNo: 2, qtyMilli: 2_000, unitPrice: 0, amount: 0 })];
const med = { id: 'med', code: 'MED', name: name('Medicine'), unit: 'box', units: [{ unit: 'carton', factorMilli: 10_000, salePrice: 40_000 }], salePrice: 4_000, saleCurrency: 'IQD', trackBatches: true, barcode: '' };
const tea = { id: 'tea', code: 'TEA', name: name('Tea'), unit: 'box', units: [], salePrice: 2_000, saleCurrency: 'IQD', trackBatches: false, barcode: '' };

beforeEach(() => {
  hand.on = false;
  hand.data = {};
  hand.errors = {};
  Object.assign(controlled, { asked: [], answer: [], refused: 0, forgotten: 0 });
  vi.restoreAllMocks();
});

// Wholesale and distribution (1.8): a business type of its own, on the paid plans, with its page in the industry menu
// for companies that chose it; reps, routes and the rules are an admin's.

describe('wholesale and distribution', () => {
  it('is a business type of the paid plans, never Free', () => {
    expect(BUSINESS_TYPES).toContain('wholesale');
    expect(BUSINESS_FEATURE.wholesale).toBe('wholesale');
    expect(PLANS.free.features).not.toContain('wholesale');
    for (const plan of ['starter', 'pro', 'business'] as const) expect(PLANS[plan].features, plan).toContain('wholesale');
  });

  it('has its page in the industry menu, for a company that does wholesale', () => {
    const item = NAV.flatMap((g) => g.items.map((i) => ({ ...i, group: g.group }))).find((i) => i.path === 'wholesale');
    expect(item).toMatchObject({ group: 'gIndustry', business: 'wholesale', key: 'ws_title' });
  });

  it('keeps reps, routes and the rules for an admin', () => {
    expect(wholesaleTabsFor(true)).toEqual([...WHOLESALE_TABS]);
    expect(wholesaleTabsFor(false)).toEqual(['day', 'orders', 'vans', 'money', 'reports']);
  });

  it('says everything in Arabic, English and Kurdish', () => {
    for (const [key, words] of Object.entries(WHOLESALE_TEXT)) {
      expect(words, key).toHaveLength(3);
      for (const w of words) expect(w.trim(), key).not.toBe('');
      // Arabic and Kurdish show no server word
      expect(words[0], key).not.toMatch(/[a-z]{3,}_/);
      expect(words[2], key).not.toMatch(/[a-z]{3,}_/);
    }
  });
});

describe('a quantity given free with a line (2.1)', () => {
  const carton = { unit: 'carton', unitQtyMilli: 3_000, qtyMilli: 30_000, unitPrice: 40_000, amount: 120_000 } as const;

  it('is one row of the form, and the paid line with a line at price 0 after it in the order', () => {
    const lines = [...withFree, line({ lineNo: 3, itemId: 'tea', ...carton }), line({ lineNo: 4, itemId: 'sugar', qtyMilli: 1_000, unitPrice: 0, amount: 0 })];
    const rows = orderRows(lines);
    expect(rows).toEqual([
      { itemId: 'med', unit: '', qty: 10_000, free: 2_000, price: 4_000 }, { itemId: 'tea', unit: 'carton', qty: 3_000, free: null, price: 40_000 }, { itemId: 'sugar', unit: '', qty: null, free: 1_000, price: null }
    ]);
    // saved again as it was
    expect(orderLines(rows)).toEqual([
      { itemId: 'med', qtyMilli: 10_000, unitPrice: 4_000 }, { itemId: 'med', qtyMilli: 2_000, unitPrice: 0 }, { itemId: 'tea', unit: 'carton', unitQtyMilli: 3_000, unitPrice: 40_000 },
      { itemId: 'sugar', qtyMilli: 1_000, unitPrice: 0 }
    ]);
    // in the unit of its line
    expect(orderLines([{ itemId: 'tea', unit: 'carton', qty: 10_000, free: 1_000, price: 40_000 }])).toEqual([
      { itemId: 'tea', unit: 'carton', unitQtyMilli: 10_000, unitPrice: 40_000 }, { itemId: 'tea', unit: 'carton', unitQtyMilli: 1_000, unitPrice: 0 }
    ]);
    expect(orderLines([{ itemId: '', unit: '', qty: 1_000, free: 1_000, price: 5 }, { itemId: 'tea', unit: '', qty: null, free: null, price: 5 }])).toEqual([]);
  });

  it('never leaves a quantity out of the order without saying so', () => {
    const row = { itemId: 'med', unit: '' as const, qty: 10_000, free: 2_000, price: 4_000 };
    expect(orderReady([row])).toBe(true);
    expect(orderReady([row, { itemId: '', unit: '', qty: null, free: null, price: null }])).toBe(true);
    expect(orderReady([row, { ...row, price: null }])).toBe(false);
    expect(orderReady([{ ...row, qty: null, free: null }])).toBe(false);
    expect(orderReady([{ ...row, qty: null }])).toBe(true);
  });

  it('is written "10 + 2" in the order’s window, and under the shop in the list, left to right in every language', () => {
    for (const lang of LANGS) {
      const shown = html(<OrderWindow order={order({ lines: withFree })} licencePolicy="off" onClose={() => {}} />, lang);
      expect(shown, lang).toContain(`<td class="num">${i18n[lang].ltr('10 + 2')}</td>`);
      // one row, at the price of what is paid
      expect(shown.match(/<tr>/g), lang).toHaveLength(3);
      expect(html(<FreeQuantities order={order({ lines: withFree })} />, lang), lang).toContain(`Medicine ${i18n[lang].ltr('10 + 2')}`);
    }
    // an order with nothing free says nothing of it, and a quantity is written in the unit its price is for
    expect(html(<FreeQuantities order={order({})} />)).toBe('');
    expect(html(<OrderWindow order={order({ lines: [line({ unit: 'carton', unitQtyMilli: 3_000, qtyMilli: 30_000 })] })} licencePolicy="off" onClose={() => {}} />)).toContain('<td class="num">3 carton</td>');
    // only the first three, and how many more
    const many = Array.from({ length: 5 }, (_, i) => [line({ lineNo: 2 * i + 1, itemId: `i${i}` }), line({ lineNo: 2 * i + 2, itemId: `i${i}`, qtyMilli: 1_000, unitPrice: 0, amount: 0 })]).flat();
    const listed = html(<FreeQuantities order={order({ lines: many })} />);
    expect(listed.match(/10 \+ 1/g)).toHaveLength(3);
    expect(listed).toContain(i18n.en.ltr('+2'));
  });

  it('has its box beside the quantity in the form, filled in again when the order is opened', async () => {
    hand.data = { items: [med], parties: [{ id: 'shop', code: '1', name: 'Shop B', phone: '' }], warehouses: [] };
    const saved = vi.spyOn(wholesaleApi, 'updateOrder').mockResolvedValue(order({}));
    const form = open(OrderForm, { reps: [], licencePolicy: 'off', order: order({ status: 'draft', lines: withFree }), onClose: () => {} });
    const box = () => form.see().find((n) => n.props.ariaLabel === 'Free quantity (bonus)')!;
    expect(box().props.value).toBe(2_000);
    (box().props.onChange as (v: number) => void)(3_000);
    expect(box().props.value).toBe(3_000);
    await form.press('Save');
    expect(saved.mock.calls[0]![1].lines).toEqual([{ itemId: 'med', qtyMilli: 10_000, unitPrice: 4_000 }, { itemId: 'med', qtyMilli: 3_000, unitPrice: 0 }]);
  });
});

describe('the prices and the dollar rate of an order (2.1, faults 16, 17 and 22)', () => {
  // $90.00 a box, and its carton of 10 has no price of its own; `med` is 4,000 dinars, its carton 40,000
  const serum = { id: 'serum', code: 'SER', name: name('Serum'), unit: 'box', units: [{ unit: 'carton', factorMilli: 10_000, salePrice: null }], salePrice: 9_000, saleCurrency: 'USD', trackBatches: false, barcode: '' };
  const company = { accounts: [], permissions: ['admin'], plan: null, settings: { defaultRateX100: 130_000 } };
  const settle = () => new Promise((done) => setTimeout(done));
  /** A form worked by hand, each change with its answers from the server. */
  const form = async <P,>(component: (props: P) => unknown, props: P, who: object = company) => {
    const f = open(component, props, who);
    const show = async () => { f.see(); await settle(); };
    await show();
    const by = (key: string, value: string, at = 0) => f.see().filter((n) => n.props[key] === value)[at]!;
    const change = async (n: Node, value: unknown) => { (n.props.onChange as (v: unknown) => void)(value); await show(); };
    const select = (value: string) => f.see().filter((n) => n.type === 'select').find((n) => n.props.value === value)!;
    const rate = () => f.see().find((n) => n.type === 'input' && n.props.inputMode === 'decimal');
    return {
      ...f, by, change, select, rate,
      item: (id: string, at = 0) => change(by('placeholder', 'Item', at), id),
      unit: (at: number, unit: string) => change(f.see().filter((n) => n.type === 'select' && flatten(n.props.children).some((o) => o.props.value === 'carton'))[at]!, { target: { value: unit } }),
      price: (at = 0) => by('ariaLabel', 'Price', at).props.value,
      write: (price: number, at = 0) => change(by('ariaLabel', 'Price', at), price),
      qty: (qty: number, at = 0) => change(by('ariaLabel', 'Qty', at), qty),
      choose: (from: string, to: string) => change(select(from), { target: { value: to } }),
      writeRate: (text: string) => change(rate()!, { target: { value: text } })
    };
  };
  const newOrder = { reps: [], licencePolicy: 'off' as const, partyId: 'shop', date: '2026-11-20', onClose: () => {} };

  beforeEach(() => {
    hand.data = { items: [med, serum], parties: [{ id: 'shop', code: '1', name: 'Shop B', phone: '' }], warehouses: [{ id: 'main', code: 'WH1', name: name('Main'), active: true }, { id: 'van', code: 'VAN1', name: name('Van 1'), active: true }] };
    // the board: 1,310 dinars a dollar on the 20th, 1,320 from the 21st; the shop buys medicine at 3,500 a box
    vi.spyOn(fxApi, 'rateOn').mockImplementation(async (day) => ({ date: day!, rateX100: day! > '2026-11-20' ? 132_000 : 131_000, source: 'board' }) as never);
    vi.spyOn(pricesApi, 'priceFor').mockImplementation(async (itemId) => (itemId === 'med'
      ? { itemId, price: 3_500, currency: 'IQD', list: 'wholesale', source: 'item_prices', converted: false } : { itemId, price: 9_000, currency: 'USD', list: 'wholesale', source: 'retail', converted: false }));
  });

  it('starts a line as a sales invoice does: in the order’s currency, a carton too, at the customer’s own price', () => {
    const own = { price: 3_500, source: 'item_prices' } as const;
    // a dollar item in dinars: the box, and the carton of ten boxes (not 90,000, its cents)
    expect([orderPrice(serum as never, '', undefined, 'IQD', 131_000), orderPrice(serum as never, 'carton', undefined, 'IQD', 131_000)]).toEqual([117_900, 1_179_000]);
    // the carton's own price for who buys at the item's price; ten times the customer's for who has a list
    expect([orderPrice(med as never, 'carton', undefined, 'IQD', 0), orderPrice(med as never, 'carton', { price: 4_000, source: 'retail' }, 'IQD', 0), orderPrice(med as never, 'carton', own, 'IQD', 0)]).toEqual([40_000, 40_000, 35_000]);
    // a dinar item in dollars, and the carton's own price in dollars
    expect([orderPrice(med as never, '', undefined, 'USD', 160_000), orderPrice(med as never, 'carton', undefined, 'USD', 160_000)]).toEqual([250, 2_500]);
    // no rate yet: no price, never the same digits in the other currency
    expect([orderPrice(serum as never, '', undefined, 'IQD', 0), orderPrice(med as never, '', undefined, 'USD', 0)]).toEqual([null, null]);
  });

  it('starts a dollar order at the day’s rate, and prices follow the unit, the currency and the rate', async () => {
    const f = await form(OrderForm, newOrder);
    await f.item('med');
    expect(f.price()).toBe(3_500);
    await f.unit(0, 'carton');
    expect(f.price()).toBe(35_000);
    await f.press('Add a line');
    await f.item('serum', 1);
    // at the company's rate: a dinar order has none of its own
    expect(f.price(1)).toBe(117_000);
    await f.choose('IQD', 'USD');
    expect(f.rate()!.props.value).toBe('1310');
    expect([f.price(0), f.price(1)]).toEqual([2_670, 9_000]);
    // a rate of one's own, also with the digits of an Arabic keyboard
    await f.writeRate('١٤٠٠');
    expect([f.price(0), f.price(1)]).toEqual([2_500, 9_000]);
    await f.qty(2_000);
    await f.qty(1_000, 1);
    const made = vi.spyOn(wholesaleApi, 'createOrder').mockResolvedValue(order({}));
    await f.press('Save');
    expect(made.mock.calls[0]![0]).toMatchObject({
      currency: 'USD', rateX100: 140_000, lines: [{ itemId: 'med', unit: 'carton', unitQtyMilli: 2_000, unitPrice: 2_500 }, { itemId: 'serum', qtyMilli: 1_000, unitPrice: 9_000 }]
    });
  });

  it('keeps a price written by hand, whatever the rate and the customer become', async () => {
    const f = await form(OrderForm, { ...newOrder, partyId: undefined });
    await f.item('med');
    await f.choose('IQD', 'USD');
    await f.write(250);
    await f.writeRate('1500');
    await f.change(f.by('placeholder', 'Shop'), 'shop');
    expect(f.price()).toBe(250);
    // in the other currency it is that price at the company's rate, and exactly itself again when turned back
    await f.choose('USD', 'IQD');
    expect(f.price()).toBe(3_250);
    await f.choose('IQD', 'USD');
    expect(f.price()).toBe(250);
    // another item, or unit, starts again from its own price
    await f.unit(0, 'carton');
    expect(f.price()).toBe(2_330);
  });

  it('opens a saved order at its own rate and prices; only the dollar at 1.00 of before the update gets the day’s', async () => {
    const saved = (rateX100: number) => ({ ...newOrder, order: order({ status: 'draft', currency: 'USD', rateX100, lines: [line({ unitPrice: 275 })] }) });
    const f = await form(OrderForm, saved(125_000));
    expect([f.rate()!.props.value, f.price()]).toEqual(['1250', 275]);
    expect(fxApi.rateOn).not.toHaveBeenCalled();
    const old = await form(OrderForm, saved(100));
    expect([old.rate()!.props.value, old.price()]).toEqual(['1310', 275]);
  });

  it('fills the rate of a collection and of a handover in the same way, and sends it as written', async () => {
    const collected = vi.spyOn(wholesaleApi, 'collect').mockResolvedValue({} as never);
    const f = await form(CollectForm, { repId: 'raz', partyId: 'shop', date: '2026-11-21', onClose: () => {} });
    await f.choose('IQD', 'USD');
    expect(f.rate()!.props.value).toBe('1320');
    await f.writeRate('1,310.5');
    (f.see().find((n) => n.props.currency === 'USD')!.props.onChange as (v: number) => void)(5_000);
    await f.press('Save');
    expect(collected.mock.calls[0]![0]).toMatchObject({ currency: 'USD', rateX100: 131_050, amount: 5_000 });

    const handed = vi.spyOn(wholesaleApi, 'handOver').mockResolvedValue({} as never);
    const h = await form(HandOverForm, { repId: 'raz', settings: { officeCashAccount: '1811', overdueDays: 30, limitMode: 'warn' } as never, onClose: () => {} });
    await h.choose('IQD', 'USD');
    expect(h.rate()!.props.value).toBe('1320');
    await h.press('Hand cash to the office');
    expect(handed.mock.calls[0]![0]).toMatchObject({ currency: 'USD', rateX100: 132_000, toAccount: '1811' });
  });

  it('says in every language why a dollar at 1.00 is refused', () => {
    const refused = new ApiError(400, 'validation', [{ code: 'rate_invalid', field: 'dollar' }]);
    const said = LANGS.map((l) => errorMessages(refused, i18n[l]).join());
    expect(said[1]).toBe('The dollar rate can’t be 1. Enter how many dinars one dollar is, for example 1310.');
    expect(new Set(said).size).toBe(3);
    for (const text of said) expect(text).toContain('1310');
  });

  it('delivers from the warehouse its box shows: the first for the office, a rep’s own van for the rep', async () => {
    const reps = [{ id: 'raz', userId: 'u1', name: 'Raz', warehouseId: 'van', loadWarehouseId: 'main' }] as RepView[];
    for (const [who, from] of [[company, 'main'], [{ ...company, permissions: ['sales'], seesBooks: false, userKey: 'user:u1' }, 'van']] as const) {
      const made = vi.spyOn(wholesaleApi, 'createOrder').mockResolvedValue(order({}));
      made.mockClear();
      const f = await form(OrderForm, { ...newOrder, reps }, who);
      expect(f.select(from), from).toBeDefined();
      await f.item('med');
      await f.qty(1_000);
      await f.press('Save');
      expect(made.mock.calls[0]![0].warehouseId).toBe(from);
      // another one chosen is the one sent
      await f.choose(from, from === 'van' ? 'main' : 'van');
      await f.press('Save');
      expect(made.mock.calls[1]![0].warehouseId).toBe(from === 'van' ? 'main' : 'van');
    }
  });
});

describe('the van’s count (2.1, fault 30)', () => {
  it('is written by the rep and by the stock team, and only read by who has neither', () => {
    const reps = [{ id: 'raz', userId: 'u1', name: 'Raz', warehouseId: 'van', loadWarehouseId: 'main' }] as RepView[];
    const row = { itemId: 'med', code: 'MED', name: name('Medicine'), opening: 0, loaded: 48_000, unloaded: 0, sold: 0, returned: 0, other: 0, expected: 48_000, counted: 47_000 };
    hand.data = { vanDay: { repId: 'raz', date: '2026-11-20', status: 'open', adjustmentId: null, rows: [row] }, vanMoves: [] };
    const shown = (permissions: string[]) => {
      const van = open(Vans, { reps }, { ...(data as object), permissions });
      van.see();
      return [!!van.button('Save the count'), !!van.see().find((n) => n.props.ariaLabel === 'Counted'), !!van.button('Close the count')];
    };
    expect(shown(['admin'])).toEqual([true, true, true]);
    expect(shown(['stock'])).toEqual([true, true, true]);
    expect(shown(['sales'])).toEqual([true, true, false]);
    // (the Viewer role: the server refuses it)
    expect(shown(['books'])).toEqual([false, false, false]);
    const viewer = open(Vans, { reps }, { ...(data as object), permissions: ['books'] });
    viewer.see();
    expect(viewer.see().filter((n) => n.type === 'td').map((n) => n.props.children)).toContain(i18n.en.qty(47_000));
  });
});

describe('the shops and items to choose from', () => {
  const shop = { id: 'shop', code: '1', name: 'Shop B', phone: '07501234567' };
  const pickers = (node: { part(type: unknown): Node[] }) => node.part(SearchCombo).map((n) => n.props.options as { id: string; search?: string }[]);

  // until 2.1 the forms asked for `active=1`, which the server refuses, and showed an empty list without a word
  it('asks for them in the words the server takes', () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', (url: string) => { asked.push(String(url)); return new Promise(() => {}); });
    void api.parties({ type: 'customer', active: 'true' });
    void api.items({ active: 'true' });
    vi.unstubAllGlobals();
    expect(asked.map((u) => new URL(u, 'http://x').searchParams.get('active'))).toEqual(['true', 'true']);
    const source = readFileSync(new URL('./Wholesale.tsx', import.meta.url), 'utf8');
    expect(source).not.toMatch(/active: '1'/);
  });

  it('finds a shop by its phone and an item by its barcode or its name in any language', () => {
    hand.data = { items: [{ ...med, name: { ar: 'دواء', en: 'Medicine', ku: 'دەرمان' }, barcode: '6291041500213' }], parties: [shop], warehouses: [] };
    const [shops, items] = pickers(open(OrderForm, { reps: [], licencePolicy: 'off', onClose: () => {} }));
    expect(shops![0]).toMatchObject({ id: 'shop', search: '07501234567' });
    expect(items![0]).toMatchObject({ id: 'med', search: 'دواء Medicine دەرمان 6291041500213' });
    const [loaded] = pickers(open(VanMoveForm, { rep: { id: 'raz', name: 'Raz', warehouseId: 'van', loadWarehouseId: 'main' } as RepView, direction: 'load', date: '2026-11-20', onClose: () => {} }));
    expect(loaded![0]).toMatchObject({ id: 'med', search: 'دواء Medicine دەرمان 6291041500213' });
  });

  it('says so in the form when they could not be read', () => {
    hand.errors = { parties: new ApiError(400, 'validation', null) };
    expect(open(OrderForm, { reps: [], licencePolicy: 'off', onClose: () => {} }).part(ErrorBox).map((n) => n.props.error)).toEqual([hand.errors.parties]);
    hand.errors = { items: new ApiError(500, 'internal', null) };
    expect(open(VanMoveForm, { rep: { id: 'raz', name: 'Raz', warehouseId: 'van', loadWarehouseId: 'main' } as RepView, direction: 'load', date: '2026-11-20', onClose: () => {} }).part(ErrorBox).map((n) => n.props.error)).toEqual([hand.errors.items]);
  });
});

describe('the batches of a van’s load (2.1)', () => {
  const rep = { id: 'raz', name: 'Raz', warehouseId: 'van', loadWarehouseId: 'main' } as RepView;
  const asked: ShortDatedLine[] = [
    { line: 1, itemId: 'med', batch: 'OLD', expiry: '2026-10-31', state: 'expired', qtyMilli: 20_000 }, { line: 1, itemId: 'med', batch: '', expiry: '2027-01-10', state: 'near', qtyMilli: 5_000 }
  ];
  const refusal = new ApiError(409, 'ws_van_short_dated', { lines: asked });

  it('sends the batch chosen for a line, and a confirmation only when there was one', () => {
    const lines = [
      { key: 0, itemId: 'med', unit: 'carton' as const, qty: 3_000, batchId: 'b1' }, { key: 1, itemId: 'tea', unit: '' as const, qty: 1_000, batchId: '' }, { key: 2, itemId: '', unit: '' as const, qty: 1_000, batchId: '' }
    ];
    expect(vanMoveBody('load', '2026-11-20', lines, false)).toEqual({ direction: 'load', date: '2026-11-20', lines: [{ itemId: 'med', unit: 'carton', unitQtyMilli: 3_000, batchId: 'b1' }, { itemId: 'tea', qtyMilli: 1_000 }] });
    expect(vanMoveBody('load', '2026-11-20', lines, true)).toMatchObject({ confirmShortDated: true });
    expect(shortDatedLines(refusal)).toEqual(asked);
    for (const other of [null, new Error('x'), new ApiError(409, 'ws_credit_blocked', { lines: asked }), new ApiError(409, 'ws_van_short_dated', null), new ApiError(409, 'ws_van_short_dated', { lines: [] })]) {
      expect(shortDatedLines(other)).toBeNull();
    }
  });

  it('picks from the warehouse the goods leave, and starts again when the item changes', () => {
    hand.data = { items: [med, tea] };
    for (const [direction, from, held] of [['load', 'main', false], ['unload', 'van', true]] as const) {
      const form = open(VanMoveForm, { rep, direction, date: '2026-11-20', onClose: () => {} });
      const item = () => form.see().find((n) => n.props.placeholder === 'Item')!;
      expect(form.part(BatchPick)).toEqual([]);
      (item().props.onChange as (id: string) => void)('med');
      expect(form.part(BatchPick)[0]!.props, direction).toMatchObject({ warehouseId: from, heldUsable: held, value: '' });
      (form.part(BatchPick)[0]!.props.onChange as (id: string) => void)('b1');
      expect(form.part(BatchPick)[0]!.props.value).toBe('b1');
      (item().props.onChange as (id: string) => void)('tea');
      expect(form.part(BatchPick)).toEqual([]);
      (item().props.onChange as (id: string) => void)('med');
      expect(form.part(BatchPick)[0]!.props.value).toBe('');
    }
  });

  it('asks in a window about stock past its date or near it, and only a yes sends the confirmation', async () => {
    hand.data = { items: [med] };
    const moved = vi.spyOn(wholesaleApi, 'moveVan').mockRejectedValue(refusal);
    const closed = vi.fn();
    const form = open(VanMoveForm, { rep, direction: 'load', date: '2026-11-20', onClose: closed });
    (form.see().find((n) => n.props.placeholder === 'Item')!.props.onChange as (id: string) => void)('med');
    (form.see().find((n) => n.props.ariaLabel === 'Qty')!.props.onChange as (v: number) => void)(25_000);
    await form.press('Save');
    expect(moved.mock.calls).toEqual([['raz', { direction: 'load', date: '2026-11-20', lines: [{ itemId: 'med', qtyMilli: 25_000 }] }]]);
    // the window took the form's place; "no" goes back to the form with what was written, and sends nothing
    const window = () => form.part(ShortDatedWindow)[0];
    expect(window()!.props.lines).toEqual(asked);
    expect(form.button('Save')).toBeUndefined();
    (window()!.props.onNo as () => void)();
    expect(window()).toBeUndefined();
    expect(form.see().find((n) => n.props.ariaLabel === 'Qty')!.props.value).toBe(25_000);
    expect(moved).toHaveBeenCalledTimes(1);
    expect(closed).not.toHaveBeenCalled();
    // asked again on the next save, and sent with the confirmation after a yes
    await form.press('Save');
    expect(moved.mock.calls[1]![1]).not.toHaveProperty('confirmShortDated');
    moved.mockResolvedValue({ id: 'd1', number: 'ST-2026-0001' });
    (window()!.props.onYes as () => void)();
    await new Promise((done) => setTimeout(done));
    expect(moved.mock.calls[2]![1]).toEqual({ direction: 'load', date: '2026-11-20', lines: [{ itemId: 'med', qtyMilli: 25_000 }], confirmShortDated: true });
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('shows each batch with its date and quantity, and its two buttons do what they say', () => {
    const answers: string[] = [];
    const props = { lines: asked, items: [med] as never, busy: false, onYes: () => { answers.push('yes'); }, onNo: () => { answers.push('no'); } };
    const shown = html(<ShortDatedWindow {...props} />);
    for (const part of ['MED · Medicine', 'OLD', 'No number', i18n.en.date('2026-10-31'), '<span class="chip bad">Expired</span>', '<span class="chip warn">Near</span>', '20 box', 'Nothing has been loaded yet']) expect(shown).toContain(part);
    const window = open(ShortDatedWindow, props);
    (window.button('Load them anyway')!.props.onClick as () => void)();
    (window.button('Cancel')!.props.onClick as () => void)();
    expect(answers).toEqual(['yes', 'no']);
    // Escape and a press beside the window are a no
    (window.see()[0]!.props.onClose as () => void)();
    expect(answers).toEqual(['yes', 'no', 'no']);
  });
});

describe('the batches of a delivery (2.1)', () => {
  const lines = [line({}), line({ lineNo: 2, itemId: 'tea', trackBatches: false }), line({ lineNo: 3, unit: 'carton', unitQtyMilli: 5_000, qtyMilli: 50_000, unitPrice: 40_000 })];

  it('sends what was chosen: the whole line from one batch, or its parts, in the line’s own unit', () => {
    const o = order({ lines });
    expect(lineBatches(o, {})).toEqual([]);
    expect(lineBatches(o, { 1: [{ key: 0, batchId: 'a', qty: null }], 3: [{ key: 0, batchId: 'a', qty: 2_000 }, { key: 1, batchId: 'b', qty: 3_000 }] })).toEqual([
      { lineNo: 1, picks: [{ batchId: 'a', qtyMilli: 10_000 }] }, { lineNo: 3, picks: [{ batchId: 'a', qtyMilli: 2_000 }, { batchId: 'b', qtyMilli: 3_000 }] }
    ]);
    // the parts add up to the line, each with its batch
    const parts = (a: number | null, b: number | null, second = 'b') => splitState(lines[2]!, [{ key: 0, batchId: 'a', qty: a }, { key: 1, batchId: second, qty: b }]);
    expect(parts(2_000, 3_000)).toEqual({ left: 0, ok: true });
    expect(parts(2_000, null)).toEqual({ left: 3_000, ok: false });
    expect(parts(2_000, 4_000)).toEqual({ left: -1_000, ok: false });
    expect(parts(2_000, 3_000, '')).toEqual({ left: 0, ok: false });
    expect(parts(5_000, 0)).toEqual({ left: 0, ok: false });
    expect(splitState(lines[2]!, [{ key: 0, batchId: '', qty: null }])).toEqual({ left: 0, ok: true });
  });

  it('delivers an order with no such item at once, and asks first for any other', async () => {
    const sent = vi.spyOn(wholesaleApi, 'deliver').mockResolvedValue(order({}));
    const plain = open(OrderActions, { order: order({ lines: [lines[1]!] }), onDone: () => {} });
    await plain.press('Deliver and invoice');
    expect(sent.mock.calls).toEqual([['o1', undefined, [], []]]);

    const done = vi.fn();
    const actions = open(OrderActions, { order: order({ lines }), onDone: done });
    await actions.press('Deliver and invoice');
    expect(sent).toHaveBeenCalledTimes(1);
    const window = () => actions.part(DeliverWindow)[0];
    (window()!.props.onChange as (p: object) => void)({ 1: [{ key: 0, batchId: 'a', qty: null }] });
    // over the credit limit: an admin's reason sends the same batches again
    sent.mockRejectedValueOnce(new ApiError(409, 'ws_credit_blocked', null));
    (window()!.props.onDeliver as () => void)();
    await new Promise((next) => setTimeout(next));
    actions.see();
    expect(window()).toBeUndefined();
    (actions.see().find((n) => n.type === 'input')!.props.onChange as (e: object) => void)({ target: { value: 'Owner said yes' } });
    await actions.press('Override as admin');
    expect(sent.mock.calls.slice(1)).toEqual([
      ['o1', undefined, [{ lineNo: 1, picks: [{ batchId: 'a', qtyMilli: 10_000 }] }], []], ['o1', { reason: 'Owner said yes' }, [{ lineNo: 1, picks: [{ batchId: 'a', qtyMilli: 10_000 }] }], []]
    ]);
    expect(done).toHaveBeenCalledTimes(1);
    expect(window()).toBeUndefined();
  });

  it('asks who a controlled medicine goes to before it delivers, once for a line and its bonus, and sends the answer again with an override', async () => {
    const plain = [line({ trackBatches: false }), line({ lineNo: 2, trackBatches: false, qtyMilli: 2_000, unitPrice: 0, amount: 0 }), line({ lineNo: 3, itemId: 'tea', trackBatches: false })];
    const sent = vi.spyOn(wholesaleApi, 'deliver').mockResolvedValue(order({}));
    const actions = open(OrderActions, { order: order({ lines: plain }), onDone: () => {} });
    // closed without an answer: nothing is delivered
    controlled.answer = null;
    await actions.press('Deliver and invoice');
    expect(controlled.asked).toEqual([{ lines: [{ lineNo: 1, itemId: 'med', itemName: name('Medicine') }, { lineNo: 3, itemId: 'tea', itemName: name('Medicine') }], buyer: 'shop', partyLicenceNo: null }]);
    expect(sent).not.toHaveBeenCalled();
    // answered: the bonus line has the same answer, and an admin's override sends it without asking again
    controlled.answer = [{ lineNo: 1, patient: 'Las' }];
    sent.mockRejectedValueOnce(new ApiError(409, 'ws_credit_blocked', null));
    await actions.press('Deliver and invoice');
    expect(controlled.refused).toBe(1);
    actions.see();
    (actions.see().find((n) => n.type === 'input')!.props.onChange as (e: object) => void)({ target: { value: 'Owner said yes' } });
    await actions.press('Override as admin');
    const records = [{ lineNo: 1, patient: 'Las' }, { lineNo: 2, patient: 'Las' }];
    expect(sent.mock.calls).toEqual([['o1', undefined, [], records], ['o1', { reason: 'Owner said yes' }, [], records]]);
    expect([controlled.asked.length, controlled.forgotten]).toEqual([2, 1]);
  });

  it('lists the lines whose item keeps batches, never offers one on hold, and waits until a split adds up', () => {
    let picks: object = {};
    const props = { order: order({ lines: [...lines, line({ lineNo: 4, qtyMilli: 1_000, unitPrice: 0, amount: 0 })] }), busy: false, error: null, onDeliver: () => {}, onClose: () => {} };
    const window = () => open(DeliverWindow, { ...props, picks: picks as never, onChange: (p: object) => { picks = p; } });
    expect(window().part(BatchPick).map((n) => [(n.props.item as { id: string }).id, n.props.warehouseId, n.props.heldUsable])).toEqual([['med', 'main', false], ['med', 'main', false], ['med', 'main', false]]);
    expect(window().button('Deliver and invoice')!.props.disabled).toBe(false);
    // the free line is marked as one
    expect(html(<DeliverWindow {...props} picks={{}} onChange={() => {}} />)).toContain('<span class="chip">+ bonus</span>');
    // another batch on the first line: its two rows ask for a quantity each
    (window().button('Add another batch')!.props.onClick as () => void)();
    expect(picks).toEqual({ 1: [{ key: 0, batchId: '', qty: null }, { key: 1, batchId: '', qty: null }] });
    expect(window().button('Deliver and invoice')!.props.disabled).toBe(true);
    expect(html(<DeliverWindow {...props} picks={picks as never} onChange={() => {}} />)).toContain('10 still to be given a batch');
    picks = { 1: [{ key: 0, batchId: 'a', qty: 6_000 }, { key: 1, batchId: 'b', qty: 4_000 }] };
    expect(window().button('Deliver and invoice')!.props.disabled).toBe(false);
  });

  it('says which line of the order was refused', () => {
    const error = new ApiError(400, 'validation', [{ code: 'ws_batch_qty_mismatch', line: 2 }, { code: 'ws_batch_split_amount', line: 3 }]);
    expect(errorMessages(error, i18n.en)).toEqual([expect.stringMatching(/^Line 2: .*do not add up/), expect.stringMatching(/^Line 3: .*amount approved/)]);
    expect(errorMessages(new ApiError(409, 'ws_van_short_dated', { lines: [] }), i18n.en)[0]).toContain('confirm the load');
  });
});

describe('the customer’s recorded licence (2.1)', () => {
  it('stands as the server says it: no number, a date gone by, or in order', () => {
    const today = '2026-11-20';
    expect(licenceState(undefined, today, today)).toBeNull();
    // a server that does not send it: nothing is said
    expect(licenceState({}, today, today)).toBeNull();
    expect(licenceState({ licenceNo: null, licenceExpiry: '2027-01-01' }, today, today)).toBe('missing');
    expect(licenceState({ licenceNo: 'PH-1207', licenceExpiry: null }, today, today)).toBe('ok');
    expect(licenceState({ licenceNo: 'PH-1207', licenceExpiry: today }, today, today)).toBe('ok');
    expect(licenceState({ licenceNo: 'PH-1207', licenceExpiry: '2026-11-19' }, today, today)).toBe('ended');
    // an order for later, and one dated earlier that is still to be delivered
    expect(licenceState({ licenceNo: 'PH-1207', licenceExpiry: '2026-11-25' }, '2026-11-26', today)).toBe('ended');
    expect(licenceState({ licenceNo: 'PH-1207', licenceExpiry: '2026-11-19' }, '2026-11-10', today)).toBe('ended');
  });

  it('shows a chip where the company asks for one, in words about what is recorded and nothing more', () => {
    const chip = (state: 'ok' | 'missing' | 'ended' | null, policy: 'off' | 'warn' | 'block', lang: (typeof LANGS)[number] = 'en') => html(<LicenceChip state={state} expiry="2026-11-19" policy={policy} />, lang);
    expect(chip('missing', 'warn')).toBe('<span class="chip warn">No licence number on the customer’s card</span>');
    expect(chip('ended', 'block')).toBe(`<span class="chip bad">The customer’s licence date has passed · ${i18n.en.date('2026-11-19')}</span>`);
    for (const nothing of [chip('missing', 'off'), chip('ok', 'block'), chip(null, 'warn')]) expect(nothing).toBe('');
    for (const [key, words] of Object.entries(WHOLESALE_TEXT)) for (const w of words) expect(w, key).not.toMatch(/unlicen[sc]ed|invalid licen[sc]e|illegal|compliant|غير مرخّ?ص|بێ مۆڵەت/i);
    // on the order's window and on the form
    expect(html(<OrderWindow order={order({ licence: 'missing' })} licencePolicy="warn" onClose={() => {}} />)).toContain('No licence number on the customer’s card');
    expect(html(<OrderWindow order={order({ licence: 'missing' })} licencePolicy="off" onClose={() => {}} />)).not.toContain('licence');
    // the number and its last day are on the order for whoever looks it over, whatever the company's rule
    const shown = html(<OrderWindow order={order({ licence: 'ok', partyLicenceNo: 'PH-1207', partyLicenceExpiry: '2027-03-01' })} licencePolicy="off" onClose={() => {}} />);
    expect(shown).toContain('<span class="ltr">PH-1207</span>');
    expect(shown).toContain(i18n.en.date('2027-03-01'));
    hand.data = { items: [], parties: [{ id: 'shop', code: '1', name: 'Shop B', phone: '', licenceNo: null, licenceExpiry: null }], warehouses: [] };
    const form = (policy: 'off' | 'warn') => html(<OrderForm reps={[]} licencePolicy={policy} partyId="shop" date="2026-11-20" onClose={() => {}} />);
    expect(form('warn')).toContain('No licence number on the customer’s card');
    expect(form('off')).not.toContain('licence');
  });

  it('has its rule on the wholesale settings, saved with the rest, and says what refusing takes with it', async () => {
    const settings = { creditPolicy: 'warn', overdueDays: 30, overduePolicy: 'off', officeCashAccount: '181', vanShortAccount: '' } as const;
    const shown = html(<Settings settings={settings} licencePolicy="warn" onChange={() => {}} />);
    expect(shown).toContain('No customer licence recorded, or its date has passed');
    expect(shown).toContain('Block also refuses every sale invoice with no customer');
    // a rule that could not be read is not shown, and so never written over
    expect(html(<Settings settings={settings} licencePolicy={null} onChange={() => {}} />)).not.toContain('licence');

    const saved = vi.spyOn(wholesaleApi, 'saveSettings').mockResolvedValue(settings);
    const rule = vi.spyOn(api, 'updateMedicineSettings').mockResolvedValue({ licencePolicy: 'block', controlledPolicy: 'warn' });
    const form = open(Settings, { settings, licencePolicy: 'warn', onChange: () => {} });
    await form.press('Save');
    expect(saved).toHaveBeenCalledTimes(1);
    expect(rule).not.toHaveBeenCalled();
    const select = form.see().filter((n) => n.type === 'select').find((n) => n.props.value === 'warn' && flatten(n.props.children).some((o) => String(o.props.children).includes('cannot override')))!;
    (select.props.onChange as (e: object) => void)({ target: { value: 'block' } });
    await form.press('Save');
    expect(rule.mock.calls).toEqual([[{ licencePolicy: 'block' }]]);
  });
});

it('has a text for every key the page and the server’s refusals use', () => {
  for (const key of ['ws_free', 'ws_freeQty', 'ws_deliverHelp', 'ws_addBatch', 'ws_batchLeft', 'ws_batchOver', 'ws_batchEach', 'ws_licence_missing', 'ws_licence_ended', 'ws_licence_block', 'ws_licencePolicy', 'ws_licencePolicyHelp',
    'ws_vanBatches', 'ws_shortTitle', 'ws_shortHelp', 'ws_shortYes', 'err_ws_van_short_dated', 'err_ws_batch_qty_mismatch', 'err_ws_batch_split_amount', 'err_customer_licence_blocked', 'ex_batch', 'ex_expiry', 'ex_noNumber', 'ex_state_expired', 'ex_state_near']) {
    expect(isKey(key), key).toBe(true);
    const texts = LANGS.map((l) => i18n[l].t(key as never));
    expect(new Set(texts).size, key).toBe(3);
  }
});
