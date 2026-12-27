import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { todayIso } from '@qasa/core';
import { buildApp } from './app.ts';
import { openDatabase, type Db } from './db.ts';
import { resetLoginThrottle } from './auth.ts';
import { resetPinFailures } from './till-rules.ts';

// Restaurants (2.1), the money: what the cashier is shown is what is booked (the lines shown, offers, the dinar
// rounding), a price raised meanwhile, a dish switched to "track stock", open orders on an item, a dish and its
// ingredient on one sale, a table joined after a payment was cancelled, and what a cashier may read of it all.

let db: Db;
let app: FastifyInstance;
type H = Record<string, string>;
const owner: H = { 'x-qasa-user': encodeURIComponent('Mer'), 'x-qasa-client': '1' };
let as: H = owner;
let warehouseId = '';
const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown, h: H = as) =>
  app.inject({ method, url, headers: h, ...(body === undefined ? {} : { payload: body as object }) });
const n = (en: string) => ({ ar: en, en, ku: en });
const ok = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown, h: H = as) => {
  const res = await call(method, url, body, h);
  expect(res.statusCode, `${method} ${url}: ${res.body}`).toBeLessThan(300);
  return res.body ? res.json() : null;
};

beforeEach(async () => {
  resetLoginThrottle();
  resetPinFailures();
  db = openDatabase(':memory:');
  app = buildApp(db);
  as = owner;
  warehouseId = (await ok('GET', '/api/warehouses'))[0].id;
  await ok('POST', '/api/plan/trial', {});
});
afterEach(async () => {
  await app.close();
  db.close();
});

const item = async (code: string, price: number, extra: object = {}) =>
  (await ok('POST', '/api/items', { code, name: n(code), unit: 'piece', salePrice: price, saleCurrency: 'IQD', trackStock: false, ...extra })) as { id: string };
const shift = async () => (await ok('POST', '/api/pos/shifts', { register: 'Counter 1', cashAccountCode: '1811', warehouseId, openingCash: 0 })) as { id: string };
const takeaway = async (lines: [string, number][]) => {
  const o = await ok('POST', '/api/restaurant/orders', { kind: 'takeaway' });
  return ok('POST', `/api/restaurant/orders/${o.id}/lines`, { lines: lines.map(([itemId, qty]) => ({ itemId, qtyMilli: qty * 1000 })) });
};
const all = (o: { lines: { id: string; unpaidMilli: number }[] }) => o.lines.filter((l) => l.unpaidMilli > 0).map((l) => ({ lineId: l.id, qtyMilli: l.unpaidMilli }));
async function stock(itemId: string, qtyMilli: number, unitCost: number) {
  const doc = await ok('POST', '/api/stock-docs', { kind: 'opening', date: todayIso(), warehouseId, counterAccountCode: '21', lines: [{ itemId, qtyMilli, unitCost }] });
  await ok('POST', `/api/stock-docs/${doc.id}/post`);
}
const stockOf = (id: string) => (db.prepare('SELECT COALESCE(SUM(qty_milli), 0) AS q, COALESCE(SUM(value), 0) AS v FROM stock_moves WHERE item_id = ?').get(id) as { q: number; v: number });
const balanceOf = (code: string) => Number((db.prepare('SELECT COALESCE(SUM(base_debit) - SUM(base_credit), 0) AS v FROM entry_lines WHERE account_code = ?').get(code) as { v: number }).v);
const warehouseAccount = () => (db.prepare('SELECT account_code AS c FROM warehouses WHERE id = ?').get(warehouseId) as { c: string }).c;
const allStock = () => Number((db.prepare('SELECT COALESCE(SUM(value), 0) AS v FROM stock_moves').get() as { v: number }).v);
const RULES = { lineDelete: false, void: false, price: false, discountPct: 0, noSale: false, refund: false, creditOver: false };
const buyTwoGetOne = (itemId: string) => ok('POST', '/api/offers', {
  code: 'B2G1', names: n('Buy 2, get 1'), kind: 'buyGet', priority: 0, exclusive: false, maxPerSale: null, startsOn: null, endsOn: null, weekdays: null, fromTime: null, toTime: null,
  branchIds: null, items: [itemId], categories: [], getItems: [], getCategories: [], buyMilli: 2_000, getMilli: 1_000, getPercent: 100, bundleMilli: null, bundlePrice: null, price: null, percentOff: null
});

async function people(roles: Record<string, string[]>): Promise<Record<string, H>> {
  const ownerUser = (await ok('GET', '/api/users'))[0];
  await ok('POST', `/api/users/${ownerUser.id}/password`, { password: 'admin-pass-123' });
  for (const [username, r] of Object.entries(roles)) await ok('POST', '/api/users', { username, name: username, password: `${username}-pass-123`, roles: r });
  await ok('PUT', '/api/auth/signin', { on: true });
  const login = async (username: string, password: string) => {
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password }, headers: { 'x-qasa-client': '1' } });
    expect(res.statusCode, res.body).toBe(200);
    return { cookie: String(res.headers['set-cookie']).split(';')[0]!, 'x-qasa-client': '1' };
  };
  const out: Record<string, H> = { admin: await login(ownerUser.username, 'admin-pass-123') };
  for (const username of Object.keys(roles)) out[username] = await login(username, `${username}-pass-123`);
  return out;
}

describe('what is shown is what is booked', () => {
  it('books the lines shown: a dish added while the window is open stays unpaid, and the order open', async () => {
    const tea = await item('TEA', 1_000);
    const s = await shift();
    const o = await takeaway([[tea.id, 3]]);
    const shown = all(o);
    await ok('POST', `/api/restaurant/orders/${o.id}/lines`, { lines: [{ itemId: tea.id, qtyMilli: 1_000 }] });
    const paid = await ok('POST', `/api/restaurant/orders/${o.id}/pay`, { shiftId: s.id, lines: shown, expected: 3_000 });
    expect(paid.invoice.total).toBe(3_000);
    expect(paid.order).toMatchObject({ status: 'open', unpaid: 1_000 });
  });

  it('works out an order as the sale will be: its offers, the discount and the dinar rounding', async () => {
    const tea = await item('TEA', 1_000);
    await buyTwoGetOne(tea.id);
    await ok('PUT', '/api/pos/rules', { rounding: { step: 250, mode: 'nearest' } });
    const s = await shift();
    const o = await takeaway([[tea.id, 3]]);
    const q = await ok('POST', `/api/restaurant/orders/${o.id}/preview`, { shiftId: s.id, lines: all(o), discount: 100 });
    // 3,000 less the free one, less 100: 1,900, taken as 2,000 of cash
    expect(q).toMatchObject({ gross: 3_000, offerTotal: 1_000, discount: 100, total: 1_900, cash: 2_000, offers: [{ discount: 1_000, names: { en: 'Buy 2, get 1' } }] });
    const paid = await ok('POST', `/api/restaurant/orders/${o.id}/pay`, { shiftId: s.id, lines: all(o), discount: 100, expected: q.cash, tendered: 10_000 });
    expect(paid.invoice).toMatchObject({ total: 1_900, offerDiscount: 1_000, tender: { paid: 10_000, change: 8_000 } });
    expect(paid.rounding).toBe(100);
    expect(balanceOf('1811')).toBe(2_000);
    // the bill, with no shift: everything left
    const rest = await takeaway([[tea.id, 3]]);
    expect(await ok('POST', `/api/restaurant/orders/${rest.id}/preview`, {})).toMatchObject({ total: 2_000, cash: 2_000 });
  });

  it('is paid on the customer\'s account at that figure', async () => {
    const tea = await item('TEA', 1_000);
    await buyTwoGetOne(tea.id);
    const customer = await ok('POST', '/api/parties', { type: 'customer', name: 'Raz' });
    const s = await shift();
    const o = await takeaway([[tea.id, 3]]);
    await ok('PUT', `/api/restaurant/orders/${o.id}`, { partyId: customer.id });
    const q = await ok('POST', `/api/restaurant/orders/${o.id}/preview`, { shiftId: s.id, lines: all(o) });
    const paid = await ok('POST', `/api/restaurant/orders/${o.id}/pay`, { shiftId: s.id, lines: all(o), expected: q.total, payments: [{ method: 'account', amount: q.total }] });
    expect(paid.invoice).toMatchObject({ total: 2_000, payment: 'credit' });
    expect(paid.order.status).toBe('closed');
  });

  it('refuses a payment that would book another sum than the one shown, and books nothing', async () => {
    const tea = await item('TEA', 1_000);
    const s = await shift();
    const o = await takeaway([[tea.id, 3]]);
    // an offer begins between the window and the payment
    await buyTwoGetOne(tea.id);
    const refused = await call('POST', `/api/restaurant/orders/${o.id}/pay`, { shiftId: s.id, lines: all(o), expected: 3_000 });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: 'rs_total_changed', details: { shown: 3_000, now: 2_000 } });
    expect(await ok('GET', `/api/restaurant/orders/${o.id}`)).toMatchObject({ unpaid: 3_000, tickets: 0, sales: [] });
  });

  it('takes a line at the price it was ordered at, without a supervisor, after the item\'s price went up', async () => {
    const tea = await item('TEA', 1_000);
    const who = await people({ las: ['pos'] });
    await ok('PUT', '/api/pos/rules', { supervisor: { ...RULES, price: true } }, who.admin);
    as = who.las!;
    const s = await shift();
    const o = await takeaway([[tea.id, 2]]);
    const now = await ok('GET', `/api/items/${tea.id}`, undefined, who.admin);
    await ok('PUT', `/api/items/${tea.id}`, { code: 'TEA', name: now.name, unit: 'piece', salePrice: 1_500, saleCurrency: 'IQD', trackStock: false }, who.admin);
    const paid = await ok('POST', `/api/restaurant/orders/${o.id}/pay`, { shiftId: s.id });
    expect(paid.invoice.total).toBe(2_000);
    // the till itself still asks
    const till = await call('POST', `/api/pos/shifts/${s.id}/sales`, { currency: 'IQD', discount: 0, lines: [{ itemId: tea.id, qtyMilli: 1_000, unitPrice: 1_000 }] });
    expect(till.json().details[0].code).toBe('pos_needs_supervisor');
  });
});

describe('a discount over the till\'s limit', () => {
  it('is paid with the approval a supervisor gave for it at this shift, as at the till; credit over the limit too', async () => {
    const tea = await item('TEA', 1_000);
    const customer = await ok('POST', '/api/parties', { type: 'customer', name: 'Raz', creditLimit: 1_000 });
    const who = await people({ las: ['pos'], raz: ['pos', 'supervisor'] });
    await ok('PUT', '/api/pos/rules', { supervisor: { ...RULES, discountPct: 10, creditOver: true } }, who.admin);
    await ok('PUT', '/api/pos/pin', { pin: '407163', password: 'raz-pass-123' }, who.raz);
    as = who.las!;
    const s = await shift();
    const o = await takeaway([[tea.id, 4]]);
    const body = { shiftId: s.id, lines: all(o), discount: 1_000, expected: 3_000 };
    expect((await call('POST', `/api/restaurant/orders/${o.id}/pay`, body)).json().details[0]).toEqual({ code: 'pos_needs_supervisor', action: 'discount' });
    const given = await ok('POST', '/api/pos/approve', { shiftId: s.id, action: 'discount', pin: '407163', amount: 1_000, gross: 4_000 });
    expect((await ok('POST', `/api/restaurant/orders/${o.id}/pay`, { ...body, approvals: [given.token] })).invoice).toMatchObject({ total: 3_000, discount: 1_000 });
    const c = await takeaway([[tea.id, 2]]);
    await ok('PUT', `/api/restaurant/orders/${c.id}`, { partyId: customer.id });
    const credit = { shiftId: s.id, lines: all(c), expected: 2_000, payments: [{ method: 'account', amount: 2_000 }] };
    expect((await call('POST', `/api/restaurant/orders/${c.id}/pay`, credit)).json().error).toBe('credit_limit_exceeded');
    const over = await ok('POST', '/api/pos/approve', { shiftId: s.id, action: 'credit_over', pin: '407163', partyId: customer.id, amount: 2_000 });
    expect((await ok('POST', `/api/restaurant/orders/${c.id}/pay`, { ...credit, approvals: [over.token] })).order.status).toBe('closed');
  });
});

describe('items and their dishes', () => {
  it('refuses to start stock on a dish with a recipe, or one sold with its recipe\'s cost; an ordinary item still may', async () => {
    const kebab = await item('KEBAB', 12_000);
    const tea = await item('TEA', 1_000);
    const meat = await item('MEAT', 0, { unit: 'kg', trackStock: true });
    await stock(meat.id, 10_000, 20_000);
    const track = (id: string, code: string, price: number) => call('PUT', `/api/items/${id}`, { code, name: n(code), unit: 'piece', salePrice: price, saleCurrency: 'IQD', trackStock: true });
    await ok('PUT', `/api/restaurant/recipes/${kebab.id}`, { parts: [{ ingredientId: meat.id, qtyMilli: 250 }] });
    expect((await track(kebab.id, 'KEBAB', 12_000)).json().error).toBe('item_has_recipe');
    const s = await shift();
    const sale = await ok('POST', `/api/pos/shifts/${s.id}/sales`, { currency: 'IQD', discount: 0, lines: [{ itemId: kebab.id, qtyMilli: 2_000, unitPrice: 12_000 }, { itemId: tea.id, qtyMilli: 1_000, unitPrice: 1_000 }] });
    // the recipe taken away: the sale's line still carries what its ingredients cost
    await ok('PUT', `/api/restaurant/recipes/${kebab.id}`, { parts: [] });
    expect((await track(kebab.id, 'KEBAB', 12_000)).json().error).toBe('item_has_recipe');
    // sold, but never with a cost: as before 2.1
    expect((await track(tea.id, 'TEA', 1_000)).statusCode).toBe(200);
    await ok('POST', `/api/invoices/${sale.invoice.id}/cancel`, {});
    expect(stockOf(kebab.id)).toEqual({ q: 0, v: 0 });
    expect(stockOf(tea.id)).toEqual({ q: 0, v: 0 });
    expect(allStock()).toBe(balanceOf(warehouseAccount()));
  });

  it('keeps an item on an open order, and an ingredient\'s unit while a recipe takes it; a cooking order is still paid', async () => {
    const tea = await item('TEA', 1_000);
    const sugar = await item('SUGAR', 0, { unit: 'kg', trackStock: true });
    const s = await shift();
    const o = await takeaway([[tea.id, 2]]);
    await ok('POST', `/api/restaurant/orders/${o.id}/send`, {});
    const removed = await call('POST', `/api/items/${tea.id}/remove`, {});
    expect(removed.json()).toMatchObject({ error: 'item_on_open_document', details: { drafts: [{ type: 'rs_order', number: o.number }] } });
    const unit = await call('PUT', `/api/items/${tea.id}`, { code: 'TEA', name: n('TEA'), unit: 'kg', salePrice: 1_000, saleCurrency: 'IQD', trackStock: false });
    expect(unit.json()).toMatchObject({ error: 'base_unit_in_use', details: { drafts: [{ type: 'rs_order' }] } });
    await ok('PUT', `/api/restaurant/recipes/${tea.id}`, { parts: [{ ingredientId: sugar.id, qtyMilli: 10 }] });
    const gram = await call('PUT', `/api/items/${sugar.id}`, { code: 'SUGAR', name: n('SUGAR'), unit: 'g', salePrice: 0, saleCurrency: 'IQD', trackStock: true });
    expect(gram.json()).toMatchObject({ error: 'base_unit_in_use', details: { drafts: [{ type: 'recipe', number: 'TEA' }] } });
    // an ingredient is not removed either: its dishes would go on taking it, with nobody able to buy or count it
    expect((await call('POST', `/api/items/${sugar.id}/remove`, {})).json()).toMatchObject({ error: 'item_on_open_document', details: { drafts: [{ type: 'recipe', number: 'TEA' }] } });
    // switched off on the items page: gone from the menu, and the order that has it is still paid
    await ok('PUT', `/api/items/${tea.id}`, { code: 'TEA', name: n('TEA'), unit: 'piece', salePrice: 1_000, saleCurrency: 'IQD', trackStock: false, active: false });
    expect((await call('POST', `/api/restaurant/orders/${o.id}/lines`, { lines: [{ itemId: tea.id, qtyMilli: 1_000 }] })).statusCode).toBe(400);
    expect((await call('POST', `/api/pos/shifts/${s.id}/sales`, { currency: 'IQD', discount: 0, lines: [{ itemId: tea.id, qtyMilli: 1_000, unitPrice: 1_000 }] })).statusCode).toBe(400);
    expect((await ok('POST', `/api/restaurant/orders/${o.id}/pay`, { shiftId: s.id })).order.status).toBe('closed');
    // closed and paid: it may be removed now, its recipe goes off with it
    await ok('POST', `/api/items/${tea.id}/remove`, {});
  });

  it('sells a dish and its ingredient together whatever the order of the lines, and the stock agrees with the books', async () => {
    const kebab = await item('KEBAB', 12_000);
    const bread = await item('BREAD', 500, { trackStock: true });
    await stock(bread.id, 3_000, 333);
    await ok('PUT', `/api/restaurant/recipes/${kebab.id}`, { parts: [{ ingredientId: bread.id, qtyMilli: 2_000 }] });
    const s = await shift();
    // three breads in stock: the dish first would leave one, and the two sold on their own would be refused
    const o = await takeaway([[kebab.id, 1], [bread.id, 2]]);
    const paid = await ok('POST', `/api/restaurant/orders/${o.id}/pay`, { shiftId: s.id });
    expect((db.prepare('SELECT cost FROM invoice_lines WHERE invoice_id = ? ORDER BY line_no').all(paid.invoice.id) as { cost: number }[]).map((r) => r.cost)).toEqual([333, 666]);
    expect(stockOf(bread.id)).toEqual({ q: 0, v: 0 });
    expect(balanceOf(warehouseAccount())).toBe(0);
    await ok('POST', `/api/invoices/${paid.invoice.id}/cancel`, {});
    expect(stockOf(bread.id)).toEqual({ q: 3_000, v: 999 });
    expect(balanceOf(warehouseAccount())).toBe(999);
  });

  it('deletes an empty category the kitchen had a station for', async () => {
    const cat = await ok('POST', '/api/item-categories', { code: 'GRILL', name: n('Grill') });
    await ok('PUT', '/api/restaurant/kitchen-settings', { tickets: 'print', stations: [{ categoryId: cat.id, station: 'grill' }] });
    expect((await call('DELETE', `/api/item-categories/${cat.id}`)).statusCode).toBeLessThan(300);
    expect((await ok('GET', '/api/restaurant')).kitchen.stations).toEqual([]);
  });

  it('joins an order whose only payment was cancelled, and its payment\'s history goes with it', async () => {
    const tea = await item('TEA', 1_000);
    const s = await shift();
    const a = await takeaway([[tea.id, 2]]);
    const b = await takeaway([[tea.id, 1]]);
    const paid = await ok('POST', `/api/restaurant/orders/${a.id}/pay`, { shiftId: s.id, lines: [{ lineId: a.lines[0].id, qtyMilli: 1_000 }] });
    expect((await call('POST', `/api/restaurant/orders/${a.id}/merge`, { intoId: b.id })).json().error).toBe('rs_order_paid_part');
    await ok('POST', `/api/invoices/${paid.invoice.id}/cancel`, {});
    const merged = await ok('POST', `/api/restaurant/orders/${a.id}/merge`, { intoId: b.id });
    expect(merged).toMatchObject({ total: 3_000, unpaid: 3_000, sales: [{ invoiceId: paid.invoice.id, status: 'cancelled' }] });
    expect((await ok('POST', `/api/restaurant/orders/${b.id}/pay`, { shiftId: s.id })).order.status).toBe('closed');
  });
});

describe('what a cashier reads', () => {
  it('never sees what a dish cost: not in the pay answer, its retry, or any other answer of the restaurant', async () => {
    const kebab = await item('KEBAB', 12_000);
    const meat = await item('MEAT', 0, { unit: 'kg', trackStock: true });
    await stock(meat.id, 10_000, 20_000);
    await ok('PUT', `/api/restaurant/recipes/${kebab.id}`, { parts: [{ ingredientId: meat.id, qtyMilli: 250 }] });
    const who = await people({ las: ['pos'] });
    as = who.las!;
    const s = await shift();
    const o = await takeaway([[kebab.id, 1]]);
    const key = { ...as, 'x-qasa-idempotency': '11111111-2222-4333-8444-555555555555' };
    const first = await ok('POST', `/api/restaurant/orders/${o.id}/pay`, { shiftId: s.id }, key);
    const again = await ok('POST', `/api/restaurant/orders/${o.id}/pay`, { shiftId: s.id }, key);
    expect(again.invoice.id).toBe(first.invoice.id);
    const others = [await ok('GET', `/api/restaurant/orders/${o.id}`), await ok('GET', '/api/restaurant/recipes'), await ok('GET', '/api/restaurant/kitchen'), await ok('GET', '/api/restaurant/orders')];
    for (const answer of [first, again, ...others]) expect(JSON.stringify(answer)).not.toMatch(/"(cost|unitCost|value|profit|purchasePrice)"/);
    // the owner does
    const seen = await ok('GET', `/api/invoices/${first.invoice.id}`, undefined, who.admin);
    expect(seen.lines[0].cost).toBe(5_000);
  });

  it('closes blind: no expected cash in the pay answer or its retry, no money of closed orders in the list', async () => {
    const tea = await item('TEA', 1_000);
    const who = await people({ las: ['pos'] });
    await ok('PUT', '/api/pos/rules', { blindClose: true }, who.admin);
    as = who.las!;
    const s = await shift();
    const o = await takeaway([[tea.id, 2]]);
    const open = await takeaway([[tea.id, 3]]);
    const key = { ...as, 'x-qasa-idempotency': '21111111-2222-4333-8444-555555555555' };
    for (let i = 0; i < 2; i++) {
      const paid = await ok('POST', `/api/restaurant/orders/${o.id}/pay`, { shiftId: s.id }, key);
      expect(paid.shift).toMatchObject({ blind: true, expected: { IQD: 0 }, sales: { IQD: 0 } });
      expect(paid.invoice.total).toBe(2_000);
    }
    const list = (await ok('GET', '/api/restaurant/orders')).orders as { id: string; total: number; paid: number; unpaid: number }[];
    expect(list.find((x) => x.id === o.id)).toMatchObject({ total: 0, paid: 0, blind: true });
    expect(list.find((x) => x.id === open.id)).toMatchObject({ total: 3_000, unpaid: 3_000 });
    const full = (await ok('GET', '/api/restaurant/orders', undefined, who.admin)).orders as { id: string; total: number }[];
    expect(full.find((x) => x.id === o.id)!.total).toBe(2_000);
    // nor on the order's own page: no sum, price or sale total; an open one is still to be paid
    const page = await ok('GET', `/api/restaurant/orders/${o.id}`);
    expect(page).toMatchObject({ status: 'closed', total: 0, paid: 0, unpaid: 0, blind: true, lines: [{ qtyMilli: 2_000, unitPrice: 0, amount: 0 }], sales: [{ total: 0 }] });
    expect(await ok('GET', `/api/restaurant/orders/${open.id}`)).toMatchObject({ total: 3_000, lines: [{ unitPrice: 1_000, amount: 3_000 }] });
    expect((await ok('GET', `/api/restaurant/orders/${o.id}`, undefined, who.admin)).total).toBe(2_000);
  });
});
