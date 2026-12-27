import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { openDatabase, type Db } from './db.ts';
import { buildApp } from './app.ts';
import { resetLoginThrottle } from './auth.ts';
import { batchRecall, findBatches, type BatchFound, type RecallView } from './batch-recall.ts';
import { hideCost } from './cost-view.ts';

// Batch recall (2.1): one batch, from the supplier to what is left of it and the customers who have it, as the records say.

let db: Db;
let app: FastifyInstance;
let mainId: string;
let vanId: string;
let erbilId: string;
let medId: string;
let shopId: string;
let clinicId: string;
let supplierId: string;

type H = Record<string, string>;
const owner: H = { 'x-qasa-user': encodeURIComponent('Mer'), 'x-qasa-client': '1' };
const call = (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown, h: H = owner) => app.inject({ method, url, headers: h, ...(body === undefined ? {} : { payload: body as object }) });
async function ok(method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown, h: H = owner) {
  const r = await call(method, url, body, h);
  expect(r.statusCode, `${method} ${url}: ${r.body}`).toBeLessThan(300);
  return r.json();
}
const one = (n: string) => ({ ar: n, en: n, ku: n });

async function post(kind: 'sale' | 'purchase', date: string, partyId: string | null, lines: object[], warehouseId = mainId) {
  const draft = await ok('POST', '/api/invoices', {
    kind, date, ...(partyId ? { partyId } : {}), warehouseId, currency: 'IQD', rateX100: 100, payment: partyId ? 'credit' : 'cash', ...(partyId ? {} : { cashAccountCode: '1811' }), discount: 0, lines
  });
  return ok('POST', `/api/invoices/${draft.id}/post`, {});
}
const buy = (date: string, batchNo: string, qtyMilli: number, warehouseId = mainId) => post('purchase', date, supplierId, [{ itemId: medId, qtyMilli, unitPrice: 200, batchNo, expiry: '2027-06-30' }], warehouseId);
const sell = (date: string, partyId: string | null, qtyMilli: number, batchId: string, warehouseId = mainId) => post('sale', date, partyId, [{ itemId: medId, qtyMilli, unitPrice: 250, batchId }], warehouseId);
async function stockDoc(kind: 'transfer' | 'opening', date: string, extra: object) {
  const d = await ok('POST', '/api/stock-docs', { kind, date, warehouseId: mainId, ...extra });
  return ok('POST', `/api/stock-docs/${d.id}/post`);
}
async function adjust(date: string, reason: string, line: object) {
  const d = await ok('POST', '/api/adjustments', { date, warehouseId: mainId, reason, lines: [{ itemId: medId, ...line }] });
  return ok('POST', `/api/adjustments/${d.id}/post`);
}
const batchOf = (number: string) => (db.prepare('SELECT id FROM item_batches WHERE item_id = ? AND number = ?').get(medId, number) as { id: string }).id;
/** in - sold + back from customers - back to the supplier - written off + the rest is what is left */
const adds = (v: RecallView) => {
  const t = v.totals;
  expect(t.inMilli - t.soldMilli + t.customerReturnsMilli - t.toSupplierMilli - t.writtenOffMilli + t.otherMilli).toBe(t.onHandMilli);
  expect(v.holdings.reduce((s, h) => s + h.qtyMilli, 0)).toBe(t.onHandMilli);
  expect(v.customers.reduce((s, c) => s + c.netMilli, 0)).toBe(t.soldMilli - t.customerReturnsMilli);
};

async function signIn(username: string, password: string): Promise<H> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password }, headers: { 'x-qasa-client': '1' } });
  expect(res.statusCode, res.body).toBe(200);
  return { cookie: String(res.headers['set-cookie']).split(';')[0]!, 'x-qasa-client': '1' };
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-20T09:00:00Z'));
  resetLoginThrottle();
  db = openDatabase(':memory:');
  app = buildApp(db);
  await ok('POST', '/api/plan/trial');
  mainId = (await ok('GET', '/api/warehouses'))[0].id;
  vanId = (await ok('POST', '/api/warehouses', { code: 'VAN1', name: one('Van 1') })).id;
  erbilId = (await ok('POST', '/api/warehouses', { code: 'ERBIL', name: { ar: 'أربيل', en: 'Erbil', ku: 'هەولێر' } })).id;
  shopId = (await ok('POST', '/api/parties', { type: 'customer', name: 'Mer', phone: '07700000001' })).id;
  clinicId = (await ok('POST', '/api/parties', { type: 'customer', name: 'Las' })).id;
  supplierId = (await ok('POST', '/api/parties', { type: 'supplier', name: 'Raz' })).id;
  medId = (await ok('POST', '/api/items', {
    code: 'AMX-250', barcode: '6291000000017', name: { ar: 'أموكسيسيلين', en: 'Amoxicillin 250', ku: 'ئەمۆکسیسیلین' }, unit: 'bottle', salePrice: 250, saleCurrency: 'IQD', trackExpiry: true
  })).id;
});

afterEach(async () => {
  vi.useRealTimers();
  await app.close();
  db.close();
});

describe('the recall of a batch', () => {
  it('says who has it, less what came back and what was cancelled; where the rest is; and which purchase it came on', async () => {
    const first = await buy('2026-10-01', 'L-1', 60_000);
    const second = await buy('2026-10-02', 'L-1', 40_000);
    await buy('2026-10-02', 'L-2', 50_000);
    const id = batchOf('L-1');
    const big = await sell('2026-10-05', shopId, 20_000, id);
    const small = await sell('2026-10-06', shopId, 5_000, id);
    const clinic = await sell('2026-10-06', clinicId, 8_000, id);
    const walkIn = await sell('2026-10-07', null, 3_000, id);
    const undone = await sell('2026-10-07', clinicId, 9_000, id);
    await ok('POST', `/api/invoices/${undone.id}/cancel`, { date: '2026-10-08' });
    // another batch's sale is not in it
    await sell('2026-10-08', clinicId, 10_000, batchOf('L-2'));
    await ok('POST', `/api/invoices/${big.id}/returns`, { date: '2026-10-09', payment: 'credit', lines: [{ lineNo: 1, qtyMilli: 6_000 }] });
    // a return that was itself cancelled counts for nothing
    const back = await ok('POST', `/api/invoices/${clinic.id}/returns`, { date: '2026-10-09', payment: 'credit', lines: [{ lineNo: 1, qtyMilli: 1_000 }] });
    await ok('POST', `/api/invoices/${back.id}/cancel`, { date: '2026-10-10' });
    await ok('POST', `/api/invoices/${second.id}/returns`, { date: '2026-10-10', payment: 'credit', lines: [{ lineNo: 1, qtyMilli: 4_000 }] });
    const broken = await adjust('2026-10-11', 'damaged', { qtyMilli: -2_000, batchId: id });
    const found = await adjust('2026-10-11', 'count', { qtyMilli: 1_000, batchNo: 'L-1', expiry: '2027-06-30', unitCost: 200 });
    // held after all of that
    vi.setSystemTime(new Date('2026-11-20T10:00:00Z'));
    await ok('POST', `/api/batches/${id}/hold`, { reason: 'Letter from the supplier' });

    const v = await ok('GET', `/api/batches/${id}/recall`) as RecallView;
    adds(v);
    expect(v.batch).toMatchObject({
      id, itemId: medId, itemCode: 'AMX-250', itemName: { en: 'Amoxicillin 250' }, unit: 'bottle', number: 'L-1', expiry: '2027-06-30',
      held: true, heldAt: '2026-11-20T10:00:00.000Z', heldBy: 'Mer', holdReason: 'Letter from the supplier', trackedSince: '2026-11-20T09:00:00.000Z'
    });
    expect(v.partial).toBe(false);
    expect(v.totals).toEqual({ inMilli: 100_000, soldMilli: 36_000, customerReturnsMilli: 6_000, toSupplierMilli: 4_000, writtenOffMilli: 2_000, otherMilli: 1_000, onHandMilli: 65_000 });
    expect(v.holdings).toMatchObject([{ warehouseId: mainId, qtyMilli: 65_000, van: null, branchId: null, branchName: null }]);
    expect(v.received).toEqual([
      { invoiceId: first.id, consignmentDocId: null, number: first.number, date: '2026-10-01', partyId: supplierId, partyName: 'Raz', qtyMilli: 60_000, returnedMilli: 0 },
      { invoiceId: second.id, consignmentDocId: null, number: second.number, date: '2026-10-02', partyId: supplierId, partyName: 'Raz', qtyMilli: 40_000, returnedMilli: 4_000 }
    ]);
    // the one who has most of it first; sales with no customer last
    expect(v.customers).toEqual([
      {
        partyId: shopId, partyName: 'Mer', phone: '07700000001', soldMilli: 25_000, returnedMilli: 6_000, netMilli: 19_000,
        invoices: [
          { invoiceId: big.id, number: big.number, date: '2026-10-05', warehouseId: mainId, soldMilli: 20_000, returnedMilli: 6_000, netMilli: 14_000, afterHold: false },
          { invoiceId: small.id, number: small.number, date: '2026-10-06', warehouseId: mainId, soldMilli: 5_000, returnedMilli: 0, netMilli: 5_000, afterHold: false }
        ]
      },
      { partyId: clinicId, partyName: 'Las', phone: null, soldMilli: 8_000, returnedMilli: 0, netMilli: 8_000, invoices: [expect.objectContaining({ invoiceId: clinic.id, netMilli: 8_000 })] },
      { partyId: null, partyName: null, phone: null, soldMilli: 3_000, returnedMilli: 0, netMilli: 3_000, invoices: [expect.objectContaining({ invoiceId: walkIn.id })] }
    ]);
    expect(v.other).toEqual([
      { sourceType: 'adjustment', sourceId: broken.id, number: broken.number, date: '2026-10-11', warehouseId: mainId, qtyMilli: -2_000, reason: 'damaged' },
      { sourceType: 'adjustment', sourceId: found.id, number: found.number, date: '2026-10-11', warehouseId: mainId, qtyMilli: 1_000, reason: 'count' }
    ]);
    expect(v.gaps).toEqual({ walkInInvoices: 1, walkInMilli: 3_000, noNumber: false, salesBeforeTracking: false, soldWhileHeldMilli: 0 });
  });

  it('counts apart what was sold after the hold', async () => {
    await buy('2026-10-01', 'L-1', 10_000);
    const id = batchOf('L-1');
    await sell('2026-10-05', shopId, 2_000, id);
    vi.setSystemTime(new Date('2026-11-20T10:00:00Z'));
    await ok('POST', `/api/batches/${id}/hold`, { reason: 'Letter from the supplier' });
    vi.setSystemTime(new Date('2026-11-20T11:00:00Z'));
    // (as a sale does that a supervisor let through: posted while its batch is held)
    const held = db.prepare('SELECT held_at FROM item_batches WHERE id = ?').get(id) as { held_at: string };
    db.prepare('UPDATE item_batches SET held_at = NULL WHERE id = ?').run(id);
    const late = await sell('2026-10-05', clinicId, 3_000, id);
    db.prepare('UPDATE item_batches SET held_at = ? WHERE id = ?').run(held.held_at, id);
    const v = batchRecall(db, id);
    adds(v);
    expect(v.gaps.soldWhileHeldMilli).toBe(3_000);
    expect(v.customers.flatMap((c) => c.invoices).filter((s) => s.afterHold).map((s) => s.invoiceId)).toEqual([late.id]);
  });

  it('names the van and its rep, and the branch, that still have some; a transfer between them is no line of its own', async () => {
    await buy('2026-10-01', 'L-1', 60_000);
    const id = batchOf('L-1');
    await stockDoc('transfer', '2026-10-02', { toWarehouseId: vanId, lines: [{ itemId: medId, qtyMilli: 10_000, batchId: id }] });
    await stockDoc('transfer', '2026-10-02', { toWarehouseId: erbilId, lines: [{ itemId: medId, qtyMilli: 20_000, batchId: id }] });
    await sell('2026-10-03', shopId, 4_000, id, vanId);
    await ok('POST', '/api/accounts', { parentCode: '181', code: '1812', name: one('Raz cash') });
    const user = await ok('POST', '/api/users', { username: 'raz', name: 'Raz', password: 'raz-pass-123', roles: ['sales'] });
    const rep = await ok('POST', '/api/wholesale/reps', { userId: user.id, name: 'Raz', warehouseId: vanId, loadWarehouseId: mainId, cashAccount: '1812' });
    const branch = await ok('POST', '/api/branches', { code: 'ERB', name: 'Erbil branch' });
    await ok('PUT', `/api/branches/${branch.id}/warehouses`, { warehouseIds: [erbilId] });
    const v = batchRecall(db, id);
    adds(v);
    expect(v.holdings.map((h) => [h.warehouseCode, h.qtyMilli, h.van, h.branchId, h.branchName])).toEqual([
      ['ERBIL', 20_000, null, branch.id, 'Erbil branch'], ['MAIN', 30_000, null, null, null], ['VAN1', 6_000, { repId: rep.id, repName: 'Raz' }, null, null]
    ]);
    expect(v.other).toEqual([]);
    expect(v.totals).toMatchObject({ inMilli: 60_000, soldMilli: 4_000, otherMilli: 0, onHandMilli: 56_000 });
  });

  it('a user limited to a branch gets their own warehouses only, and is told so', async () => {
    await buy('2026-10-01', 'L-1', 60_000);
    await buy('2026-10-01', 'L-9', 5_000);
    const id = batchOf('L-1');
    await stockDoc('transfer', '2026-10-02', { toWarehouseId: erbilId, lines: [{ itemId: medId, qtyMilli: 20_000, batchId: id }] });
    await sell('2026-10-03', shopId, 7_000, id);
    const mine = await sell('2026-10-03', clinicId, 2_000, id, erbilId);
    const first = (await ok('GET', '/api/users'))[0] as { id: string };
    await ok('POST', `/api/users/${first.id}/password`, { password: 'admin-pass-123' });
    const las = await ok('POST', '/api/users', { username: 'las', name: 'Las', password: 'las-pass-123', roles: ['storekeeper'] });
    const branch = await ok('POST', '/api/branches', { code: 'ERB', name: 'Erbil branch' });
    await ok('PUT', `/api/branches/${branch.id}/warehouses`, { warehouseIds: [erbilId] });
    await ok('PUT', `/api/users/${las.id}/branches`, { branchIds: [branch.id] });
    await ok('PUT', '/api/auth/signin', { on: true });
    const h = await signIn('las', 'las-pass-123');
    const v = await ok('GET', `/api/batches/${id}/recall`, undefined, h) as RecallView;
    adds(v);
    expect(v.partial).toBe(true);
    expect(v.holdings.map((x) => [x.warehouseCode, x.qtyMilli])).toEqual([['ERBIL', 18_000]]);
    expect(v.customers.map((c) => [c.partyName, c.invoices.map((s) => s.invoiceId)])).toEqual([['Las', [mine.id]]]);
    // the purchase was another branch's: what came to theirs is the transfer
    expect(v.received).toEqual([]);
    expect(v.other).toMatchObject([{ sourceType: 'transfer', qtyMilli: 20_000, warehouseId: erbilId }]);
    // and the search finds what was in their warehouses, with what is left there
    expect((await ok('GET', '/api/batches/find?q=L-', undefined, h) as BatchFound[]).map((b) => [b.number, b.onHandMilli])).toEqual([['L-1', 18_000]]);
    expect(findBatches(db, 'L-', [])).toEqual([]);
  });

  it('is for the stock team: refused to a cashier and to a sales person; no cost, value or price in it for anyone', async () => {
    await buy('2026-10-01', 'L-1', 10_000);
    const id = batchOf('L-1');
    await sell('2026-10-03', shopId, 7_000, id);
    const first = (await ok('GET', '/api/users'))[0] as { id: string };
    await ok('POST', `/api/users/${first.id}/password`, { password: 'admin-pass-123' });
    for (const [username, roles] of [['mer', ['pos']], ['las', ['sales']], ['raz', ['storekeeper']]] as const) await ok('POST', '/api/users', { username, name: username, password: `${username}-pass-123`, roles });
    await ok('PUT', '/api/auth/signin', { on: true });
    for (const who of ['mer', 'las']) {
      const h = await signIn(who, `${who}-pass-123`);
      expect((await call('GET', `/api/batches/${id}/recall`, undefined, h)).statusCode, who).toBe(403);
      expect((await call('GET', '/api/batches/find?q=L', undefined, h)).statusCode, who).toBe(403);
    }
    const v = await ok('GET', `/api/batches/${id}/recall`, undefined, await signIn('raz', 'raz-pass-123')) as RecallView;
    const keys = new Set<string>();
    const walk = (x: unknown): void => {
      if (Array.isArray(x)) x.forEach(walk);
      else if (x && typeof x === 'object') for (const [k, y] of Object.entries(x)) { keys.add(k); walk(y); }
    };
    walk(v);
    expect([...keys].filter((k) => /cost|value|price|amount|profit/i.test(k))).toEqual([]);
    // so there is nothing for the rule on cost to take out of it
    expect(hideCost({ id: 'x', name: 'x', username: 'x', roles: ['pos'], permissions: ['pos'] }, '/api/batches/:id/recall', v)).toEqual(v);
  });

  it('says what the records can\'t know: stock with no number, and what was sold before the item kept batches', async () => {
    await buy('2026-10-01', 'L-1', 10_000);
    const plain = (await ok('POST', '/api/items', { code: 'ORS', name: one('ORS'), unit: 'sachet', salePrice: 500, saleCurrency: 'IQD' })).id as string;
    await post('purchase', '2026-10-01', supplierId, [{ itemId: plain, qtyMilli: 12_000, unitPrice: 300 }]);
    const old = await post('sale', '2026-10-02', shopId, [{ itemId: plain, qtyMilli: 2_000, unitPrice: 500 }]);
    await ok('PUT', `/api/items/${plain}`, { code: 'ORS', name: one('ORS'), unit: 'sachet', salePrice: 500, saleCurrency: 'IQD', trackBatches: true });
    const id = (db.prepare('SELECT id FROM item_batches WHERE item_id = ?').get(plain) as { id: string }).id;
    await post('sale', '2026-10-03', clinicId, [{ itemId: plain, qtyMilli: 1_000, unitPrice: 500 }]);
    // goods of that old sale come back: into this batch, though the sale took nothing from it
    await ok('POST', `/api/invoices/${old.id}/returns`, { date: '2026-10-04', payment: 'credit', lines: [{ lineNo: 1, qtyMilli: 500 }] });
    const v = batchRecall(db, id);
    adds(v);
    expect(v.gaps).toMatchObject({ noNumber: true, salesBeforeTracking: true });
    expect(v.customers.map((c) => [c.partyName, c.netMilli])).toEqual([['Las', 1_000]]);
    expect(v.other.map((o) => [o.sourceType, o.qtyMilli])).toEqual([['sale_return', 500], ['batch_start', 10_000]]);
    const v2 = batchRecall(db, batchOf('L-1'));
    expect(v2.gaps).toMatchObject({ noNumber: false, salesBeforeTracking: false });
    await expect(call('GET', '/api/batches/none/recall').then((r) => r.json())).resolves.toMatchObject({ error: 'not_found' });
  });

  it('names the supplier of goods on consignment too', async () => {
    const item = (await ok('POST', '/api/items', { code: 'SYR', name: one('Syrup'), unit: 'bottle', salePrice: 900, saleCurrency: 'IQD', trackBatches: true })).id as string;
    await ok('PUT', `/api/consignment/items/${item}`, { supplierId, unitCost: 400, currency: 'IQD' });
    const doc = await ok('POST', '/api/consignment/docs', { kind: 'receipt', date: '2026-10-01', supplierId, warehouseId: mainId, lines: [{ itemId: item, qtyMilli: 9_000, batchNo: 'C-1' }] });
    await ok('POST', `/api/consignment/docs/${doc.id}/post`, {});
    const back = await ok('POST', '/api/consignment/docs', { kind: 'return', date: '2026-10-02', supplierId, warehouseId: mainId, lines: [{ itemId: item, qtyMilli: 4_000 }] });
    await ok('POST', `/api/consignment/docs/${back.id}/post`, {});
    const v = batchRecall(db, (db.prepare("SELECT id FROM item_batches WHERE number = 'C-1'").get() as { id: string }).id);
    adds(v);
    expect(v.received).toMatchObject([{ invoiceId: null, consignmentDocId: doc.id, partyName: 'Raz', qtyMilli: 9_000 }]);
    expect(v.totals).toMatchObject({ inMilli: 9_000, toSupplierMilli: 4_000, onHandMilli: 5_000 });
    expect(v.other).toMatchObject([{ sourceType: 'consignment_return', qtyMilli: -4_000 }]);
  });
});

describe('looking for a batch', () => {
  it('goes by its number, or the item\'s name, code or barcode, and finds one that is sold out; nothing typed: those on hold', async () => {
    await buy('2026-10-01', 'L-1', 10_000);
    await buy('2026-10-01', 'L-10', 5_000);
    await sell('2026-10-02', shopId, 10_000, batchOf('L-1'));
    const find = async (q: string) => (await ok('GET', `/api/batches/find?q=${encodeURIComponent(q)}`) as BatchFound[]).map((b) => b.number);
    // the very number first, then those it is part of; digits typed on an Arabic keyboard are the same number
    expect(await find('L-1')).toEqual(['L-1', 'L-10']);
    expect(await find('l-١')).toEqual(expect.arrayContaining(['L-1', 'L-10']));
    expect((await find('amoxi')).sort()).toEqual(['L-1', 'L-10']);
    expect((await find('أموكسيسيلين')).sort()).toEqual(['L-1', 'L-10']);
    expect((await find('6291000000017')).sort()).toEqual(['L-1', 'L-10']);
    expect(await find('AMX%')).toEqual([]);
    expect(await find('')).toEqual([]);
    await ok('POST', `/api/batches/${batchOf('L-10')}/hold`, { reason: 'Checking' });
    expect(await ok('GET', '/api/batches/find')).toEqual([
      { batchId: batchOf('L-10'), itemId: medId, itemCode: 'AMX-250', itemName: { ar: 'أموكسيسيلين', en: 'Amoxicillin 250', ku: 'ئەمۆکسیسیلین' }, unit: 'bottle', number: 'L-10', expiry: '2027-06-30', held: true, onHandMilli: 5_000 }
    ]);
    expect((await call('GET', `/api/batches/find?q=${'x'.repeat(101)}`)).statusCode).toBe(400);
  });
});
