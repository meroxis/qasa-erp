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

// The other documents on a shift's safe are asked for in two halves too (pos.ts cashMovesOf): those with their time of
// approval, found through an index, and any old one without it. Every document must be named as the one question named
// it: the same ones, in the same order, with the same money.
describe('the other documents that moved a shift\'s cash', () => {
  const ok = async (res: ReturnType<typeof post>) => { const r = await res; expect(r.statusCode, r.body).toBeLessThan(300); return r.json(); };
  const approve = async (id: string) => { await ok(post(`/api/entries/${id}/check`)); await ok(post(`/api/entries/${id}/approve`)); };
  const voucher = async (date: string, kind: 'receipt' | 'payment', amount: number, more: object = {}) => (await ok(post('/api/vouchers', {
    kind, date, cashAccountCode: '1811', description: kind === 'payment' ? 'Shop rent' : 'Debt collected', currency: 'IQD', rateX100: 100,
    items: [{ accountCode: kind === 'payment' ? '33' : '42', amount }], ...more
  }))).id as string;
  /** left by an old version (or a program outside the app) approved, with no time of approval */
  const approvedWithoutTime = (id: string, preparedAt: string) =>
    db.prepare("UPDATE entries SET status = 'approved', approved_at = NULL, approved_by = 'Mer', prepared_at = ? WHERE id = ?").run(preparedAt, id);

  /** The documents asked for the way they were before, in one question by the first of the two times that is there. */
  function documentsOnce(shiftId: string): { id: string; at: string; currency: string; amount: number }[] {
    const s = db.prepare('SELECT cash_account, opened_at, closed_at FROM pos_shifts WHERE id = ?').get(shiftId) as { cash_account: string; opened_at: string; closed_at: string | null };
    const rows = db.prepare(`SELECT e.id, e.approved_at, e.prepared_at, e.currency, SUM(l.debit - l.credit) AS amount
                             FROM entries e JOIN entry_lines l ON l.entry_id = e.id AND l.account_code = ?
                             WHERE e.status = 'approved' AND e.type NOT IN ('sale', 'sale_return')
                               AND NOT EXISTS (SELECT 1 FROM entries o WHERE o.id = e.reverses_id AND o.type IN ('sale', 'sale_return'))
                               AND COALESCE(e.approved_at, e.prepared_at) >= ? AND COALESCE(e.approved_at, e.prepared_at) <= ?
                             GROUP BY e.id, e.approved_at, e.prepared_at, e.currency
                             ORDER BY COALESCE(e.approved_at, e.prepared_at), e.id`)
      .all(s.cash_account, s.opened_at, s.closed_at ?? '9999') as { id: string; approved_at: string | null; prepared_at: string; currency: string; amount: number }[];
    return rows.map((r) => ({ id: r.id, at: r.approved_at ?? r.prepared_at, currency: r.currency, amount: Number(r.amount) }));
  }
  const named = (shiftId: string) => getShift(db, shiftId).cashMoves.lines.map((l) => ({ id: l.entryId, at: l.at, currency: l.currency, amount: l.amount }));

  it('are the same ones, in the same order and with the same money, as when they were asked for in one question', async () => {
    const shift = (await open('Counter 1')).json();
    const sold = await sell(shift.id, 6);
    await giveBack(sold, 1);
    const openedAt = (db.prepare('SELECT opened_at FROM pos_shifts WHERE id = ?').get(shift.id) as { opened_at: string }).opened_at;
    const before = (minutes: number) => new Date(Date.parse(openedAt) - minutes * 60_000).toISOString();

    const rent = await voucher(sold.date, 'payment', 5_000);
    await approve(rent);
    // a journal entry on the safe, and one that never touches it
    const journal = async (debit: string, credit: string, amount: number) => {
      const id = (await ok(post('/api/entries', {
        date: sold.date, description: 'Cash from the owner', currency: 'IQD', rateX100: 100,
        lines: [{ accountCode: debit, debit: amount, credit: 0 }, { accountCode: credit, debit: 0, credit: amount }]
      }))).id as string;
      await approve(id);
      return id;
    };
    const owner = await journal('1811', '21', 40_000);
    const elsewhere = await journal('33', '21', 7_000);
    // a payment reversed: its money comes back
    const back = (await ok(post(`/api/entries/${rent}/reverse`))).id as string;
    const dollars = await voucher(sold.date, 'payment', 2_000, { currency: 'USD', rateX100: 142_000 });
    await approve(dollars);
    // approved with no time of approval: one written while the shift was open, one before it
    const old = await voucher(sold.date, 'receipt', 9_000);
    approvedWithoutTime(old, openedAt);
    const older = await voucher(sold.date, 'receipt', 800);
    approvedWithoutTime(older, before(5));
    // written before the shift was opened and approved in it: on it. Still a draft: no money yet
    const waited = await voucher(sold.date, 'payment', 1_250);
    db.prepare('UPDATE entries SET prepared_at = ? WHERE id = ?').run(before(60), waited);
    await approve(waited);
    const late = await voucher(sold.date, 'payment', 3_000);

    const moves = getShift(db, shift.id).cashMoves;
    expect(named(shift.id)).toEqual(documentsOnce(shift.id));
    expect(moves.lines.map((l) => l.entryId).sort()).toEqual([rent, owner, back, dollars, old, waited].sort());
    expect(moves.lines.find((l) => l.entryId === old)!.at).toBe(openedAt);
    expect(moves.lines.map((l) => l.entryId)).not.toContain(elsewhere);
    expect([moves.in, moves.out, moves.count]).toEqual([{ IQD: 40_000 + 5_000 + 9_000, USD: 0 }, { IQD: 5_000 + 1_250, USD: 2_000 }, 6]);

    // closed: the same documents, and one approved after it is on the next shift only
    expect((await post(`/api/pos/shifts/${shift.id}/close`, { countedCash: 0 })).statusCode).toBe(200);
    await new Promise((done) => setTimeout(done, 5));
    const next = (await open('Counter 1')).json();
    await approve(late);
    expect(getShift(db, shift.id).cashMoves).toEqual(moves);
    expect(named(shift.id)).toEqual(documentsOnce(shift.id));
    expect(named(next.id)).toEqual(documentsOnce(next.id));
    expect(getShift(db, next.id).cashMoves).toMatchObject({ in: { IQD: 0, USD: 0 }, out: { IQD: 3_000, USD: 0 }, count: 1 });
  });

  it('are found through the index on when they were approved, never by reading every approved document', async (ctx) => {
    if (onServer) return ctx.skip('SQLite\'s own way of reading');
    // (company file version 24 brings both indexes: a file without them fails here, it is not passed over)
    const indexes = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as { name: string }[]).map((r) => r.name);
    expect(indexes).toEqual(expect.arrayContaining(['entries_status_approved', 'pos_shifts_cash_opened']));
    const shift = (await open('Counter 1')).json();
    const asked: string[] = [];
    const watched: Db = { exec: (sql) => db.exec(sql), prepare: (sql) => { asked.push(sql); return db.prepare(sql); }, close: () => undefined };
    const planOf = (sql: string) => (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...Array.from({ length: (sql.match(/\?/g) ?? []).length }, () => 'x')) as { detail: string }[]).map((r) => r.detail);
    const plans = () => {
      asked.length = 0;
      getShift(watched, shift.id);
      const onEntries = asked.filter((sql) => /\bFROM entries e\b/.test(sql));
      expect(onEntries).toHaveLength(2);
      // whether a newer shift was on the same safe is asked again for every invoice of the shift's time
      const onShifts = asked.filter((sql) => /\bFROM pos_shifts o\b/.test(sql));
      expect(onShifts.length).toBeGreaterThan(0);
      for (const sql of onShifts) {
        const steps = planOf(sql).filter((step) => /^(SEARCH|SCAN) o\b/.test(step));
        expect(steps.length, sql).toBeGreaterThan(0);
        for (const step of steps) expect(step).toContain('INDEX pos_shifts_cash_opened (cash_account=?');
      }
      return onEntries.map(planOf);
    };
    // an open shift has no upper limit of time, a closed one has
    const seen = plans();
    expect((await post(`/api/pos/shifts/${shift.id}/close`, { countedCash: 0 })).statusCode).toBe(200);
    for (const plan of [...seen, ...plans()]) {
      expect(plan.filter((step) => /INDEX entries_status_approved \(status=\? AND approved_at/.test(step)), plan.join(' | ')).toHaveLength(1);
      expect(plan.filter((step) => /INDEX (entries_status|entries_status_date) |SCAN e\b/.test(step)), plan.join(' | ')).toEqual([]);
    }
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
