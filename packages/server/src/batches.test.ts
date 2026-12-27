import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { openDatabase, type Db } from './db.ts';
import { buildApp } from './app.ts';
import { resetLoginThrottle } from './auth.ts';
import { allocateOut, batchBalance, batchReport, updateBatch } from './batches.ts';
import { dailyBrief } from './brief.ts';

let db: Db;
let app: FastifyInstance;
let mainId: string;
let otherId: string;
let customerId: string;
let supplierId: string;
let medId: string;

const headers = { 'x-qasa-user': encodeURIComponent('Mer') };
const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) =>
  app.inject({ method, url, headers, ...(body !== undefined ? { payload: body as object } : {}) });
const ok = async (method: 'POST' | 'PUT', url: string, body: unknown = {}) => {
  const r = await call(method, url, body);
  expect(r.statusCode, `${url} ${r.body}`).toBeLessThan(300);
  return r.json();
};

/** For a tracked item, the batches of each warehouse always add up to its stock. */
function invariant(): void {
  for (const w of [mainId, otherId]) {
    const b = batchBalance(db, medId, w);
    expect(b.batches, `warehouse ${w}`).toBe(b.stock);
  }
}

const batches = async (warehouseId = mainId) => (await call('GET', `/api/batches?itemId=${medId}&warehouseId=${warehouseId}`)).json() as { batch: string; expiry: string | null; qtyMilli: number; batchId: string }[];
const byNumber = async (warehouseId = mainId) => Object.fromEntries((await batches(warehouseId)).map((b) => [b.batch, b.qtyMilli]));

const invoice = (kind: 'sale' | 'purchase', date: string, lines: object[]) => ({
  kind, date, partyId: kind === 'sale' ? customerId : supplierId, warehouseId: mainId, currency: 'IQD', rateX100: 100, payment: 'credit', discount: 0, lines
});
async function postNew(body: object, post: object = {}) {
  const draft = await ok('POST', '/api/invoices', body);
  return call('POST', `/api/invoices/${draft.id}/post`, post);
}

/** A purchase of two batches: A expires first (2027-01), B later (2027-06). */
async function buyTwo(date = '2026-10-01') {
  const r = await postNew(invoice('purchase', date, [
    { itemId: medId, qtyMilli: 30_000, unitPrice: 200, batchNo: 'B-2706', expiry: '2027-06-30' },
    { itemId: medId, qtyMilli: 20_000, unitPrice: 200, batchNo: 'A-2701', expiry: '2027-01-31' }
  ]));
  expect(r.statusCode, r.body).toBe(200);
  invariant();
  return r.json();
}

beforeEach(async () => {
  // the documents here run into 2027 (sales on expired batches): today is after them, as stock moves can't be dated ahead
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-03-01T09:00:00Z'));
  db = openDatabase(':memory:');
  app = buildApp(db);
  mainId = (await call('GET', '/api/warehouses')).json()[0].id;
  await ok('POST', '/api/plan/trial'); // a second warehouse needs a paid plan (or the trial)
  otherId = (await ok('POST', '/api/warehouses', { code: 'ERBIL', name: { ar: 'أربيل', en: 'Erbil', ku: 'هەولێر' } })).id;
  customerId = (await ok('POST', '/api/parties', { type: 'customer', name: 'Mer' })).id;
  supplierId = (await ok('POST', '/api/parties', { type: 'supplier', name: 'Las' })).id;
  medId = (await ok('POST', '/api/items', {
    code: 'PARA-500', name: { ar: 'باراسيتامول 500', en: 'Paracetamol 500', ku: 'پاراسیتامۆڵ 500' }, unit: 'tablet', salePrice: 250, saleCurrency: 'IQD', trackExpiry: true
  })).id;
});

afterEach(async () => {
  vi.useRealTimers();
  await app.close();
  db.close();
});

describe('batches and expiry dates', () => {
  it('an item with expiry dates tracks batches; a purchase line without an expiry is refused', async () => {
    const item = (await call('GET', `/api/items/${medId}`)).json();
    expect(item).toMatchObject({ trackBatches: true, trackExpiry: true });
    const r = await postNew(invoice('purchase', '2026-10-01', [{ itemId: medId, qtyMilli: 1000, unitPrice: 200, batchNo: 'X' }]));
    expect(r.statusCode).toBe(400);
    expect(r.json().details).toEqual([{ code: 'expiry_required', line: 1 }]);
    // one number means one expiry date
    await buyTwo();
    const differs = await postNew(invoice('purchase', '2026-10-02', [{ itemId: medId, qtyMilli: 1000, unitPrice: 200, batchNo: 'A-2701', expiry: '2027-02-28' }]));
    expect(differs.json().details).toEqual([{ code: 'batch_expiry_differs', line: 1, expiry: '2027-01-31' }]);
  });

  it('a sale takes the earliest expiry first, over two batches; a pinned batch is taken as asked; cancelling puts them back', async () => {
    await buyTwo();
    const sale = await postNew(invoice('sale', '2026-10-05', [{ itemId: medId, qtyMilli: 25_000, unitPrice: 250 }]));
    expect(sale.statusCode, sale.body).toBe(200);
    expect(await byNumber()).toEqual({ 'B-2706': 25_000 });
    invariant();
    // the invoice says which batches the line took, and still does after it is cancelled
    const [a1, b1] = ['A-2701', 'B-2706'].map((number) => expect.objectContaining({ number, expiry: expect.stringMatching(/^2027-/) }));
    expect(sale.json().lines[0].batches).toEqual([a1, b1]);
    expect(sale.json().lines[0].batches.map((x: { qtyMilli: number }) => x.qtyMilli)).toEqual([20_000, 5_000]);
    const b = (await batches()).find((x) => x.batch === 'B-2706')!;
    const pinned = await postNew(invoice('sale', '2026-10-05', [{ itemId: medId, qtyMilli: 2_000, unitPrice: 250, batchId: b.batchId }]));
    expect(pinned.statusCode, pinned.body).toBe(200);
    expect(pinned.json().lines[0].batchId).toBe(b.batchId);
    expect(await byNumber()).toEqual({ 'B-2706': 23_000 });
    expect((await call('POST', `/api/invoices/${sale.json().id}/cancel`, { date: '2026-10-06' })).statusCode).toBe(200);
    expect((await call('GET', `/api/invoices/${sale.json().id}`)).json().lines[0].batches).toHaveLength(2);
    expect(await byNumber()).toEqual({ 'A-2701': 20_000, 'B-2706': 28_000 });
    invariant();
  });

  it('expired stock: blocked by default; under warn only when the user confirms, and that sale is audited', async () => {
    await buyTwo('2026-10-01');
    // on 2027-02-15 batch A (2027-01-31) is past its date
    const blocked = await postNew(invoice('sale', '2027-02-15', [{ itemId: medId, qtyMilli: 40_000, unitPrice: 250 }]));
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json().details).toMatchObject([{ code: 'batch_expired', line: 1, available: 30_000, batch: 'A-2701', expiry: '2027-01-31' }]);
    // good stock is enough: FEFO skips the expired batch
    expect((await postNew(invoice('sale', '2027-02-15', [{ itemId: medId, qtyMilli: 10_000, unitPrice: 250 }]))).statusCode).toBe(200);
    expect(await byNumber()).toEqual({ 'A-2701': 20_000, 'B-2706': 20_000 });
    const a = (await batches()).find((x) => x.batch === 'A-2701')!;
    const pinnedExpired = await postNew(invoice('sale', '2027-02-15', [{ itemId: medId, qtyMilli: 1_000, unitPrice: 250, batchId: a.batchId }]), { allowExpired: true });
    expect(pinnedExpired.json().details[0]).toMatchObject({ code: 'batch_expired', line: 1 });

    expect((await call('PUT', '/api/batches/settings', { expiredSales: 'warn' })).statusCode).toBe(200);
    const unconfirmed = await postNew(invoice('sale', '2027-02-15', [{ itemId: medId, qtyMilli: 30_000, unitPrice: 250 }]));
    expect(unconfirmed.json().details[0]).toMatchObject({ code: 'batch_expired' });
    const confirmed = await postNew(invoice('sale', '2027-02-15', [{ itemId: medId, qtyMilli: 30_000, unitPrice: 250 }]), { allowExpired: true });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    expect(await byNumber()).toEqual({ 'A-2701': 10_000 });
    const audited = db.prepare("SELECT entity_id FROM audit_log WHERE action = 'sell_expired'").all() as { entity_id: string }[];
    expect(audited.map((r) => r.entity_id)).toEqual([confirmed.json().id]);
    invariant();
  });

  it('writes off an expired batch through a draft adjustment pinned to it', async () => {
    await buyTwo();
    const a = (await batches()).find((x) => x.batch === 'A-2701')!;
    const draft = await ok('POST', '/api/batches/write-off', { warehouseId: mainId, date: '2027-02-15', rows: [{ batchId: a.batchId, qtyMilli: 20_000 }] });
    expect(draft).toMatchObject({ status: 'draft', reason: 'expired', lines: [{ qtyMilli: -20_000, batchId: a.batchId }] });
    const posted = await ok('POST', `/api/adjustments/${draft.id}/post`);
    expect(posted.status).toBe('posted');
    expect(await byNumber()).toEqual({ 'B-2706': 30_000 });
    invariant();
    expect((await call('POST', `/api/adjustments/${draft.id}/cancel`, { date: '2027-02-16' })).statusCode).toBe(200);
    expect(await byNumber()).toEqual({ 'A-2701': 20_000, 'B-2706': 30_000 });
    invariant();
  });

  it('a transfer moves the same batches to the other warehouse, and cancelling brings them back', async () => {
    await buyTwo();
    const doc = await ok('POST', '/api/stock-docs', { kind: 'transfer', date: '2026-10-03', warehouseId: mainId, toWarehouseId: otherId, lines: [{ itemId: medId, qtyMilli: 25_000 }] });
    expect((await call('POST', `/api/stock-docs/${doc.id}/post`)).statusCode).toBe(200);
    expect(await byNumber(otherId)).toEqual({ 'A-2701': 20_000, 'B-2706': 5_000 });
    expect(await byNumber(mainId)).toEqual({ 'B-2706': 25_000 });
    invariant();
    expect((await call('POST', `/api/stock-docs/${doc.id}/cancel`, { date: '2026-10-04' })).statusCode).toBe(200);
    expect(await byNumber(otherId)).toEqual({});
    invariant();
  });

  it('a sale return goes back into the batches the sale took; a purchase return leaves from the purchase\'s batch', async () => {
    const purchase = await buyTwo();
    const sale = (await postNew(invoice('sale', '2026-10-05', [{ itemId: medId, qtyMilli: 25_000, unitPrice: 250 }]))).json();
    // the sale took 20 of A and 5 of B: a return of 8 gives back the 5 of B first, then 3 of A
    const ret = await ok('POST', `/api/invoices/${sale.id}/returns`, { date: '2026-10-06', payment: 'credit', lines: [{ lineNo: 1, qtyMilli: 8_000 }] });
    expect(await byNumber()).toEqual({ 'A-2701': 3_000, 'B-2706': 30_000 });
    // a second return continues where the first stopped
    await ok('POST', `/api/invoices/${sale.id}/returns`, { date: '2026-10-06', payment: 'credit', lines: [{ lineNo: 1, qtyMilli: 4_000 }] });
    expect(await byNumber()).toEqual({ 'A-2701': 7_000, 'B-2706': 30_000 });
    invariant();
    expect((await call('POST', `/api/invoices/${ret.id}/cancel`, { date: '2026-10-07' })).statusCode).toBe(200);
    invariant();

    // the purchase's line 2 brought batch A: 4 of it go back to the supplier
    const back = await ok('POST', `/api/invoices/${purchase.id}/returns`, { date: '2026-10-07', payment: 'credit', lines: [{ lineNo: 2, qtyMilli: 4_000 }] });
    expect(back.kind).toBe('purchase_return');
    expect(await byNumber()).toEqual({ 'B-2706': 25_000 });
    // nothing of A is left: more of it can't go back
    const more = await call('POST', `/api/invoices/${purchase.id}/returns`, { date: '2026-10-07', payment: 'credit', lines: [{ lineNo: 2, qtyMilli: 1_000 }] });
    expect(more.statusCode).toBe(400);
    expect(more.json().details[0]).toMatchObject({ code: 'batch_insufficient', batch: 'A-2701' });
    invariant();
  });

  it('a purchase whose batch was sold cannot be cancelled', async () => {
    const purchase = await buyTwo();
    await postNew(invoice('sale', '2026-10-05', [{ itemId: medId, qtyMilli: 20_000, unitPrice: 250 }]));
    const second = (await postNew(invoice('purchase', '2026-10-06', [{ itemId: medId, qtyMilli: 20_000, unitPrice: 200, batchNo: 'C-2712', expiry: '2027-12-31' }]))).json();
    expect(await byNumber()).toEqual({ 'B-2706': 30_000, 'C-2712': 20_000 });
    const refused = await call('POST', `/api/invoices/${purchase.id}/cancel`, { date: '2026-10-07' });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().details[0]).toMatchObject({ code: 'batch_insufficient', batch: 'A-2701' });
    expect((await call('POST', `/api/invoices/${second.id}/cancel`, { date: '2026-10-07' })).statusCode).toBe(200);
    invariant();
  });

  it('switching tracking on for an item with stock puts it in the batch with no number', async () => {
    const plain = (await ok('POST', '/api/items', { code: 'ORS', name: { ar: 'محلول', en: 'ORS', ku: 'گیراوە' }, unit: 'sachet', salePrice: 500, saleCurrency: 'IQD' })).id;
    await postNew({ ...invoice('purchase', '2026-10-01', [{ itemId: plain, qtyMilli: 12_000, unitPrice: 300 }]) });
    const item = (await call('GET', `/api/items/${plain}`)).json();
    expect(item.trackBatches).toBe(false);
    const on = await ok('PUT', `/api/items/${plain}`, { code: 'ORS', name: item.name, unit: 'sachet', salePrice: 500, saleCurrency: 'IQD', trackBatches: true });
    expect(on.trackBatches).toBe(true);
    const rows = (await call('GET', `/api/batches?itemId=${plain}`)).json();
    expect(rows).toEqual([expect.objectContaining({ batch: '', expiry: null, qtyMilli: 12_000 })]);
    expect(batchBalance(db, plain, mainId)).toEqual({ batches: 12_000, stock: 12_000 });
  });

  it('a count shortage comes out earliest expiry first; a surplus goes into the batch with no number, with its expiry date', async () => {
    await buyTwo();
    const short = await ok('POST', '/api/adjustments', { date: '2026-10-08', warehouseId: mainId, reason: 'count', lines: [{ itemId: medId, qtyMilli: -5_000 }] });
    await ok('POST', `/api/adjustments/${short.id}/post`);
    expect(await byNumber()).toEqual({ 'A-2701': 15_000, 'B-2706': 30_000 });
    // an item with expiry dates: a surplus without its date is refused, numbered or not
    const undated = await ok('POST', '/api/adjustments', { date: '2026-10-08', warehouseId: mainId, reason: 'count', lines: [{ itemId: medId, qtyMilli: 2_000 }] });
    const refused = await call('POST', `/api/adjustments/${undated.id}/post`);
    expect(refused.statusCode).toBe(400);
    expect(refused.json().details).toMatchObject([{ code: 'expiry_required', line: 1 }]);
    const surplus = await ok('POST', '/api/adjustments', { date: '2026-10-08', warehouseId: mainId, reason: 'count', lines: [{ itemId: medId, qtyMilli: 2_000, unitCost: 100, expiry: '2026-11-30' }] });
    await ok('POST', `/api/adjustments/${surplus.id}/post`);
    expect((await batches()).map((b) => [b.batch, b.expiry, b.qtyMilli])).toEqual([['', '2026-11-30', 2_000], ['A-2701', '2027-01-31', 15_000], ['B-2706', '2027-06-30', 30_000]]);
    // so it is flagged, and sold first
    expect((await call('GET', '/api/batches/report?state=near&date=2026-11-01')).json().rows.map((r: { batch: string }) => r.batch)).toEqual(['']);
    invariant();
  });

  it('stock with no batch number keeps the expiry date it came in with: one batch per date', async () => {
    expect((await postNew(invoice('purchase', '2026-10-01', [{ itemId: medId, qtyMilli: 5_000, unitPrice: 200, expiry: '2026-12-31' }]))).statusCode).toBe(200);
    expect((await postNew(invoice('purchase', '2026-10-02', [{ itemId: medId, qtyMilli: 20_000, unitPrice: 200, expiry: '2028-06-30' }]))).statusCode).toBe(200);
    expect((await postNew(invoice('purchase', '2026-10-03', [{ itemId: medId, qtyMilli: 1_000, unitPrice: 200, expiry: '2026-12-31' }]))).statusCode).toBe(200);
    expect((await batches()).map((b) => [b.batch, b.expiry, b.qtyMilli])).toEqual([['', '2026-12-31', 6_000], ['', '2028-06-30', 20_000]]);
    // after the first date the later stock still sells; the expired stock is blocked, never sold as 2028
    const sale = await postNew(invoice('sale', '2027-01-15', [{ itemId: medId, qtyMilli: 10_000, unitPrice: 250 }]));
    expect(sale.statusCode, sale.body).toBe(200);
    expect((await batches()).map((b) => [b.expiry, b.qtyMilli])).toEqual([['2026-12-31', 6_000], ['2028-06-30', 10_000]]);
    const tooMuch = await postNew(invoice('sale', '2027-01-15', [{ itemId: medId, qtyMilli: 12_000, unitPrice: 250 }]));
    expect(tooMuch.json()).toMatchObject({ error: 'validation', details: [{ code: 'batch_expired', available: 10_000 }] });
    // one batch per date for stock with no number: moving one onto the other's date is refused
    const [early, late] = await batches();
    expect((await call('PUT', `/api/batches/${late!.batchId}`, { expiry: early!.expiry })).statusCode).toBe(409);
    invariant();
  });

  it('cancelling documents posted before tracking was switched on keeps the batches equal to the stock', async () => {
    const plain = (await ok('POST', '/api/items', { code: 'ORS', name: { ar: 'محلول', en: 'ORS', ku: 'گیراوە' }, unit: 'sachet', salePrice: 500, saleCurrency: 'IQD' })).id;
    const p1 = (await postNew(invoice('purchase', '2026-10-01', [{ itemId: plain, qtyMilli: 10_000, unitPrice: 300 }]))).json();
    await postNew(invoice('purchase', '2026-10-01', [{ itemId: plain, qtyMilli: 10_000, unitPrice: 300 }]));
    const s = (await postNew(invoice('sale', '2026-10-02', [{ itemId: plain, qtyMilli: 4_000, unitPrice: 500 }]))).json();
    const adj = await ok('POST', '/api/adjustments', { date: '2026-10-02', warehouseId: mainId, reason: 'count', lines: [{ itemId: plain, qtyMilli: 1_000, unitCost: 300 }] });
    await ok('POST', `/api/adjustments/${adj.id}/post`);
    const doc = await ok('POST', '/api/stock-docs', { kind: 'transfer', date: '2026-10-02', warehouseId: mainId, toWarehouseId: otherId, lines: [{ itemId: plain, qtyMilli: 2_000 }] });
    await ok('POST', `/api/stock-docs/${doc.id}/post`);
    const item = (await call('GET', `/api/items/${plain}`)).json();
    await ok('PUT', `/api/items/${plain}`, { code: item.code, name: item.name, unit: item.unit, salePrice: 500, saleCurrency: 'IQD', trackBatches: true });
    // a numbered batch bought after tracking began
    expect((await postNew(invoice('purchase', '2026-10-03', [{ itemId: plain, qtyMilli: 5_000, unitPrice: 300, batchNo: 'N1', expiry: '2027-03-31' }]))).statusCode).toBe(200);
    const balanced = () => { for (const w of [mainId, otherId]) { const b = batchBalance(db, plain, w); expect(b.batches, w).toBe(b.stock); } };
    const numbers = async () => Object.fromEntries(((await call('GET', `/api/batches?itemId=${plain}&warehouseId=${mainId}`)).json() as { batch: string; qtyMilli: number }[]).map((b) => [b.batch, b.qtyMilli]));
    // a purchase from before: its goods leave the batch with no number; the numbered batch keeps its stock
    expect((await call('POST', `/api/invoices/${p1.id}/cancel`, { date: '2026-10-04' })).statusCode).toBe(200);
    balanced();
    expect(await numbers()).toEqual({ '': 5_000, N1: 5_000 });
    // a sale from before: its goods come back into the batch with no number
    expect((await call('POST', `/api/invoices/${s.id}/cancel`, { date: '2026-10-04' })).statusCode).toBe(200);
    balanced();
    expect(await numbers()).toEqual({ '': 9_000, N1: 5_000 });
    expect((await call('POST', `/api/adjustments/${adj.id}/cancel`, { date: '2026-10-04' })).statusCode).toBe(200);
    balanced();
    expect((await call('POST', `/api/stock-docs/${doc.id}/cancel`, { date: '2026-10-04' })).statusCode).toBe(200);
    balanced();
    expect(await numbers()).toEqual({ '': 10_000, N1: 5_000 });
    // and all of it can be sold
    const all = await postNew(invoice('sale', '2026-10-05', [{ itemId: plain, qtyMilli: 15_000, unitPrice: 500 }]));
    expect(all.statusCode, all.body).toBe(200);
    balanced();
  });

  it('a purchase return of goods bought before tracking leaves the batch with no number, not a newer numbered one', async () => {
    const plain = (await ok('POST', '/api/items', { code: 'ORS', name: { ar: 'محلول', en: 'ORS', ku: 'گیراوە' }, unit: 'sachet', salePrice: 500, saleCurrency: 'IQD' })).id;
    const old = (await postNew(invoice('purchase', '2026-10-01', [{ itemId: plain, qtyMilli: 10_000, unitPrice: 300 }]))).json();
    const item = (await call('GET', `/api/items/${plain}`)).json();
    await ok('PUT', `/api/items/${plain}`, { code: item.code, name: item.name, unit: item.unit, salePrice: 500, saleCurrency: 'IQD', trackBatches: true });
    expect((await postNew(invoice('purchase', '2026-10-02', [{ itemId: plain, qtyMilli: 5_000, unitPrice: 300, batchNo: 'N1', expiry: '2027-03-31' }]))).statusCode).toBe(200);
    await ok('POST', `/api/invoices/${old.id}/returns`, { date: '2026-10-03', payment: 'credit', lines: [{ lineNo: 1, qtyMilli: 5_000 }] });
    const rows = (await call('GET', `/api/batches?itemId=${plain}&warehouseId=${mainId}`)).json() as { batch: string; expiry: string | null; qtyMilli: number }[];
    expect(Object.fromEntries(rows.map((b) => [b.batch, [b.qtyMilli, b.expiry]]))).toEqual({ '': [5_000, null], N1: [5_000, '2027-03-31'] });
  });

  it('reports expired and near batches with their value, for a branch user only their warehouses, and the brief warns', async () => {
    await buyTwo();
    const doc = await ok('POST', '/api/stock-docs', { kind: 'transfer', date: '2026-10-03', warehouseId: mainId, toWarehouseId: otherId, lines: [{ itemId: medId, qtyMilli: 10_000 }] });
    await ok('POST', `/api/stock-docs/${doc.id}/post`);
    const report = (await call('GET', '/api/batches/report?state=near&date=2026-12-15')).json();
    const rows = report.rows as { batch: string; warehouseCode: string; qtyMilli: number; value: number; daysLeft: number; state: string }[];
    expect(rows.map((r) => [r.batch, r.warehouseCode, r.qtyMilli, r.value, r.daysLeft, r.state]).sort((a, b) => String(a[1]).localeCompare(String(b[1]))))
      .toEqual([['A-2701', 'ERBIL', 10_000, 2_000, 47, 'near'], ['A-2701', 'MAIN', 10_000, 2_000, 47, 'near']]);
    const expired = (await call('GET', '/api/batches/report?state=expired&date=2027-02-15')).json();
    expect(expired.rows).toHaveLength(2);

    const brief = dailyBrief(db, '2027-02-15');
    expect(brief.expiry).toMatchObject({ expired: 2, near: 0, days: 90 });
    expect(dailyBrief(db, '2027-02-15', { warehouses: [otherId], accounts: [] }).expiry).toMatchObject({ expired: 1 });

    // a user limited to the Erbil branch gets the Erbil batches only (the route passes their warehouses)
    expect(batchReport(db, { state: 'all' }, [otherId], '2026-12-15').map((r) => r.warehouseCode)).toEqual(['ERBIL']);
    expect(batchReport(db, { state: 'all' }, [], '2026-12-15')).toEqual([]);
  });

  it('fixes a batch\'s number or date until something has left it', async () => {
    await buyTwo();
    const a = (await batches()).find((x) => x.batch === 'A-2701')!;
    const fixed = await call('PUT', `/api/batches/${a.batchId}`, { number: 'A-2701X', expiry: '2027-01-30' });
    expect(fixed.statusCode, fixed.body).toBe(200);
    await postNew(invoice('sale', '2026-10-05', [{ itemId: medId, qtyMilli: 1_000, unitPrice: 250 }]));
    expect((await call('PUT', `/api/batches/${a.batchId}`, { number: 'Z' })).json().error).toBe('batch_in_use');
  });

  it('refuses a batch number longer than 40 instead of cutting it short (two lots never merge)', async () => {
    const stem = 'L'.repeat(40);
    // two lots that differ only after the 40th character: refused on the lines, nothing kept
    const r = await call('POST', '/api/invoices', invoice('purchase', '2026-10-01', [
      { itemId: medId, qtyMilli: 1_000, unitPrice: 200, batchNo: stem + '1', expiry: '2027-06-30' },
      { itemId: medId, qtyMilli: 1_000, unitPrice: 200, batchNo: stem + '2', expiry: '2027-06-30' }
    ]));
    expect(r.statusCode, r.body).toBe(400);
    expect(r.json().details).toMatchObject([{ code: 'batch_no_invalid', line: 1 }, { code: 'batch_no_invalid', line: 2 }]);
    // spaces collapse first: 40 kept characters typed with extra spaces are fine
    const spaced = await postNew(invoice('purchase', '2026-10-01', [{ itemId: medId, qtyMilli: 1_000, unitPrice: 200, batchNo: `  ${'M'.repeat(20)}    ${'N'.repeat(19)}  `, expiry: '2027-06-30' }]));
    expect(spaced.statusCode, spaced.body).toBe(200);
    // the same on a stock count adjustment and a batch fixed by hand
    const adj = await call('POST', '/api/adjustments', { date: '2026-10-02', warehouseId: mainId, reason: 'count', lines: [{ itemId: medId, qtyMilli: 1_000, unitCost: 200, batchNo: stem + 'X', expiry: '2027-06-30' }] });
    expect(adj.json().details, adj.body).toEqual([{ code: 'batch_no_invalid', line: 1 }]);
    const b = (await batches())[0]!;
    expect(() => updateBatch(db, b.batchId, { number: stem + 'Y' }, 'Raz')).toThrow(expect.objectContaining({ code: 'validation', details: [{ code: 'batch_no_invalid', field: 'number' }] }));
    expect((await batches()).map((x) => x.batch)).toEqual([`${'M'.repeat(20)} ${'N'.repeat(19)}`]);
  });

  it('makes an expired batch sellable again (a later date, or none) only for an approver', async () => {
    await buyTwo();
    const a = (await batches()).find((x) => x.batch === 'A-2701')!;
    expect(a.expiry).toBe('2027-01-31');
    // a storekeeper alone: refused, the date stays
    for (const expiry of ['2027-12-31', null]) {
      expect(() => updateBatch(db, a.batchId, { expiry }, 'Raz', null, ['stock'])).toThrow(expect.objectContaining({ code: 'forbidden', details: { need: 'entries.approve' } }));
    }
    expect((await batches()).find((x) => x.batch === 'A-2701')!.expiry).toBe('2027-01-31');
    // an earlier date, or the number only, is still theirs to fix
    expect(updateBatch(db, a.batchId, { expiry: '2027-01-30' }, 'Raz', null, ['stock']).expiry).toBe('2027-01-30');
    expect(updateBatch(db, a.batchId, { number: 'A-2701X' }, 'Raz', null, ['stock']).number).toBe('A-2701X');
    // a batch not yet expired can be moved as before; an approver may revive an expired one
    const b = (await batches()).find((x) => x.batch === 'B-2706')!;
    expect(updateBatch(db, b.batchId, { expiry: '2027-07-31' }, 'Raz', null, ['stock']).expiry).toBe('2027-07-31');
    expect(updateBatch(db, a.batchId, { expiry: '2027-12-31' }, 'Las', null, ['stock', 'entries.approve']).expiry).toBe('2027-12-31');
  });

  it('sells through the POS with a batch pinned, earliest expiry first otherwise', async () => {
    // a till sale is dated today: a day before batch A expires
    vi.setSystemTime(new Date('2026-11-15T09:00:00Z'));
    await buyTwo();
    const shift = await ok('POST', '/api/pos/shifts', { register: 'Counter 1', cashAccountCode: '1811', warehouseId: mainId, openingCash: 0 });
    const sold = await call('POST', `/api/pos/shifts/${shift.id}/sales`, { currency: 'IQD', discount: 0, lines: [{ itemId: medId, qtyMilli: 3_000, unitPrice: 250 }] });
    expect(sold.statusCode, sold.body).toBe(201);
    expect(await byNumber()).toEqual({ 'A-2701': 17_000, 'B-2706': 30_000 });
    invariant();
  });

  it('writes its SQL so that it means the same on a MariaDB/MySQL server', () => {
    const source = ['batches.ts', 'batch-recall.ts'].map((f) => readFileSync(join(import.meta.dirname, f), 'utf8')).join('\n');
    const statements = [...source.matchAll(/\.(?:prepare|exec)\(\s*(['"`])([\s\S]*?)\1/g)].map((m) => m[2]!);
    expect(statements.length).toBeGreaterThan(10);
    for (const sql of statements) {
      expect(sql).not.toMatch(/ON\s+CONFLICT/i);
      expect(sql).not.toMatch(/\b(MAX|MIN)\s*\([^()]*,[^()]*\)/i);
    }
  });
});

// 2.1: a batch on hold is kept from being sold, wherever it is, until someone else releases it
describe('a batch on hold', () => {
  const idOf = async (number: string) => ((await call('GET', '/api/batches/report?state=all')).json().rows as { batch: string; batchId: string }[]).find((b) => b.batch === number)!.batchId;
  const hold = (batchId: string, reason = 'Letter from the supplier') => ok('POST', `/api/batches/${batchId}/hold`, { reason });
  const sell = (qtyMilli: number, extra: object = {}, post: object = {}) => postNew(invoice('sale', '2026-10-05', [{ itemId: medId, qtyMilli, unitPrice: 250, ...extra }]), post);
  const move = async (warehouseId: string, toWarehouseId: string, qtyMilli: number, batchId?: string, date = '2026-10-03') => {
    const doc = await ok('POST', '/api/stock-docs', { kind: 'transfer', date, warehouseId, toWarehouseId, lines: [{ itemId: medId, qtyMilli, ...(batchId ? { batchId } : {}) }] });
    return call('POST', `/api/stock-docs/${doc.id}/post`);
  };
  const adjust = async (reason: string, qtyMilli: number, batchId?: string) => {
    const doc = await ok('POST', '/api/adjustments', { date: '2026-10-08', warehouseId: mainId, reason, ...(reason === 'job' ? { jobId: 'job-1' } : {}), lines: [{ itemId: medId, qtyMilli, ...(batchId ? { batchId } : {}) }] });
    return call('POST', `/api/adjustments/${doc.id}/post`);
  };
  /** The other warehouse becomes a rep's van, loaded from the main one. */
  const makeVan = async () => {
    await ok('POST', '/api/accounts', { parentCode: '181', code: '1812', name: { ar: 'Raz', en: 'Raz', ku: 'Raz' } });
    const user = await ok('POST', '/api/users', { username: 'raz', name: 'Raz', password: 'raz-pass-123', roles: ['sales'] });
    await ok('POST', '/api/wholesale/reps', { userId: user.id, name: 'Raz', warehouseId: otherId, loadWarehouseId: mainId, cashAccount: '1812' });
  };

  it('says so in the lists, with who, when and why; twice is refused, and it needs a reason', async () => {
    await buyTwo();
    const a = await idOf('A-2701');
    for (const body of [{}, { reason: '' }, { reason: ' \u202e\n ' }, { reason: 'x'.repeat(301) }, { reason: 'ok', held: true }]) expect((await call('POST', `/api/batches/${a}/hold`, body)).statusCode, JSON.stringify(body)).toBe(400);
    expect((await call('POST', `/api/batches/${a}/hold`, { reason: '   ' })).json().details).toEqual([{ code: 'reason_required', field: 'reason' }]);
    expect((await call('POST', '/api/batches/none/hold', { reason: 'x' })).json()).toMatchObject({ error: 'not_found', details: { what: 'batch' } });
    const held = await hold(a, '  Letter \n from   the supplier ');
    expect(held).toEqual({ id: a, itemId: medId, number: 'A-2701', expiry: '2027-01-31', held: true, heldAt: '2027-03-01T09:00:00.000Z', heldBy: 'Mer', holdReason: 'Letter from the supplier' });
    expect((await call('POST', `/api/batches/${a}/hold`, { reason: 'again' })).json().error).toBe('batch_already_held');
    const rows = (await call('GET', `/api/batches?itemId=${medId}`)).json() as { batch: string; held: boolean; heldBy: string | null; holdReason: string | null; heldAt: string | null }[];
    expect(rows.map((r) => [r.batch, r.held, r.heldAt, r.heldBy, r.holdReason])).toEqual([
      ['A-2701', true, '2027-03-01T09:00:00.000Z', 'Mer', 'Letter from the supplier'], ['B-2706', false, null, null, null]
    ]);
    // its number and date stay as they were when it was stopped
    expect((await call('PUT', `/api/batches/${a}`, { number: 'Z' })).json().error).toBe('batch_on_hold');
    // it moved no stock and wrote no entry
    expect(await byNumber()).toEqual({ 'A-2701': 20_000, 'B-2706': 30_000 });
    invariant();
    const log = db.prepare("SELECT user, entity, entity_id, details FROM audit_log WHERE action = 'hold'").all() as { user: string; entity: string; entity_id: string; details: string }[];
    expect(log.map((r) => [r.user, r.entity, r.entity_id, JSON.parse(r.details).reason])).toEqual([['Mer', 'batch', a, 'Letter from the supplier']]);
  });

  it('is left alone by a sale while other stock is enough, and refused when it is what is missing', async () => {
    await buyTwo();
    const [a, b] = [await idOf('A-2701'), await idOf('B-2706')];
    await hold(a);
    // A expires first and would go first: B is taken instead
    expect((await sell(10_000)).statusCode).toBe(200);
    expect(await byNumber()).toEqual({ 'A-2701': 20_000, 'B-2706': 20_000 });
    // short without it: what is free, and which batch is on hold
    const short = await sell(25_000);
    expect(short.statusCode).toBe(400);
    expect(short.json()).toMatchObject({ error: 'validation', details: [{ code: 'batch_held', line: 1, itemId: medId, available: 20_000, batch: 'A-2701', item: { en: 'Paracetamol 500' } }] });
    // two lines of one sale: the second finds what the first left
    const two = await postNew(invoice('sale', '2026-10-05', [{ itemId: medId, qtyMilli: 15_000, unitPrice: 250 }, { itemId: medId, qtyMilli: 10_000, unitPrice: 250 }]));
    expect(two.json().details).toMatchObject([{ code: 'batch_held', line: 2, available: 5_000 }]);
    // picked by hand: refused whatever the quantity; the other one as asked
    expect((await sell(1_000, { batchId: a })).json().details).toMatchObject([{ code: 'batch_held', line: 1, available: 20_000, batch: 'A-2701' }]);
    expect((await sell(1_000, { batchId: b })).statusCode).toBe(200);
    // more than there is with it too is short of stock, as ever
    expect((await sell(90_000)).json().details).toMatchObject([{ code: 'stock_insufficient' }]);
    expect(await byNumber()).toEqual({ 'A-2701': 20_000, 'B-2706': 19_000 });
    invariant();
  });

  it('beside expired stock: the held batch is never offered for a yes, the expired one still is', async () => {
    await buyTwo();
    await ok('PUT', '/api/batches/settings', { expiredSales: 'warn' });
    const [a, b] = [await idOf('A-2701'), await idOf('B-2706')];
    const on = (qtyMilli: number, extra: { pinned?: string; allowExpired?: boolean } = {}) =>
      allocateOut(db, { itemId: medId, warehouseId: mainId, qtyMilli, date: '2027-02-15', line: 1, purpose: 'sale', ...extra });
    // an expired batch on hold: held is what is said, not a question that yes would answer
    await hold(a);
    expect(on(5_000, { pinned: a })).toMatchObject({ code: 'batch_held', batch: 'A-2701', available: 30_000 });
    expect(on(35_000)).toMatchObject({ code: 'batch_held', available: 30_000, batch: 'A-2701' });
    expect(on(35_000, { allowExpired: true })).toMatchObject({ code: 'batch_held' });
    db.prepare('UPDATE item_batches SET held_at = NULL').run();
    // the good batch on hold, the expired one free: enough expired stock is asked about first; short even so, it is the hold
    await hold(b);
    expect(on(15_000)).toMatchObject({ code: 'batch_expired', batch: 'A-2701', available: 0 });
    expect(on(15_000, { allowExpired: true })).toEqual({ picks: [{ batchId: a, qtyMilli: 15_000 }], usedExpired: true, usedHeld: false });
    expect(on(25_000)).toMatchObject({ code: 'batch_held', batch: 'B-2706' });
    // where expired stock is never sold, the hold is what stands in the way
    await ok('PUT', '/api/batches/settings', { expiredSales: 'block' });
    expect(on(15_000)).toMatchObject({ code: 'batch_held', batch: 'B-2706', available: 0 });
    expect(on(45_000)).toMatchObject({ code: 'batch_held', batch: 'B-2706', available: 0 });
  });

  it('is taken after the free batches by what is no sale, and the answer says it was', async () => {
    await buyTwo();
    const [a, b] = [await idOf('A-2701'), await idOf('B-2706')];
    await hold(a);
    const out = (qtyMilli: number, extra: object = {}) => allocateOut(db, { itemId: medId, warehouseId: mainId, qtyMilli, date: '2026-10-05', line: 1, purpose: 'other', ...extra });
    expect(out(30_000)).toEqual({ picks: [{ batchId: b, qtyMilli: 30_000 }], usedExpired: false, usedHeld: false });
    expect(out(40_000)).toEqual({ picks: [{ batchId: b, qtyMilli: 30_000 }, { batchId: a, qtyMilli: 10_000 }], usedExpired: false, usedHeld: true });
    expect(out(5_000, { pinned: a })).toEqual({ picks: [{ batchId: a, qtyMilli: 5_000 }], usedExpired: false, usedHeld: true });
    expect(out(60_000)).toMatchObject({ code: 'batch_insufficient', available: 50_000 });
    // a sale a supervisor let through takes it last too; an expired one still asks
    expect(out(40_000, { purpose: 'sale', held: 'last' })).toMatchObject({ picks: [{ batchId: b, qtyMilli: 30_000 }, { batchId: a, qtyMilli: 10_000 }], usedHeld: true });
    expect(out(40_000, { purpose: 'sale', held: 'last', date: '2027-02-15' })).toMatchObject({ code: 'batch_expired', batch: 'A-2701', available: 30_000 });
    // and nothing but a sale is told to leave it: refused in the same words
    expect(out(40_000, { held: 'refuse' })).toMatchObject({ code: 'batch_held', available: 30_000 });
  });

  it('can be written off, but not used on a job or by the company', async () => {
    await buyTwo();
    const a = await idOf('A-2701');
    await hold(a);
    db.prepare(`INSERT INTO jobs (id, number, date, party_id, title, category, currency, status, created_by, created_at, updated_at)
                VALUES ('job-1', 'JOB-1', '2026-10-01', ?, 'First aid boxes', 'general', 'IQD', 'approved', 'Mer', '2026-10-01', '2026-10-01')`).run(customerId);
    for (const reason of ['internal_use', 'job']) {
      const pinned = await adjust(reason, -1_000, a);
      expect(pinned.json().details, reason).toMatchObject([{ code: 'batch_held', line: 1, batch: 'A-2701' }]);
      expect((await adjust(reason, -35_000)).json().details, reason).toMatchObject([{ code: 'batch_held', available: 30_000 }]);
    }
    expect((await adjust('internal_use', -1_000)).statusCode).toBe(200);
    expect(await byNumber()).toEqual({ 'A-2701': 20_000, 'B-2706': 29_000 });
    for (const reason of ['damaged', 'expired', 'lost', 'other']) expect((await adjust(reason, -1_000, a)).statusCode, reason).toBe(200);
    expect(await byNumber()).toEqual({ 'A-2701': 16_000, 'B-2706': 29_000 });
    invariant();
  });

  it('takes back what a customer returns of a sale out of two batches, before the free batch does; the return may name the batch', async () => {
    await buyTwo();
    const [a, b] = [await idOf('A-2701'), await idOf('B-2706')];
    const sale = (await sell(25_000)).json(); // 20 out of A, all there is of it, then 5 out of B
    const back = (lines: object[], id = sale.id) => call('POST', `/api/invoices/${id}/returns`, { date: '2026-10-07', payment: 'credit', lines });
    // nothing on hold: the last taken first, as ever
    expect((await back([{ lineNo: 1, qtyMilli: 1_000 }])).statusCode).toBeLessThan(300);
    expect(await byNumber()).toEqual({ 'B-2706': 26_000 });
    await hold(a);
    // called back: what comes home is on hold, not free stock of the other batch
    expect((await back([{ lineNo: 1, qtyMilli: 6_000 }])).statusCode).toBeLessThan(300);
    expect(await byNumber()).toEqual({ 'A-2701': 6_000, 'B-2706': 26_000 });
    // the box in hand says which one it is
    expect((await back([{ lineNo: 1, qtyMilli: 3_000, batchId: b }])).statusCode).toBeLessThan(300);
    expect(await byNumber()).toEqual({ 'A-2701': 6_000, 'B-2706': 29_000 });
    const line = (await call('GET', `/api/invoices/${sale.id}`)).json().lines[0];
    expect(line.batches).toEqual([
      { id: a, number: 'A-2701', expiry: expect.any(String), qtyMilli: 20_000, backMilli: 6_000, held: true },
      { id: b, number: 'B-2706', expiry: expect.any(String), qtyMilli: 5_000, backMilli: 4_000, held: false }
    ]);
    // no more of a batch than the sale took of it, and only one it took
    const over = await back([{ lineNo: 1, qtyMilli: 2_000, batchId: b }]);
    expect(over.statusCode).toBe(400);
    expect(over.json().details).toMatchObject([{ code: 'batch_insufficient', line: 1, available: 1_000 }]);
    expect((await back([{ lineNo: 1, qtyMilli: 1_000, batchId: 'other' }])).json().details).toMatchObject([{ code: 'batch_invalid', line: 1 }]);
    expect(await byNumber()).toEqual({ 'A-2701': 6_000, 'B-2706': 29_000 });
    invariant();
  });

  it('goes back to the supplier, comes back from a customer, and is joined by more of the same number, still on hold', async () => {
    const purchase = await buyTwo();
    const sale = (await sell(5_000)).json(); // out of A, before the hold
    const a = await idOf('A-2701');
    await hold(a);
    await ok('POST', `/api/invoices/${purchase.id}/returns`, { date: '2026-10-07', payment: 'credit', lines: [{ lineNo: 2, qtyMilli: 4_000 }] });
    expect(await byNumber()).toEqual({ 'A-2701': 11_000, 'B-2706': 30_000 });
    await ok('POST', `/api/invoices/${sale.id}/returns`, { date: '2026-10-07', payment: 'credit', lines: [{ lineNo: 1, qtyMilli: 2_000 }] });
    expect(await byNumber()).toEqual({ 'A-2701': 13_000, 'B-2706': 30_000 });
    expect((await postNew(invoice('purchase', '2026-10-08', [{ itemId: medId, qtyMilli: 6_000, unitPrice: 200, batchNo: 'A-2701', expiry: '2027-01-31' }]))).statusCode).toBe(200);
    expect(await byNumber()).toEqual({ 'A-2701': 19_000, 'B-2706': 30_000 });
    expect((await batches()).find((x) => x.batchId === a)).toMatchObject({ held: true, qtyMilli: 19_000 });
    expect((await sell(31_000)).json().details).toMatchObject([{ code: 'batch_held', available: 30_000 }]);
    invariant();
  });

  it('moves to a warehouse kept for such goods and stays on hold there, never into a rep\'s van; it always comes back out of one', async () => {
    await buyTwo();
    const a = await idOf('A-2701');
    await hold(a);
    expect((await move(mainId, otherId, 20_000, a)).statusCode).toBe(200);
    expect(await byNumber(otherId)).toEqual({ 'A-2701': 20_000 });
    const elsewhere = await postNew({ ...invoice('sale', '2026-10-05', [{ itemId: medId, qtyMilli: 1_000, unitPrice: 250 }]), warehouseId: otherId });
    expect(elsewhere.json().details).toMatchObject([{ code: 'batch_held', available: 0, batch: 'A-2701' }]);
    // that warehouse becomes a van: unloading still brings the batch back
    await makeVan();
    expect((await move(otherId, mainId, 20_000)).statusCode).toBe(200);
    expect(await byNumber()).toEqual({ 'A-2701': 20_000, 'B-2706': 30_000 });
    // loading it is refused, by hand or by itself; the free batch is loaded
    expect((await move(mainId, otherId, 1_000, a)).json().details).toMatchObject([{ code: 'batch_held', line: 1, batch: 'A-2701', available: 30_000 }]);
    expect((await move(mainId, otherId, 35_000)).json().details).toMatchObject([{ code: 'batch_held', available: 30_000 }]);
    expect((await move(mainId, otherId, 12_000)).statusCode).toBe(200);
    expect(await byNumber(otherId)).toEqual({ 'B-2706': 12_000 });
    invariant();
  });

  it('keeps the item keeping batches: without them a sale would not ask', async () => {
    await buyTwo();
    const item = (await call('GET', `/api/items/${medId}`)).json();
    const save = (extra: object) => call('PUT', `/api/items/${medId}`, { code: item.code, name: item.name, unit: item.unit, salePrice: 250, saleCurrency: 'IQD', ...extra });
    const a = await idOf('A-2701');
    await hold(a);
    const off = await save({ trackBatches: false, trackExpiry: false });
    expect(off.statusCode).toBe(409);
    expect(off.json().error).toBe('batch_on_hold');
    expect((await call('GET', `/api/items/${medId}`)).json().trackBatches).toBe(true);
    // the rest of the item can still be changed, and the expiry dates left out while the batches stay
    expect((await save({ salePrice: 300, trackBatches: true, trackExpiry: false })).statusCode).toBe(200);
    await ok('POST', `/api/batches/${a}/release`, { reason: 'Checked' });
    expect((await save({ trackBatches: false, trackExpiry: false })).statusCode).toBe(200);
  });

  it('is released by an approver who did not place it, with a reason, and then sells again', async () => {
    resetLoginThrottle();
    await buyTwo();
    const [a, b] = [await idOf('A-2701'), await idOf('B-2706')];
    // before anyone signs in the app can't tell people apart: whoever is at this PC releases it
    await hold(b);
    expect((await call('POST', `/api/batches/${b}/release`, {})).statusCode).toBe(400);
    expect(await ok('POST', `/api/batches/${b}/release`, { reason: 'Checked' })).toEqual({ id: b, itemId: medId, number: 'B-2706', expiry: '2027-06-30', held: false, heldAt: null, heldBy: null, holdReason: null });
    expect((await call('POST', `/api/batches/${b}/release`, { reason: 'x' })).json().error).toBe('batch_not_held');

    const first = (await call('GET', '/api/users')).json()[0] as { id: string; username: string };
    await ok('POST', `/api/users/${first.id}/password`, { password: 'admin-pass-123' });
    for (const [username, roles] of [['mer', ['storekeeper', 'approver']], ['las', ['storekeeper']], ['raz', ['approver']]] as const) {
      await ok('POST', '/api/users', { username, name: username[0]!.toUpperCase() + username.slice(1), password: `${username}-pass-123`, roles });
    }
    await ok('PUT', '/api/auth/signin', { on: true });
    const signIn = async (username: string) => {
      const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: `${username}-pass-123` }, headers: { 'x-qasa-client': '1' } });
      return { cookie: String(r.headers['set-cookie']).split(';')[0]!, 'x-qasa-client': '1' };
    };
    const [mer, las, raz] = [await signIn('mer'), await signIn('las'), await signIn('raz')];
    const as = (who: Record<string, string>, what: string, reason = 'Checked') => app.inject({ method: 'POST', url: `/api/batches/${a}/${what}`, headers: who, payload: { reason } });
    // the stock team holds, and only an approver releases
    expect((await as(raz, 'hold')).statusCode).toBe(403);
    expect((await as(las, 'hold', 'Broken seals')).json()).toMatchObject({ held: true, heldBy: 'Las', holdReason: 'Broken seals' });
    expect((await as(las, 'release')).statusCode).toBe(403);
    expect((await as(raz, 'release', 'The supplier says it is fine')).json()).toMatchObject({ held: false });
    const log = JSON.parse((db.prepare("SELECT details FROM audit_log WHERE action = 'release' AND entity = 'batch' AND entity_id = ?").get(a) as { details: string }).details);
    expect(log).toMatchObject({ number: 'A-2701', reason: 'The supplier says it is fine', held: { by: 'Las', reason: 'Broken seals', at: '2027-03-01T09:00:00.000Z' } });
    // someone with both permissions does not release what they put on hold themselves
    expect((await as(mer, 'hold')).statusCode).toBe(200);
    const own = await as(mer, 'release');
    expect([own.statusCode, own.json().error]).toEqual([409, 'batch_same_person']);
    expect((await as(raz, 'release')).statusCode).toBe(200);
    expect(await byNumberAs(raz)).toEqual({ 'A-2701': 20_000, 'B-2706': 30_000 });
    // with nobody else left who could (the admin too may approve), the one who held it releases it: it is not stuck for good
    expect((await as(mer, 'hold')).statusCode).toBe(200);
    db.prepare("UPDATE users SET active = 0 WHERE username = 'raz'").run();
    expect((await as(mer, 'release')).json()).toMatchObject({ error: 'batch_same_person' });
    db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(first.id);
    expect((await as(mer, 'release', 'Only me here')).json()).toMatchObject({ held: false });
  });
  const byNumberAs = async (who: Record<string, string>) => {
    const r = await app.inject({ method: 'GET', url: `/api/batches?itemId=${medId}&warehouseId=${mainId}`, headers: who });
    return Object.fromEntries((r.json() as { batch: string; qtyMilli: number }[]).map((b) => [b.batch, b.qtyMilli]));
  };

  it('is placed from the pages for medicines and wholesale only; a company without them still sees it, is stopped by it, and releases it', async () => {
    await buyTwo();
    const a = await idOf('A-2701');
    await hold(a);
    // the free month is over
    vi.setSystemTime(new Date('2027-06-01T09:00:00Z'));
    expect((await call('GET', '/api/plan')).json().features).not.toContain('pharmacy');
    const b = await idOf('B-2706');
    expect((await call('POST', `/api/batches/${b}/hold`, { reason: 'x' })).json()).toMatchObject({ error: 'plan_limit', details: { limit: 'pharmacy' } });
    expect((await call('GET', `/api/batches/${a}/recall`)).json()).toMatchObject({ error: 'plan_limit' });
    expect((await batches()).find((x) => x.batchId === a)).toMatchObject({ held: true });
    expect(allocateOut(db, { itemId: medId, warehouseId: mainId, qtyMilli: 1_000, date: '2026-10-05', line: 1, purpose: 'sale', pinned: a })).toMatchObject({ code: 'batch_held' });
    expect((await ok('POST', `/api/batches/${a}/release`, { reason: 'Checked' })).held).toBe(false);
  });

  it('a user limited to a branch holds any batch, and releases only one that was in their warehouses alone', async () => {
    resetLoginThrottle();
    await buyTwo();
    const first = (await call('GET', '/api/users')).json()[0] as { id: string };
    await ok('POST', `/api/users/${first.id}/password`, { password: 'admin-pass-123' });
    const las = await ok('POST', '/api/users', { username: 'las', name: 'Las', password: 'las-pass-123', roles: ['storekeeper', 'approver'] });
    const branch = await ok('POST', '/api/branches', { code: 'ERB', name: 'Erbil' });
    await ok('PUT', `/api/branches/${branch.id}/warehouses`, { warehouseIds: [otherId] });
    await ok('PUT', `/api/users/${las.id}/branches`, { branchIds: [branch.id] });
    // one batch is the Erbil warehouse's own, the other came there from the main one
    expect((await postNew({ ...invoice('purchase', '2026-10-02', [{ itemId: medId, qtyMilli: 3_000, unitPrice: 200, batchNo: 'E-1', expiry: '2027-12-31' }]), warehouseId: otherId })).statusCode).toBe(200);
    expect((await move(mainId, otherId, 1_000)).statusCode).toBe(200);
    const [mine, both] = [await idOf('E-1'), await idOf('A-2701')];
    await hold(mine);
    await ok('PUT', '/api/auth/signin', { on: true });
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'las', password: 'las-pass-123' }, headers: { 'x-qasa-client': '1' } });
    const h = { cookie: String(login.headers['set-cookie']).split(';')[0]!, 'x-qasa-client': '1' };
    const as = (batchId: string, what: string) => app.inject({ method: 'POST', url: `/api/batches/${batchId}/${what}`, headers: h, payload: { reason: 'Checked' } });
    expect((await as(mine, 'release')).json()).toMatchObject({ held: false });
    expect((await as(both, 'hold')).statusCode).toBe(200);
    const other = await as(both, 'release');
    expect([other.statusCode, other.json()]).toMatchObject([403, { error: 'forbidden', details: { need: 'branch' } }]);
  });

  it('names who a batch was last bought from, only when asked, and never to a cashier', async () => {
    await buyTwo();
    const razId = (await ok('POST', '/api/parties', { type: 'supplier', name: 'Raz' })).id;
    const later = await postNew({ ...invoice('purchase', '2026-10-09', [{ itemId: medId, qtyMilli: 1_000, unitPrice: 200, batchNo: 'A-2701', expiry: '2027-01-31' }]), partyId: razId });
    const undone = await postNew({ ...invoice('purchase', '2026-10-10', [{ itemId: medId, qtyMilli: 1_000, unitPrice: 200, batchNo: 'B-2706', expiry: '2027-06-30' }]), partyId: razId });
    expect((await call('POST', `/api/invoices/${undone.json().id}/cancel`, { date: '2026-10-11' })).statusCode).toBe(200);
    type Row = { batch: string; supplier?: { name: string; invoiceId: string; invoiceNumber: string | null } | null };
    const plain = (await call('GET', '/api/batches/report?state=all')).json().rows as Row[];
    expect(plain.every((r) => !('supplier' in r))).toBe(true);
    const rows = (await call('GET', '/api/batches/report?state=all&supplier=1')).json().rows as Row[];
    // the newest purchase of A is Raz's; B's newest was cancelled, so it is the one before
    expect(Object.fromEntries(rows.map((r) => [r.batch, r.supplier?.name]))).toEqual({ 'A-2701': 'Raz', 'B-2706': 'Las' });
    expect(rows.find((r) => r.batch === 'A-2701')!.supplier).toEqual({ partyId: razId, name: 'Raz', invoiceId: later.json().id, invoiceNumber: later.json().number, date: '2026-10-09' });
    // goods that came some other way have none, and a branch does not hear of another's purchases
    const adj = await ok('POST', '/api/adjustments', { date: '2026-10-12', warehouseId: mainId, reason: 'count', lines: [{ itemId: medId, qtyMilli: 1_000, unitCost: 200, batchNo: 'F-1', expiry: '2027-12-31' }] });
    await ok('POST', `/api/adjustments/${adj.id}/post`);
    expect(batchReport(db, { state: 'all', withSupplier: true }).find((r) => r.batch === 'F-1')!.supplier).toBeNull();
    expect((await move(mainId, otherId, 1_000, undefined, '2026-10-13')).statusCode).toBe(200);
    expect(batchReport(db, { state: 'all', withSupplier: true }, [otherId]).map((r) => r.supplier)).toEqual([null]);

    resetLoginThrottle();
    const first = (await call('GET', '/api/users')).json()[0] as { id: string };
    await ok('POST', `/api/users/${first.id}/password`, { password: 'admin-pass-123' });
    await ok('POST', '/api/users', { username: 'las', name: 'Las', password: 'las-pass-123', roles: ['pos'] });
    await ok('PUT', '/api/auth/signin', { on: true });
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'las', password: 'las-pass-123' }, headers: { 'x-qasa-client': '1' } });
    const till = await app.inject({ method: 'GET', url: '/api/batches/report?state=all&supplier=1', headers: { cookie: String(login.headers['set-cookie']).split(';')[0]! } });
    expect(till.statusCode).toBe(200);
    expect((till.json().rows as Row[]).every((r) => !('supplier' in r))).toBe(true);
  });
});
