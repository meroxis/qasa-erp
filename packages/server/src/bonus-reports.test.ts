import { generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { todayIso } from '@qasa/core';
import { buildApp } from './app.ts';
import { openDatabase, type Db } from './db.ts';
import { setLicensePublicKeyForTests } from './license.ts';
import { resetLoginThrottle } from './auth.ts';

// Bonus (2.1): goods given or received free beside the ones paid for are a line of their own at price 0. What was
// given and received, what each supplier's price came to after discount and bonus, and that nothing on the way
// (offers, a discount, loyalty points, returning, cancelling) stands in the way of such a line.
let db: Db;
let app: FastifyInstance;
let businessKey: string;
let main: string;
let mer: string;
let las: string;
let supplier: string;
let syrup: string;
let drops: string;
let delivery: string;

type Headers = Record<string, string>;
const owner: Headers = { 'x-qasa-user': encodeURIComponent('Mer'), 'x-qasa-client': '1' };
const post = (url: string, body: unknown = {}, h: Headers = owner) => app.inject({ method: 'POST', url, payload: body as object, headers: h });
const put = (url: string, body: unknown = {}, h: Headers = owner) => app.inject({ method: 'PUT', url, payload: body as object, headers: h });
const get = (url: string, h: Headers = owner) => app.inject({ url, headers: h });
const one = (t: string) => ({ ar: t, en: t, ku: t });
async function made(res: Promise<{ statusCode: number; body: string; json(): any }>, status = 201): Promise<any> {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
}

const DAY = '2026-11-10';
const line = (itemId: string, qty: number, unitPrice: number, extra: object = {}) => ({ itemId, qtyMilli: qty * 1000, unitPrice, ...extra });
/** "10 + 2": the paid line, and the free one right after it. */
const bonus = (itemId: string, paid: number, free: number, unitPrice: number, extra: object = {}) => [line(itemId, paid, unitPrice, extra), line(itemId, free, 0, extra)];

async function invoice(kind: 'sale' | 'purchase', partyId: string | null, lines: object[], extra: object = {}, postBody: object = {}) {
  const draft = await made(post('/api/invoices', {
    kind, date: DAY, warehouseId: main, currency: 'IQD', rateX100: 100, discount: 0,
    ...(partyId ? { partyId, payment: 'credit' } : { payment: 'cash', cashAccountCode: '1811' }), lines, ...extra
  }));
  return made(post(`/api/invoices/${draft.id}/post`, postBody), 200);
}
const giveBack = (id: string, lines: { lineNo: number; qtyMilli: number }[], extra: object = {}) => made(post(`/api/invoices/${id}/returns`, { date: '2026-12-01', payment: 'credit', lines, ...extra }));
const report = async (q = 'from=2026-11-01&to=2026-11-30', h: Headers = owner) => made(get(`/api/bonus/report?${q}`, h) as never, 200);
const prices = async (itemId: string, q = '', h: Headers = owner) => made(get(`/api/bonus/supplier-prices?itemId=${itemId}${q}`, h) as never, 200);
const licensed = () => made(post('/api/plan/license', { key: businessKey }), 200);
const onHand = (itemId: string) => Number((db.prepare('SELECT COALESCE(SUM(qty_milli), 0) AS n FROM stock_moves WHERE item_id = ?').get(itemId) as { n: number }).n);
/** What the invoice's entry put on an account, debits less credits. */
const booked = (invoiceId: string, account: string) => Number((db.prepare('SELECT COALESCE(SUM(debit) - SUM(credit), 0) AS n FROM entry_lines WHERE account_code = ? AND entry_id = (SELECT entry_id FROM invoices WHERE id = ?)').get(account, invoiceId) as { n: number }).n);

beforeAll(() => {
  const pair = generateKeyPairSync('ed25519');
  setLicensePublicKeyForTests(pair.publicKey.export({ format: 'jwk' }).x!);
  const body = `QASA1.${Buffer.from(JSON.stringify({ v: 1, id: 'QL-TEST-business', plan: 'business', to: 'Test Company', issued: '2026-01-01', expires: null })).toString('base64url')}`;
  businessKey = `${body}.${sign(null, Buffer.from(body), pair.privateKey).toString('base64url')}`;
});

beforeEach(async () => {
  resetLoginThrottle();
  db = openDatabase(':memory:');
  app = buildApp(db);
  main = (await get('/api/warehouses')).json()[0].id;
  mer = (await made(post('/api/parties', { type: 'customer', name: 'Mer' }))).id;
  las = (await made(post('/api/parties', { type: 'customer', name: 'Las' }))).id;
  supplier = (await made(post('/api/parties', { type: 'supplier', name: 'Raz' }))).id;
  const item = async (code: string, extra: object = {}) => (await made(post('/api/items', { code, name: one(code), unit: 'piece', salePrice: 1_500, saleCurrency: 'IQD', ...extra }))).id as string;
  syrup = await item('SYRUP', { units: [{ unit: 'box', factorMilli: 12_000, salePrice: 17_000 }] });
  drops = await item('DROPS');
  delivery = await item('VAN', { unit: 'service' });
  // enough of both on the shelf, at 1,000 each, bought before the month the reports below are for
  await invoice('purchase', supplier, [line(syrup, 200, 1_000), line(drops, 100, 1_000)], { date: '2026-10-01' });
});

afterEach(async () => {
  await app.close();
  db.close();
});

describe('the bonus report', () => {
  it('counts the free goods given per item and customer, and the free goods received per item and supplier', async () => {
    await invoice('sale', mer, bonus(syrup, 10, 2, 1_500));
    await invoice('sale', mer, [...bonus(syrup, 20, 4, 1_500), ...bonus(drops, 10, 1, 1_500)]);
    await invoice('sale', las, bonus(syrup, 5, 1, 1_500));
    // sold to nobody by name: a row of its own
    await invoice('sale', null, bonus(drops, 6, 1, 1_500));
    // received: 3 boxes beside 30 (a box is 12)
    await invoice('purchase', supplier, [{ itemId: syrup, unit: 'box', unitQtyMilli: 30_000, unitPrice: 12_000 }, { itemId: syrup, unit: 'box', unitQtyMilli: 3_000, unitPrice: 0 }]);
    const r = await report();
    expect(r).toMatchObject({ from: '2026-11-01', to: '2026-11-30' });
    expect(r.given.map((x: any) => [x.itemCode, x.partyName, x.qtyMilli, x.returnedMilli, x.netMilli, x.cost])).toEqual([
      ['DROPS', null, 1_000, 0, 1_000, 1_000], ['DROPS', 'Mer', 1_000, 0, 1_000, 1_000],
      ['SYRUP', 'Las', 1_000, 0, 1_000, 1_000], ['SYRUP', 'Mer', 6_000, 0, 6_000, 6_000]
    ]);
    expect(r.given[0]).toMatchObject({ itemId: drops, itemName: one('DROPS'), unit: 'piece', partyId: null });
    // in the item's own unit; what came free cost nothing, so no cost is said
    expect(r.received).toEqual([{ itemId: syrup, itemCode: 'SYRUP', itemName: one('SYRUP'), unit: 'piece', partyId: supplier, partyName: 'Raz', qtyMilli: 36_000, returnedMilli: 0, netMilli: 36_000 }]);
    // another month has none of it
    expect(await report('from=2026-12-01&to=2026-12-31')).toMatchObject({ given: [], received: [] });
  });

  it('a free line given back lowers the net and its cost, whenever it came back', async () => {
    const sale = await invoice('sale', mer, bonus(syrup, 10, 2, 1_500));
    await giveBack(sale.id, [{ lineNo: 2, qtyMilli: 1_000 }]);
    // the paid line coming back is no bonus given back
    await giveBack(sale.id, [{ lineNo: 1, qtyMilli: 3_000 }]);
    const buy = await invoice('purchase', supplier, bonus(drops, 10, 2, 1_000));
    await giveBack(buy.id, [{ lineNo: 2, qtyMilli: 2_000 }]);
    const r = await report();
    expect(r.given).toEqual([expect.objectContaining({ itemId: syrup, qtyMilli: 2_000, returnedMilli: 1_000, netMilli: 1_000, cost: 1_000 })]);
    expect(r.received).toEqual([expect.objectContaining({ itemId: drops, qtyMilli: 2_000, returnedMilli: 2_000, netMilli: 0 })]);
  });

  it('leaves out drafts, cancelled invoices, a cancelled return, and a free service', async () => {
    const cancelled = await invoice('sale', mer, bonus(syrup, 10, 2, 1_500));
    await made(post(`/api/invoices/${cancelled.id}/cancel`, { date: DAY }), 200);
    await made(post('/api/invoices', { kind: 'sale', date: DAY, partyId: mer, warehouseId: main, currency: 'IQD', rateX100: 100, payment: 'credit', discount: 0, lines: bonus(syrup, 5, 5, 1_500) }));
    await invoice('sale', mer, [line(syrup, 1, 1_500), line(delivery, 1, 0)]);
    expect((await report()).given).toEqual([]);
    const kept = await invoice('sale', mer, bonus(syrup, 10, 2, 1_500));
    const back = await giveBack(kept.id, [{ lineNo: 2, qtyMilli: 2_000 }]);
    expect((await report()).given[0]).toMatchObject({ qtyMilli: 2_000, netMilli: 0 });
    await made(post(`/api/invoices/${back.id}/cancel`, { date: '2026-12-02' }), 200);
    expect((await report()).given[0]).toMatchObject({ qtyMilli: 2_000, returnedMilli: 0, netMilli: 2_000 });
  });

  it('refuses days that are none, and a period that ends before it starts', async () => {
    for (const q of ['from=2026-13-01', 'to=yesterday', 'from=2026-11-10&to=2026-11-01']) expect((await get(`/api/bonus/report?${q}`)).statusCode, q).toBe(400);
    expect((await get('/api/bonus/report?from=2026-11-10&to=2026-11-01')).json().details).toEqual([{ code: 'range_invalid' }]);
    // without days: this month so far
    expect(await report('')).toMatchObject({ from: `${todayIso().slice(0, 7)}-01`, to: todayIso() });
  });
});

describe('supplier prices', () => {
  it('say what a unit came to over the goods paid for and the free ones: "10 + 2" is the amount over 12', async () => {
    const buy = await invoice('purchase', supplier, bonus(drops, 10, 2, 1_200));
    const r = await prices(drops);
    expect(r.item).toEqual({ id: drops, code: 'DROPS', name: one('DROPS'), unit: 'piece' });
    // the newest first, then October's
    expect(r.rows.map((x: any) => x.date)).toEqual([DAY, '2026-10-01']);
    expect(r.rows[0]).toEqual({
      invoiceId: buy.id, number: buy.number, date: DAY, partyId: supplier, partyName: 'Raz', currency: 'IQD', rateX100: 100, lineUnit: null,
      paidQtyMilli: 10_000, freeQtyMilli: 2_000, unitPrice: 1_200, costIqd: 12_000, costPerUnitIqd: 1_000, returnedMilli: 0
    });
    expect(r.rows[1]).toMatchObject({ paidQtyMilli: 100_000, freeQtyMilli: 0, unitPrice: 1_000, costPerUnitIqd: 1_000 });
  });

  it('a discount on the invoice lowers the cost, and a purchase in dollars shows both the dollars and the dinars', async () => {
    await invoice('purchase', supplier, bonus(drops, 10, 2, 1_200), { discount: 1_200, date: '2026-11-02' });
    // $2.00 each at 1,420 dinars a dollar: 28,400 dinars over 12
    await invoice('purchase', supplier, bonus(drops, 10, 2, 200), { currency: 'USD', rateX100: 142_000, date: '2026-11-03' });
    const [usd, iqd] = (await prices(drops)).rows;
    expect(usd).toMatchObject({ currency: 'USD', rateX100: 142_000, unitPrice: 200, costIqd: 28_400, costPerUnitIqd: 2_367 });
    expect(iqd).toMatchObject({ currency: 'IQD', unitPrice: 1_200, costIqd: 10_800, costPerUnitIqd: 900 });
  });

  it('keep the unit the price is per, give an average when an invoice has two prices, and say what went back', async () => {
    const boxes = await invoice('purchase', supplier, [
      { itemId: syrup, unit: 'box', unitQtyMilli: 10_000, unitPrice: 12_000 }, { itemId: syrup, unit: 'box', unitQtyMilli: 2_000, unitPrice: 0 }
    ], { date: '2026-11-03' });
    await invoice('purchase', supplier, [line(syrup, 10, 1_000), { itemId: syrup, unit: 'box', unitQtyMilli: 1_000, unitPrice: 9_000 }, line(syrup, 2, 0)], { date: '2026-11-04' });
    await giveBack(boxes.id, [{ lineNo: 1, qtyMilli: 12_000 }, { lineNo: 2, qtyMilli: 12_000 }]);
    const [two, box] = (await prices(syrup)).rows;
    expect(box).toMatchObject({ lineUnit: 'box', unitPrice: 12_000, paidQtyMilli: 120_000, freeQtyMilli: 24_000, costIqd: 120_000, costPerUnitIqd: 833, returnedMilli: 24_000 });
    // 10 at 1,000 and a box of 12 at 9,000: 19,000 for 22 paid pieces, over the 24 that came
    expect(two).toMatchObject({ lineUnit: null, unitPrice: 864, paidQtyMilli: 22_000, freeQtyMilli: 2_000, costIqd: 19_000, costPerUnitIqd: 792 });
  });

  it('leave out drafts and cancelled purchases, take a supplier and a period, and refuse an item that is not there', async () => {
    const other = (await made(post('/api/parties', { type: 'supplier', name: 'Las' }))).id as string;
    await invoice('purchase', other, bonus(drops, 10, 2, 900));
    const gone = await invoice('purchase', supplier, bonus(drops, 10, 2, 700));
    await made(post(`/api/invoices/${gone.id}/cancel`, { date: DAY }), 200);
    await made(post('/api/invoices', { kind: 'purchase', date: DAY, partyId: supplier, warehouseId: main, currency: 'IQD', rateX100: 100, payment: 'credit', discount: 0, lines: [line(drops, 1, 500)] }));
    const names = async (q: string) => (await prices(drops, q)).rows.map((x: any) => x.partyName);
    expect(await names('')).toEqual(['Las', 'Raz']);
    expect(await names(`&partyId=${supplier}`)).toEqual(['Raz']);
    expect(await names('&from=2026-11-01')).toEqual(['Las']);
    expect(await names('&to=2026-10-31')).toEqual(['Raz']);
    expect((await get('/api/bonus/supplier-prices')).statusCode).toBe(400);
    expect((await get('/api/bonus/supplier-prices?itemId=nope')).statusCode).toBe(404);
    expect((await get(`/api/bonus/supplier-prices?itemId=${drops}&from=2026-11-10&to=2026-11-01`)).statusCode).toBe(400);
  });
});

describe('who sees what', () => {
  it('someone kept to a branch gets that branch’s invoices only, in both reports', async () => {
    await licensed();
    const erbil = (await made(post('/api/warehouses', { code: 'ERB', name: one('Erbil') }))).id as string;
    const branchId = (await made(post('/api/branches', { code: 'ERB', name: 'Erbil', city: 'Erbil' }))).id as string;
    await made(put(`/api/branches/${branchId}/warehouses`, { warehouseIds: [erbil] }), 200);
    await invoice('purchase', supplier, bonus(drops, 20, 5, 1_100), { warehouseId: erbil });
    await invoice('sale', mer, bonus(drops, 5, 1, 1_500), { warehouseId: erbil });
    await invoice('sale', las, bonus(drops, 10, 2, 1_500));
    const first = (await get('/api/users')).json()[0] as { id: string; username: string };
    await made(post(`/api/users/${first.id}/password`, { password: 'owner-pass-1' }), 200);
    // (an accountant's role: they read the books, of their branch)
    const raz = (await made(post('/api/users', { username: 'raz', name: 'Raz', roles: ['preparer'], password: 'raz-pass-1' }))).id as string;
    await made(put(`/api/users/${raz}/branches`, { branchIds: [branchId] }), 200);
    await made(put('/api/auth/signin', { on: true }), 200);
    const signIn = async (username: string, password: string): Promise<Headers> => {
      const res = await post('/api/auth/login', { username, password }, { 'x-qasa-client': '1' });
      expect(res.statusCode, res.body).toBe(200);
      return { cookie: String(res.headers['set-cookie']).split(';')[0]!, 'x-qasa-client': '1' };
    };
    const limited = await signIn('raz', 'raz-pass-1');
    const admin = await signIn(first.username, 'owner-pass-1');
    const month = 'from=2026-11-01&to=2026-11-30';
    expect((await report(month, limited)).given.map((x: any) => [x.partyName, x.qtyMilli])).toEqual([['Mer', 1_000]]);
    expect((await report(month, limited)).received.map((x: any) => x.qtyMilli)).toEqual([5_000]);
    expect((await prices(drops, '', limited)).rows.map((x: any) => x.unitPrice)).toEqual([1_100]);
    // an admin: the whole company, or the branch picked in the switcher
    expect((await report(month, admin)).given).toHaveLength(2);
    expect((await prices(drops, '', admin)).rows).toHaveLength(2);
    expect((await report(month, { ...admin, 'x-qasa-branch': branchId })).given).toHaveLength(1);
    expect((await prices(drops, `&branchId=${branchId}`, admin)).rows).toHaveLength(1);
  });
});

describe('nothing stands in the way of a free line', () => {
  it('a sale with one posts with an offer running and a discount typed; the cost of sales has the free goods in it', async () => {
    await licensed();
    await made(post('/api/offers', { code: 'B2G1', names: one('Buy 2 get 1'), kind: 'buyGet', items: [drops], buyMilli: 2_000, getMilli: 1_000, getPercent: 100 }));
    const sale = await invoice('sale', mer, [...bonus(syrup, 10, 2, 1_500), line(drops, 3, 1_500)], { discount: 500 });
    expect(sale).toMatchObject({ status: 'posted', subtotal: 19_500, offerDiscount: 1_500, discount: 2_000, total: 17_500 });
    // 12 syrups and 3 drops left the shelf at 1,000 each
    expect(booked(sale.id, '35')).toBe(15_000);
    expect(sale.lines.map((l: any) => [l.unitPrice, l.amount, l.cost])).toEqual([[1_500, 15_000, 10_000], [0, 0, 2_000], [1_500, 4_500, 3_000]]);
    expect(onHand(syrup)).toBe(188_000);
  });

  it('an offer on the same item posts too', async () => {
    await licensed();
    await made(post('/api/offers', { code: 'B2G1', names: one('Buy 2 get 1'), kind: 'buyGet', items: [drops], buyMilli: 2_000, getMilli: 1_000, getPercent: 100 }));
    const sale = await invoice('sale', mer, bonus(drops, 10, 2, 1_500));
    expect(sale.status).toBe('posted');
    // whatever the offer finds to take off, it is never more than what was paid for
    expect(sale.total).toBe(15_000 - sale.offerDiscount);
    expect(sale.offerDiscount).toBeGreaterThanOrEqual(0);
    expect(sale.offerDiscount).toBeLessThan(15_000);
    expect(booked(sale.id, '35')).toBe(12_000);
  });

  it('loyalty points are earned on what was paid, and can pay for part of it', async () => {
    await licensed();
    await made(put('/api/loyalty/settings', { rules: { on: true, earn: { points: 1, per: 1_000 }, pointValue: 10, minRedeem: 100, maxRedeemPercent: 50, expiryMonths: null } }), 200);
    await made(post(`/api/loyalty/parties/${mer}/adjust`, { points: 500, note: 'Welcome' }), 200);
    const sale = await invoice('sale', mer, bonus(syrup, 10, 2, 1_500), { date: todayIso(), payment: 'cash', cashAccountCode: '1811' }, { loyaltyPoints: 200 });
    // 2,000 of the 15,000 paid with points: 13 earned on the rest, nothing on the free goods
    expect(sale).toMatchObject({ status: 'posted', total: 15_000, loyalty: { earned: 13, redeemed: 200, value: 2_000 } });
    expect(booked(sale.id, '35')).toBe(12_000);
  });

  it('only the free line can go back, from a sale and to a supplier: nothing is paid back, the goods move', async () => {
    const sale = await invoice('sale', mer, bonus(syrup, 10, 2, 1_500));
    const back = await giveBack(sale.id, [{ lineNo: 2, qtyMilli: 2_000 }]);
    expect(back).toMatchObject({ kind: 'sale_return', status: 'posted', total: 0 });
    expect(onHand(syrup)).toBe(190_000);
    const buy = await invoice('purchase', supplier, bonus(drops, 10, 2, 1_000));
    const sent = await giveBack(buy.id, [{ lineNo: 2, qtyMilli: 2_000 }]);
    expect(sent).toMatchObject({ kind: 'purchase_return', status: 'posted', total: 0 });
    expect(onHand(drops)).toBe(110_000);
  });

  it('cancelling a sale and a purchase that have one puts the stock back as it was', async () => {
    const before = [onHand(syrup), onHand(drops)];
    const sale = await invoice('sale', mer, bonus(syrup, 10, 2, 1_500));
    const buy = await invoice('purchase', supplier, bonus(drops, 10, 2, 1_000));
    expect([onHand(syrup), onHand(drops)]).toEqual([188_000, 112_000]);
    for (const inv of [sale, buy]) expect(await made(post(`/api/invoices/${inv.id}/cancel`, { date: DAY }), 200)).toMatchObject({ status: 'cancelled' });
    expect([onHand(syrup), onHand(drops)]).toEqual(before);
  });
});

describe('the last price paid', () => {
  it('is what was paid, not the free line beside it: the list of what to order keeps the price and the supplier', async () => {
    const cup = (await made(post('/api/items', { code: 'CUP', name: one('CUP'), unit: 'piece', salePrice: 900, saleCurrency: 'IQD' }))).id as string;
    const suggested = async () => ((await get('/api/purchase-orders/suggest')).json() as any[]).flatMap((g) => g.lines.map((l: any) => ({ ...l, supplier: g.party?.name ?? null }))).find((l) => l.itemId === cup);
    await invoice('purchase', supplier, bonus(cup, 10, 2, 600));
    await invoice('sale', mer, [line(cup, 12, 900)]);
    expect(await suggested()).toMatchObject({ supplier: 'Raz', lastPrice: 600 });
    // a later invoice that brought only free ones (beside other goods) changes neither
    const other = (await made(post('/api/parties', { type: 'supplier', name: 'Las' }))).id as string;
    await invoice('purchase', other, [line(drops, 5, 1_000), line(cup, 1, 0)], { date: '2026-11-12' });
    await invoice('sale', mer, [line(cup, 1, 900)], { date: '2026-11-13' });
    expect(await suggested()).toMatchObject({ supplier: 'Raz', lastPrice: 600 });
  });
});
