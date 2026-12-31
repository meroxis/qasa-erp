import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.ts';
import { openDatabase, type Db } from './db.ts';
import { resetLoginThrottle, type Actor } from './auth.ts';
import { getEntry } from './journal.ts';
import { writeSetting } from './settings.ts';
import { moveVan, type VanMoveInput } from './wholesale.ts';

// Wholesale and distribution: reps and their routes, van loads and the day's count, sales orders with credit control,
// delivery as a posted sale invoice, collections into the rep's cash and handovers to the office; who sees what.

let db: Db;
let app: FastifyInstance;
let mainId: string;
let vanId: string;
let van2Id: string;
let teaId: string;
let shopA: string;
let shopB: string;
let shopC: string;
let admin: Record<string, string>;
let razH: Record<string, string>;
let lasH: Record<string, string>;
let office: Record<string, string>;
let keeper: Record<string, string>;
let razId: string;
let lasId: string;

type H = Record<string, string>;
const call = (h: H, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) =>
  app.inject({ method, url, headers: h, ...(body === undefined ? {} : { payload: body as object }) });
async function ok(h: H, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) {
  const r = await call(h, method, url, body);
  expect(r.statusCode, `${method} ${url}: ${r.body}`).toBeLessThan(300);
  return r.json();
}
async function signIn(username: string, password: string): Promise<H> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password }, headers: { 'x-qasa-client': '1' } });
  expect(res.statusCode, res.body).toBe(200);
  return { cookie: String(res.headers['set-cookie']).split(';')[0]!, 'x-qasa-client': '1' };
}
const balanceOf = (code: string) => Number((db.prepare(`SELECT COALESCE(SUM(l.base_debit - l.base_credit), 0) AS b FROM entry_lines l JOIN entries e ON e.id = l.entry_id
                                                         WHERE l.account_code = ? AND e.status = 'approved'`).get(code) as { b: number }).b);
const stockIn = (warehouseId: string) => Number((db.prepare('SELECT COALESCE(SUM(qty_milli), 0) AS q FROM stock_moves WHERE item_id = ? AND warehouse_id = ?').get(teaId, warehouseId) as { q: number }).q);
const one = (n: string) => ({ ar: n, en: n, ku: n });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-20T09:00:00Z')); // a Friday (weekday 5)
  resetLoginThrottle();
  db = openDatabase(':memory:');
  app = buildApp(db);
  const owner: H = { 'x-qasa-user': encodeURIComponent('Mer'), 'x-qasa-client': '1' };
  // the plan is checked first, before anything is set up
  const early = await call(owner, 'PUT', '/api/wholesale/settings', { overdueDays: 30 });
  expect(early.statusCode).toBe(409);
  expect(early.json()).toMatchObject({ error: 'plan_limit', details: { limit: 'wholesale' } });
  await ok(owner, 'POST', '/api/plan/trial');

  mainId = (await ok(owner, 'GET', '/api/warehouses'))[0].id;
  vanId = (await ok(owner, 'POST', '/api/warehouses', { code: 'VAN1', name: one('Van 1') })).id;
  van2Id = (await ok(owner, 'POST', '/api/warehouses', { code: 'VAN2', name: one('Van 2') })).id;
  await ok(owner, 'POST', '/api/accounts', { parentCode: '181', code: '1812', name: one('Raz cash') });
  await ok(owner, 'POST', '/api/accounts', { parentCode: '181', code: '1813', name: one('Las cash') });
  teaId = (await ok(owner, 'POST', '/api/items', { code: 'TEA', name: one('Tea'), unit: 'piece', salePrice: 2_000, saleCurrency: 'IQD', units: [{ unit: 'carton', factorMilli: 24_000, salePrice: 45_000 }] })).id;
  shopA = (await ok(owner, 'POST', '/api/parties', { type: 'customer', name: 'Shop A', creditLimit: 100_000 })).id;
  shopB = (await ok(owner, 'POST', '/api/parties', { type: 'customer', name: 'Shop B' })).id;
  shopC = (await ok(owner, 'POST', '/api/parties', { type: 'customer', name: 'Shop C' })).id;
  const opening = await ok(owner, 'POST', '/api/stock-docs', { kind: 'opening', date: '2026-09-01', warehouseId: mainId, counterAccountCode: '21', lines: [{ itemId: teaId, qtyMilli: 500_000, unitCost: 1_200 }] });
  await ok(owner, 'POST', `/api/stock-docs/${opening.id}/post`);

  // users: the admin, two reps, someone in the office who prepares entries, and the storekeeper
  const first = (await ok(owner, 'GET', '/api/users'))[0] as { id: string; username: string };
  await ok(owner, 'POST', `/api/users/${first.id}/password`, { password: 'admin-pass-123' });
  for (const [username, roles] of [['raz', ['sales']], ['las', ['sales']], ['nina', ['sales', 'preparer']], ['kawa', ['storekeeper']]] as const) {
    await ok(owner, 'POST', '/api/users', { username, name: username, password: `${username}-pass-123`, roles });
  }
  await ok(owner, 'PUT', '/api/auth/signin', { on: true });
  admin = await signIn(first.username, 'admin-pass-123');
  razH = await signIn('raz', 'raz-pass-123');
  lasH = await signIn('las', 'las-pass-123');
  office = await signIn('nina', 'nina-pass-123');
  keeper = await signIn('kawa', 'kawa-pass-123');
  const users = await ok(admin, 'GET', '/api/users') as { id: string; username: string }[];
  const userId = (u: string) => users.find((x) => x.username === u)!.id;
  razId = (await ok(admin, 'POST', '/api/wholesale/reps', { userId: userId('raz'), name: 'Raz', warehouseId: vanId, loadWarehouseId: mainId, cashAccount: '1812' })).id;
  lasId = (await ok(admin, 'POST', '/api/wholesale/reps', { userId: userId('las'), name: 'Las', warehouseId: van2Id, loadWarehouseId: mainId, cashAccount: '1813' })).id;
  // Raz drives shops A and B on Fridays, Las shop C
  await ok(admin, 'PUT', `/api/wholesale/reps/${razId}/route`, { weekday: 5, partyIds: [shopB, shopA] });
  await ok(admin, 'PUT', `/api/wholesale/reps/${lasId}/route`, { weekday: 5, partyIds: [shopC] });
  await ok(admin, 'PUT', '/api/wholesale/settings', { officeCashAccount: '1811' });
});

afterEach(async () => {
  vi.useRealTimers();
  await app.close();
  db.close();
});

const order = (partyId: string, cartons: number, extra: object = {}) =>
  ({ partyId, date: '2026-11-20', currency: 'IQD', rateX100: 100, lines: [{ itemId: teaId, unit: 'carton', unitQtyMilli: cartons * 1000, unitPrice: 45_000 }], ...extra });

describe('wholesale and distribution', () => {
  it('sets reps up with a van and a cash account of their own, and their routes in visiting order', async () => {
    const dup = await call(admin, 'POST', '/api/wholesale/reps', { userId: (await ok(admin, 'GET', '/api/wholesale/reps'))[0].userId, name: 'X', warehouseId: mainId, loadWarehouseId: vanId, cashAccount: '1811' });
    expect(dup.statusCode, dup.body).toBe(409);
    expect((await call(razH, 'POST', '/api/wholesale/reps', {})).statusCode).toBe(403);
    const day = await ok(razH, 'GET', `/api/wholesale/reps/${razId}/day`);
    expect(day.stops.map((s: { partyName: string }) => s.partyName)).toEqual(['Shop B', 'Shop A']);
    // a rep sees only themselves
    expect((await ok(razH, 'GET', '/api/wholesale/reps')).map((r: { name: string }) => r.name)).toEqual(['Raz']);
    expect((await call(razH, 'GET', `/api/wholesale/reps/${lasId}/route`)).statusCode).toBe(404);
    expect((await ok(admin, 'GET', '/api/wholesale/reps')).length).toBe(2);
  });

  it('loads the van, takes an order on the route, approves it in the office, delivers it from the van and counts the van', async () => {
    // the storekeeper loads 5 cartons (120 pieces) into Raz's van; a rep can't load their own van
    expect((await call(razH, 'POST', `/api/wholesale/reps/${razId}/van`, { direction: 'load', date: '2026-11-20', lines: [{ itemId: teaId, unit: 'carton', unitQtyMilli: 5000 }] })).statusCode).toBe(403);
    await ok(keeper, 'POST', `/api/wholesale/reps/${razId}/van`, { direction: 'load', date: '2026-11-20', lines: [{ itemId: teaId, unit: 'carton', unitQtyMilli: 5000 }] });
    expect(stockIn(vanId)).toBe(120_000);

    // Raz takes an order for shop B (on his route); not for shop C (Las's)
    expect((await call(razH, 'POST', '/api/wholesale/orders', order(shopC, 1))).statusCode).toBe(403);
    const o = await ok(razH, 'POST', '/api/wholesale/orders', order(shopB, 2));
    expect(o).toMatchObject({ number: 'SO-2026-00001', status: 'draft', total: 90_000, warehouseId: vanId, repId: razId });
    expect(o.lines[0]).toMatchObject({ qtyMilli: 48_000, unit: 'carton', unitQtyMilli: 2000 });
    // Raz can't approve; Las doesn't see it
    expect((await call(razH, 'POST', `/api/wholesale/orders/${o.id}/approve`, {})).statusCode).toBe(403);
    expect((await call(lasH, 'GET', `/api/wholesale/orders/${o.id}`)).statusCode).toBe(404);
    expect((await ok(lasH, 'GET', '/api/wholesale/orders')).length).toBe(0);
    const approved = await ok(office, 'POST', `/api/wholesale/orders/${o.id}/approve`, {});
    expect(approved).toMatchObject({ status: 'approved', limitCheck: 'ok', approvedBy: 'nina' });

    // Raz delivers it from his van: a posted sale invoice on credit, 48 pieces out of the van
    const delivered = await ok(razH, 'POST', `/api/wholesale/orders/${o.id}/deliver`, {});
    expect(delivered.status).toBe('delivered');
    const invoice = await ok(admin, 'GET', `/api/invoices/${delivered.invoiceId}`);
    expect(invoice).toMatchObject({ kind: 'sale', status: 'posted', payment: 'credit', partyId: shopB, warehouseId: vanId, total: 90_000 });
    expect(stockIn(vanId)).toBe(72_000);
    expect((await ok(admin, 'GET', `/api/parties/${shopB}`)).balance).toBe(90_000);

    // the day's van: 0 before, 120 loaded, 48 sold, 72 expected; Raz counts 70, the storekeeper closes the count
    let van = await ok(razH, 'GET', `/api/wholesale/reps/${razId}/van-count?date=2026-11-20`);
    expect(van.rows[0]).toMatchObject({ opening: 0, loaded: 120_000, sold: 48_000, expected: 72_000, counted: null });
    van = await ok(razH, 'PUT', `/api/wholesale/reps/${razId}/van-count`, { date: '2026-11-20', lines: [{ itemId: teaId, countedMilli: 70_000 }] });
    expect(van.rows[0].counted).toBe(70_000);
    expect((await call(razH, 'POST', `/api/wholesale/reps/${razId}/van-count/close`, { date: '2026-11-20' })).statusCode).toBe(403);
    van = await ok(keeper, 'POST', `/api/wholesale/reps/${razId}/van-count/close`, { date: '2026-11-20' });
    expect(van.status).toBe('closed');
    const adj = await ok(keeper, 'GET', `/api/adjustments/${van.adjustmentId}`);
    expect(adj).toMatchObject({ status: 'draft', reason: 'count', warehouseId: vanId });
    expect(adj.lines.map((l: { qtyMilli: number }) => l.qtyMilli)).toEqual([-2_000]);
    expect((await call(razH, 'PUT', `/api/wholesale/reps/${razId}/van-count`, { date: '2026-11-20', lines: [] })).statusCode).toBe(409);

    // unloading what is left back to the main warehouse
    await ok(keeper, 'POST', `/api/wholesale/reps/${razId}/van`, { direction: 'unload', date: '2026-11-20', lines: [{ itemId: teaId, qtyMilli: 72_000 }] });
    expect(stockIn(vanId)).toBe(0);
    const moves = await ok(admin, 'GET', `/api/wholesale/reps/${razId}/van-moves`);
    expect(moves.map((m: { direction: string }) => m.direction).sort()).toEqual(['load', 'unload']);
  });

  it('blocks an order over the credit limit unless an admin overrides it with a reason, and lets a warning through', async () => {
    // shop A may owe 100,000: 3 cartons (135,000) is over it
    const o = await ok(office, 'POST', '/api/wholesale/orders', order(shopA, 3, { repId: razId, warehouseId: mainId }));
    const blocked = await call(office, 'POST', `/api/wholesale/orders/${o.id}/approve`, {});
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json()).toMatchObject({ error: 'ws_credit_blocked', details: { reasons: ['over_limit'], limit: 100_000 } });
    expect((await call(office, 'POST', `/api/wholesale/orders/${o.id}/approve`, { override: { reason: 'Owner said yes' } })).statusCode).toBe(403);
    const over = await ok(admin, 'POST', `/api/wholesale/orders/${o.id}/approve`, { override: { reason: 'Owner said yes' } });
    expect(over).toMatchObject({ status: 'approved', limitCheck: 'override', overrideReason: 'Owner said yes' });
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'ws_credit_override'").get()).toMatchObject({ n: 1 });
    // delivered from the main warehouse by the office: the invoice's own limit check lets the approved override through
    const delivered = await ok(office, 'POST', `/api/wholesale/orders/${o.id}/deliver`, {});
    expect((await ok(admin, 'GET', `/api/invoices/${delivered.invoiceId}`)).status).toBe('posted');
    expect((await ok(admin, 'GET', `/api/parties/${shopA}`)).balance).toBe(135_000);

    // with the policy at "warn", the next order goes through marked
    await ok(admin, 'PUT', '/api/wholesale/settings', { creditPolicy: 'warn' });
    const o2 = await ok(office, 'POST', '/api/wholesale/orders', order(shopA, 1, { warehouseId: mainId }));
    expect(await ok(office, 'POST', `/api/wholesale/orders/${o2.id}/approve`, {})).toMatchObject({ limitCheck: 'warn' });
    expect((await ok(office, 'POST', `/api/wholesale/orders/${o2.id}/deliver`, {})).status).toBe('delivered');
    const report = await ok(admin, 'GET', '/api/wholesale/reports');
    expect(report.credit.map((c: { name: string }) => c.name)).toEqual(['Shop A']);
    expect(report.sales.find((s: { repId: string | null }) => s.repId === razId)).toMatchObject({ orders: 1, total: 135_000 });
  });

  it('blocks a customer overdue past the days set', async () => {
    await ok(admin, 'PUT', '/api/wholesale/settings', { overdueDays: 30, overduePolicy: 'block' });
    // an old sale to shop B, 50 days ago, still unpaid
    const old = await ok(admin, 'POST', '/api/invoices', {
      kind: 'sale', date: '2026-10-01', partyId: shopB, warehouseId: mainId, currency: 'IQD', rateX100: 100, payment: 'credit', discount: 0, lines: [{ itemId: teaId, qtyMilli: 1000, unitPrice: 2_000 }]
    });
    await ok(admin, 'POST', `/api/invoices/${old.id}/post`, {});
    const credit = await ok(razH, 'GET', `/api/wholesale/credit/${shopB}`);
    expect(credit).toMatchObject({ overdue: true, verdict: 'block', reasons: ['overdue'] });
    const o = await ok(razH, 'POST', '/api/wholesale/orders', order(shopB, 1));
    expect((await call(office, 'POST', `/api/wholesale/orders/${o.id}/approve`, {})).json().error).toBe('ws_credit_blocked');
    // a rep can't read the credit of a shop off their route
    expect((await call(razH, 'GET', `/api/wholesale/credit/${shopC}`)).statusCode).toBe(403);
  });

  it('collects into the rep’s cash and hands it over to the office safe, both as receipts in the approval flow', async () => {
    const sale = await ok(admin, 'POST', '/api/invoices', {
      kind: 'sale', date: '2026-11-19', partyId: shopA, warehouseId: mainId, currency: 'IQD', rateX100: 100, payment: 'credit', discount: 0, lines: [{ itemId: teaId, qtyMilli: 20_000, unitPrice: 2_000 }]
    });
    await ok(admin, 'POST', `/api/invoices/${sale.id}/post`, {});
    const keyed = { ...razH, 'x-qasa-idempotency': '5f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e43' };
    const coll = { partyId: shopA, date: '2026-11-20', currency: 'IQD', rateX100: 100, amount: 25_000 };
    const c = (await call(keyed, 'POST', '/api/wholesale/collections', coll)).json();
    // the rep's phone sends it again with its key: one collection, the cash counted once (reliability review #6)
    const again = await call(keyed, 'POST', '/api/wholesale/collections', coll);
    expect(again.headers['x-qasa-idempotent-replay']).toBe('1');
    expect(again.json()).toEqual(c);
    expect(c).toMatchObject({ number: 'CL-2026-00001', state: 'approved', repId: razId, amount: 25_000 });
    expect(getEntry(db, c.entryId).lines.map((l) => [l.accountCode, l.debit, l.credit])).toEqual([['1812', 25_000, 0], [expect.any(String), 0, 25_000]]);
    expect(balanceOf('1812')).toBe(25_000);
    expect((await ok(admin, 'GET', `/api/parties/${shopA}`)).balance).toBe(15_000);
    // not for a shop off the route; a rep can't hand over their own cash
    expect((await call(razH, 'POST', '/api/wholesale/collections', { partyId: shopC, date: '2026-11-20', currency: 'IQD', rateX100: 100, amount: 1_000 })).statusCode).toBe(403);
    expect((await call(razH, 'POST', '/api/wholesale/handovers', { repId: razId, date: '2026-11-20', currency: 'IQD', rateX100: 100 })).statusCode).toBe(403);
    // the collection's entry belongs to the collection: not deleted from the vouchers page
    expect((await call(admin, 'DELETE', `/api/entries/${c.entryId}`)).statusCode).toBeGreaterThanOrEqual(400);

    const h = await ok(office, 'POST', '/api/wholesale/handovers', { repId: razId, date: '2026-11-20', currency: 'IQD', rateX100: 100 });
    expect(h).toMatchObject({ number: 'HO-2026-00001', amount: 25_000, collections: 1, toAccount: '1811' });
    // nina prepares entries but does not approve her own (separation is off here, so it posts at once)
    expect(balanceOf('1812')).toBe(h.state === 'approved' ? 0 : 25_000);
    expect((await call(office, 'POST', '/api/wholesale/handovers', { repId: razId, date: '2026-11-20', currency: 'IQD', rateX100: 100 })).json().error).toBe('ws_nothing_to_hand_over');
    expect((await ok(razH, 'GET', '/api/wholesale/collections?open=1')).length).toBe(0);
    const report = await ok(admin, 'GET', '/api/wholesale/reports?from=2026-11-01&to=2026-11-30');
    expect(report.collections).toEqual([expect.objectContaining({ repId: razId, IQD: 25_000, handedIQD: 25_000, count: 1 })]);
  });

  it('waits for approval when the company asks for it: a waiting collection is not counted or handed over', async () => {
    writeSetting(db, 'vouchers_need_approval', '1');
    const c = await ok(razH, 'POST', '/api/wholesale/collections', { partyId: shopA, date: '2026-11-20', currency: 'IQD', rateX100: 100, amount: 5_000 });
    expect(c.state).toBe('waiting');
    expect(balanceOf('1812')).toBe(0);
    expect((await call(office, 'POST', '/api/wholesale/handovers', { repId: razId, date: '2026-11-20', currency: 'IQD', rateX100: 100 })).json().error).toBe('ws_nothing_to_hand_over');
  });

  it('books a handover, and a handover or a collection taken back, once when the request comes twice with its key', async () => {
    const key = (n: number) => ({ 'x-qasa-idempotency': `5f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e5${n}` });
    const c = await ok(razH, 'POST', '/api/wholesale/collections', { partyId: shopA, date: '2026-11-20', currency: 'IQD', rateX100: 100, amount: 30_000 });
    const handover = { repId: razId, date: '2026-11-20', currency: 'IQD', rateX100: 100 };
    const first = await call({ ...office, ...key(1) }, 'POST', '/api/wholesale/handovers', handover);
    expect(first.statusCode, first.body).toBe(201);
    // the office's PC lost the answer and sends it again: the same handover (not "nothing to hand over"), the cash moved once
    const again = await call({ ...office, ...key(1) }, 'POST', '/api/wholesale/handovers', handover);
    expect(again.headers['x-qasa-idempotent-replay']).toBe('1');
    expect(again.json()).toEqual(first.json());
    expect(db.prepare('SELECT COUNT(*) AS n FROM ws_handovers').get()).toEqual({ n: 1 });
    expect([balanceOf('1811'), balanceOf('1812')]).toEqual([30_000, 0]);

    const entries = () => (db.prepare('SELECT COUNT(*) AS n FROM entries').get() as { n: number }).n;
    const back = await call({ ...admin, ...key(2) }, 'POST', `/api/wholesale/handovers/${first.json().id}/cancel`, {});
    expect(back.statusCode, back.body).toBe(200);
    const before = entries();
    const backAgain = await call({ ...admin, ...key(2) }, 'POST', `/api/wholesale/handovers/${first.json().id}/cancel`, {});
    expect(backAgain.headers['x-qasa-idempotent-replay']).toBe('1');
    expect(backAgain.json()).toMatchObject({ id: first.json().id, state: 'cancelled' });
    expect(entries()).toBe(before);
    expect([balanceOf('1811'), balanceOf('1812')]).toEqual([0, 30_000]);

    const taken = await call({ ...admin, ...key(3) }, 'POST', `/api/wholesale/collections/${c.id}/cancel`, {});
    expect(taken.statusCode, taken.body).toBe(200);
    const takenAgain = await call({ ...admin, ...key(3) }, 'POST', `/api/wholesale/collections/${c.id}/cancel`, {});
    expect(takenAgain.headers['x-qasa-idempotent-replay']).toBe('1');
    expect(takenAgain.json()).toMatchObject({ id: c.id, state: 'cancelled' });
    expect(entries()).toBe(before + 1);
    expect(balanceOf('1812')).toBe(0);
  });

  it('takes a collection and a handover back: a waiting one is deleted, one in the books is reversed by someone who may approve (2.0 books review #5)', async () => {
    // the rep typed 1,000,000 for 100,000
    const c = await ok(razH, 'POST', '/api/wholesale/collections', { partyId: shopA, date: '2026-11-20', currency: 'IQD', rateX100: 100, amount: 1_000_000 });
    expect(c).toMatchObject({ state: 'approved', mayCancel: false });
    expect(balanceOf('1812')).toBe(1_000_000);
    // a rep does not reverse a receipt in the books; the office's preparer neither; an admin (or an approver) does
    expect((await call(razH, 'POST', `/api/wholesale/collections/${c.id}/cancel`, {})).statusCode).toBe(403);
    expect((await call(office, 'POST', `/api/wholesale/collections/${c.id}/cancel`, {})).statusCode).toBe(403);
    // handed over first: the handover is taken back before the collection
    const h = await ok(office, 'POST', '/api/wholesale/handovers', { repId: razId, date: '2026-11-20', currency: 'IQD', rateX100: 100 });
    expect(balanceOf('1811')).toBe(1_000_000);
    expect((await call(admin, 'POST', `/api/wholesale/collections/${c.id}/cancel`, {})).json().error).toBe('ws_collection_handed_over');
    expect((await call(razH, 'POST', `/api/wholesale/handovers/${h.id}/cancel`, {})).statusCode).toBe(403);
    const hBack = await ok(admin, 'POST', `/api/wholesale/handovers/${h.id}/cancel`, {});
    expect(hBack).toMatchObject({ state: 'cancelled', mayCancel: false });
    expect([balanceOf('1811'), balanceOf('1812')]).toEqual([0, 1_000_000]);
    expect((await ok(razH, 'GET', '/api/wholesale/collections?open=1')).map((x: { id: string }) => x.id)).toEqual([c.id]);
    const back = await ok(admin, 'POST', `/api/wholesale/collections/${c.id}/cancel`, {});
    expect(back).toMatchObject({ state: 'cancelled', handoverId: null });
    expect(balanceOf('1812')).toBe(0);
    expect((await ok(admin, 'GET', `/api/parties/${shopA}`)).balance).toBe(0);
    expect((await call(admin, 'POST', `/api/wholesale/collections/${c.id}/cancel`, {})).statusCode).toBe(409);
    // the right amount, collected and handed over again
    await ok(razH, 'POST', '/api/wholesale/collections', { partyId: shopA, date: '2026-11-20', currency: 'IQD', rateX100: 100, amount: 100_000 });
    expect((await ok(office, 'POST', '/api/wholesale/handovers', { repId: razId, date: '2026-11-20', currency: 'IQD', rateX100: 100 })).amount).toBe(100_000);
    const report = await ok(admin, 'GET', '/api/wholesale/reports?from=2026-11-01&to=2026-11-30');
    expect(report.collections).toEqual([expect.objectContaining({ repId: razId, IQD: 100_000, handedIQD: 100_000, count: 1 })]);
  });

  it('keeps a refused collection out of the year’s close, and lets the rep take a waiting one back (2.0 books review #5)', async () => {
    writeSetting(db, 'vouchers_need_approval', '1');
    const refused = await ok(razH, 'POST', '/api/wholesale/collections', { partyId: shopA, date: '2026-11-20', currency: 'IQD', rateX100: 100, amount: 5_000 });
    const r = await call(admin, 'POST', `/api/entries/${refused.entryId}/reject`, { reason: 'the shop says 4,000' });
    expect(r.statusCode, r.body).toBe(200);
    const year = (await ok(admin, 'GET', '/api/year-end')).years.find((y: { year: number }) => y.year === 2026);
    expect(year.blockers ?? []).not.toContainEqual(expect.objectContaining({ code: 'unfinished_entries' }));
    const waiting = await ok(razH, 'POST', '/api/wholesale/collections', { partyId: shopA, date: '2026-11-20', currency: 'IQD', rateX100: 100, amount: 4_000 });
    expect(waiting).toMatchObject({ state: 'waiting', mayCancel: true });
    expect((await ok(razH, 'POST', `/api/wholesale/collections/${waiting.id}/cancel`, {})).state).toBe('cancelled');
    expect(db.prepare('SELECT 1 FROM entries WHERE id = ?').get(waiting.entryId)).toBeUndefined();
  });

  it('keeps a rep who was switched off to their own work, and leaves approving and collecting for others to the office (2.0 books review #10)', async () => {
    const o = await ok(lasH, 'POST', '/api/wholesale/orders', order(shopC, 1));
    const users = await ok(admin, 'GET', '/api/users') as { id: string; username: string }[];
    await ok(admin, 'PUT', `/api/wholesale/reps/${razId}`, { userId: users.find((u) => u.username === 'raz')!.id, name: 'Raz', warehouseId: vanId, loadWarehouseId: mainId, cashAccount: '1812', active: false });
    expect((await call(razH, 'GET', `/api/wholesale/orders/${o.id}`)).statusCode).toBe(404);
    expect((await ok(razH, 'GET', '/api/wholesale/orders')).length).toBe(0);
    expect((await call(razH, 'POST', `/api/wholesale/orders/${o.id}/approve`, {})).statusCode).toBeGreaterThanOrEqual(403);
    expect((await call(razH, 'POST', '/api/wholesale/collections', { repId: lasId, partyId: shopC, date: '2026-11-20', currency: 'USD', rateX100: 150_000, amount: 10_000 })).statusCode).toBeGreaterThanOrEqual(400);
    expect(balanceOf('1813')).toBe(0);
    // someone with sales alone and no rep record takes orders for the office, but approves and collects nothing
    await ok(admin, 'POST', '/api/users', { username: 'sami', name: 'sami', password: 'sami-pass-123', roles: ['sales'] });
    const sami = await signIn('sami', 'sami-pass-123');
    expect((await call(sami, 'POST', `/api/wholesale/orders/${o.id}/approve`, {})).json().error).toBe('ws_office_only');
    expect((await call(sami, 'POST', '/api/wholesale/collections', { repId: lasId, partyId: shopC, date: '2026-11-20', currency: 'IQD', rateX100: 100, amount: 1_000 })).json().error).toBe('ws_office_only');
    expect((await ok(office, 'POST', `/api/wholesale/orders/${o.id}/approve`, {})).status).toBe('approved');
  });

  it('hands dollars over at another rate without leaving dinars on a rep who holds no dollars (2.0 books review #15)', async () => {
    await ok(razH, 'POST', '/api/wholesale/collections', { partyId: shopA, date: '2026-11-20', currency: 'USD', rateX100: 150_000, amount: 10_000 });
    expect(balanceOf('1812')).toBe(150_000);
    const h = await ok(admin, 'POST', '/api/wholesale/handovers', { repId: razId, date: '2026-11-20', currency: 'USD', rateX100: 140_000 });
    expect(h.state).toBe('approved');
    expect([balanceOf('1812'), balanceOf('1811')]).toEqual([0, 140_000]);
    const lines = getEntry(db, h.entryId).lines;
    expect(lines.reduce((t, l) => t + l.baseDebit - l.baseCredit, 0)).toBe(0);
    expect(lines.find((l) => l.accountCode.startsWith('39'))).toMatchObject({ debit: 0, credit: 0, baseDebit: 10_000 });
    // taken back, everything is as before
    await ok(admin, 'POST', `/api/wholesale/handovers/${h.id}/cancel`, {});
    expect([balanceOf('1812'), balanceOf('1811')]).toEqual([150_000, 0]);
  });

  it('refuses a dollar at 1.00, the dinars’ rate, in an order, a collection and a handover (2.1, fault 17)', async () => {
    const wrong = [{ code: 'rate_invalid', field: 'dollar' }];
    const usd = (rateX100: number) => ({ ...order(shopB, 1), currency: 'USD', rateX100, lines: [{ itemId: teaId, unit: 'carton', unitQtyMilli: 1000, unitPrice: 3_000 }] });
    const refused = async (h: H, method: 'POST' | 'PUT', url: string, body: unknown) => {
      const r = await call(h, method, url, body);
      expect([r.statusCode, r.json().details], `${method} ${url}`).toEqual([400, wrong]);
    };
    await refused(razH, 'POST', '/api/wholesale/orders', usd(100));
    await refused(razH, 'POST', '/api/wholesale/collections', { partyId: shopB, date: '2026-11-20', currency: 'USD', rateX100: 100, amount: 5_000 });
    await refused(office, 'POST', '/api/wholesale/handovers', { repId: razId, date: '2026-11-20', currency: 'USD', rateX100: 100 });
    // dinars still go at 1.00 only, and a dollar at its own rate
    expect((await call(razH, 'POST', '/api/wholesale/orders', { ...order(shopB, 1), rateX100: 131_000 })).json().details).toEqual([{ code: 'rate_invalid' }]);
    const o = await ok(office, 'POST', '/api/wholesale/orders', { ...usd(131_000), warehouseId: mainId });
    expect(o).toMatchObject({ currency: 'USD', rateX100: 131_000, total: 3_000 });
    await refused(office, 'PUT', `/api/wholesale/orders/${o.id}`, usd(100));

    // one saved at 1.00 before the update is neither approved nor delivered, so no invoice is booked at it; put right, it goes on
    const setRate = (rateX100: number) => db.prepare('UPDATE ws_orders SET rate_x100 = ? WHERE id = ?').run(rateX100, o.id);
    setRate(100);
    await refused(office, 'POST', `/api/wholesale/orders/${o.id}/approve`, {});
    await ok(office, 'PUT', `/api/wholesale/orders/${o.id}`, { ...usd(131_000), warehouseId: mainId });
    await ok(office, 'POST', `/api/wholesale/orders/${o.id}/approve`, {});
    setRate(100);
    await refused(office, 'POST', `/api/wholesale/orders/${o.id}/deliver`, {});
    expect((await ok(admin, 'GET', '/api/invoices')).length).toBe(0);
    setRate(131_000);
    const invoiceId = (await ok(office, 'POST', `/api/wholesale/orders/${o.id}/deliver`, {})).invoiceId;
    expect(await ok(admin, 'GET', `/api/invoices/${invoiceId}`)).toMatchObject({ currency: 'USD', rateX100: 131_000, total: 3_000 });
  });

  it('lets the storekeeper, who closes the van’s count, write it too (2.1, fault 30)', async () => {
    await ok(keeper, 'POST', `/api/wholesale/reps/${razId}/van`, { direction: 'load', date: '2026-11-20', lines: [{ itemId: teaId, qtyMilli: 48_000 }] });
    const van = await ok(keeper, 'PUT', `/api/wholesale/reps/${razId}/van-count`, { date: '2026-11-20', lines: [{ itemId: teaId, countedMilli: 47_000 }] });
    expect(van.rows[0]).toMatchObject({ expected: 48_000, counted: 47_000 });
    expect((await ok(keeper, 'POST', `/api/wholesale/reps/${razId}/van-count/close`, { date: '2026-11-20' })).status).toBe('closed');
    // (another rep's van is still not a rep's to count; the Viewer role is refused below)
    expect((await call(lasH, 'PUT', `/api/wholesale/reps/${razId}/van-count`, { date: '2026-11-20', lines: [] })).statusCode).toBe(404);
  });

  it('lets someone who only reads the books (the Viewer role) change nothing (review of the fixes, finding 8)', async () => {
    await ok(admin, 'POST', '/api/users', { username: 'vera', name: 'vera', password: 'vera-pass-123', roles: ['viewer'] });
    const vera = await signIn('vera', 'vera-pass-123');
    const sale = await ok(admin, 'POST', '/api/invoices', {
      kind: 'sale', date: '2026-11-19', partyId: shopA, warehouseId: mainId, currency: 'IQD', rateX100: 100, payment: 'credit', discount: 0, lines: [{ itemId: teaId, qtyMilli: 20_000, unitPrice: 2_000 }]
    });
    await ok(admin, 'POST', `/api/invoices/${sale.id}/post`, {});
    const c = await ok(razH, 'POST', '/api/wholesale/collections', { partyId: shopA, date: '2026-11-20', currency: 'IQD', rateX100: 100, amount: 25_000 });
    const o = await ok(razH, 'POST', '/api/wholesale/orders', order(shopB, 1));
    // she reads everything
    expect((await ok(vera, 'GET', '/api/wholesale/collections')).length).toBe(1);
    // and changes nothing: no handover, no order approved, delivered or cancelled, no collection made or taken back, no van, no settings
    const before = balanceOf('1812');
    const writes: [('POST' | 'PUT'), string, unknown][] = [
      ['POST', '/api/wholesale/handovers', { repId: razId, date: '2026-11-20', currency: 'IQD', rateX100: 100 }],
      ['POST', `/api/wholesale/orders/${o.id}/approve`, {}],
      ['POST', `/api/wholesale/orders/${o.id}/deliver`, {}],
      ['POST', `/api/wholesale/orders/${o.id}/cancel`, {}],
      ['POST', '/api/wholesale/orders', order(shopB, 1)],
      ['PUT', `/api/wholesale/orders/${o.id}`, order(shopB, 2)],
      ['POST', '/api/wholesale/collections', { repId: razId, partyId: shopA, date: '2026-11-20', currency: 'IQD', rateX100: 100, amount: 1_000 }],
      ['POST', `/api/wholesale/collections/${c.id}/cancel`, {}],
      ['POST', '/api/wholesale/visits', { partyId: shopB, date: '2026-11-20', outcome: 'closed' }],
      ['POST', `/api/wholesale/reps/${razId}/van`, { direction: 'load', date: '2026-11-20', lines: [{ itemId: teaId, qtyMilli: 1000 }] }],
      ['PUT', `/api/wholesale/reps/${razId}/van-count`, { date: '2026-11-20', lines: [] }],
      ['POST', `/api/wholesale/reps/${razId}/van-count/close`, { date: '2026-11-20' }],
      ['PUT', '/api/wholesale/settings', { overdueDays: 1 }],
      ['PUT', `/api/wholesale/reps/${razId}/route`, { weekday: 5, partyIds: [] }]
    ];
    for (const [method, url, body] of writes) expect((await call(vera, method, url, body)).statusCode, `${method} ${url}`).toBe(403);
    expect(balanceOf('1812')).toBe(before);
    expect((await ok(admin, 'GET', '/api/wholesale/collections')).length).toBe(1);
    // a handover made by the office, then: she can't take it back either
    const h = await ok(office, 'POST', '/api/wholesale/handovers', { repId: razId, date: '2026-11-20', currency: 'IQD', rateX100: 100 });
    expect((await call(vera, 'POST', `/api/wholesale/handovers/${h.id}/cancel`, {})).statusCode).toBe(403);
  });

  it('records visits and sets them against the route', async () => {
    await ok(razH, 'POST', '/api/wholesale/visits', { partyId: shopA, date: '2026-11-20', outcome: 'no_order' });
    expect((await call(razH, 'POST', '/api/wholesale/visits', { partyId: shopC, date: '2026-11-20', outcome: 'closed' })).statusCode).toBe(403);
    const day = await ok(razH, 'GET', `/api/wholesale/reps/${razId}/day?date=2026-11-20`);
    expect(day.stops.find((s: { partyId: string }) => s.partyId === shopA).visits).toEqual(['no_order']);
    // it is in the log, as every change to the books is; the refused one is not
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE entity = 'ws_visit' AND action = 'create'").get()).toMatchObject({ n: 1 });
    const report = await ok(admin, 'GET', '/api/wholesale/reports?from=2026-11-20&to=2026-11-20');
    expect(report.visits.find((v: { repId: string }) => v.repId === razId)).toMatchObject({ planned: 2, done: 1, unplanned: 0 });
    // Raz sees only his own figures
    expect((await ok(razH, 'GET', '/api/wholesale/reports?from=2026-11-20&to=2026-11-20')).visits.length).toBe(1);
  });

  it('is not for a cashier without sales, and a rep cancels only their own drafts', async () => {
    const users = await ok(admin, 'GET', '/api/users') as { id: string }[];
    expect(users.length).toBeGreaterThan(1);
    await ok(admin, 'POST', '/api/users', { username: 'till', name: 'till', password: 'till-pass-123', roles: ['pos'] });
    const till = await signIn('till', 'till-pass-123');
    expect((await call(till, 'GET', '/api/wholesale/orders')).statusCode).toBe(403);
    const o = await ok(razH, 'POST', '/api/wholesale/orders', order(shopB, 1));
    await ok(office, 'POST', `/api/wholesale/orders/${o.id}/approve`, {});
    expect((await call(razH, 'POST', `/api/wholesale/orders/${o.id}/cancel`, {})).statusCode).toBe(403);
    expect((await ok(office, 'POST', `/api/wholesale/orders/${o.id}/cancel`, { reason: 'shop closed' })).status).toBe('cancelled');
  });
});

// 2.1: batches on a van's load and at an order's delivery, quantities given free, and the customer's licence
describe('batches on a van and at the delivery, free quantities and the customer’s licence (2.1)', () => {
  let medId: string;
  let old: string;
  let near: string;
  let far: string;
  type Order = { id: string; total: number; licence: string; partyLicenceNo: string | null; partyLicenceExpiry: string | null; invoiceId: string; status: string; lines: { lineNo: number; trackBatches: boolean; unitPrice: number; amount: number }[] };
  type InvoiceLine = { batchId: string | null; qtyMilli: number; unitQtyMilli: number | null; unitPrice: number; amount: number };

  const batchOf = (number: string) => (db.prepare('SELECT id FROM item_batches WHERE item_id = ? AND number = ?').get(medId, number) as { id: string }).id;
  /** What a warehouse holds of the medicine, by batch number. */
  const held = (warehouseId: string) => Object.fromEntries((db.prepare(`SELECT b.number, SUM(m.qty_milli) AS q FROM stock_batch_moves m JOIN item_batches b ON b.id = m.batch_id
                                                                     WHERE m.item_id = ? AND m.warehouse_id = ? GROUP BY b.number ORDER BY b.number`).all(medId, warehouseId) as { number: string; q: number }[])
    .filter((r) => Number(r.q) !== 0).map((r) => [r.number, Number(r.q)]));
  const books = () => ({
    docs: db.prepare('SELECT COUNT(*) AS n FROM stock_docs').get(), moves: db.prepare('SELECT COUNT(*) AS n FROM stock_moves').get(),
    batchMoves: db.prepare('SELECT COUNT(*) AS n FROM stock_batch_moves').get(), entries: db.prepare('SELECT COUNT(*) AS n FROM entries').get(),
    invoices: db.prepare('SELECT COUNT(*) AS n FROM invoices').get(), log: db.prepare('SELECT COUNT(*) AS n FROM audit_log').get(),
    numbers: db.prepare('SELECT "key", next FROM sequences ORDER BY "key"').all()
  });
  const load = (lines: object[], extra: object = {}) => ({ direction: 'load', date: '2026-11-20', lines, ...extra });
  const van = () => `/api/wholesale/reps/${razId}/van`;
  const medOrder = async (lines: object[], partyId = shopB) =>
    await ok(office, 'POST', '/api/wholesale/orders', { partyId, date: '2026-11-20', currency: 'IQD', rateX100: 100, warehouseId: mainId, lines }) as Order;
  const approved = async (lines: object[]) => await ok(office, 'POST', `/api/wholesale/orders/${(await medOrder(lines)).id}/approve`, {}) as Order;
  const invoiceLines = async (o: Order) => (await ok(admin, 'GET', `/api/invoices/${o.invoiceId}`)).lines as InvoiceLine[];

  beforeEach(async () => {
    medId = (await ok(admin, 'POST', '/api/items', {
      code: 'MED', name: one('Medicine'), unit: 'box', salePrice: 4_000, saleCurrency: 'IQD', trackBatches: true, trackExpiry: true, units: [{ unit: 'carton', factorMilli: 10_000, salePrice: 40_000 }]
    })).id;
    const opening = await ok(admin, 'POST', '/api/stock-docs', {
      kind: 'opening', date: '2026-09-01', warehouseId: mainId, counterAccountCode: '21', lines: [
        { itemId: medId, qtyMilli: 20_000, unitCost: 3_000, batchNo: 'OLD', expiry: '2026-10-31' },
        { itemId: medId, qtyMilli: 100_000, unitCost: 3_000, batchNo: 'NEAR', expiry: '2027-01-10' },
        { itemId: medId, qtyMilli: 500_000, unitCost: 3_000, batchNo: 'FAR', expiry: '2028-06-30' }
      ]
    });
    await ok(admin, 'POST', `/api/stock-docs/${opening.id}/post`);
    old = batchOf('OLD');
    near = batchOf('NEAR');
    far = batchOf('FAR');
  });

  it('loads the batch chosen for a line, and only that one', async () => {
    await ok(keeper, 'POST', van(), load([{ itemId: medId, unit: 'carton', unitQtyMilli: 3_000, batchId: far }]));
    expect(held(vanId)).toEqual({ FAR: 30_000 });
    expect(held(mainId)).toEqual({ OLD: 20_000, NEAR: 100_000, FAR: 470_000 });
    // an item with no batches goes as before
    await ok(keeper, 'POST', van(), load([{ itemId: teaId, qtyMilli: 5_000 }]));
    expect(stockIn(vanId)).toBe(5_000);
    // another item's batch, and more than the batch holds
    expect((await call(keeper, 'POST', van(), load([{ itemId: teaId, qtyMilli: 1_000, batchId: far }]))).json().details).toEqual([expect.objectContaining({ code: 'batch_invalid', line: 1 })]);
    expect((await call(keeper, 'POST', van(), load([{ itemId: medId, qtyMilli: 900_000, batchId: far }]))).statusCode).toBe(400);
    // a rep still doesn't load a van, whatever they say about the dates: the route asks for the stock permission, and
    // the work itself refuses a rep
    const wanted = load([{ itemId: medId, qtyMilli: 1_000, batchId: far }], { confirmShortDated: true });
    expect((await call(razH, 'POST', van(), wanted)).statusCode).toBe(403);
    const raz = db.prepare("SELECT id, name FROM users WHERE username = 'raz'").get() as { id: string; name: string };
    expect(() => moveVan(db, razId, wanted as unknown as VanMoveInput, { ...raz, roles: ['sales'], permissions: ['sales'] } as unknown as Actor)).toThrow('ws_rep_cannot_load');
  });

  it('asks before stock past its date or near it goes into a van, and leaves nothing behind until the answer is yes', async () => {
    const before = books();
    // no batch chosen: the earliest date goes first, and what is past its date only when the good stock is not enough
    const asked = await call(keeper, 'POST', van(), load([{ itemId: teaId, qtyMilli: 1_000 }, { itemId: medId, qtyMilli: 610_000 }]));
    expect(asked.statusCode, asked.body).toBe(409);
    const lines = [
      { line: 2, itemId: medId, batch: 'NEAR', expiry: '2027-01-10', state: 'near', qtyMilli: 100_000 },
      { line: 2, itemId: medId, batch: 'OLD', expiry: '2026-10-31', state: 'expired', qtyMilli: 10_000 }
    ];
    expect(asked.json()).toMatchObject({ error: 'ws_van_short_dated', details: { lines } });
    expect(books()).toEqual(before);
    expect([held(vanId), stockIn(vanId)]).toEqual([{}, 0]);
    // "false" is no yes, and a batch picked by hand is asked about too
    expect((await call(keeper, 'POST', van(), load([{ itemId: medId, qtyMilli: 1_000, batchId: near }], { confirmShortDated: false }))).json().error).toBe('ws_van_short_dated');
    expect(books()).toEqual(before);

    const loaded = await ok(keeper, 'POST', van(), load([{ itemId: teaId, qtyMilli: 1_000 }, { itemId: medId, qtyMilli: 610_000 }], { confirmShortDated: true }));
    expect(loaded.number).toBe('ST-2026-0001');
    expect(held(vanId)).toEqual({ OLD: 10_000, NEAR: 100_000, FAR: 500_000 });
    // the log says which batches were let through; a load of good stock says nothing of the kind
    const noted = () => JSON.parse((db.prepare("SELECT details FROM audit_log WHERE action = 'ws_load' ORDER BY id DESC LIMIT 1").get() as { details: string }).details) as object;
    expect(noted()).toEqual({ stockDocId: loaded.id, shortDated: lines });
    const good = await ok(keeper, 'POST', van(), load([{ itemId: teaId, qtyMilli: 1_000 }], { confirmShortDated: true }));
    expect(noted()).toEqual({ stockDocId: good.id });

    // coming back from the van is never asked about: that is where such stock should go
    await ok(keeper, 'POST', van(), { direction: 'unload', date: '2026-11-20', lines: [{ itemId: medId, qtyMilli: 10_000, batchId: old }, { itemId: medId, qtyMilli: 100_000, batchId: near }] });
    expect(held(vanId)).toEqual({ FAR: 500_000 });
  });

  it('follows the company’s days of warning', async () => {
    await ok(admin, 'PUT', '/api/batches/settings', { nearExpiryDays: 30 });
    await ok(keeper, 'POST', van(), load([{ itemId: medId, qtyMilli: 10_000, batchId: near }]));
    expect(held(vanId)).toEqual({ NEAR: 10_000 });
  });

  it('does not load a batch on hold, whatever is confirmed', async () => {
    db.prepare('UPDATE item_batches SET held_at = ?, held_by = ?, hold_reason = ? WHERE id = ?').run('2026-11-19T08:00:00.000Z', 'Mer', 'a question about it', far);
    const before = books();
    const r = await call(keeper, 'POST', van(), load([{ itemId: medId, qtyMilli: 10_000, batchId: far }], { confirmShortDated: true }));
    expect(r.statusCode, r.body).toBe(400);
    expect(r.json().details).toEqual([expect.objectContaining({ code: 'batch_held', line: 1 })]);
    expect(books()).toEqual(before);
  });

  it('delivers a line from the batch chosen, and from two batches as two invoice lines that add up to the order', async () => {
    const o = await approved([{ itemId: medId, unit: 'carton', unitQtyMilli: 5_000, unitPrice: 40_000 }, { itemId: teaId, qtyMilli: 3_000, unitPrice: 2_000 }, { itemId: medId, qtyMilli: 7_000, unitPrice: 4_000 }]);
    expect(o.lines.map((l) => l.trackBatches)).toEqual([true, false, true]);
    const done = await ok(office, 'POST', `/api/wholesale/orders/${o.id}/deliver`, {
      batches: [{ lineNo: 1, picks: [{ batchId: near, qtyMilli: 2_000 }, { batchId: far, qtyMilli: 3_000 }] }, { lineNo: 3, picks: [{ batchId: far, qtyMilli: 7_000 }] }]
    }) as Order;
    const invoice = await ok(admin, 'GET', `/api/invoices/${done.invoiceId}`);
    expect(invoice).toMatchObject({ status: 'posted', total: o.total });
    expect(o.total).toBe(234_000);
    expect((invoice.lines as InvoiceLine[]).map((l) => [l.batchId, l.qtyMilli, l.unitQtyMilli, l.unitPrice, l.amount])).toEqual([
      [near, 20_000, 2_000, 40_000, 80_000], [far, 30_000, 3_000, 40_000, 120_000], [null, 3_000, null, 2_000, 6_000], [far, 7_000, null, 4_000, 28_000]
    ]);
    // the batch moves name what was chosen; the expired and the untouched rest stay
    expect(db.prepare("SELECT batch_id, qty_milli FROM stock_batch_moves WHERE source_type = 'sale' AND source_id = ? ORDER BY id").all(done.invoiceId).map((m) => [(m as { batch_id: string }).batch_id, Number((m as { qty_milli: number }).qty_milli)]))
      .toEqual([[near, -20_000], [far, -30_000], [far, -7_000]]);
    expect(held(mainId)).toEqual({ OLD: 20_000, NEAR: 80_000, FAR: 463_000 });
  });

  it('delivers a line with no batch chosen as before: earliest expiry first, never the expired one', async () => {
    const o = await approved([{ itemId: medId, qtyMilli: 110_000, unitPrice: 4_000 }]);
    const done = await ok(office, 'POST', `/api/wholesale/orders/${o.id}/deliver`, {}) as Order;
    expect((await invoiceLines(done)).map((l) => [l.batchId, l.qtyMilli])).toEqual([[null, 110_000]]);
    expect(held(mainId)).toEqual({ OLD: 20_000, FAR: 490_000 });
  });

  it('refuses batches that do not add up to the line, in quantity or in amount, and says which line of the order', async () => {
    // 3 at 333 is 999; as 1.5 and 1.5 it would be 500 and 500
    const o = await approved([{ itemId: medId, unit: 'carton', unitQtyMilli: 5_000, unitPrice: 40_000 }, { itemId: medId, qtyMilli: 3_000, unitPrice: 333 }]);
    const deliver = (batches: object[]) => call(office, 'POST', `/api/wholesale/orders/${o.id}/deliver`, { batches });
    const before = books();
    const refused = async (batches: object[], detail: object) => {
      const r = await deliver(batches);
      expect(r.statusCode, r.body).toBe(400);
      expect(r.json().details).toEqual([expect.objectContaining(detail)]);
      expect(books()).toEqual(before);
    };
    await refused([{ lineNo: 1, picks: [{ batchId: near, qtyMilli: 2_000 }, { batchId: far, qtyMilli: 2_000 }] }], { code: 'ws_batch_qty_mismatch', line: 1, itemId: medId });
    await refused([{ lineNo: 1, picks: [{ batchId: far, qtyMilli: 50_000 }] }], { code: 'ws_batch_qty_mismatch', line: 1 });
    await refused([{ lineNo: 2, picks: [{ batchId: near, qtyMilli: 1_500 }, { batchId: far, qtyMilli: 1_500 }] }], { code: 'ws_batch_split_amount', line: 2 });
    // a line the order does not have, or named twice
    await refused([{ lineNo: 3, picks: [{ batchId: far, qtyMilli: 1_000 }] }], { code: 'batch_invalid', line: 3 });
    await refused([{ lineNo: 2, picks: [{ batchId: far, qtyMilli: 3_000 }] }, { lineNo: 2, picks: [{ batchId: near, qtyMilli: 3_000 }] }], { code: 'batch_invalid', line: 2 });
    // what posting refuses names the order's line, not the invoice's (line 1 is two lines there)
    const split = { lineNo: 1, picks: [{ batchId: near, qtyMilli: 2_000 }, { batchId: far, qtyMilli: 3_000 }] };
    await refused([split, { lineNo: 2, picks: [{ batchId: 'not-a-batch', qtyMilli: 3_000 }] }], { code: 'batch_invalid', line: 2 });
    await refused([split, { lineNo: 2, picks: [{ batchId: old, qtyMilli: 3_000 }] }], { code: 'batch_expired', line: 2 });
    // nothing to say yes to in the body: a field it does not know is refused
    expect((await call(office, 'POST', `/api/wholesale/orders/${o.id}/deliver`, { batches: [], allowExpired: true })).statusCode).toBe(400);
    expect((await ok(office, 'GET', `/api/wholesale/orders/${o.id}`)).status).toBe('approved');
  });

  it('does not deliver a batch on hold, chosen or not', async () => {
    db.prepare('UPDATE item_batches SET held_at = ?, held_by = ?, hold_reason = ? WHERE id = ?').run('2026-11-19T08:00:00.000Z', 'Mer', 'a question about it', far);
    const o = await approved([{ itemId: medId, qtyMilli: 150_000, unitPrice: 4_000 }]);
    const chosen = await call(office, 'POST', `/api/wholesale/orders/${o.id}/deliver`, { batches: [{ lineNo: 1, picks: [{ batchId: near, qtyMilli: 100_000 }, { batchId: far, qtyMilli: 50_000 }] }] });
    expect(chosen.statusCode, chosen.body).toBe(400);
    expect(chosen.json().details).toEqual([expect.objectContaining({ code: 'batch_held', line: 1 })]);
    const automatic = await call(office, 'POST', `/api/wholesale/orders/${o.id}/deliver`, {});
    expect(automatic.json().details).toEqual([expect.objectContaining({ code: 'batch_held', line: 1 })]);
    expect((await ok(office, 'GET', `/api/wholesale/orders/${o.id}`)).status).toBe('approved');
    expect(held(mainId)).toEqual({ OLD: 20_000, NEAR: 100_000, FAR: 500_000 });
  });

  it('takes a free quantity as a line at price 0, from the order to the invoice', async () => {
    const lines = [{ itemId: medId, qtyMilli: 10_000, unitPrice: 4_000 }, { itemId: medId, qtyMilli: 2_000, unitPrice: 0 }];
    const o = await approved(lines);
    expect(o.total).toBe(40_000);
    expect(o.lines.map((l) => [l.unitPrice, l.amount])).toEqual([[4_000, 40_000], [0, 0]]);
    // the free boxes may come from another batch than the paid ones
    const done = await ok(office, 'POST', `/api/wholesale/orders/${o.id}/deliver`, { batches: [{ lineNo: 2, picks: [{ batchId: far, qtyMilli: 1_000 }, { batchId: near, qtyMilli: 1_000 }] }] }) as Order;
    expect((await invoiceLines(done)).map((l) => [l.batchId, l.qtyMilli, l.unitPrice, l.amount])).toEqual([[null, 10_000, 4_000, 40_000], [far, 1_000, 0, 0], [near, 1_000, 0, 0]]);
    expect(held(mainId)).toEqual({ OLD: 20_000, NEAR: 89_000, FAR: 499_000 });
    expect((await ok(admin, 'GET', `/api/parties/${shopB}`)).balance).toBe(40_000);
    // an order that only gives things away is no order
    const free = await call(office, 'POST', '/api/wholesale/orders', { partyId: shopB, date: '2026-11-20', currency: 'IQD', rateX100: 100, warehouseId: mainId, lines: [lines[1]] });
    expect(free.statusCode).toBe(400);
    expect(free.json().details).toEqual([expect.objectContaining({ code: 'total_invalid' })]);
  });

  it('says how the customer’s licence stands, and changes nothing while the company does not ask for one', async () => {
    const o = await approved([{ itemId: medId, qtyMilli: 1_000, unitPrice: 4_000 }]);
    expect(o).toMatchObject({ licence: 'missing', partyLicenceNo: null, partyLicenceExpiry: null, status: 'approved' });
    expect((await ok(office, 'POST', `/api/wholesale/orders/${o.id}/deliver`, {})).status).toBe('delivered');
    const licence = db.prepare('UPDATE parties SET licence_no = ?, licence_expiry = ? WHERE id = ?');
    licence.run('PH-1207', '2026-11-25', shopB);
    const o2 = await medOrder([{ itemId: medId, qtyMilli: 1_000, unitPrice: 4_000 }]);
    expect(o2).toMatchObject({ licence: 'ok', partyLicenceNo: 'PH-1207', partyLicenceExpiry: '2026-11-25' });
    // the order waits past the licence's last day: it is looked at as it is now, while a delivered one keeps its own date
    vi.setSystemTime(new Date('2026-11-26T09:00:00Z'));
    office = await signIn('nina', 'nina-pass-123');
    expect((await ok(office, 'GET', `/api/wholesale/orders/${o2.id}`)).licence).toBe('ended');
    expect((await ok(office, 'GET', `/api/wholesale/orders/${o.id}`)).licence).toBe('ok');
  });

  it('refuses the approval of a customer with no licence recorded when the company asks for one, and passes once it is', async () => {
    await ok(admin, 'PUT', '/api/medicine/settings', { licencePolicy: 'block' });
    const o = await medOrder([{ itemId: medId, qtyMilli: 1_000, unitPrice: 4_000 }]);
    const approve = (h: Record<string, string>, body: object = {}) => call(h, 'POST', `/api/wholesale/orders/${o.id}/approve`, body);
    const refused = await approve(office);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json()).toMatchObject({ error: 'customer_licence_blocked', details: { reason: 'missing' } });
    // there is no override for it, not even an admin's
    expect((await approve(admin, { override: { reason: 'Owner said yes' } })).json().error).toBe('customer_licence_blocked');
    const licence = db.prepare('UPDATE parties SET licence_no = ?, licence_expiry = ? WHERE id = ?');
    licence.run('PH-1207', '2026-11-19', shopB);
    expect((await approve(office)).json()).toMatchObject({ error: 'customer_licence_blocked', details: { reason: 'ended', expiry: '2026-11-19' } });
    expect((await ok(office, 'GET', `/api/wholesale/orders/${o.id}`)).status).toBe('draft');
    licence.run('PH-1207', '2026-11-20', shopB);
    expect((await approve(office)).json()).toMatchObject({ status: 'approved', licence: 'ok' });
    // looked at again when it is delivered (posting the sale does that)
    licence.run(null, null, shopB);
    const late = await call(office, 'POST', `/api/wholesale/orders/${o.id}/deliver`, {});
    expect(late.statusCode, late.body).toBe(409);
    expect(late.json().error).toBe('customer_licence_blocked');
    // a warning lets it through and is in the log, with no licence number
    await ok(admin, 'PUT', '/api/medicine/settings', { licencePolicy: 'warn' });
    const o2 = await medOrder([{ itemId: medId, qtyMilli: 1_000, unitPrice: 4_000 }]);
    expect((await ok(office, 'POST', `/api/wholesale/orders/${o2.id}/approve`, {})).status).toBe('approved');
    const noted = db.prepare("SELECT details FROM audit_log WHERE action = 'approve' AND entity = 'ws_order' AND entity_id = ?").get(o2.id) as { details: string };
    expect(JSON.parse(noted.details)).toEqual({ limitCheck: 'ok', licence: 'warn' });
  });
});
