import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { roundCash, todayIso } from '@qasa/core';
import { buildApp } from './app.ts';
import { openDatabase, type Db } from './db.ts';
import { resetLoginThrottle, type Actor } from './auth.ts';
import { loadAccounts } from './accounts.ts';
import { removePin, resetDisplayTries, resetPinFailures, setPin } from './till-rules.ts';
import { allowCardPaymentsForTests } from './pos.ts';

// 2.0, Iraqi markets: dinar rounding, a supervisor's PIN, a blind close, the open-price item, credit at the till,
// gift vouchers and the customer screen on another device (till-rules.ts, till-settings.ts, gift-vouchers.ts).

let db: Db;
let app: FastifyInstance;
let warehouseId: string;
let teaId: string;
let miscId: string;

const owner = { 'x-qasa-user': encodeURIComponent('Mer'), 'x-qasa-client': '1' };
type H = Record<string, string>;
const post = (url: string, body: unknown, h: H = owner) => app.inject({ method: 'POST', url, payload: body as object, headers: h });
const put = (url: string, body: unknown, h: H = owner) => app.inject({ method: 'PUT', url, payload: body as object, headers: h });
const get = (url: string, h: H = owner) => app.inject({ url, headers: h });
const balanceOf = (code: string) => Number((db.prepare('SELECT COALESCE(SUM(base_debit) - SUM(base_credit), 0) AS v FROM entry_lines l JOIN entries e ON e.id = l.entry_id WHERE l.account_code = ?').get(code) as { v: number }).v);
const tea = (qty = 1, price = 2_750) => ({ itemId: teaId, qtyMilli: qty * 1000, unitPrice: price });

beforeEach(async () => {
  resetLoginThrottle();
  resetPinFailures();
  resetDisplayTries();
  db = openDatabase(':memory:');
  app = buildApp(db);
  warehouseId = (await get('/api/warehouses')).json()[0].id;
  teaId = (await post('/api/items', { code: 'TEA', name: { ar: 'شاي', en: 'Tea', ku: 'چا' }, unit: 'piece', salePrice: 2_750, saleCurrency: 'IQD' })).json().id;
  miscId = (await post('/api/items', { code: 'MISC', name: { ar: 'متفرقات', en: 'Miscellaneous', ku: 'جۆراوجۆر' }, unit: 'service', salePrice: 0, saleCurrency: 'IQD' })).json().id;
  const doc = await post('/api/stock-docs', { kind: 'opening', date: '2026-01-01', warehouseId, counterAccountCode: '21', lines: [{ itemId: teaId, qtyMilli: 100_000, unitCost: 1_500 }] });
  expect((await post(`/api/stock-docs/${doc.json().id}/post`, {})).statusCode).toBe(200);
});

afterEach(async () => {
  await app.close();
  db.close();
});

/** Sign-in on, with these people (password `<username>-pass-123`); the owner is "admin". */
async function signIn(people: Record<string, string[]>): Promise<Record<string, H>> {
  await post('/api/plan/trial', {});
  const ownerId = (await get('/api/users')).json()[0].id;
  expect((await post(`/api/users/${ownerId}/password`, { password: 'admin-pass-123' })).statusCode).toBe(200);
  for (const [username, roles] of Object.entries(people)) {
    const made = await post('/api/users', { username, name: username[0]!.toUpperCase() + username.slice(1), password: `${username}-pass-123`, roles });
    expect(made.statusCode, made.body).toBe(201);
  }
  expect((await put('/api/auth/signin', { on: true })).statusCode).toBe(200);
  const out: Record<string, H> = {};
  for (const username of ['admin', ...Object.keys(people)]) {
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: `${username}-pass-123` }, headers: { 'x-qasa-client': '1' } });
    expect(res.statusCode, res.body).toBe(200);
    out[username] = { cookie: String(res.headers['set-cookie']).split(';')[0]!, 'x-qasa-client': '1' };
  }
  return out;
}

const openShift = async (h: H = owner, register = 'C1') => {
  const r = await post('/api/pos/shifts', { register, cashAccountCode: '1811', warehouseId, openingCash: 0 }, h);
  expect(r.statusCode, r.body).toBe(201);
  return r.json() as { id: string };
};

describe('dinar rounding', () => {
  it('rounds to 250 or 500 dinars, up, down or to the nearest', () => {
    expect(roundCash(2_750, { step: 250, mode: 'nearest' })).toBe(2_750);
    expect(roundCash(2_760, { step: 250, mode: 'nearest' })).toBe(2_750);
    expect(roundCash(2_875, { step: 250, mode: 'nearest' })).toBe(3_000);
    expect(roundCash(2_760, { step: 500, mode: 'up' })).toBe(3_000);
    expect(roundCash(2_760, { step: 500, mode: 'down' })).toBe(2_500);
    expect(roundCash(2_760, { step: 0, mode: 'down' })).toBe(2_760);
  });

  it('books the rounding to its account with the sale, the drawer expects the rounded cash, and a card part is never rounded', async () => {
    expect((await put('/api/pos/rules', { rounding: { step: 500, mode: 'up' } })).statusCode).toBe(200);
    const shift = await openShift();
    // a tea at 2,750, up to 3,000: 250 more into the drawer, to other revenue
    const sale = await post(`/api/pos/shifts/${shift.id}/sales`, { currency: 'IQD', discount: 0, lines: [tea(1)] });
    expect(sale.statusCode, sale.body).toBe(201);
    expect(sale.json().rounding).toBe(250);
    expect(sale.json().invoice.total).toBe(2_750);
    expect(sale.json().shift.expected.IQD).toBe(3_000);
    expect(balanceOf('1811')).toBe(3_000);
    const revenue = db.prepare("SELECT l.credit FROM entry_lines l WHERE l.account_code LIKE '49%' AND l.credit > 0").all() as { credit: number }[];
    expect(revenue.map((r) => Number(r.credit))).toEqual([250]);
    // rounding down: to other expenses
    expect((await put('/api/pos/rules', { rounding: { step: 500, mode: 'down' } })).statusCode).toBe(200);
    const down = await post(`/api/pos/shifts/${shift.id}/sales`, { currency: 'IQD', discount: 0, lines: [tea(1)] });
    expect(down.json().rounding).toBe(-250);
    expect(down.json().shift.expected.IQD).toBe(5_500);
    // a card part is never rounded: only the cash part is
    expect((await put('/api/pos/payment-accounts', { card: '1831' })).statusCode).toBe(200);
    // (card is switched off for now: refused by the server too, until it is switched on again)
    const cardSale = { currency: 'IQD', discount: 0, lines: [tea(1)], payments: [{ method: 'card', amount: 2_750 }] };
    expect((await post(`/api/pos/shifts/${shift.id}/sales`, cardSale)).json()).toMatchObject({ details: [{ code: 'pos_method_unavailable', method: 'card' }] });
    allowCardPaymentsForTests(true);
    try {
      const card = await post(`/api/pos/shifts/${shift.id}/sales`, cardSale);
      expect(card.json().rounding).toBe(0);
    } finally { allowCardPaymentsForTests(false); }
    // cancelled: the whole sale's entry is reversed, the rounding with it
    expect((await post(`/api/invoices/${down.json().invoice.id}/cancel`, {})).statusCode).toBe(200)
    expect(balanceOf('1811')).toBe(3_000);
  });
});

describe("a supervisor's PIN", () => {
  it('sets a strong PIN only, approves once for one action, and locks after five wrong PINs', async () => {
    const who = await signIn({ las: ['pos'], raz: ['supervisor'] });
    expect((await put('/api/pos/pin', { pin: '123456' }, who.raz!)).json()).toMatchObject({ details: [{ code: 'pin_weak' }] });
    expect((await put('/api/pos/pin', { pin: '407193' }, who.las!)).statusCode).toBe(403);
    expect((await put('/api/pos/pin', { pin: '407193', password: 'raz-pass-123' }, who.raz!)).statusCode).toBe(200);
    expect((await put('/api/pos/rules', { supervisor: { lineDelete: true, void: true, price: true, discountPct: 10, noSale: true, refund: true, creditOver: true } }, who.admin!)).statusCode).toBe(200);
    const shift = await openShift(who.las!);
    // a discount over 10%: refused without the approval, taken with it, and the approval is used once
    const sale = { currency: 'IQD', discount: 1_000, lines: [tea(2)] };
    expect((await post(`/api/pos/shifts/${shift.id}/sales`, sale, who.las!)).json()).toMatchObject({ details: [{ code: 'pos_needs_supervisor', action: 'discount' }] });
    const ok = await post('/api/pos/approve', { shiftId: shift.id, action: 'discount', pin: '407193', amount: 1_000, gross: 5_500 }, who.las!);
    expect(ok.json()).toMatchObject({ approver: 'Raz', action: 'discount', used: false });
    expect((await post(`/api/pos/shifts/${shift.id}/sales`, { ...sale, approvals: [ok.json().token] }, who.las!)).statusCode).toBe(201);
    expect((await post(`/api/pos/shifts/${shift.id}/sales`, { ...sale, approvals: [ok.json().token] }, who.las!)).json()).toMatchObject({ details: [{ code: 'pos_needs_supervisor' }] });
    // a price below the item's own
    expect((await post(`/api/pos/shifts/${shift.id}/sales`, { currency: 'IQD', discount: 0, lines: [tea(1, 2_000)] }, who.las!)).json()).toMatchObject({ details: [{ action: 'price' }] });
    // … in whatever unit the line names: the base unit by name, or a box at its own price (security review #2)
    expect((await post(`/api/pos/shifts/${shift.id}/sales`, { currency: 'IQD', discount: 0, lines: [{ itemId: teaId, unit: 'piece', unitQtyMilli: 50_000, unitPrice: 1 }] }, who.las!)).json())
      .toMatchObject({ details: [{ action: 'price' }] });
    expect((await put(`/api/items/${teaId}`, { code: 'TEA', name: { ar: 'شاي', en: 'Tea', ku: 'چا' }, unit: 'piece', salePrice: 2_750, saleCurrency: 'IQD', units: [{ unit: 'box', factorMilli: 10_000, barcode: '', salePrice: 25_000 }] }, who.admin!)).statusCode).toBe(200);
    expect((await post(`/api/pos/shifts/${shift.id}/sales`, { currency: 'IQD', discount: 0, lines: [{ itemId: teaId, unit: 'box', unitQtyMilli: 1_000, unitPrice: 20_000 }] }, who.las!)).json())
      .toMatchObject({ details: [{ action: 'price' }] });
    expect((await post(`/api/pos/shifts/${shift.id}/sales`, { currency: 'IQD', discount: 0, lines: [{ itemId: teaId, unit: 'box', unitQtyMilli: 1_000, unitPrice: 25_000 }] }, who.las!)).statusCode).toBe(201);
    // the drawer with no sale
    expect((await post(`/api/pos/shifts/${shift.id}/drawer`, {}, who.las!)).json()).toMatchObject({ details: [{ action: 'no_sale' }] });
    const drawer = (await post('/api/pos/approve', { shiftId: shift.id, action: 'no_sale', pin: '407193' }, who.las!)).json();
    expect((await post(`/api/pos/shifts/${shift.id}/drawer`, { approvals: [drawer.token] }, who.las!)).statusCode).toBe(200);
    // an action done at the till alone is used as it is given, and is in the audit log with who approved
    expect((await post('/api/pos/approve', { shiftId: shift.id, action: 'void', pin: '407193', detail: '3 lines' }, who.las!)).json()).toMatchObject({ used: true });
    const log = db.prepare("SELECT details FROM audit_log WHERE action = 'supervisor_ok'").all() as { details: string }[];
    expect(log.map((l) => JSON.parse(l.details).approver)).toEqual(['Raz', 'Raz', 'Raz']);
    // five wrong PINs lock the shift's approvals
    for (let i = 0; i < 5; i++) expect((await post('/api/pos/approve', { shiftId: shift.id, action: 'void', pin: '987613' }, who.las!)).json()).toMatchObject({ details: [{ code: 'pin_wrong' }] });
    expect((await post('/api/pos/approve', { shiftId: shift.id, action: 'void', pin: '407193' }, who.las!)).json()).toMatchObject({ error: 'pin_locked' });
  });

  it('counts wrong PINs per cashier, not per shift: a second shift is refused and the lock follows the cashier (security review #1)', async () => {
    const who = await signIn({ las: ['pos'], raz: ['supervisor'] });
    // a PIN set now is 6 to 8 digits
    expect((await put('/api/pos/pin', { pin: '4071' }, who.raz!)).json()).toMatchObject({ details: [{ code: 'pin_invalid' }] });
    expect((await put('/api/pos/pin', { pin: '407193', password: 'raz-pass-123' }, who.raz!)).statusCode).toBe(200);
    const first = await openShift(who.las!, 'X0');
    // a cashier holds one open shift: opening another to start the count again is refused
    expect((await post('/api/pos/shifts', { register: 'X1', cashAccountCode: '1811', warehouseId, openingCash: 0 }, who.las!)).json()).toMatchObject({ error: 'pos_shift_already_open' });
    for (let i = 0; i < 5; i++) expect((await post('/api/pos/approve', { shiftId: first.id, action: 'void', pin: `90000${i}` }, who.las!)).json()).toMatchObject({ details: [{ code: 'pin_wrong' }] });
    // closing the shift and opening a new one does not unlock: the right PIN is refused too
    expect((await post(`/api/pos/shifts/${first.id}/close`, { countedCash: 0 }, who.las!)).statusCode).toBeLessThan(300);
    const second = await openShift(who.las!, 'X2');
    expect((await post('/api/pos/approve', { shiftId: second.id, action: 'void', pin: '407193' }, who.las!)).json()).toMatchObject({ error: 'pin_locked' });
    // the admin sees it in Settings, in the audit log, and can clear it
    const rules = (await get('/api/pos/rules', who.admin!)).json();
    expect(rules.pinAlert).toMatchObject({ scope: 'cashier', cashier: 'Las', tries: 5 });
    expect((await get('/api/pos/rules', who.las!)).json().pinAlert).toBeNull();
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'pin_lockout'").get()).toMatchObject({ n: 1 });
    expect((await app.inject({ method: 'DELETE', url: '/api/pos/pin-alert', headers: who.las! })).statusCode).toBe(403);
    expect((await app.inject({ method: 'DELETE', url: '/api/pos/pin-alert', headers: who.admin! })).statusCode).toBe(200);
    expect((await get('/api/pos/rules', who.admin!)).json().pinAlert).toBeNull();
  });

  it('counts PINs sent all at once before checking them: a burst is locked after five (reliability review #1)', async () => {
    const who = await signIn({ las: ['pos'], raz: ['supervisor'] });
    expect((await put('/api/pos/pin', { pin: '407193', password: 'raz-pass-123' }, who.raz!)).statusCode).toBe(200);
    const shift = await openShift(who.las!);
    const guesses = Array.from({ length: 40 }, (_, i) => String(500000 + i)).concat('407193');
    const answers = await Promise.all(guesses.map((pin) => post('/api/pos/approve', { shiftId: shift.id, action: 'discount', pin, amount: 1_000, gross: 10_000 }, who.las!)));
    expect(answers.filter((r) => r.json().details?.[0]?.code === 'pin_wrong').length).toBeLessThanOrEqual(5);
    expect(answers.at(-1)!.json().error).toBe('pin_locked');
  });

  it('keeps a sale a cut-off till sold at a list price the item had since the shift opened, for review; refuses anything lower, or sold outside the shift (review 2.0)', async () => {
    expect((await put('/api/pos/rules', { supervisor: { lineDelete: false, void: false, price: true, discountPct: 0, noSale: false, refund: false, creditOver: false } })).statusCode).toBe(200);
    const shift = await openShift();
    // the shift has been open for ten minutes; the till was cut off, and the price went up to 3,000 a minute ago
    db.prepare('UPDATE pos_shifts SET opened_at = ? WHERE id = ?').run(new Date(Date.now() - 600_000).toISOString(), shift.id);
    const beforeShift = new Date(Date.now() - 900_000).toISOString();
    const before = new Date(Date.now() - 120_000).toISOString();
    const item = (await get(`/api/items/${teaId}`)).json();
    expect((await put(`/api/items/${teaId}`, { ...item, salePrice: 3_000 })).statusCode).toBe(200);
    db.prepare("UPDATE item_price_history SET changed_at = ? WHERE item_id = ? AND price = 3000").run(new Date(Date.now() - 60_000).toISOString(), teaId);
    const after = new Date(Date.now() - 30_000).toISOString();
    let n = 0;
    const kept = (price: number, soldAt: string) => post(`/api/pos/shifts/${shift.id}/sales`,
      { currency: 'IQD', discount: 0, lines: [tea(1, price)], offline: { reference: `OFF-C1-000${++n}`, soldAt, soldOn: soldAt.slice(0, 10) } },
      { ...owner, 'x-qasa-idempotency': `7d0c2f9a-1b2c-4d3e-8f40-5a6b7c8d9e1${n}` });
    // sold before the raise at the price of then: kept, and written for review
    const first = await kept(2_750, before);
    expect(first.statusCode, first.body).toBe(201);
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'offline_price_review'").get()).toMatchObject({ n: 1 });
    // sold after the raise by a till that still had the old price (it loaded its prices when the shift opened): kept too
    expect((await kept(2_750, after)).statusCode).toBe(201);
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'offline_price_review'").get()).toMatchObject({ n: 2 });
    // below every price the item had during the shift: an "offline" stamp does not switch the rule off
    expect((await kept(2_000, before)).json()).toMatchObject({ details: [{ code: 'pos_offline_supervisor' }] });
    expect((await kept(1, after)).json()).toMatchObject({ details: [{ code: 'pos_offline_supervisor' }] });
    // a moment before the shift opened, or one still to come, gets no allowance at all
    expect((await kept(2_750, beforeShift)).json()).toMatchObject({ details: [{ code: 'pos_offline_supervisor' }] });
    expect((await kept(2_750, new Date(Date.now() + 3_600_000).toISOString())).json()).toMatchObject({ details: [{ code: 'pos_offline_supervisor' }] });
    // an item whose price never changed has one list price: nothing lower is kept
    const sugar = (await post('/api/items', { code: 'SUG', name: { ar: 'سكر', en: 'Sugar', ku: 'شەکر' }, unit: 'piece', salePrice: 1_500, saleCurrency: 'IQD', trackStock: false })).json();
    const low = await post(`/api/pos/shifts/${shift.id}/sales`, { currency: 'IQD', discount: 0, lines: [{ itemId: sugar.id, qtyMilli: 1000, unitPrice: 1_000 }], offline: { reference: 'OFF-C1-0099', soldAt: before, soldOn: before.slice(0, 10) } },
      { ...owner, 'x-qasa-idempotency': '7d0c2f9a-1b2c-4d3e-8f40-5a6b7c8d9e99' });
    expect(low.json()).toMatchObject({ details: [{ code: 'pos_offline_supervisor' }] });
  });
});

// 2.1: a PIN approves voids and refunds at every till, so setting one asks for the account password (an open session
// says only that a PC was left signed in), and an admin takes a forgotten one away without ever setting another's.
describe('setting, changing and removing a PIN (2.1)', () => {
  const PIN = '407193';
  const RULES_ON = { supervisor: { lineDelete: true, void: true, price: true, discountPct: 10, noSale: true, refund: true, creditOver: true } };
  const del = (url: string, h: H = owner) => app.inject({ method: 'DELETE', url, headers: h });
  const pins = () => (db.prepare('SELECT user_id, pin_hash FROM pos_pins').all() as { user_id: string; pin_hash: string }[]);
  const logged = (action: string) => (db.prepare('SELECT user, entity, entity_id, details FROM audit_log WHERE action = ? ORDER BY id').all(action) as
    { user: string; entity: string; entity_id: string | null; details: string | null }[]).map((r) => ({ ...r, details: r.details ? JSON.parse(r.details) as Record<string, unknown> : null }));
  const idOf = (username: string) => String((db.prepare('SELECT id FROM users WHERE username = ?').get(username) as { id: string }).id);
  const actorOf = (username: string, permissions: Actor['permissions']): Actor => ({ id: idOf(username), name: username, username, roles: [], permissions });
  /** how a setPin called here ended (listened to from the start: the test does other things while it runs) */
  const ended = (p: Promise<unknown>): Promise<unknown> => p.then(() => 'set', (e: unknown) => e);

  it('asks for the account password: none or a wrong one changes nothing and is written to the log', async () => {
    const who = await signIn({ las: ['pos'], raz: ['supervisor'] });
    const none = await put('/api/pos/pin', { pin: PIN }, who.raz!);
    expect(none.statusCode).toBe(400);
    expect(none.json()).toMatchObject({ error: 'validation', details: [{ code: 'password_wrong' }] });
    expect((await put('/api/pos/pin', { pin: PIN, password: 'not-the-password' }, who.raz!)).json()).toMatchObject({ details: [{ code: 'password_wrong' }] });
    // somebody else's password proves nothing
    expect((await put('/api/pos/pin', { pin: PIN, password: 'admin-pass-123' }, who.raz!)).json()).toMatchObject({ details: [{ code: 'password_wrong' }] });
    expect(pins()).toEqual([]);
    expect(logged('set_pin')).toEqual([]);
    expect(logged('password_failed')).toHaveLength(3);
    expect(logged('password_failed')[0]).toMatchObject({ user: 'Raz', entity: 'user', entity_id: idOf('raz'), details: { source: 'local:loopback', for: 'pin' } });
    // the right one sets it; a change asks again, and a wrong password leaves the PIN that was there
    expect((await put('/api/pos/pin', { pin: PIN, password: 'raz-pass-123' }, who.raz!)).json()).toEqual({ ok: true });
    const first = pins();
    expect(first).toHaveLength(1);
    expect((await put('/api/pos/pin', { pin: '825471', password: 'wrong-again' }, who.raz!)).statusCode).toBe(400);
    expect((await put('/api/pos/pin', { pin: '825471' }, who.raz!)).statusCode).toBe(400);
    expect(pins()).toEqual(first);
    expect((await put('/api/pos/rules', RULES_ON, who.admin!)).statusCode).toBe(200);
    const shift = await openShift(who.las!);
    expect((await post('/api/pos/approve', { shiftId: shift.id, action: 'no_sale', pin: '825471' }, who.las!)).json()).toMatchObject({ details: [{ code: 'pin_wrong' }] });
    expect((await post('/api/pos/approve', { shiftId: shift.id, action: 'no_sale', pin: PIN }, who.las!)).json()).toMatchObject({ approver: 'Raz' });
    expect((await put('/api/pos/pin', { pin: '825471', password: 'raz-pass-123' }, who.raz!)).statusCode).toBe(200);
    expect((await post('/api/pos/approve', { shiftId: shift.id, action: 'no_sale', pin: '825471' }, who.las!)).json()).toMatchObject({ approver: 'Raz' });
    expect(logged('set_pin').map((l) => [l.user, l.entity_id, l.details])).toEqual([['Raz', idOf('raz'), {}], ['Raz', idOf('raz'), {}]]);
  });

  it('holds up guessing: five wrong passwords make the place wait, for a change of password too, and a burst is counted before it is checked', async () => {
    const who = await signIn({ raz: ['supervisor'] });
    for (let i = 0; i < 5; i++) expect((await put('/api/pos/pin', { pin: PIN, password: `guess-number-${i}` }, who.raz!)).json()).toMatchObject({ details: [{ code: 'password_wrong' }] });
    // the right password waits as well, here and where the password is changed (one set of counters, one place to guess at)
    const held = await put('/api/pos/pin', { pin: PIN, password: 'raz-pass-123' }, who.raz!);
    expect(held.statusCode).toBe(429);
    expect(held.json()).toMatchObject({ error: 'too_many_attempts' });
    expect(held.json().details.retryAfterSeconds).toBeGreaterThan(0);
    expect((await post('/api/auth/password', { current: 'raz-pass-123', password: 'raz-new-pass-456' }, who.raz!)).statusCode).toBe(429);
    expect(pins()).toEqual([]);
    // only the tries that were checked are in the log; signing in is not held up by them
    expect(logged('password_failed')).toHaveLength(5);
    expect((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'raz', password: 'raz-pass-123' }, headers: { 'x-qasa-client': '1' } })).statusCode).toBe(200);
    // the other way round: wrong current passwords at a change of password hold up the PIN too
    resetLoginThrottle();
    for (let i = 0; i < 5; i++) expect((await post('/api/auth/password', { current: `guess-number-${i}`, password: 'raz-new-pass-456' }, who.raz!)).statusCode).toBe(400);
    expect((await put('/api/pos/pin', { pin: PIN, password: 'raz-pass-123' }, who.raz!)).statusCode).toBe(429);
    // eight at once: counted before the slow check, so no more than five are ever checked
    resetLoginThrottle();
    const burst = await Promise.all(Array.from({ length: 8 }, (_, i) => put('/api/pos/pin', { pin: PIN, password: `burst-number-${i}` }, who.raz!)));
    expect(burst.filter((r) => r.statusCode === 400)).toHaveLength(5);
    expect(burst.filter((r) => r.statusCode === 429)).toHaveLength(3);
    expect(pins()).toEqual([]);
  });

  it('checks the PIN before the password: a weak or malformed PIN costs no try, and a right password starts the count again', async () => {
    const who = await signIn({ raz: ['supervisor'] });
    for (let i = 0; i < 8; i++) {
      expect((await put('/api/pos/pin', { pin: '123456' }, who.raz!)).json()).toMatchObject({ details: [{ code: 'pin_weak' }] });
      expect((await put('/api/pos/pin', { pin: '4071', password: 'not-the-password' }, who.raz!)).json()).toMatchObject({ details: [{ code: 'pin_invalid' }] });
    }
    expect(logged('password_failed')).toEqual([]);
    // four wrong, then the right one, then four wrong again: never five in a row
    for (let i = 0; i < 4; i++) expect((await put('/api/pos/pin', { pin: PIN, password: 'not-the-password' }, who.raz!)).statusCode).toBe(400);
    expect((await put('/api/pos/pin', { pin: PIN, password: 'raz-pass-123' }, who.raz!)).statusCode).toBe(200);
    for (let i = 0; i < 4; i++) expect((await put('/api/pos/pin', { pin: PIN, password: 'not-the-password' }, who.raz!)).statusCode).toBe(400);
    expect((await put('/api/pos/pin', { pin: PIN, password: 'raz-pass-123' }, who.raz!)).statusCode).toBe(200);
    // a body that is not what the route takes is refused as it is read
    expect((await put('/api/pos/pin', { pin: PIN, password: 'x'.repeat(201) }, who.raz!)).json()).toMatchObject({ error: 'validation', details: [{ code: 'schema' }] });
    expect((await put('/api/pos/pin', { pin: PIN, password: 12345678 }, who.raz!)).json()).toMatchObject({ error: 'validation', details: [{ code: 'schema' }] });
    expect((await put('/api/pos/pin', { pin: '4071934071934', password: 'raz-pass-123' }, who.raz!)).json()).toMatchObject({ error: 'validation', details: [{ code: 'schema' }] });
  });

  it('is for the person signed in only: a cashier sets none, a supervisor removes none, an admin removes but never sets another\'s', async () => {
    const who = await signIn({ las: ['pos'], raz: ['supervisor'], mer: ['supervisor'] });
    expect((await put('/api/pos/pin', { pin: PIN, password: 'las-pass-123' }, who.las!)).statusCode).toBe(403);
    expect((await put('/api/pos/pin', { pin: PIN, password: 'raz-pass-123' }, who.raz!)).statusCode).toBe(200);
    expect(pins().map((p) => p.user_id)).toEqual([idOf('raz')]);
    for (const h of [who.raz!, who.mer!, who.las!]) expect((await del(`/api/users/${idOf('raz')}/pos-pin`, h)).statusCode).toBe(403);
    // not signed in, or a request another site's page could send (no client header): refused
    expect((await app.inject({ method: 'DELETE', url: `/api/users/${idOf('raz')}/pos-pin`, headers: { 'x-qasa-client': '1' } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'DELETE', url: `/api/users/${idOf('raz')}/pos-pin`, headers: { cookie: who.admin!.cookie! } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PUT', url: '/api/pos/pin', payload: { pin: PIN, password: 'raz-pass-123' }, headers: { cookie: who.raz!.cookie! } })).statusCode).toBe(403);
    expect(pins()).toHaveLength(1);
    expect(logged('remove_pin')).toEqual([]);
    expect((await del('/api/users/nobody/pos-pin', who.admin!)).statusCode).toBe(404);
    // the admin's own PIN is the admin's: there is no way to name another person when setting one
    expect((await put('/api/pos/pin', { pin: '825471', password: 'admin-pass-123', userId: idOf('raz') }, who.admin!)).statusCode).toBe(200);
    expect(pins().map((p) => p.user_id).sort()).toEqual([idOf('admin'), idOf('raz')].sort());
  });

  it('lets an admin remove a forgotten PIN: it approves nothing any more, the list says so, and the person sets a new one with their password', async () => {
    const who = await signIn({ las: ['pos'], raz: ['supervisor'] });
    expect((await put('/api/pos/pin', { pin: PIN, password: 'raz-pass-123' }, who.raz!)).statusCode).toBe(200);
    expect((await put('/api/pos/rules', RULES_ON, who.admin!)).statusCode).toBe(200);
    const users = async () => ((await get('/api/users', who.admin!)).json() as { username: string; hasPin: boolean }[]).map((u) => [u.username, u.hasPin]);
    expect(await users()).toEqual([['admin', false], ['las', false], ['raz', true]]);
    const shift = await openShift(who.las!);
    // an approval that PIN gave and nobody used yet, and wrong PINs Raz typed at a till of their own before giving up
    const sale = { currency: 'IQD', discount: 1_000, lines: [tea(2)] };
    const given = await post('/api/pos/approve', { shiftId: shift.id, action: 'discount', pin: PIN, amount: 1_000, gross: 5_500 }, who.las!);
    expect(given.json()).toMatchObject({ approver: 'Raz', used: false });
    db.prepare("INSERT INTO pos_pin_tries (k, n, since, locked_until, day_on, day_n) VALUES (?, 5, ?, ?, ?, 15)")
      .run(`u:${idOf('raz')}`, new Date().toISOString(), new Date(Date.now() + 600_000).toISOString(), todayIso());
    const lasTries = () => db.prepare('SELECT n FROM pos_pin_tries WHERE k = ?').get(`u:${idOf('las')}`);
    const before = lasTries();

    const removed = await del(`/api/users/${idOf('raz')}/pos-pin`, who.admin!);
    expect(removed.statusCode, removed.body).toBe(200);
    expect(removed.json()).toEqual({ ok: true });
    expect(pins()).toEqual([]);
    expect(await users()).toEqual([['admin', false], ['las', false], ['raz', false]]);
    // the old PIN approves nothing, and what it approved a moment ago is not sold on
    expect((await post('/api/pos/approve', { shiftId: shift.id, action: 'no_sale', pin: PIN }, who.las!)).json()).toMatchObject({ details: [{ code: 'pin_wrong' }] });
    expect((await post(`/api/pos/shifts/${shift.id}/sales`, { ...sale, approvals: [given.json().token] }, who.las!)).json()).toMatchObject({ details: [{ code: 'pos_needs_supervisor' }] });
    // only that person's count of wrong PINs went with it: nobody else's lock is lifted on the way
    expect(db.prepare('SELECT 1 FROM pos_pin_tries WHERE k = ?').get(`u:${idOf('raz')}`)).toBeUndefined();
    expect(before).toBeDefined();
    expect(Number((lasTries() as { n: number }).n)).toBeGreaterThanOrEqual(1);
    expect(logged('remove_pin')).toEqual([{ user: 'Admin', entity: 'user', entity_id: idOf('raz'), details: { approvalsEnded: 1 } }]);
    // again: the same answer, nothing more in the log
    expect((await del(`/api/users/${idOf('raz')}/pos-pin`, who.admin!)).json()).toEqual({ ok: true });
    expect(logged('remove_pin')).toHaveLength(1);
    // the new PIN is the person's own, with their own password
    expect((await put('/api/pos/pin', { pin: '825471' }, who.raz!)).statusCode).toBe(400);
    expect((await put('/api/pos/pin', { pin: '825471', password: 'raz-pass-123' }, who.raz!)).statusCode).toBe(200);
    expect(await users()).toEqual([['admin', false], ['las', false], ['raz', true]]);
  });

  it('asks nothing with sign-in off, as before: every PC is the owner and no password is used', async () => {
    expect((await put('/api/pos/pin', { pin: PIN })).json()).toEqual({ ok: true });
    // (a password sent anyway is neither needed nor checked)
    expect((await put('/api/pos/pin', { pin: '825471', password: 'whatever-it-is' })).statusCode).toBe(200);
    expect(pins()).toHaveLength(1);
    expect(logged('password_failed')).toEqual([]);
    const ownerId = (await get('/api/users')).json()[0].id as string;
    expect((await get('/api/users')).json()[0]).toMatchObject({ hasPin: true });
    // the owner has a password from a time sign-in was on: still nothing is asked while it is off
    expect((await post(`/api/users/${ownerId}/password`, { password: 'admin-pass-123' })).statusCode).toBe(200);
    expect((await put('/api/pos/pin', { pin: PIN })).statusCode).toBe(200);
    expect((await app.inject({ method: 'DELETE', url: `/api/users/${ownerId}/pos-pin`, headers: owner })).json()).toEqual({ ok: true });
    expect(pins()).toEqual([]);
    expect((await get('/api/users')).json()[0]).toMatchObject({ hasPin: false });
  });

  it('looks again where the PIN is written: a password changed, a role taken away or sign-in switched on meanwhile refuses it', async () => {
    const who = await signIn({ raz: ['supervisor'] });
    const raz = actorOf('raz', ['posSupervise']);
    // the password is changed while the old one is still being checked (its owner saw a stranger at their PC)
    const stale = ended(setPin(db, raz, { pin: PIN, password: 'raz-pass-123' }, 'net:10.0.0.9'));
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run('scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA$' + 'B'.repeat(86), raz.id);
    expect(await stale).toMatchObject({ status: 403, details: { need: 'password' } });
    // made inactive, or no longer a supervisor, meanwhile
    const who2 = await signInAgain();
    const gone = ended(setPin(db, raz, { pin: PIN, password: 'raz-pass-456' }, 'net:10.0.0.9'));
    db.prepare('UPDATE users SET roles = ? WHERE id = ?').run(JSON.stringify(['pos']), raz.id);
    expect(await gone).toMatchObject({ status: 403, details: { need: 'posSupervise' } });
    db.prepare('UPDATE users SET roles = ?, active = 0 WHERE id = ?').run(JSON.stringify(['supervisor']), raz.id);
    await expect(setPin(db, raz, { pin: PIN, password: 'raz-pass-456' }, 'net:10.0.0.9')).rejects.toMatchObject({ status: 403 });
    expect(pins()).toEqual([]);
    expect(who.raz && who2).toBeTruthy();

    async function signInAgain(): Promise<boolean> {
      expect((await post(`/api/users/${raz.id}/password`, { password: 'raz-pass-456' }, who.admin!)).statusCode).toBe(200);
      return true;
    }
  });

  it('refuses a person with no password while sign-in is on, and one that started before sign-in was switched on', async () => {
    await post('/api/plan/trial', {});
    const ownerId = (await get('/api/users')).json()[0].id as string;
    expect((await post('/api/users', { username: 'mer', name: 'Mer', roles: ['supervisor'] })).statusCode).toBe(201);
    const mer = actorOf('mer', ['posSupervise']);
    const ownerActor: Actor = { id: ownerId, name: 'Admin', username: 'admin', roles: ['admin'], permissions: ['admin', 'posSupervise'] };
    // asked with sign-in off (nothing to prove), written after it was switched on: refused
    expect((await post(`/api/users/${ownerId}/password`, { password: 'admin-pass-123' })).statusCode).toBe(200);
    const early = ended(setPin(db, ownerActor, { pin: PIN }));
    expect((await put('/api/auth/signin', { on: true })).statusCode).toBe(200);
    expect(await early).toMatchObject({ status: 403, details: { need: 'password' } });
    // nobody can have signed in without a password: not let through unasked, whatever is sent
    await expect(setPin(db, mer, { pin: PIN })).rejects.toMatchObject({ status: 403 });
    await expect(setPin(db, mer, { pin: PIN, password: '' })).rejects.toMatchObject({ status: 403 });
    expect(pins()).toEqual([]);
    // and nobody at all without being a user
    await expect(setPin(db, { ...mer, id: null }, { pin: PIN })).rejects.toMatchObject({ status: 403 });
    expect(() => removePin(db, 'nobody', 'Admin')).toThrow();
  });

  it('takes two requests at once: each proves the password, one PIN stays, and it is the one that approves', async () => {
    const who = await signIn({ las: ['pos'], raz: ['supervisor'] });
    const both = await Promise.all([
      put('/api/pos/pin', { pin: PIN, password: 'raz-pass-123' }, who.raz!),
      put('/api/pos/pin', { pin: '825471', password: 'raz-pass-123' }, who.raz!)
    ]);
    expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(pins()).toHaveLength(1);
    expect((await put('/api/pos/rules', RULES_ON, who.admin!)).statusCode).toBe(200);
    const shift = await openShift(who.las!);
    const tries = await Promise.all([PIN, '825471'].map(async (pin) => (await post('/api/pos/approve', { shiftId: shift.id, action: 'no_sale', pin }, who.las!)).statusCode));
    expect(tries.sort()).toEqual([200, 400]);
    // a removal and a new PIN at once end one way or the other, never half
    const race = await Promise.all([
      put('/api/pos/pin', { pin: '639205', password: 'raz-pass-123' }, who.raz!),
      app.inject({ method: 'DELETE', url: `/api/users/${idOf('raz')}/pos-pin`, headers: who.admin! })
    ]);
    expect(race.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(pins().length).toBeLessThanOrEqual(1);
  });

  it('never writes or answers a PIN, its hash or a password', async () => {
    const who = await signIn({ las: ['pos'], raz: ['supervisor'] });
    const said: string[] = [];
    const keep = <T extends { body: string }>(r: T): T => { said.push(r.body); return r; };
    keep(await put('/api/pos/pin', { pin: PIN, password: 'secret-wrong-pass' }, who.raz!));
    keep(await put('/api/pos/pin', { pin: '123456', password: 'raz-pass-123' }, who.raz!));
    keep(await put('/api/pos/pin', { pin: PIN, password: 'raz-pass-123' }, who.raz!));
    keep(await put('/api/pos/pin', { pin: '9'.repeat(13), password: 'raz-pass-123' }, who.raz!));
    keep(await get('/api/users', who.admin!));
    keep(await get('/api/pos/rules', who.admin!));
    const hash = pins()[0]!.pin_hash;
    keep(await del(`/api/users/${idOf('raz')}/pos-pin`, who.admin!));
    keep(await get('/api/audit', who.admin!));
    const log = JSON.stringify(db.prepare('SELECT * FROM audit_log').all());
    const secrets = [PIN, '123456', '9'.repeat(13), 'secret-wrong-pass', 'raz-pass-123', hash, hash.split('$').pop()!];
    for (const text of [...said, log]) for (const secret of secrets) expect(text.includes(secret), secret).toBe(false);
    expect(log).toContain('remove_pin');
    expect(log).toContain('password_failed');
  });
});

describe('a refund at the till (security review #6)', () => {
  it('needs a supervisor on the server for a return or a cancel of a till sale, and an exchange only on the cashier\'s own shift', async () => {
    const who = await signIn({ las: ['pos', 'sales'], kay: ['pos', 'sales'], raz: ['supervisor'] });
    expect((await put('/api/pos/pin', { pin: '407193', password: 'raz-pass-123' }, who.raz!)).statusCode).toBe(200);
    expect((await put('/api/pos/rules', { supervisor: { lineDelete: false, void: false, price: false, discountPct: 0, noSale: false, refund: true, creditOver: false } }, who.admin!)).statusCode).toBe(200);
    const shift = await openShift(who.las!);
    const sale = (await post(`/api/pos/shifts/${shift.id}/sales`, { currency: 'IQD', discount: 0, lines: [tea(2)] }, who.las!)).json();
    const ret = { date: sale.invoice.date, payment: 'cash', cashAccountCode: '1811', lines: [{ lineNo: 1, qtyMilli: 1000 }] };
    expect((await post(`/api/invoices/${sale.invoice.id}/returns`, ret, who.las!)).json()).toMatchObject({ details: [{ code: 'pos_needs_supervisor', action: 'refund' }] });
    expect((await post(`/api/invoices/${sale.invoice.id}/cancel`, {}, who.las!)).json()).toMatchObject({ details: [{ code: 'pos_needs_supervisor', action: 'refund' }] });
    const ok = (await post('/api/pos/approve', { shiftId: shift.id, action: 'refund', pin: '407193', invoiceId: sale.invoice.id, lines: ret.lines }, who.las!)).json();
    const done = await post(`/api/invoices/${sale.invoice.id}/returns`, { ...ret, approvals: [ok.token] }, who.las!);
    expect(done.statusCode, done.body).toBe(201);
    // used once
    expect((await post(`/api/invoices/${sale.invoice.id}/returns`, { ...ret, approvals: [ok.token] }, who.las!)).json()).toMatchObject({ details: [{ code: 'pos_needs_supervisor' }] });
    // another cashier can't take money out of this drawer by an exchange
    const kayShift = await openShift(who.kay!, 'K1');
    void kayShift;
    expect((await post(`/api/clothing/shifts/${shift.id}/exchange`, { invoiceId: sale.invoice.id, back: [{ lineNo: 1, qtyMilli: 1000 }] }, who.kay!)).statusCode).toBeGreaterThanOrEqual(400);
    expect((await post(`/api/clothing/shifts/${shift.id}/exchange`, { invoiceId: sale.invoice.id, back: [{ lineNo: 1, qtyMilli: 1000 }] }, who.kay!)).json().error).not.toBe(undefined);
  });
});

describe('a blind close', () => {
  it('hides the cash expected from a cashier; a supervisor and the books still read it', async () => {
    const who = await signIn({ las: ['pos'], raz: ['supervisor'] });
    expect((await put('/api/pos/rules', { blindClose: true }, who.admin!)).statusCode).toBe(200);
    const shift = await openShift(who.las!);
    const sold = await post(`/api/pos/shifts/${shift.id}/sales`, { currency: 'IQD', discount: 0, lines: [tea(1)] }, who.las!);
    expect(sold.json().shift).toMatchObject({ blind: true, expected: { IQD: 0, USD: 0 } });
    expect((await get('/api/pos/current', who.las!)).json().shift.blind).toBe(true);
    // the day close tells them nothing more while the shift is open (security review #3); the shift's local day, as the
    // day close counts it (its UTC date is the day before between midnight and 3 am in Iraq)
    const day = (await get(`/api/brief/day-close?date=${todayIso(new Date((shift as unknown as { openedAt: string }).openedAt))}`, who.las!)).json();
    expect(day.registers[0]).toMatchObject({ blind: true, expected: { IQD: 0 }, sales: { IQD: 0 }, difference: null });
    expect(day.sales.gross).toBe(0);
    expect(day.methods).toEqual([]);
    const closed = await post(`/api/pos/shifts/${shift.id}/close`, { countedCash: 2_500 }, who.las!);
    expect(closed.json()).toMatchObject({ blind: true, difference: null });
    expect((await get(`/api/pos/shifts/${shift.id}`, who.raz!)).json()).toMatchObject({ expected: { IQD: 2_750 }, difference: { IQD: -250 } });
    expect((await get(`/api/pos/shifts/${shift.id}`, who.admin!)).json().blind).toBeUndefined();
  });
});

describe('the open-price item', () => {
  it('sells to the cashiers named, up to the most, with a note', async () => {
    const who = await signIn({ las: ['pos'], raz: ['pos'] });
    const lasId = (await get('/api/users', who.admin!)).json().find((u: { username: string }) => u.username === 'las').id;
    expect((await put('/api/pos/rules', { misc: { itemId: miscId, max: 10_000, users: [lasId] } }, who.admin!)).statusCode).toBe(200);
    expect((await put('/api/pos/rules', { misc: { itemId: teaId, max: 10_000, users: null } }, who.admin!)).json()).toMatchObject({ details: [{ code: 'pos_misc_item_invalid' }] });
    expect((await get('/api/pos/rules', who.las!)).json().misc).toEqual({ itemId: miscId, max: 10_000, allowed: true });
    expect((await get('/api/pos/rules', who.raz!)).json().misc.allowed).toBe(false);
    const line = (price: number) => ({ itemId: miscId, qtyMilli: 1000, unitPrice: price });
    const las = await openShift(who.las!, 'L');
    expect((await post(`/api/pos/shifts/${las.id}/sales`, { currency: 'IQD', discount: 0, lines: [line(5_000)] }, who.las!)).json()).toMatchObject({ details: [{ code: 'pos_misc_note_required' }] });
    expect((await post(`/api/pos/shifts/${las.id}/sales`, { currency: 'IQD', discount: 0, notes: 'bag', lines: [line(15_000)] }, who.las!)).json()).toMatchObject({ details: [{ code: 'pos_misc_over_max' }] });
    expect((await post(`/api/pos/shifts/${las.id}/sales`, { currency: 'IQD', discount: 0, notes: 'bag', lines: [line(5_000)] }, who.las!)).statusCode).toBe(201);
    const raz = await openShift(who.raz!, 'R');
    expect((await post(`/api/pos/shifts/${raz.id}/sales`, { currency: 'IQD', discount: 0, notes: 'bag', lines: [line(5_000)] }, who.raz!)).json()).toMatchObject({ details: [{ code: 'pos_misc_not_allowed' }] });
    // two of them in one basket are two lines, each at its own amount
    const two = await post(`/api/pos/shifts/${las.id}/sales`, { currency: 'IQD', discount: 0, notes: 'bag · ice', lines: [line(2_000), line(5_000)] }, who.las!);
    expect(two.statusCode, two.body).toBe(201);
    expect(two.json().invoice).toMatchObject({ total: 7_000, lines: [{ unitPrice: 2_000 }, { unitPrice: 5_000 }] });
  });

  it('a dollar sale of it is held to the most in dinars, at the rate of the sale (2.1)', async () => {
    expect((await put('/api/pos/rules', { misc: { itemId: miscId, max: 10_000, users: null } })).statusCode).toBe(200);
    const shift = await openShift();
    const sell = (cents: number, rateX100 = 142_000, qtyMilli = 1000) =>
      post(`/api/pos/shifts/${shift.id}/sales`, { currency: 'USD', rateX100, discount: 0, notes: 'bag', lines: [{ itemId: miscId, qtyMilli, unitPrice: cents }] });
    // 5,000 dinars at 1,420 are $3.52; the 5,000 sent as cents by an older till would be 71,000 dinars
    expect((await sell(352)).statusCode).toBe(201);
    expect((await sell(5_000)).json()).toMatchObject({ details: [{ code: 'pos_misc_over_max' }] });
    // 10,000 dinars at 1,450 are $6.896…: the $6.90 the till makes of them is 10,005 dinars, and still sold
    const most = await sell(690, 145_000);
    expect(most.statusCode, most.body).toBe(201);
    expect((await sell(691, 145_000)).json()).toMatchObject({ details: [{ code: 'pos_misc_over_max' }] });
    // the line's value, not one unit's: three times $3.52 are 14,995 dinars
    expect((await sell(352, 142_000, 3000)).json()).toMatchObject({ details: [{ code: 'pos_misc_over_max' }] });
  });

  it('tells an admin who may sell it and where the rounding goes, so saving the card changes neither; a cashier is not told', async () => {
    const who = await signIn({ las: ['pos'], raz: ['pos'] });
    const lasId = (await get('/api/users', who.admin!)).json().find((u: { username: string }) => u.username === 'las').id;
    const account = loadAccounts(db).find((a) => a.postable && a.code.startsWith('4'))!.code;
    expect((await put('/api/pos/rules', { roundingAccount: account, misc: { itemId: miscId, max: 10_000, users: [lasId] } }, who.admin!)).statusCode).toBe(200);
    const read = (await get('/api/pos/rules', who.admin!)).json();
    expect(read).toMatchObject({ roundingAccount: account, misc: { users: [lasId] } });
    // the card in Settings as it saves: every rule as it was read, one of them changed
    const saved = await put('/api/pos/rules', {
      rounding: { step: 250, mode: 'nearest' }, roundingAccount: read.roundingAccount, blindClose: read.blindClose, supervisor: read.supervisor,
      misc: { itemId: read.misc.itemId, max: read.misc.max, users: read.misc.users }, display: read.display
    }, who.admin!);
    expect(saved.statusCode, saved.body).toBe(200);
    expect((await get('/api/pos/rules', who.admin!)).json()).toMatchObject({ rounding: { step: 250 }, roundingAccount: account, misc: { users: [lasId] } });
    expect((await get('/api/pos/rules', who.raz!)).json().misc.allowed).toBe(false);
    const till = (await get('/api/pos/rules', who.las!)).json();
    expect(till).not.toHaveProperty('roundingAccount');
    expect(till.misc).not.toHaveProperty('users');
  });
});

describe('credit at the till', () => {
  it("shows the customer's debt and puts a sale over the limit through only with a supervisor's approval", async () => {
    const who = await signIn({ las: ['pos'], raz: ['supervisor'] });
    expect((await put('/api/pos/pin', { pin: '407193', password: 'raz-pass-123' }, who.raz!)).statusCode).toBe(200);
    expect((await put('/api/pos/rules', { supervisor: { lineDelete: false, void: false, price: false, discountPct: 0, noSale: false, refund: false, creditOver: true } }, who.admin!)).statusCode).toBe(200);
    const ali = (await post('/api/parties', { type: 'customer', name: 'Ali', creditLimit: 3_000 }, who.admin!)).json();
    const shift = await openShift(who.las!);
    const credit = { currency: 'IQD', discount: 0, partyId: ali.id, payments: [{ method: 'account', amount: 2_750 }], lines: [tea(1)] };
    expect((await post(`/api/pos/shifts/${shift.id}/sales`, credit, who.las!)).statusCode).toBe(201);
    expect((await get(`/api/pos/customer/${ali.id}`, who.las!)).json()).toMatchObject({ balance: 2_750, creditLimit: 3_000, overLimit: false });
    expect((await post(`/api/pos/shifts/${shift.id}/sales`, credit, who.las!)).json()).toMatchObject({ error: 'credit_limit_exceeded' });
    const ok = (await post('/api/pos/approve', { shiftId: shift.id, action: 'credit_over', pin: '407193', partyId: ali.id, amount: 2_750 }, who.las!)).json();
    expect((await post(`/api/pos/shifts/${shift.id}/sales`, { ...credit, approvals: [ok.token] }, who.las!)).statusCode).toBe(201);
    expect((await get(`/api/pos/customer/${ali.id}`, who.las!)).json()).toMatchObject({ balance: 5_500, overLimit: true });
  });
});

describe('gift vouchers', () => {
  it('sells a voucher into the drawer as a liability, pays with it in parts, gives it back on a cancel, and cancels an unused one', async () => {
    const shift = await openShift();
    const sold = await post(`/api/pos/shifts/${shift.id}/gift-vouchers`, { amount: 10_000 });
    expect(sold.statusCode, sold.body).toBe(201);
    const v = sold.json();
    expect(v).toMatchObject({ amount: 10_000, balance: 10_000, usable: true });
    expect(v.code).toMatch(/^GV[2-9A-HJ-NP-Z]{10}$/);
    expect(balanceOf('263')).toBe(-10_000);
    expect((await get('/api/pos/current')).json().shift.expected.IQD).toBe(10_000);
    // a sale of 5,500 paid 5,000 by the voucher, 500 in cash
    const sale = await post(`/api/pos/shifts/${shift.id}/sales`, { currency: 'IQD', discount: 0, lines: [tea(2)], vouchers: [{ code: v.code.toLowerCase(), amount: 5_000 }] });
    expect(sale.statusCode, sale.body).toBe(201);
    expect((await get(`/api/pos/gift-vouchers/lookup?code=${v.code}`)).json().balance).toBe(5_000);
    expect(balanceOf('263')).toBe(-5_000);
    expect(sale.json().shift.expected.IQD).toBe(10_500);
    expect((await post(`/api/pos/shifts/${shift.id}/sales`, { currency: 'IQD', discount: 0, lines: [tea(3)], vouchers: [{ code: v.code, amount: 6_000 }] })).json()).toMatchObject({ details: [{ code: 'gv_balance', balance: 5_000 }] });
    // the sale cancelled: the voucher has its 10,000 again; it was used, so it can't be cancelled meanwhile
    expect((await post(`/api/pos/gift-vouchers/${v.id}/cancel`, {})).json()).toMatchObject({ error: 'gv_used' });
    expect((await post(`/api/invoices/${sale.json().invoice.id}/cancel`, {})).statusCode).toBe(200);
    expect((await get(`/api/pos/gift-vouchers/lookup?code=${v.code}`)).json().balance).toBe(10_000);
    const cancelled = await post(`/api/pos/gift-vouchers/${v.id}/cancel`, {});
    expect(cancelled.json()).toMatchObject({ status: 'cancelled', balance: 0, usable: false });
    expect(balanceOf('263')).toBe(0);
    expect((await get('/api/pos/gift-vouchers')).json()).toMatchObject({ outstanding: 0 });
  });

  it('keeps the voucher list for an admin, and refuses a voucher from a till that was offline', async () => {
    const who = await signIn({ las: ['pos'] });
    expect((await get('/api/pos/gift-vouchers', who.las!)).statusCode).toBe(403);
    const shift = await openShift(who.las!);
    const v = (await post(`/api/pos/shifts/${shift.id}/gift-vouchers`, { amount: 5_000 }, who.las!)).json();
    const offline = { reference: 'OFF-C1-0001', soldAt: new Date().toISOString(), soldOn: new Date().toISOString().slice(0, 10) };
    expect((await post(`/api/pos/shifts/${shift.id}/sales`, { currency: 'IQD', discount: 0, lines: [tea(1)], offline, vouchers: [{ code: v.code, amount: 1_000 }] }, who.las!)).json())
      .toMatchObject({ details: [{ code: 'pos_offline_voucher' }] });
  });
});

describe('the customer screen on another device', () => {
  it('shows the basket when the company or an item has the longest name it may have', async () => {
    const long = 'x'.repeat(200);
    expect((await post('/api/items', { code: 'LONG', name: { ar: long, en: long, ku: long }, unit: 'piece', salePrice: 1_000, saleCurrency: 'IQD' })).statusCode).toBe(201);
    const tillId = (await post('/api/pos/tills', { name: 'Front', cashAccountCode: '1811', warehouseId, customerDisplay: true })).json().id;
    const { code } = (await post('/api/pos/display/code', { tillId })).json();
    await post('/api/pos/shifts', { tillId, register: 'x', cashAccountCode: '1811', warehouseId, openingCash: 0 });
    const state = { dir: 'ltr', lang: 'en', company: long, welcome: 'Welcome', totalLabel: 'Total', lines: [{ name: long, qty: '1', amount: '1,000' }], total: '1,000' };
    const sent = await post('/api/pos/display/state', { tillId, state });
    expect(sent.statusCode, sent.body).toBe(200);
    const key = (await app.inject({ method: 'POST', url: '/api/pos/display/pair', payload: { code } })).json().key as string;
    expect((await app.inject({ url: `/api/pos/display/feed?key=${key}` })).json().state).toEqual(state);
    expect((await post('/api/pos/display/state', { tillId, state: { ...state, company: `${long}x` } })).statusCode).toBe(400);
  });

  it('pairs with a code, reads only that till, and shuts out guessing', async () => {
    const tillRes = await post('/api/pos/tills', { name: 'Front', cashAccountCode: '1811', warehouseId, customerDisplay: true });
    const tillId = tillRes.json().id;
    const { code } = (await post('/api/pos/display/code', { tillId })).json();
    expect(code).toMatch(/^\d{6}$/);
    await post('/api/pos/shifts', { tillId, register: 'x', cashAccountCode: '1811', warehouseId, openingCash: 0 });
    const state = { dir: 'ltr', lang: 'en', company: 'Mer', welcome: 'Welcome', totalLabel: 'Total', lines: [{ name: 'Tea', qty: '1', amount: '2,750' }], total: '2,750' };
    expect((await post('/api/pos/display/state', { tillId, state })).statusCode).toBe(200);
    expect((await post('/api/pos/display/state', { tillId, state: { ...state, secret: 'x' } })).statusCode).toBe(400);
    // no session: the code pairs once (security review #7) and the screen goes on with its own key
    const paired = await app.inject({ method: 'POST', url: '/api/pos/display/pair', payload: { code } });
    expect(paired.statusCode, paired.body).toBe(200);
    const key = paired.json().key as string;
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect((await app.inject({ method: 'POST', url: '/api/pos/display/pair', payload: { code } })).statusCode).toBe(404);
    const feed = await app.inject({ url: `/api/pos/display/feed?key=${key}` });
    expect(feed.statusCode, feed.body).toBe(200);
    expect(feed.json().state).toEqual(state);
    expect((await app.inject({ url: `/api/pos/display/feed?key=${'0'.repeat(64)}` })).statusCode).toBe(404);
    // guessing from one place shuts that place out, never the screen with its key
    for (let i = 0; i < 25; i++) await app.inject({ method: 'POST', url: '/api/pos/display/pair', payload: { code: String(i).padStart(6, '1') } });
    expect((await app.inject({ method: 'POST', url: '/api/pos/display/pair', payload: { code: '123123' } })).statusCode).toBe(429);
    expect((await app.inject({ url: `/api/pos/display/feed?key=${key}` })).statusCode).toBe(200);
    // a right code still pairs while that place is locked out, but only for ten minutes after it was made
    const second = (await post('/api/pos/display/code', { tillId })).json().code;
    expect((await app.inject({ method: 'POST', url: '/api/pos/display/pair', payload: { code: second } })).statusCode).toBe(200);
    const third = (await post('/api/pos/display/code', { tillId })).json().code;
    db.prepare("UPDATE pos_display_codes SET created_at = '2020-01-01T00:00:00.000Z'").run();
    resetDisplayTries();
    expect((await app.inject({ method: 'POST', url: '/api/pos/display/pair', payload: { code: third } })).statusCode).toBe(404);
  });

  it("makes a code only for a till in the asker's branches", async () => {
    const tillRes = await post('/api/pos/tills', { name: 'Front', cashAccountCode: '1811', warehouseId, customerDisplay: true });
    expect(tillRes.statusCode).toBe(201);
    expect((await post('/api/pos/display/code', { tillId: 'nope' })).statusCode).toBe(404);
  });
});
