import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import type { InvoiceView, ItemView } from '../api.ts';

// 2.1, windows of the till played by hand: the exchange (all of it in the receipt's currency), two open-price amounts in
// one basket, the till's rules in Settings (saved as they were read), and the price checker when the plan ended.

/** Hooks that keep their values between renders and run their effects after each, so a window's life can be played. */
const life = vi.hoisted(() => {
  let slots: unknown[] = [];
  let at = 0;
  let late: (() => void)[] = [];
  const slot = <T,>(make: () => T): [T, number] => {
    const i = at++;
    if (!(i in slots)) slots[i] = make();
    return [slots[i] as T, i];
  };
  const same = (a: unknown[] | undefined, b: unknown[] | undefined) => !!a && !!b && b.every((d, n) => Object.is(d, a[n]));
  const useMemo = (make: () => unknown, deps: unknown[]) => {
    const [was] = slot<{ deps?: unknown[]; value?: unknown }>(() => ({}));
    if (!same(was.deps, deps)) Object.assign(was, { deps, value: make() });
    return was.value;
  };
  return {
    reset: () => { slots = []; late = []; },
    render: <T,>(component: () => T): T => { at = 0; return component(); },
    effects: () => { const run = late; late = []; for (const f of run) f(); },
    useState: (initial: unknown) => {
      const [value, i] = slot(() => (typeof initial === 'function' ? (initial as () => unknown)() : initial));
      return [value, (next: unknown) => { slots[i] = typeof next === 'function' ? (next as (was: unknown) => unknown)(slots[i]) : next; }];
    },
    useRef: (value: unknown) => slot(() => ({ current: value }))[0],
    useMemo,
    useCallback: (f: unknown, deps: unknown[]) => useMemo(() => f, deps),
    useEffect: (effect: () => unknown, deps?: unknown[]) => {
      const [was] = slot<{ deps?: unknown[] }>(() => ({}));
      if (same(was.deps, deps)) return;
      was.deps = deps ?? [];
      late.push(() => { effect(); });
    }
  };
});
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useState: life.useState, useRef: life.useRef, useEffect: life.useEffect, useMemo: life.useMemo, useCallback: life.useCallback,
  useDeferredValue: (value: unknown) => value, useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot()
}));
const at = vi.hoisted(() => ({ rate: 142_000 as number | null, toasts: [] as string[], sent: [] as { method: string; url: string; body: unknown }[], receipt: null as unknown, difference: 0 }));
vi.mock('../api.ts', async (original) => {
  const real = await original<typeof import('../api.ts')>();
  return { ...real, api: { ...real.api, invoices: async () => [at.receipt], invoice: async () => at.receipt } };
});
vi.mock('../industry/clothing-api.ts', async (original) => {
  const real = await original<typeof import('../industry/clothing-api.ts')>();
  return { ...real, clothingApi: { ...real.clothingApi, exchange: async (shiftId: string, body: unknown) => { at.sent.push({ method: 'POST', url: shiftId, body }); return { returnId: 'r', saleId: 's', difference: at.difference }; } } };
});
vi.mock('./rules-api.ts', async (original) => {
  const real = await original<typeof import('./rules-api.ts')>();
  return { ...real, tillRulesApi: { ...real.tillRulesApi, save: async (body: unknown) => { at.sent.push({ method: 'PUT', url: 'rules', body }); } } };
});
vi.mock('../i18n.ts', async (original) => {
  const real = await original<typeof import('../i18n.ts')>();
  return { ...real, useI18n: () => real.makeI18n('en', 'western', () => {}, () => {}) };
});
vi.mock('../components.tsx', async (original) => ({
  ...(await original<typeof import('../components.tsx')>()), useToast: () => (text: string) => { at.toasts.push(text); },
  useData: () => ({ settings: at.rate === null ? null : { defaultRateX100: at.rate, companyName: { ar: 'Mer', en: 'Mer', ku: 'Mer' } }, permissions: ['pos'], plan: null }),
  useLoad: () => ({ data: null }), usePageNav: () => {}
}));

const { makeI18n } = await import('../i18n.ts');
const { SearchCombo, QtyInput } = await import('../components.tsx');
const { ExchangeDialog, exchangeBack } = await import('../industry/ClothingTools.tsx');
const { RulesCard } = await import('./TillRulesSettings.tsx');
const { PriceCheckerScreen } = await import('../pages/PriceCheckerScreen.tsx');
const { Register } = await import('./Register.tsx');
const { CartLines } = await import('./Cart.tsx');
const { MiscDialog, PriceDialog } = await import('./Dialogs.tsx');
const { lineKey } = await import('./shared.ts');
const { PaymentPanel } = await import('./PaymentPanel.tsx');
const { PosTile } = await import('./Tiles.tsx');
const { StatusBar } = await import('./StatusBar.tsx');
const { DeliveryFromTill } = await import('../industry/DeliveryFromTill.tsx');
type RulesView = import('./rules-api.ts').TillRulesView;

type Node = ReactElement<Record<string, unknown>>;
const nodes = (value: unknown): Node[] => (Array.isArray(value) ? value.flatMap(nodes)
  : !value || typeof value !== 'object' || !('props' in value) ? [] : [value as Node, ...nodes((value as Node).props.children)]);
const words = (value: unknown): string => (Array.isArray(value) ? value.map(words).join('')
  : typeof value === 'string' || typeof value === 'number' ? String(value)
    : value && typeof value === 'object' && 'props' in value ? words((value as Node).props.children) : '');
/** Shows a window: its effects run and what they asked for has answered. */
const show = async (window: () => unknown): Promise<unknown> => {
  for (let i = 0; i < 3; i += 1) {
    life.render(window);
    life.effects();
    for (let n = 0; n < 10; n += 1) await Promise.resolve();
  }
  return life.render(window);
};
const press = (screen: unknown, label: string) => (nodes(screen).find((n) => n.type === 'button' && words(n) === label)!.props.onClick as () => void)();
const en = makeI18n('en', 'western', () => {}, () => {});
const n = (name: string) => ({ ar: name, en: name, ku: name });

beforeEach(() => {
  life.reset();
  Object.assign(at, { rate: 142_000, toasts: [], sent: [], receipt: null, difference: 0 });
});

describe('the exchange window', () => {
  const item = (id: string, salePrice: number, saleCurrency: 'IQD' | 'USD') => ({ id, code: id.toUpperCase(), barcode: '', name: n(id), salePrice, saleCurrency, units: [] }) as unknown as ItemView;
  const shirt = item('shirt', 28_000, 'IQD');
  const cap = item('cap', 1_500, 'USD');
  /** A till sale of one shirt, all of it still with the customer. */
  const receipt = (currency: 'IQD' | 'USD', amount: number) => ({
    id: 'inv-1', number: 'INV-1', currency, rateX100: currency === 'USD' ? 140_000 : 100, subtotal: amount, discount: 0, total: amount, partyId: null,
    lines: [{ lineNo: 1, itemId: 'old', itemName: n('old'), qtyMilli: 1_000, returnedQtyMilli: 0, unitPrice: amount, amount }]
  }) as unknown as InvoiceView;
  /** The window with the receipt found and its line coming back; the till itself is on `till`. */
  const opened = (till: 'IQD' | 'USD', over: Partial<Parameters<typeof ExchangeDialog>[0]> = {}) => {
    const window = () => ExchangeDialog({ shiftId: 'sh-1', currency: till, items: [shirt, cap], onDone() {}, onClose() {}, ...over });
    const find = async () => {
      let screen = await show(window);
      (nodes(screen).find((x) => x.type === 'input')!.props.onChange as (e: unknown) => void)({ target: { value: 'INV-1' } });
      press(await show(window), en.t('cw_find'));
      screen = await show(window);
      (nodes(screen).find((x) => x.type === QtyInput)!.props.onChange as (v: number) => void)(1_000);
      return show(window);
    };
    const add = async (id: string) => { (nodes(await show(window)).find((x) => x.type === SearchCombo)!.props.onChange as (id: string) => void)(id); return show(window); };
    return { window, find, add };
  };
  const lines = () => (at.sent[0]!.body as { sale: { lines: unknown[] } }).sale.lines;

  it('sells the new goods at their price in the receipt’s currency and says every amount in it, whatever the till is on', async () => {
    at.receipt = receipt('USD', 1_761);
    const { window, find, add } = opened('IQD');
    await find();
    const screen = words(await add('shirt'));
    // 28,000 dinars at 1,420 are $19.72: $2.11 more than the $17.61 that comes back
    expect(screen).toContain(en.money(1_972, 'USD'));
    expect(screen).toContain(`${en.t('cw_customerPays')}${en.money(211, 'USD')}`);
    expect(screen).not.toContain('28,000');
    at.difference = 211;
    press(await show(window), en.t('cw_exchangeDo'));
    await show(window);
    expect(lines()).toEqual([{ itemId: 'shirt', qtyMilli: 1_000, unitPrice: 1_972 }]);
    expect(at.toasts).toEqual([en.t('cw_exchangeTake', { a: en.money(211, 'USD') })]);
  });

  it('a dollar piece on a dinar receipt goes out at its dinars, never for nothing', async () => {
    at.receipt = receipt('IQD', 25_000);
    const { window, find, add } = opened('IQD');
    await find();
    const screen = words(await add('cap'));
    // $15.00 at 1,420 are 21,300 dinars: 3,700 back to the customer
    expect(screen).toContain(`${en.t('cw_customerGets')}${en.money(3_700, 'IQD')}`);
    at.difference = -3_700;
    press(await show(window), en.t('cw_exchangeDo'));
    await show(window);
    expect(lines()).toEqual([{ itemId: 'cap', qtyMilli: 1_000, unitPrice: 21_300 }]);
    expect(at.toasts).toEqual([en.t('cw_exchangeGive', { a: en.money(3_700, 'IQD') })]);
  });

  it('with no rate a piece in the other currency is not added, and the till’s own words say why', async () => {
    at.rate = null;
    at.receipt = receipt('IQD', 25_000);
    const { window, find, add } = opened('IQD');
    await find();
    expect(words(await add('cap'))).toContain(en.t('pos_noRate', { n: 'CAP' }));
    press(await show(window), en.t('cw_exchangeDo'));
    await show(window);
    expect(at.sent[0]!.body).toEqual({ invoiceId: 'inv-1', back: [{ lineNo: 1, qtyMilli: 1_000 }] });
    // one it can price goes in, and the words go
    expect(words(await add('shirt'))).not.toContain(en.t('pos_noRate', { n: 'CAP' }));
  });

  it('says the cash that is booked: the dinar rounding of the new sale, and the receipt’s own rounding going back with it (2.1)', async () => {
    // $15.00 at 1,420 are 21,300 dinars; the till rounds to 1,000: 21,000 are taken for it
    const swap = async (paid: object, amount = 25_000) => {
      life.reset();
      at.receipt = { ...receipt('IQD', amount), ...paid };
      const window = opened('IQD', { rounding: { step: 1000, mode: 'nearest' } });
      await window.find();
      return words(await window.add('cap'));
    };
    const row = (label: string, amount: string) => `${label}${amount}`;
    const plain = await swap({});
    expect(plain).toContain(row(en.t('cw_customerGets'), en.money(4_000, 'IQD')));
    expect(plain).toContain(row(en.t('tu_rounding'), `+${en.money(300, 'IQD')}`));
    // a receipt of 25,300 that took 25,000: 25,000 go back, not 25,300
    const rounded = await swap({ tillPaid: { rounding: -300, vouchers: 0 } }, 25_300);
    expect(rounded).toContain(row(en.t('cw_customerGets'), en.money(4_000, 'IQD')));
    expect(rounded).not.toContain(en.t('tu_rounding'));
    // half of it paid by a gift voucher: that half goes back to the voucher, and the customer pays
    const voucher = await swap({ tillPaid: { rounding: 0, vouchers: 12_500 } });
    expect(voucher).toContain(row(en.t('tu_gvPaid'), `−${en.money(12_500, 'IQD')}`));
    expect(voucher).toContain(row(en.t('cw_customerPays'), en.money(8_500, 'IQD')));
    expect(voucher).toContain(row(en.t('tu_rounding'), `−${en.money(300, 'IQD')}`));
    // a dollar receipt is never rounded
    life.reset();
    at.receipt = receipt('USD', 1_761);
    const usd = opened('IQD', { rounding: { step: 1000, mode: 'nearest' } });
    await usd.find();
    expect(words(await usd.add('shirt'))).toContain(row(en.t('cw_customerPays'), en.money(211, 'USD')));
  });

  it('sells the new goods under the offers running at the till, as the server does (2.1)', async () => {
    at.receipt = receipt('IQD', 25_000);
    const offers = [{ id: 'o', code: 'B1G1', names: n('One and one'), kind: 'buyGet', priority: 0, items: ['cap'], categories: [], getItems: [], getCategories: [], buyMilli: 1_000, getMilli: 1_000, getPercent: 100 }] as unknown as NonNullable<Parameters<typeof ExchangeDialog>[0]['offers']>;
    const { find, add } = opened('IQD', { offers });
    await find();
    await add('cap');
    // the second one is free: 21,300 for the two
    expect(words(await add('cap'))).toContain(`${en.t('cw_customerGets')}${en.money(3_700, 'IQD')}`);
  });

  it('a receipt brought back piece by piece gives back all its cash and no more: its discount and its rounding too (2.1)', () => {
    // three pieces of 8,433 with 100 off come to 25,199 and were taken as 25,000
    const sale = (returnedQtyMilli: number, total: number) => ({
      ...receipt('IQD', 25_299), discount: 100, total: 25_199, tillPaid: { rounding: -199, vouchers: 0 }, returns: total ? [{ status: 'posted', total }, { status: 'cancelled', total: 8_400 }] : [],
      lines: [{ lineNo: 1, qtyMilli: 3_000, returnedQtyMilli, unitPrice: 8_433, amount: 25_299, discountShare: null }]
    }) as unknown as InvoiceView;
    let value = 0, cash = 0;
    for (let i = 0; i < 3; i += 1) { const one = exchangeBack(sale(i * 1_000, value), { 1: 1_000 }); value += one.value; cash += one.cash; }
    expect([value, cash]).toEqual([25_199, 25_000]);
  });

  it('another receipt starts again: what went out for the first one is not kept', async () => {
    at.receipt = receipt('USD', 1_761);
    const { find, add } = opened('IQD');
    await find();
    await add('shirt');
    at.receipt = receipt('IQD', 25_000);
    const screen = words(await find());
    expect(screen).toContain(`${en.t('cw_outValue')}${en.money(0, 'IQD')}`);
  });
});

describe('two open-price amounts in one basket', () => {
  const RULES = {
    rounding: { step: 0, mode: 'nearest' }, blindClose: false,
    supervisor: { lineDelete: false, void: false, price: false, discountPct: 0, noSale: false, refund: false, creditOver: false },
    misc: { itemId: 'misc', max: 10_000, allowed: true }, display: { lang: 'till', paymentText: '', slideshow: false }, mayApprove: false, hasPin: false
  };
  const goods = (id: string, salePrice: number, over: object = {}) => ({
    id, code: id.toUpperCase(), barcode: '', name: n(id), salePrice, saleCurrency: 'IQD', unit: 'piece', units: [], active: true, trackStock: false, onHandMilli: 0, stock: {}, ...over
  }) as unknown as ItemView;
  const shift = { id: 'sh-1', tillId: null, warehouseId: 'w', register: 'Counter 1', status: 'open' } as unknown as Parameters<typeof Register>[0]['initial'];
  const window = () => Register({ initial: shift, onClosed() {} });
  const shown = async () => { for (let i = 0; i < 3; i += 1) await show(window); return nodes(life.render(window)); };
  const of = async (type: unknown) => (await shown()).find((x) => x.type === type)!.props as Record<string, (...a: unknown[]) => unknown>;
  const basket = async () => ((await of(CartLines)).cart as unknown as { item: ItemView; unitPrice: number; qtyMilli: number }[]).map((l) => [l.item.id, l.qtyMilli, l.unitPrice]);
  const tap = async (id: string) => { const tile = (await shown()).find((x) => x.type === PosTile && (x.props.item as ItemView).id === id)!; (tile.props.onTap as (it: unknown) => void)(tile.props.item); };
  /** The open-price item tapped, its amount and what it is typed. */
  const open = async (amount: number, note: string) => { await tap('misc'); (await of(MiscDialog)).onDone!(amount, note); };
  let sales: { lines: { itemId: string; unitPrice: number }[]; notes?: string }[] = [];
  let miscIn = 'IQD';

  beforeEach(() => {
    sales = [];
    miscIn = 'IQD';
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } });
    vi.stubGlobal('window', { setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, addEventListener() {}, removeEventListener() {}, innerWidth: 1366, innerHeight: 768 });
    vi.stubGlobal('document', { querySelector: () => null, addEventListener() {}, removeEventListener() {}, documentElement: {}, activeElement: null });
    vi.stubGlobal('fetch', async (input: unknown, init?: { method?: string; body?: string }) => {
      const url = String(input);
      const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      if (init?.method === 'POST' && url.includes('/sales')) {
        sales.push(JSON.parse(init.body!));
        return answer({ invoice: { id: 'inv', number: 'INV-1', lines: [] }, shift }, 201);
      }
      if (url.includes('/api/pos/rules')) return answer(RULES);
      if (url.includes('/api/items')) return answer([goods('misc', 0, { saleCurrency: miscIn }), goods('tea', 1_000)]);
      if (url.includes('/api/parties')) return answer([]);
      return answer({ error: 'not_found' }, 404);
    });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('are two lines at their own amounts, sold together, each with what it was for; more of an ordinary item is still one line', async () => {
    await tap('tea');
    await tap('tea');
    await open(2_000, 'bag');
    await open(5_000, 'ice');
    expect(await basket()).toEqual([['tea', 2_000, 1_000], ['misc', 1_000, 2_000], ['misc', 1_000, 5_000]]);
    (await of(PaymentPanel)).onPay!();
    await shown();
    expect(sales).toHaveLength(1);
    expect(sales[0]!.lines.map((l) => [l.itemId, l.unitPrice])).toEqual([['tea', 1_000], ['misc', 2_000], ['misc', 5_000]]);
    expect(sales[0]!.notes).toBe('misc: bag · misc: ice');
  });

  it('are changed and removed one by one, and what a removed one was for goes with it', async () => {
    await open(2_000, 'bag');
    await open(5_000, 'ice');
    const keys = ((await of(CartLines)).cart as unknown as Parameters<typeof lineKey>[0][]).map(lineKey);
    expect(new Set(keys).size).toBe(2);
    (await of(CartLines)).onQty!(keys[1], 3_000);
    expect(await basket()).toEqual([['misc', 1_000, 2_000], ['misc', 3_000, 5_000]]);
    (await of(CartLines)).onRemove!(keys[0]);
    expect(await basket()).toEqual([['misc', 3_000, 5_000]]);
    (await of(PaymentPanel)).onPay!();
    await shown();
    expect(sales[0]!.notes).toBe('misc: ice');
  });

  it('held and brought back are still two, and can be paid', async () => {
    await open(2_000, 'bag');
    await open(5_000, 'ice');
    (await of(PaymentPanel)).onHold!();
    expect(await basket()).toEqual([]);
    (await of(StatusBar)).onHeld!();
    press(await shown(), en.t('tl_resume'));
    expect(await basket()).toEqual([['misc', 1_000, 2_000], ['misc', 1_000, 5_000]]);
    // another one after that is a third
    await open(1_000, 'cup');
    expect(await basket()).toEqual([['misc', 1_000, 2_000], ['misc', 1_000, 5_000], ['misc', 1_000, 1_000]]);
    (await of(PaymentPanel)).onPay!();
    await shown();
    expect(sales[0]!.notes).toBe('misc: bag · misc: ice · misc: cup');
  });

  it('typed in dinars while the till is on dollars, are sold for their dollars and cents, and are their dinars again when it is back (2.1)', async () => {
    await open(2_000, 'bag');
    press(await shown(), en.t('pos_dollar'));
    await open(5_000, 'ice');
    // at 1,420: 2,000 dinars are $1.41 and 5,000 are $3.52, never $50.00
    expect(await basket()).toEqual([['misc', 1_000, 141], ['misc', 1_000, 352]]);
    press(await shown(), en.t('pos_dinar'));
    expect(await basket()).toEqual([['misc', 1_000, 2_000], ['misc', 1_000, 5_000]]);
    press(await shown(), en.t('pos_dollar'));
    // another rate typed: the same dinars at it
    const rate = (await shown()).find((x) => x.type === 'input' && x.props.value === '1420')!;
    (rate.props.onChange as (e: unknown) => void)({ target: { value: '1450' } });
    expect(await basket()).toEqual([['misc', 1_000, 138], ['misc', 1_000, 345]]);
    (await of(PaymentPanel)).onPay!();
    await shown();
    expect(sales[0]).toMatchObject({ currency: 'USD', rateX100: 145_000, lines: [{ unitPrice: 138 }, { unitPrice: 345 }], notes: 'misc: bag · misc: ice' });
  });

  it('held on dollars, one comes back at its cents and is its dinars again on a dinar till; a price typed for it is what it is worth from then on (2.1)', async () => {
    press(await shown(), en.t('pos_dollar'));
    await open(5_000, 'ice');
    (await of(PaymentPanel)).onHold!();
    (await of(StatusBar)).onHeld!();
    press(await shown(), en.t('tl_resume'));
    expect(await basket()).toEqual([['misc', 1_000, 352]]);
    press(await shown(), en.t('pos_dinar'));
    expect(await basket()).toEqual([['misc', 1_000, 5_000]]);
    // one held by the till before it kept the dinars: what its cents are worth
    (await of(PaymentPanel)).onHold!();
    const kept = localStorage.getItem('qasa.pos.held')!;
    localStorage.setItem('qasa.pos.held', kept.replace(',"dinars":5000', '').replace('"unitPrice":5000', '"unitPrice":100').replace('"currency":"IQD"', '"currency":"USD"'));
    (await of(StatusBar)).onHeld!();
    press(await shown(), en.t('tl_resume'));
    expect(await basket()).toEqual([['misc', 1_000, 100]]);
    press(await shown(), en.t('pos_dinar'));
    expect(await basket()).toEqual([['misc', 1_000, 1_420]]);
    (await of(CartLines)).onPrice!(((await of(CartLines)).cart as unknown as Parameters<typeof lineKey>[0][]).map(lineKey)[0]);
    (await of(PriceDialog)).onDone!(2_500);
    press(await shown(), en.t('pos_dollar'));
    expect(await basket()).toEqual([['misc', 1_000, 176]]);
    press(await shown(), en.t('pos_dinar'));
    expect(await basket()).toEqual([['misc', 1_000, 2_500]]);
  });

  it('sent as a delivery from a dollar till, are in dinars, as the order is (2.1)', async () => {
    const sent = async () => ((await shown()).find((x) => x.type === DeliveryFromTill)?.props.lines as { itemId: string; qtyMilli: number; unitPrice: number }[] | undefined)?.map((l) => [l.itemId, l.qtyMilli, l.unitPrice]);
    press(await shown(), en.t('pos_dollar'));
    await tap('tea');
    await tap('tea');
    await open(5_000, 'ice');
    // $0.70 and $3.52 in the basket; what they are priced and typed in dinars on the order, not the cents and not 994 or 4,998
    expect(await basket()).toEqual([['tea', 2_000, 70], ['misc', 1_000, 352]]);
    expect(await sent()).toEqual([['tea', 2_000, 1_000], ['misc', 1_000, 5_000]]);
    // a price changed by hand is what its cents are worth
    (await of(CartLines)).onPrice!(((await of(CartLines)).cart as unknown as Parameters<typeof lineKey>[0][]).map(lineKey)[0]);
    (await of(PriceDialog)).onDone!(50);
    expect(await sent()).toEqual([['tea', 2_000, 710], ['misc', 1_000, 5_000]]);
    // back on dinars: as they are
    press(await shown(), en.t('pos_dinar'));
    expect(await sent()).toEqual([['tea', 2_000, 1_000], ['misc', 1_000, 5_000]]);
    // without a rate there are no dinars to put on it
    press(await shown(), en.t('pos_dollar'));
    const rate = (await shown()).find((x) => x.type === 'input' && x.props.value === '1420')!;
    (rate.props.onChange as (e: unknown) => void)({ target: { value: '' } });
    expect(await sent()).toBeUndefined();
  });

  it('with no rate it is not asked for on a dollar till, and the till’s own words say why (2.1)', async () => {
    // (its amount is typed in dinars, whatever the item is priced in)
    miscIn = 'USD';
    press(await shown(), en.t('pos_dollar'));
    const rate = (await shown()).find((x) => x.type === 'input' && x.props.value === '1420')!;
    (rate.props.onChange as (e: unknown) => void)({ target: { value: '' } });
    await tap('misc');
    const screen = await shown();
    expect(screen.some((x) => x.type === MiscDialog)).toBe(false);
    expect(screen.some((x) => x.props.role === 'alert' && words(x) === en.t('pos_noRate', { n: 'MISC' }))).toBe(true);
    // its button says the same
    press(screen, en.t('tu_misc'));
    expect((await shown()).some((x) => x.type === MiscDialog)).toBe(false);
    expect(await basket()).toEqual([]);
  });
});

describe('the till’s rules in Settings', () => {
  const rules = {
    rounding: { step: 250, mode: 'nearest' }, blindClose: false,
    supervisor: { lineDelete: false, void: false, price: false, discountPct: 0, noSale: false, refund: false, creditOver: false },
    roundingAccount: '481', misc: { itemId: 'misc', max: 10_000, allowed: false, users: ['u-las'] },
    display: { lang: 'till', paymentText: '', slideshow: false }, mayApprove: true, hasPin: false
  } as unknown as RulesView;
  const save = async (r: RulesView) => {
    const card = () => RulesCard({ rules: r, onSaved() {} });
    press(await show(card), en.t('tu_saveRules'));
    await show(card);
    return at.sent[0]!.body;
  };

  it('saves who may sell the open-price item and the rounding’s account as they were', async () => {
    expect(await save(rules)).toMatchObject({ roundingAccount: '481', misc: { itemId: 'misc', max: 10_000, users: ['u-las'] } });
  });

  it('still saves with an office server that does not say them', async () => {
    const { roundingAccount: _a, misc: { users: _u, ...misc }, ...older } = rules;
    expect(await save({ ...older, misc })).toMatchObject({ roundingAccount: null, misc: { itemId: 'misc', users: null } });
  });
});

describe('the price checker when the trial or the plan ended', () => {
  it('says so, instead of "can’t reach the app", and keeps its link for after the renewal', async () => {
    vi.useFakeTimers();
    const kept = new Map([['qasa_price_checker_token', 'qpc_AbCdEfGhIjKlMnOpQrStUvWxYz012345'], ['qasa_price_checker_lang', 'en']]);
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } });
    vi.stubGlobal('location', { hash: '#/price-checker', pathname: '/' });
    vi.stubGlobal('document', { documentElement: {}, activeElement: null });
    try {
      let status = 409;
      const answers = { 409: { error: 'plan_limit', details: { limit: 'priceChecker' } }, 200: { offers: [] } } as Record<number, unknown>;
      const fetcher = (async () => { if (!status) throw new TypeError('Failed to fetch'); return new Response(JSON.stringify(answers[status]), { status }); }) as unknown as typeof fetch;
      const screen = () => PriceCheckerScreen({ fetcher, hash: '#/price-checker' });
      const seen = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); return words(await show(screen)); };
      await show(screen);
      expect(await seen()).toContain(en.t('mx_pcPlanEnded'));
      expect(await seen()).not.toContain(en.t('mx_pcOffline'));
      expect(kept.has('qasa_price_checker_token')).toBe(true);
      // renewed: the next question for the offers clears it
      status = 200;
      await vi.advanceTimersByTimeAsync(300_000);
      expect(await seen()).not.toContain(en.t('mx_pcPlanEnded'));
      status = 0;
      await vi.advanceTimersByTimeAsync(300_000);
      expect(await seen()).toContain(en.t('mx_pcOffline'));
    } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
  });
});
