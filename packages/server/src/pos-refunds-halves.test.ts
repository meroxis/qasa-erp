import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.ts';
import { openDatabase, type Db } from './db.ts';
import { getShift, shiftInvoiceIds } from './pos.ts';

// on a database server (QASA_TEST_DB) the figures are checked, not SQLite's own way of reading
const onServer = !!process.env.QASA_TEST_DB;

// The cash a shift paid back is read as two halves that share no return (pos.ts refundsOf): the returns kept for the
// shift, and the returns kept for no shift, by the safe and the time. Asked as one question it read every invoice of
// the company at every till sale. Both ways must name the same money, to the dinar, for every shift.

let db: Db;
let app: FastifyInstance;
let warehouseId: string;
let teaId: string;
const headers = { 'x-qasa-user': encodeURIComponent('Mer'), 'x-qasa-client': '1' };
const post = (url: string, body: unknown = {}) => app.inject({ method: 'POST', url, payload: body as object, headers });
const get = (url: string) => app.inject({ url, headers });

beforeEach(async () => {
  db = openDatabase(':memory:');
  app = buildApp(db);
  warehouseId = (await get('/api/warehouses')).json()[0].id;
  teaId = (await post('/api/items', { code: 'TEA', name: { ar: 'شاي', en: 'Tea', ku: 'چا' }, unit: 'piece', salePrice: 2_500, saleCurrency: 'IQD' })).json().id;
  const doc = await post('/api/stock-docs', { kind: 'opening', date: '2026-01-01', warehouseId, counterAccountCode: '21', lines: [{ itemId: teaId, qtyMilli: 500_000, unitCost: 1_500 }] });
  expect((await post(`/api/stock-docs/${doc.json().id}/post`)).statusCode).toBe(200);
});
afterEach(async () => { await app.close(); db.close(); });

/** The same money asked the way it was before: every return shiftReturnsWhere names (through shiftInvoiceIds), its credits to its safe. */
function asOneQuestion(shiftId: string): { IQD: number; USD: number } {
  const out = { IQD: 0, USD: 0 };
  for (const id of shiftInvoiceIds(db, shiftId)) {
    const r = db.prepare(`SELECT i.currency, COALESCE(SUM(l.credit - l.debit), 0) AS total FROM invoices i
                          JOIN entry_lines l ON l.entry_id = i.entry_id AND l.account_code = i.cash_account
                          WHERE i.id = ? AND i.kind = 'sale_return' GROUP BY i.currency`).get(id) as { currency: 'IQD' | 'USD'; total: number } | undefined;
    if (r) out[r.currency] += Number(r.total);
  }
  return out;
}

const open = (register: string, extra: object = {}) => post('/api/pos/shifts', { register, cashAccountCode: '1811', warehouseId, openingCash: 10_000, ...extra });
const sell = async (shiftId: string, qty: number, more: object = {}) =>
  (await post(`/api/pos/shifts/${shiftId}/sales`, { currency: 'IQD', lines: [{ itemId: teaId, qtyMilli: qty * 1000, unitPrice: 2_500 }], ...more })).json().invoice as { id: string; date: string };
const giveBack = async (invoice: { id: string; date: string }, qty: number) => {
  const res = await post(`/api/invoices/${invoice.id}/returns`, { date: invoice.date, payment: 'cash', cashAccountCode: '1811', lines: [{ lineNo: 1, qtyMilli: qty * 1000 }] });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
};

describe('the cash a shift paid back', () => {
  it('is the same money as when it was asked in one question, for shifts that share a safe and returns kept or not', async () => {
    const first = (await open('Counter 1')).json();
    const a = await sell(first.id, 8);
    const b = await sell(first.id, 6);
    await giveBack(a, 1);
    // a return from before returns were kept for their shift: it goes by the safe and the time
    const old = await giveBack(a, 2);
    db.prepare('DELETE FROM pos_shift_refunds WHERE invoice_id = ?').run(old);
    // a second till opens on the same safe; what is paid back after that leaves its drawer
    db.prepare('UPDATE pos_shifts SET opened_at = ? WHERE id = ?').run('2020-01-01T08:00:00.000Z', first.id);
    const second = (await open('Counter 2')).json();
    const c = await sell(second.id, 5);
    await giveBack(c, 2);
    const unkept = await giveBack(b, 3);
    db.prepare('DELETE FROM pos_shift_refunds WHERE invoice_id = ?').run(unkept);
    // a return posted then cancelled counts in neither
    const cancelled = await giveBack(b, 1);
    const cancel = await post(`/api/invoices/${cancelled}/cancel`, {});
    expect(cancel.statusCode, cancel.body).toBe(200);

    for (const id of [first.id, second.id]) {
      const refunds = getShift(db, id).refunds;
      expect(refunds, id).toEqual(asOneQuestion(id));
      expect((await get(`/api/pos/shifts/${id}`)).json().refunds).toEqual(refunds);
    }
    const all = getShift(db, first.id).refunds.IQD + getShift(db, second.id).refunds.IQD;
    // every return still posted is on exactly one of the two drawers: 1 + 2 + 2 + 3 teas at 2,500
    expect(all).toBe(8 * 2_500);
    expect(getShift(db, first.id).refunds.IQD).toBeGreaterThan(0);
    expect(getShift(db, second.id).refunds.IQD).toBeGreaterThan(0);

    // closed: the second till's money stays its own, later returns are the first one's again
    expect((await post(`/api/pos/shifts/${second.id}/close`, { countedCash: 0 })).statusCode).toBe(200);
    await giveBack(c, 1);
    for (const id of [first.id, second.id]) expect(getShift(db, id).refunds, id).toEqual(asOneQuestion(id));
    expect(getShift(db, first.id).refunds.IQD + getShift(db, second.id).refunds.IQD).toBe(9 * 2_500);
  });

  it('is nothing for a shift that paid nothing back, and for a safe no shift is on', async () => {
    const shift = (await open('Counter 1')).json();
    await sell(shift.id, 2);
    expect(getShift(db, shift.id).refunds).toEqual({ IQD: 0, USD: 0 });
    expect(asOneQuestion(shift.id)).toEqual({ IQD: 0, USD: 0 });
  });
});

describe('what a shift expects, on a big company', () => {
  it('reads the lines of the few documents it names, never every line its safe ever had', async () => {
    const shift = (await open('Counter 1')).json();
    const sold = await sell(shift.id, 6);
    await giveBack(sold, 1);
    // another document on the safe while the shift is open: a supplier paid in cash out of the drawer
    const supplier = (await post('/api/parties', { type: 'supplier', name: 'Las' })).json().id as string;
    const bought = await post('/api/invoices', {
      kind: 'purchase', date: sold.date, partyId: supplier, warehouseId, currency: 'IQD', rateX100: 100, payment: 'cash', cashAccountCode: '1811', discount: 0,
      lines: [{ itemId: teaId, qtyMilli: 2000, unitPrice: 1_500 }]
    });
    expect(bought.statusCode, bought.body).toBe(201);
    expect((await post(`/api/invoices/${bought.json().id}/post`)).statusCode).toBe(200);

    const asked: string[] = [];
    const watched: Db = { exec: (sql) => db.exec(sql), prepare: (sql) => { asked.push(sql); return db.prepare(sql); }, close: () => undefined };
    const view = getShift(watched, shift.id);
    expect(view.refunds).toEqual({ IQD: 2_500, USD: 0 });
    expect(view.cashMoves.out).toEqual({ IQD: 3_000, USD: 0 });
    expect(view.expected).toEqual({ IQD: 10_000 + 6 * 2_500 - 2_500 - 3_000, USD: 0 });
    // how the database goes about each question (it has no figures about the tables, so a small company's way is a big one's)
    const onLines = asked.filter((sql) => /\bentry_lines\b/.test(sql));
    expect(onLines.length).toBeGreaterThanOrEqual(4);
    if (onServer) return;
    for (const sql of onLines) {
      const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...Array.from({ length: (sql.match(/\?/g) ?? []).length }, () => 'x')) as { detail: string }[]).map((r) => r.detail);
      expect(plan.filter((step) => /entry_lines_account|SCAN (l|entry_lines)\b/.test(step)), sql.replace(/\s+/g, ' ').slice(0, 160)).toEqual([]);
    }
  });
});
