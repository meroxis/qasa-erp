import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.ts';
import { openDatabase, type Db } from './db.ts';
import { AppError } from './errors.ts';
import { createInvoice, postInvoice } from './invoices.ts';
import { controlledLines } from './medicine-rules.ts';
import { writeSetting } from './settings.ts';

// 2.1: what a company that sells medicines checks as a sale is posted, whatever way the sale reaches the server: the
// invoice screen, the till (live, kept while offline, sent twice), an order posted by the server itself, a return and
// a cancel. The customer's licence, who a controlled medicine goes to, and stock that is on hold.

let db: Db;
let app: FastifyInstance;
let warehouseId: string;
let supplierId: string;
/** a controlled medicine and a plain one, both kept by batch */
let ctrl: string;
let plain: string;

type H = Record<string, string>;
const owner: H = { 'x-qasa-client': '1', 'x-qasa-user': encodeURIComponent('Mer') };
const call = (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown, h: H = owner) =>
  app.inject({ method, url, headers: h, ...(body !== undefined ? { payload: body as object } : {}) });
const ok = async (method: 'POST' | 'PUT', url: string, body: unknown = {}, h: H = owner) => {
  const r = await call(method, url, body, h);
  expect(r.statusCode, `${url} ${r.body}`).toBeLessThan(300);
  return r.json();
};
const audits = (action: string) => (db.prepare('SELECT user, entity, entity_id, details FROM audit_log WHERE action = ? ORDER BY id').all(action) as
  { user: string; entity: string; entity_id: string; details: string }[]).map((r) => ({ user: r.user, entity: r.entity, id: r.entity_id, ...JSON.parse(r.details) as Record<string, unknown> }));
const logRows = () => db.prepare('SELECT invoice_id, line_no, patient, prescriber, prescription_no, rx_seen, party_licence, recorded_by FROM pharma_controlled_log ORDER BY invoice_id, line_no').all() as
  { invoice_id: string; line_no: number; patient: string; prescriber: string; prescription_no: string; rx_seen: number; party_licence: string | null; recorded_by: string }[];

async function medicine(code: string, controlled: boolean): Promise<string> {
  const id = (await ok('POST', '/api/items', { code, name: { ar: code, en: code, ku: code }, unit: 'box', salePrice: 5_000, saleCurrency: 'IQD', trackBatches: true, trackExpiry: true })).id as string;
  db.prepare(`INSERT INTO pharma_details (item_id, generic_name, generic_key, form, strength, manufacturer, rx_only, controlled, shelf, updated_at)
              VALUES (?, ?, ?, 'tablet', '', '', 1, ?, '', ?)`).run(id, code, code.toLowerCase(), controlled ? 1 : 0, new Date().toISOString());
  return id;
}

async function buy(itemId: string, qtyMilli: number, batchNo: string, expiry = '2099-01-31'): Promise<void> {
  const d = await ok('POST', '/api/invoices', {
    kind: 'purchase', date: '2026-10-01', partyId: supplierId, warehouseId, currency: 'IQD', rateX100: 100, payment: 'credit', discount: 0,
    lines: [{ itemId, qtyMilli, unitPrice: 3_000, batchNo, expiry }]
  });
  await ok('POST', `/api/invoices/${d.id}/post`);
}

const customer = async (name: string, licenceNo?: string, licenceExpiry?: string): Promise<string> =>
  (await ok('POST', '/api/parties', { type: 'customer', name, ...(licenceNo ? { licenceNo } : {}), ...(licenceExpiry ? { licenceExpiry } : {}) })).id as string;

type Line = { itemId: string; qtyMilli: number; unitPrice: number; batchId?: string };
const box = (itemId: string, qty = 1, unitPrice = 5_000): Line => ({ itemId, qtyMilli: qty * 1000, unitPrice });

/** A draft sale as the invoice screen saves it (dated 5 October 2026). */
async function draft(partyId: string | null, lines: Line[]): Promise<string> {
  return (await ok('POST', '/api/invoices', {
    kind: 'sale', date: '2026-10-05', ...(partyId ? { partyId } : {}), warehouseId, currency: 'IQD', rateX100: 100,
    ...(partyId ? { payment: 'credit' } : { payment: 'cash', cashAccountCode: '1811' }), discount: 0, lines
  })).id as string;
}
const post = (id: string, body: object = {}, h: H = owner) => call('POST', `/api/invoices/${id}/post`, body, h);
const sellTo = async (partyId: string | null, lines: Line[], body: object = {}) => post(await draft(partyId, lines), body);
const statusOf = (id: string) => (db.prepare('SELECT status FROM invoices WHERE id = ?').get(id) as { status: string }).status;
const rules = (patch: object) => ok('PUT', '/api/medicine/settings', patch);

const openShift = async (): Promise<string> => (await ok('POST', '/api/pos/shifts', { register: 'C1', cashAccountCode: '1811', warehouseId, openingCash: 0 })).id as string;
let receipt = 0;
/** the stamp a cut-off till puts on a sale it kept */
const stamp = (reference = `OFF-C1-${String(++receipt).padStart(4, '0')}`) => {
  const soldAt = new Date().toISOString();
  return { reference, soldAt, soldOn: soldAt.slice(0, 10) };
};
const till = (shiftId: string, body: object, h: H = owner) => call('POST', `/api/pos/shifts/${shiftId}/sales`, { currency: 'IQD', discount: 0, ...body }, h);

const batchId = (itemId: string, number: string) => (db.prepare('SELECT id FROM item_batches WHERE item_id = ? AND number = ?').get(itemId, number) as { id: string }).id;
/** puts a batch on hold as the hold does (the hold's own rules are tested with it) */
const hold = (itemId: string, number: string, at = new Date().toISOString()) =>
  db.prepare('UPDATE item_batches SET held_at = ?, held_by = ?, hold_reason = ? WHERE id = ?').run(at, 'Raz', 'recall', batchId(itemId, number));
const batchLeft = (itemId: string, number: string) => Number((db.prepare('SELECT COALESCE(SUM(qty_milli), 0) AS q FROM stock_batch_moves WHERE batch_id = ?').get(batchId(itemId, number)) as { q: number }).q);
/** a supervisor's approval of a kept receipt, as the PIN window leaves it (given at `at`) */
const approve = (shiftId: string, reference: string, amount: number, at = new Date().toISOString()) =>
  db.prepare(`INSERT INTO till_approvals (id, shift_id, action, approver, cashier, subject, amount, created_at, expires_at)
              VALUES (?, ?, 'offline_sale', 'Las', 'Mer', ?, ?, ?, ?)`).run(randomUUID(), shiftId, reference, amount, at, new Date(Date.now() + 3_600_000).toISOString());

beforeEach(async () => {
  receipt = 0;
  db = openDatabase(':memory:');
  app = buildApp(db);
  // the trial: the pharmacy pack is in the plan
  await ok('POST', '/api/plan/trial');
  warehouseId = (await call('GET', '/api/warehouses')).json()[0].id;
  supplierId = (await ok('POST', '/api/parties', { type: 'supplier', name: 'Las' })).id;
  ctrl = await medicine('TRM', true);
  plain = await medicine('AMX', false);
  await buy(ctrl, 40_000, 'T1');
  await buy(plain, 40_000, 'A1');
});

afterEach(async () => {
  await app.close();
  db.close();
});

describe('the customer\'s licence when a sale is posted', () => {
  it('is not looked at until the company asks for it', async () => {
    const res = await sellTo(await customer('Raz'), [box(plain)]);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ status: 'posted', partyLicenceNo: null, partyLicenceExpiry: null });
    expect(audits('licence_warning')).toEqual([]);
  });

  it('under "warn": the sale is posted and written down, for a licence that is missing and for one past its last day; a good one leaves no trace', async () => {
    await rules({ licencePolicy: 'warn' });
    const none = await customer('Raz');
    const ended = await customer('Las', 'PH-1', '2026-10-04');
    const good = await customer('Mer', 'PH-2', '2026-10-05');
    const a = await sellTo(none, [box(plain)]);
    const b = await sellTo(ended, [box(plain)]);
    const c = await sellTo(good, [box(plain)]);
    for (const r of [a, b, c]) expect(r.statusCode, r.body).toBe(200);
    // (the licence counts through its last day)
    expect(c.json()).toMatchObject({ partyLicenceNo: 'PH-2', partyLicenceExpiry: '2026-10-05' });
    expect(audits('licence_warning')).toEqual([
      { user: 'Mer', entity: 'invoice', id: a.json().id, number: a.json().number, partyId: none, reason: 'missing' },
      { user: 'Mer', entity: 'invoice', id: b.json().id, number: b.json().number, partyId: ended, reason: 'ended', expiry: '2026-10-04' }
    ]);
    // the licence number itself is in no audit entry of the sale
    expect(JSON.stringify(audits('licence_warning'))).not.toContain('PH-1');
  });

  it('under "block": refused with what is wrong (missing, ended, no customer on an invoice), nothing is posted, and it posts once the licence is recorded', async () => {
    await rules({ licencePolicy: 'block' });
    const raz = await customer('Raz');
    const las = await customer('Las', 'PH-1', '2026-10-04');
    const first = await draft(raz, [box(plain)]);
    const missing = await post(first);
    expect(missing.statusCode).toBe(409);
    expect(missing.json()).toMatchObject({ error: 'customer_licence_blocked', details: { reason: 'missing' } });
    const ended = await sellTo(las, [box(plain)]);
    expect(ended.json()).toMatchObject({ error: 'customer_licence_blocked', details: { reason: 'ended', expiry: '2026-10-04' } });
    // a document of the invoice screen with no customer is held to the rule too
    const nobody = await sellTo(null, [box(plain)]);
    expect(nobody.json()).toMatchObject({ error: 'customer_licence_blocked', details: { reason: 'no_customer' } });
    expect(statusOf(first)).toBe('draft');
    expect(batchLeft(plain, 'A1')).toBe(40_000);
    // the licence is typed on the customer's card: the same draft posts, with nothing to warn about
    await ok('PUT', `/api/parties/${raz}`, { name: 'Raz', licenceNo: 'PH-9', licenceExpiry: '2027-01-01' });
    const now = await post(first);
    expect(now.statusCode, now.body).toBe(200);
    expect(now.json()).toMatchObject({ status: 'posted', partyLicenceNo: 'PH-9' });
    expect(audits('licence_warning')).toEqual([]);
  });

  it('never stops a return or a cancel of a sale made before the rule', async () => {
    const raz = await customer('Raz');
    const sold = (await sellTo(raz, [box(plain, 4)])).json();
    const other = (await sellTo(raz, [box(plain, 1)])).json();
    await rules({ licencePolicy: 'block' });
    // a purchase names a supplier, who has no licence here: never looked at
    await buy(ctrl, 1_000, 'T2');
    const back = await call('POST', `/api/invoices/${sold.id}/returns`, { date: '2026-10-06', payment: 'credit', lines: [{ lineNo: 1, qtyMilli: 1000 }] });
    expect(back.statusCode, back.body).toBe(201);
    expect(back.json()).toMatchObject({ kind: 'sale_return', status: 'posted' });
    const cancelled = await call('POST', `/api/invoices/${other.id}/cancel`, { date: '2026-10-06' });
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    expect(batchLeft(plain, 'A1')).toBe(40_000 - 3_000);
  });

  it('at the till: a walk-in is never refused nor written down; a named customer is held to the rule; a sale a cut-off till kept is taken and written down', async () => {
    const shift = await openShift();
    const raz = await customer('Raz');
    for (const licencePolicy of ['warn', 'block'] as const) {
      await rules({ licencePolicy });
      const walkIn = await till(shift, { lines: [box(plain)] });
      expect(walkIn.statusCode, walkIn.body).toBe(201);
    }
    expect(audits('licence_warning')).toEqual([]);
    const named = await till(shift, { partyId: raz, lines: [box(plain)] });
    expect(named.statusCode).toBe(409);
    expect(named.json()).toMatchObject({ error: 'customer_licence_blocked', details: { reason: 'missing' } });
    // the same sale, made while the till was cut off: the goods are gone
    const kept = await till(shift, { partyId: raz, lines: [box(plain)], offline: stamp() });
    expect(kept.statusCode, kept.body).toBe(201);
    expect(audits('licence_warning')).toEqual([expect.objectContaining({ user: 'Mer', id: kept.json().invoice.id, partyId: raz, reason: 'missing', kept: true })]);
    // a kept sale with no customer: nothing to say
    expect((await till(shift, { lines: [box(plain)], offline: stamp() })).statusCode).toBe(201);
    expect(audits('licence_warning')).toHaveLength(1);
  });

  it('leaves a sale the server posts itself with no customer (a delivery order, a phone shop\'s sale) as a walk-in; one that names a customer is held to the rule', async () => {
    await rules({ licencePolicy: 'block' });
    const input = { kind: 'sale' as const, date: '2026-10-05', warehouseId, currency: 'IQD' as const, rateX100: 100, payment: 'cash' as const, cashAccountCode: '1811', discount: 0, lines: [box(plain)] };
    const d = createInvoice(db, input, 'Mer');
    expect(postInvoice(db, d.id, 'Mer').status).toBe('posted');
    const named = createInvoice(db, { ...input, partyId: await customer('Raz') }, 'Mer');
    let refused: AppError | null = null;
    try { postInvoice(db, named.id, 'Mer'); } catch (error) { if (error instanceof AppError) refused = error; else throw error; }
    expect(refused).toMatchObject({ status: 409, code: 'customer_licence_blocked', details: { reason: 'missing' } });
  });
});

describe('controlled medicines when a sale is posted', () => {
  const record = { patient: 'Las', prescriber: 'Raz', prescriptionNo: 'RX-77', rxSeen: true };

  it('under "warn": a sale with nobody named is posted and its line stays to be recorded, as before', async () => {
    const res = await sellTo(await customer('Raz'), [box(plain), box(ctrl)]);
    expect(res.statusCode, res.body).toBe(200);
    expect(logRows()).toEqual([]);
    expect(audits('controlled_missing')).toEqual([]);
    expect(controlledLines(db, [{ lineNo: 1, itemId: plain }, { lineNo: 2, itemId: ctrl }])).toEqual([2]);
  });

  it('writes the record with the sale: the row, its tick and its audit entry, only for the controlled line', async () => {
    const res = await sellTo(await customer('Raz'), [box(plain), box(ctrl)], {
      controlled: [{ lineNo: 2, ...record, patient: '  Las\u0007 ' }, { lineNo: 1, patient: 'Mer' }, { lineNo: 9, patient: 'Mer' }]
    });
    expect(res.statusCode, res.body).toBe(200);
    const id = res.json().id as string;
    expect(logRows()).toEqual([{ invoice_id: id, line_no: 2, patient: 'Las', prescriber: 'Raz', prescription_no: 'RX-77', rx_seen: 1, party_licence: null, recorded_by: 'Mer' }]);
    expect(audits('record')).toEqual([{
      user: 'Mer', entity: 'pharma_controlled', id: `${id}:2`, atSale: true,
      after: { patient: 'Las', prescriber: 'Raz', prescriptionNo: 'RX-77', notes: null, rxSeen: true, partyLicence: null }
    }]);
  });

  it('leaves no row when the posting fails', async () => {
    const id = await draft(await customer('Raz'), [box(ctrl, 41)]);
    const res = await post(id, { controlled: [{ lineNo: 1, ...record }] });
    expect(res.statusCode).toBe(400);
    expect(res.json().details).toEqual([expect.objectContaining({ code: 'stock_insufficient', line: 1 })]);
    expect(statusOf(id)).toBe('draft');
    expect(logRows()).toEqual([]);
    expect(audits('record')).toEqual([]);
  });

  it('under "block": a controlled line that names nobody refuses the sale, naming the line; with the patient it posts', async () => {
    await rules({ controlledPolicy: 'block' });
    const id = await draft(await customer('Raz'), [box(plain), box(ctrl)]);
    for (const body of [{}, { controlled: [{ lineNo: 2, patient: '   ', rxSeen: true }] }, { controlled: [{ lineNo: 1, patient: 'Las' }] }]) {
      const refused = await post(id, body);
      expect(refused.statusCode, refused.body).toBe(400);
      expect(refused.json().details).toEqual([expect.objectContaining({ code: 'ph_patient_required', line: 2, itemId: ctrl })]);
    }
    expect(statusOf(id)).toBe('draft');
    expect(logRows()).toEqual([]);
    const res = await post(id, { controlled: [{ lineNo: 2, patient: 'Las' }] });
    expect(res.statusCode, res.body).toBe(200);
    expect(logRows()).toEqual([expect.objectContaining({ line_no: 2, patient: 'Las', rx_seen: 0, party_licence: null })]);
  });

  it('a buyer with a licence number stands for the patient: the sale posts under "block" and the row keeps the number as it was that day', async () => {
    await rules({ controlledPolicy: 'block' });
    const pharmacy = await customer('Raz', 'PH-44', '2027-01-01');
    const res = await sellTo(pharmacy, [box(ctrl, 2)]);
    expect(res.statusCode, res.body).toBe(200);
    await ok('PUT', `/api/parties/${pharmacy}`, { name: 'Raz', licenceNo: 'PH-45' });
    expect(logRows()).toEqual([expect.objectContaining({ invoice_id: res.json().id, line_no: 1, patient: '', rx_seen: 0, party_licence: 'PH-44' })]);
  });

  it('"10 + 2": the free line written after its paid line takes that line\'s record, so both are in the register', async () => {
    await rules({ controlledPolicy: 'block' });
    const res = await sellTo(await customer('Raz'), [box(ctrl, 10), box(ctrl, 2, 0), box(plain)], { controlled: [{ lineNo: 1, ...record }] });
    expect(res.statusCode, res.body).toBe(200);
    expect(logRows().map((r) => [r.line_no, r.patient, r.rx_seen])).toEqual([[1, 'Las', 1], [2, 'Las', 1]]);
    // a free line on its own, with no paid line before it, is asked for like any other
    const alone = await sellTo(await customer('Mer'), [box(plain), box(ctrl, 1, 0)]);
    expect(alone.json().details).toEqual([expect.objectContaining({ code: 'ph_patient_required', line: 2 })]);
  });

  it('a wholesale order is delivered with the record of its own lines, also when a line comes from two batches', async () => {
    await rules({ controlledPolicy: 'block' });
    await buy(ctrl, 5_000, 'T2', '2098-01-31');
    const batches = db.prepare('SELECT id FROM item_batches WHERE item_id = ? ORDER BY number').all(ctrl).map((b) => (b as { id: string }).id);
    const order = await ok('POST', '/api/wholesale/orders', {
      partyId: await customer('Raz'), date: '2026-10-05', currency: 'IQD', rateX100: 100, warehouseId, lines: [box(ctrl, 6), box(plain), box(ctrl, 1, 0)]
    });
    await ok('POST', `/api/wholesale/orders/${order.id}/approve`);
    const picks = [{ lineNo: 1, picks: [{ batchId: batches[0], qtyMilli: 4_000 }, { batchId: batches[1], qtyMilli: 2_000 }] }];
    // nobody named: refused, by the order's own line, and nothing is written
    const refused = await call('POST', `/api/wholesale/orders/${order.id}/deliver`, { batches: picks });
    expect(refused.statusCode, refused.body).toBe(400);
    expect(refused.json().details[0]).toMatchObject({ code: 'ph_patient_required', line: 1, itemId: ctrl });
    expect(logRows()).toEqual([]);
    expect((await call('POST', `/api/wholesale/orders/${order.id}/deliver`, { controlled: [{ lineNo: 1, patient: 'x'.repeat(5_000) }] })).statusCode).toBe(400);

    const done = await ok('POST', `/api/wholesale/orders/${order.id}/deliver`, { batches: picks, controlled: [{ lineNo: 1, ...record }, { lineNo: 3, patient: 'Mer' }] });
    // the order's line 1 is lines 1 and 2 of the invoice, its line 3 is line 4
    expect(logRows().map((r) => [r.invoice_id, r.line_no, r.patient])).toEqual([[done.invoiceId, 1, 'Las'], [done.invoiceId, 2, 'Las'], [done.invoiceId, 4, 'Mer']]);
  });

  it('a shop’s delivery order is delivered with the record of its lines', async () => {
    await rules({ controlledPolicy: 'block' });
    await ok('POST', '/api/accounts', { parentCode: '181', code: '1812', name: { ar: 'Raz', en: 'Raz', ku: 'Raz' } });
    const driverId = (await ok('POST', '/api/delivery/drivers', { name: 'Raz', phone: '07701112233', cashAccount: '1812' })).id as string;
    const order = await ok('POST', '/api/delivery/orders', { customerName: 'Las', phone: '07501112233', address: 'Erbil', warehouseId, payment: 'cod', fee: 1_000, lines: [box(plain), box(ctrl)] });
    await ok('POST', `/api/delivery/orders/${order.id}/status`, { status: 'out', driverId });
    const deliver = (extra: object = {}) => call('POST', `/api/delivery/orders/${order.id}/status`, { status: 'delivered', ...extra });
    const refused = await deliver();
    expect(refused.statusCode, refused.body).toBe(400);
    expect(refused.json().details[0]).toMatchObject({ code: 'ph_patient_required', line: 2, itemId: ctrl });
    const done = await deliver({ controlled: [{ lineNo: 2, ...record }] });
    expect(done.statusCode, done.body).toBe(200);
    expect(logRows()).toEqual([expect.objectContaining({ invoice_id: done.json().invoiceId, line_no: 2, patient: 'Las', prescriber: 'Raz', rx_seen: 1 })]);
  });

  it('never asks a company whose plan has no pharmacy pack, whatever marks its items kept', async () => {
    await rules({ controlledPolicy: 'block' });
    writeSetting(db, 'trial_started', '2020-01-01');
    expect(controlledLines(db, [{ lineNo: 1, itemId: ctrl }])).toEqual([]);
    const res = await sellTo(await customer('Raz'), [box(ctrl)], { controlled: [{ lineNo: 1, ...record }] });
    expect(res.statusCode, res.body).toBe(200);
    expect(logRows()).toEqual([]);
  });

  it('takes only records of the known shape and size', async () => {
    const id = await draft(await customer('Raz'), [box(ctrl)]);
    for (const controlled of [
      [{ lineNo: 1, patient: 'x'.repeat(201) }], [{ lineNo: 1, prescriptionNo: 'x'.repeat(101) }], [{ lineNo: 0, patient: 'Las' }], [{ lineNo: 1, patient: 'Las', notes: 'x' }],
      [{ lineNo: 1, rxSeen: 'yes' }], Array.from({ length: 301 }, () => ({ lineNo: 1 })), 'Las'
    ]) {
      const res = await post(id, { controlled });
      expect(res.statusCode, JSON.stringify(controlled).slice(0, 60)).toBe(400);
      expect(res.json().details[0].code).toBe('schema');
    }
    expect(statusOf(id)).toBe('draft');
  });

  it('a posting sent again with the same key is one posting, though the name was typed again: the first record stands', async () => {
    const id = await draft(await customer('Raz'), [box(ctrl)]);
    const key = { ...owner, 'x-qasa-idempotency': '7d0c2f9a-1b2c-4d3e-8f40-5a6b7c8d9e31' };
    const first = await post(id, { controlled: [{ lineNo: 1, patient: 'Las' }] }, key);
    const again = await post(id, { controlled: [{ lineNo: 1, patient: 'Raz' }] }, key);
    expect(first.statusCode, first.body).toBe(200);
    expect(again.statusCode, again.body).toBe(200);
    expect(again.headers['x-qasa-idempotent-replay']).toBe('1');
    expect(logRows().map((r) => r.patient)).toEqual(['Las']);
    // anything else that differs is still another request
    expect((await post(id, { allowExpired: true }, key)).json().error).toBe('idempotency_key_reused');
  });

  it('at the till: the record goes with a live sale; under "block" a live sale with nobody named is refused', async () => {
    const shift = await openShift();
    const sold = await till(shift, { lines: [box(plain), box(ctrl)], controlled: [{ lineNo: 2, ...record }] });
    expect(sold.statusCode, sold.body).toBe(201);
    expect(logRows()).toEqual([expect.objectContaining({ invoice_id: sold.json().invoice.id, line_no: 2, patient: 'Las', rx_seen: 1 })]);
    await rules({ controlledPolicy: 'block' });
    const refused = await till(shift, { lines: [box(ctrl)] });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().details).toEqual([expect.objectContaining({ code: 'ph_patient_required', line: 1, itemId: ctrl })]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM pos_sales').get()).toMatchObject({ n: 1 });
  });

  it('a sale a cut-off till kept carries no record: one sent with it is refused; without, it is taken under "block" and written down', async () => {
    await rules({ controlledPolicy: 'block' });
    const shift = await openShift();
    const both = await till(shift, { lines: [box(ctrl)], controlled: [{ lineNo: 1, ...record }], offline: stamp() });
    expect(both.statusCode).toBe(400);
    expect(both.json().details).toEqual([{ code: 'pos_offline_controlled' }]);
    const kept = await till(shift, { lines: [box(plain), box(ctrl)], offline: stamp() });
    expect(kept.statusCode, kept.body).toBe(201);
    expect(logRows()).toEqual([]);
    expect(audits('controlled_missing')).toEqual([{ user: 'Mer', entity: 'invoice', id: kept.json().invoice.id, lines: [2], kept: true }]);
    // under "warn" a kept sale is as it always was: nothing more is written
    await rules({ controlledPolicy: 'warn' });
    expect((await till(shift, { lines: [box(ctrl)], offline: stamp() })).statusCode).toBe(201);
    expect(audits('controlled_missing')).toHaveLength(1);
  });

  it('a till sale whose answer was lost is one sale: sent live with its record, then again as kept without it, under the same key', async () => {
    const shift = await openShift();
    const key = { ...owner, 'x-qasa-idempotency': '7d0c2f9a-1b2c-4d3e-8f40-5a6b7c8d9e32' };
    const sale = { lines: [box(ctrl)] };
    const first = await till(shift, { ...sale, controlled: [{ lineNo: 1, ...record }] }, key);
    expect(first.statusCode, first.body).toBe(201);
    // the till never knew: it kept the sale (no patient's name in what it keeps) and sends that
    const again = await till(shift, { ...sale, offline: stamp('OFF-C1-0500') }, key);
    expect(again.statusCode, again.body).toBe(201);
    expect(again.json().invoice.id).toBe(first.json().invoice.id);
    expect(db.prepare('SELECT COUNT(*) AS n FROM pos_sales').get()).toMatchObject({ n: 1 });
    expect(logRows()).toEqual([expect.objectContaining({ line_no: 1, patient: 'Las' })]);
    expect(batchLeft(ctrl, 'T1')).toBe(39_000);
    // the first try never arrived: the kept sale is the sale, and a later live try under the same key is that sale
    const key2 = { ...owner, 'x-qasa-idempotency': '7d0c2f9a-1b2c-4d3e-8f40-5a6b7c8d9e33' };
    const kept = await till(shift, { ...sale, offline: stamp('OFF-C1-0501') }, key2);
    const live = await till(shift, { ...sale, controlled: [{ lineNo: 1, ...record }] }, key2);
    expect(kept.statusCode, kept.body).toBe(201);
    expect(live.json().invoice.id).toBe(kept.json().invoice.id);
    expect(batchLeft(ctrl, 'T1')).toBe(38_000);
    // a different basket under a used key is refused, as before
    expect((await till(shift, { lines: [box(ctrl, 2)] }, key)).json().error).toBe('idempotency_key_reused');
  });
});

describe('stock on hold when a sale is posted', () => {
  it('is never sold live: not from the invoice screen, not at the till, not by picking the batch by hand; free stock of the item still sells', async () => {
    await buy(plain, 5_000, 'A2', '2099-06-30');
    hold(plain, 'A1');
    const shift = await openShift();
    // 5 boxes are free (A2): 6 cannot be filled without the held batch
    const invoice = await sellTo(await customer('Raz'), [box(plain, 6)]);
    expect(invoice.statusCode).toBe(400);
    expect(invoice.json().details).toEqual([expect.objectContaining({ code: 'batch_held', line: 1 })]);
    const counter = await till(shift, { lines: [box(plain, 6)] });
    expect(counter.json().details).toEqual([expect.objectContaining({ code: 'batch_held', line: 1 })]);
    const picked = await till(shift, { lines: [{ ...box(plain, 1), batchId: batchId(plain, 'A1') }] });
    expect(picked.json().details).toEqual([expect.objectContaining({ code: 'batch_held', line: 1 })]);
    expect(batchLeft(plain, 'A1')).toBe(40_000);
    const free = await till(shift, { lines: [box(plain, 5)] });
    expect(free.statusCode, free.body).toBe(201);
    expect(batchLeft(plain, 'A2')).toBe(0);
    expect(audits('sell_held')).toEqual([]);
  });

  it('a kept sale that needs it waits for a supervisor, with the reason; approved after the hold, it takes the free stock first and the held last, with both names on record', async () => {
    await buy(plain, 5_000, 'A2', '2099-06-30');
    const shift = await openShift();
    const offline = stamp();
    const key = { ...owner, 'x-qasa-idempotency': '7d0c2f9a-1b2c-4d3e-8f40-5a6b7c8d9e34' };
    const send = () => till(shift, { lines: [box(plain, 6)], offline }, key);
    // an approval of this receipt given before the batch was held: for something else, by someone who could not know
    approve(shift, offline.reference, 30_000, new Date(Date.now() - 120_000).toISOString());
    hold(plain, 'A1', new Date(Date.now() - 60_000).toISOString());
    const waits = await send();
    expect(waits.statusCode).toBe(400);
    expect(waits.json().details).toEqual([{ code: 'pos_offline_supervisor', reason: 'batch_held' }]);
    expect(batchLeft(plain, 'A1')).toBe(40_000);
    expect(db.prepare('SELECT COUNT(*) AS n FROM pos_sales').get()).toMatchObject({ n: 0 });
    // a supervisor approves that receipt now, knowing of the hold
    approve(shift, offline.reference, 30_000);
    const taken = await send();
    expect(taken.statusCode, taken.body).toBe(201);
    const id = taken.json().invoice.id as string;
    expect(batchLeft(plain, 'A2')).toBe(0);
    expect(batchLeft(plain, 'A1')).toBe(39_000);
    expect(audits('sell_held')).toEqual([{ user: 'Mer', entity: 'invoice', id, number: taken.json().invoice.number, batches: [batchId(plain, 'A1')], kept: true, approver: 'Las' }]);
    expect(audits('offline_sale_accepted')).toEqual([expect.objectContaining({ id, approver: 'Las', heldStock: true, needs: [] })]);
    // sent again: the same sale, nothing more taken
    expect((await send()).json().invoice.id).toBe(id);
    expect(batchLeft(plain, 'A1')).toBe(39_000);
    // another sale sent under the same receipt reference finds no approval left: one approval, one sale
    const second = await till(shift, { lines: [box(plain, 1)], offline }, { ...owner, 'x-qasa-idempotency': '7d0c2f9a-1b2c-4d3e-8f40-5a6b7c8d9e35' });
    expect(second.json().details).toEqual([{ code: 'pos_offline_supervisor', reason: 'batch_held' }]);
    expect(batchLeft(plain, 'A1')).toBe(39_000);
    expect(db.prepare("SELECT COUNT(*) AS n FROM till_approvals WHERE used_at IS NULL").get()).toMatchObject({ n: 0 });
  });

  it('a kept sale the free stock can fill needs nobody; "kept" alone never opens held stock', async () => {
    await buy(plain, 5_000, 'A2', '2099-06-30');
    hold(plain, 'A1');
    const shift = await openShift();
    const fine = await till(shift, { lines: [box(plain, 5)], offline: stamp() });
    expect(fine.statusCode, fine.body).toBe(201);
    expect(batchLeft(plain, 'A1')).toBe(40_000);
    // nothing free is left: a request that only says it was kept is refused, however often it is sent
    for (let i = 0; i < 2; i++) {
      const refused = await till(shift, { lines: [box(plain, 1)], offline: stamp('OFF-C1-0900') });
      expect(refused.json().details).toEqual([{ code: 'pos_offline_supervisor', reason: 'batch_held' }]);
    }
    expect(batchLeft(plain, 'A1')).toBe(40_000);
    expect(audits('sell_held')).toEqual([]);
  });
});
