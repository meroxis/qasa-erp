import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { RS_KITCHEN_CANCELLED_MINUTES, RS_PRINT_HOLD_SECONDS, RS_PRINT_MAX_MINUTES, todayIso } from '@qasa/core';
import { buildApp } from './app.ts';
import { openDatabase, type Db } from './db.ts';
import { resetLoginThrottle } from './auth.ts';

// Restaurants (2.1), the kitchen always learns what to cook and what to stop: a ticket waits on the server until a PC
// says it was printed, each held by one PC at a time; a phone's orders go to the PC an admin chose; a whole order
// cancelled gives the kitchen a cancel ticket per station and stays on its screen for a few minutes.

let db: Db;
let app: FastifyInstance;
type H = Record<string, string>;
const owner: H = { 'x-qasa-user': encodeURIComponent('Mer'), 'x-qasa-client': '1' };
const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown, h: H = owner) =>
  app.inject({ method, url, headers: h, ...(body === undefined ? {} : { payload: body as object }) });
const ok = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown, h: H = owner) => {
  const res = await call(method, url, body, h);
  expect(res.statusCode, `${method} ${url}: ${res.body}`).toBeLessThan(300);
  return res.body ? res.json() : null;
};
const n = (en: string) => ({ ar: en, en, ku: en });
const TILL = 'pc-till-0001';
const KITCHEN = 'pc-kitchen-01';
const OTHER = 'pc-other-0001';
interface Ticket { printId?: string; ticket: number; station: string; type: string; tableName: string | null; lines: { code: string; qtyMilli: number; reason?: string; cancelled?: true }[] }
let kebab = '';
let tea = '';
let tables: { id: string }[] = [];

beforeEach(async () => {
  resetLoginThrottle();
  db = openDatabase(':memory:');
  app = buildApp(db);
  await ok('POST', '/api/plan/trial', {});
  const drinks = await ok('POST', '/api/item-categories', { code: 'DRINKS', name: n('Drinks') });
  const item = async (code: string, price: number, extra: object = {}) =>
    (await ok('POST', '/api/items', { code, name: n(code), unit: 'piece', salePrice: price, saleCurrency: 'IQD', trackStock: false, ...extra })).id as string;
  kebab = await item('KEBAB', 12_000);
  tea = await item('TEA', 1_000, { categoryId: drinks.id });
  tables = (await ok('POST', '/api/restaurant/room', { tables: 4, family: 0 })).tables;
  await ok('PUT', '/api/restaurant/kitchen-settings', { tickets: 'print', stations: [{ categoryId: drinks.id, station: 'bar' }] });
});
afterEach(async () => {
  vi.useRealTimers();
  await app.close();
  db.close();
});

const open = async (table = 0) => (await ok('POST', '/api/restaurant/orders', { kind: 'table', tableId: tables[table]!.id, guests: 2 })) as { id: string };
const add = (id: string, ...lines: [string, number][]) => ok('POST', `/api/restaurant/orders/${id}/lines`, { lines: lines.map(([itemId, q]) => ({ itemId, qtyMilli: q * 1000 })) });
const send = (id: string, body: object = {}) => ok('POST', `/api/restaurant/orders/${id}/send`, body) as Promise<{ tickets: Ticket[]; printing: string; order: { lines: { id: string }[] } }>;
const claim = async (pc: string, what = 'phones', h: H = owner) => (await ok('POST', '/api/restaurant/prints/claim', { pc, what }, h)) as { on: boolean; busy: boolean; tickets: Ticket[] };
const report = (t: Ticket, pc: string, state: string) => ok('POST', `/api/restaurant/prints/${t.printId}`, { pc, state });
const choose = (pc: string, on = true) => ok('PUT', '/api/restaurant/print-pc', { pc, on });
const pass = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000);
const freeze = () => vi.useFakeTimers({ toFake: ['Date'] });

describe('a ticket on its way to a printer', () => {
  it('is held by the PC that sent it, and no other PC prints it, even one that prints the phones\' orders', async () => {
    await choose(KITCHEN);
    const o = await open();
    await add(o.id, [kebab, 1], [tea, 2]);
    const sent = await send(o.id, { pc: TILL });
    expect(sent.tickets.map((t) => [t.station, !!t.printId])).toEqual([['bar', true], ['kitchen', true]]);
    expect((await claim(KITCHEN)).tickets).toEqual([]);
    for (const t of sent.tickets) expect(await report(t, TILL, 'printed')).toEqual({ mine: true });
    // printed is printed: not again by anyone, and said twice changes nothing
    expect(await report(sent.tickets[0]!, TILL, 'printed')).toEqual({ mine: false });
    expect((await claim(TILL, 'lost')).tickets).toEqual([]);
  });

  it('sent from a phone goes to the PC an admin chose, to one of two that ask, once', async () => {
    const o = await open();
    await add(o.id, [kebab, 1], [tea, 2]);
    const sent = await send(o.id);
    // nobody prints what phones send yet: the phone is told
    expect(sent).toMatchObject({ printing: 'none' });
    expect(sent.tickets.every((t) => t.printId === undefined)).toBe(true);
    expect(await claim(KITCHEN)).toEqual({ on: false, busy: false, tickets: [] });
    await choose(KITCHEN);
    await choose(OTHER);
    const [a, b] = await Promise.all([claim(KITCHEN), claim(OTHER)]);
    expect([...a.tickets, ...b.tickets].map((t) => t.station).sort()).toEqual(['bar', 'kitchen']);
    expect((await claim(OTHER)).tickets).toEqual([]);
    // a PC is there now
    await add(o.id, [tea, 1]);
    expect((await send(o.id)).printing).toBe('pc');
    freeze();
    pass(120);
    await add(o.id, [tea, 1]);
    expect((await send(o.id)).printing).toBe('none');
    // the choice taken back
    await choose(KITCHEN, false);
    expect((await claim(KITCHEN)).on).toBe(false);
    expect(await ok('GET', `/api/restaurant/print-pc?pc=${KITCHEN}`)).toEqual({ on: false, others: 1 });
  });

  it('is free again when the PC that held it was switched off; kept as long as it says it is still at it', async () => {
    await choose(KITCHEN);
    const o = await open();
    await add(o.id, [kebab, 1]);
    const [t] = (await send(o.id, { pc: TILL })).tickets;
    freeze();
    pass(RS_PRINT_HOLD_SECONDS - 10);
    expect(await report(t!, TILL, 'hold')).toEqual({ mine: true });
    pass(RS_PRINT_HOLD_SECONDS - 10);
    expect((await claim(KITCHEN)).tickets).toEqual([]);
    // the print window is open (the page stops), or the ticket failed and waits for a person: longer
    await report(t!, TILL, 'long');
    pass(RS_PRINT_HOLD_SECONDS * 3);
    expect((await claim(KITCHEN)).tickets).toEqual([]);
    pass(1_000);
    const taken = await claim(KITCHEN);
    expect(taken.tickets.map((x) => x.printId)).toEqual([t!.printId]);
    // the first one comes back: it is told the ticket is no longer its own
    expect(await report(t!, TILL, 'hold')).toEqual({ mine: false });
    expect(await report(t!, TILL, 'printed')).toEqual({ mine: false });
    expect(await report(taken.tickets[0]!, KITCHEN, 'printed')).toEqual({ mine: true });
  });

  it('comes back to the PC that sent it after a lost answer, or after its page was closed', async () => {
    const o = await open();
    await add(o.id, [kebab, 1]);
    const [t] = (await send(o.id, { pc: TILL })).tickets;
    expect((await claim(TILL, 'own')).tickets).toEqual([]);
    expect((await claim(TILL, 'lost')).tickets.map((x) => x.printId)).toEqual([t!.printId]);
    expect((await claim(OTHER, 'lost')).tickets).toEqual([]);
    freeze();
    pass(RS_PRINT_HOLD_SECONDS + 1);
    expect((await claim(TILL, 'own')).tickets.map((x) => x.printId)).toEqual([t!.printId]);
  });

  it('prints as things stand now: the table moved to, what was cancelled crossed out, nothing once all of it is', async () => {
    await choose(KITCHEN);
    const o = await open();
    const lines = (await add(o.id, [kebab, 3])).lines as { id: string }[];
    await send(o.id);
    await ok('POST', `/api/restaurant/orders/${o.id}/move`, { tableId: tables[2]!.id });
    await ok('POST', `/api/restaurant/orders/${o.id}/lines/${lines[0]!.id}/void`, { reason: 'Too many', qtyMilli: 1_000 });
    const { tickets } = await claim(KITCHEN);
    expect(tickets.map((t) => [t.type, t.tableName])).toEqual([['order', '3'], ['cancel', '3']]);
    expect(tickets[0]!.lines.map((l) => [l.qtyMilli, !!l.cancelled])).toEqual([[2_000, false], [1_000, true]]);
    expect(tickets[1]!.lines).toMatchObject([{ qtyMilli: 1_000, reason: 'Too many' }]);
    // another, cancelled whole before any PC printed it: only the cancel ticket
    const b = await open(1);
    await add(b.id, [tea, 1]);
    await send(b.id);
    await ok('POST', `/api/restaurant/orders/${b.id}/cancel`, { reason: 'Left' });
    expect((await claim(KITCHEN)).tickets.map((t) => t.type)).toEqual(['cancel']);
  });

  it('follows its order when two tables are joined, and is not printed an hour late', async () => {
    await choose(KITCHEN);
    const a = await open(0);
    const b = await open(1);
    await add(a.id, [kebab, 1]);
    await add(b.id, [tea, 1]);
    await send(b.id, { pc: TILL });
    await send(a.id);
    await ok('POST', `/api/restaurant/orders/${a.id}/merge`, { intoId: b.id });
    expect((await claim(KITCHEN)).tickets).toMatchObject([{ ticket: 2, tableName: '2', lines: [{ code: 'KEBAB' }] }]);
    await add(b.id, [kebab, 1]);
    await send(b.id);
    freeze();
    pass(RS_PRINT_MAX_MINUTES * 60 + 5);
    expect((await claim(KITCHEN)).tickets).toEqual([]);
  });

  it('a kitchen with its screen only: nothing waits for a printer', async () => {
    await choose(KITCHEN);
    await ok('PUT', '/api/restaurant/kitchen-settings', { tickets: 'screen', stations: [] });
    const o = await open();
    await add(o.id, [kebab, 1]);
    const sent = await send(o.id, { pc: TILL });
    expect(sent.printing).toBe('screen');
    expect(sent.tickets[0]!.printId).toBeUndefined();
    expect(await claim(KITCHEN)).toEqual({ on: false, busy: false, tickets: [] });
  });

  it('gives the till the tickets of a payment again when its answer was lost', async () => {
    const warehouseId = (await ok('GET', '/api/warehouses'))[0].id;
    const s = await ok('POST', '/api/pos/shifts', { register: 'Counter 1', cashAccountCode: '1811', warehouseId, openingCash: 0 });
    const o = await ok('POST', '/api/restaurant/orders', { kind: 'takeaway' });
    await add(o.id, [tea, 2]);
    const key = { ...owner, 'x-qasa-idempotency': '11111111-2222-4333-8444-555555555555' };
    const first = await ok('POST', `/api/restaurant/orders/${o.id}/pay`, { shiftId: s.id, pc: TILL }, key);
    const again = await ok('POST', `/api/restaurant/orders/${o.id}/pay`, { shiftId: s.id, pc: TILL }, key);
    expect(first.tickets[0].printId).toBeTruthy();
    expect(again.tickets.map((t: Ticket) => t.printId)).toEqual(first.tickets.map((t: Ticket) => t.printId));
  });

  it('only an admin chooses the PC; whoever takes orders asks for their own', async () => {
    const user = (await ok('GET', '/api/users'))[0];
    await ok('POST', `/api/users/${user.id}/password`, { password: 'admin-pass-123' });
    await ok('POST', '/api/users', { username: 'las', name: 'Las', password: 'las-pass-1234', roles: ['sales'] });
    await ok('POST', '/api/users', { username: 'raz', name: 'Raz', password: 'raz-pass-1234', roles: ['storekeeper'] });
    await choose(KITCHEN);
    await ok('PUT', '/api/auth/signin', { on: true });
    const login = async (username: string, password: string) => {
      const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password }, headers: { 'x-qasa-client': '1' } });
      return { cookie: String(res.headers['set-cookie']).split(';')[0]!, 'x-qasa-client': '1' };
    };
    const las = await login('las', 'las-pass-1234');
    const raz = await login('raz', 'raz-pass-1234');
    expect((await call('PUT', '/api/restaurant/print-pc', { pc: OTHER, on: true }, las)).statusCode).toBe(403);
    expect((await call('POST', '/api/restaurant/prints/claim', { pc: KITCHEN, what: 'phones' })).statusCode).toBe(401);
    expect((await claim(KITCHEN, 'phones', raz)).on).toBe(true);
    expect((await call('POST', '/api/restaurant/prints/claim', { pc: TILL, what: 'own' }, raz)).statusCode).toBe(403);
    expect((await claim(TILL, 'own', las)).on).toBe(true);
  });
});

describe('a whole order cancelled', () => {
  it('gives one cancel ticket per station for what was sent, and stays on the kitchen\'s screen crossed out for a few minutes', async () => {
    const o = await open();
    const lines = (await add(o.id, [kebab, 2], [tea, 2])).lines as { id: string }[];
    await send(o.id, { pc: TILL });
    await ok('POST', `/api/restaurant/orders/${o.id}/lines/${lines[0]!.id}/void`, { reason: 'Burnt', qtyMilli: 1_000, pc: TILL });
    await add(o.id, [kebab, 5]);
    const res = await ok('POST', `/api/restaurant/orders/${o.id}/cancel`, { reason: 'They left' }) as { order: { status: string }; tickets: Ticket[] };
    expect(res.order.status).toBe('cancelled');
    expect(res.tickets.map((t) => [t.type, t.ticket, t.station, t.lines.map((l) => [l.code, l.qtyMilli, l.reason])])).toEqual([
      ['cancel', 1, 'kitchen', [['KEBAB', 1_000, 'They left']]], ['cancel', 1, 'bar', [['TEA', 2_000, 'They left']]]
    ]);
    const { cooking } = await ok('GET', '/api/restaurant/kitchen') as { cooking: { cancelledAt: string | null; lines: { voided: boolean }[] }[] };
    expect(cooking).toHaveLength(2);
    for (const t of cooking) { expect(t.cancelledAt).not.toBeNull(); expect(t.lines.every((l) => l.voided)).toBe(true); }
    freeze();
    pass(RS_KITCHEN_CANCELLED_MINUTES * 60 + 1);
    expect((await ok('GET', '/api/restaurant/kitchen')).cooking).toEqual([]);
  });

  it('one held by the PC that cancelled, to print; none for an order the kitchen had nothing of', async () => {
    const o = await open();
    await add(o.id, [kebab, 1]);
    await send(o.id, { pc: TILL });
    const res = await ok('POST', `/api/restaurant/orders/${o.id}/cancel`, { reason: 'Left', pc: TILL });
    expect(res.tickets).toMatchObject([{ type: 'cancel', printId: expect.any(String) }]);
    const empty = await open();
    await add(empty.id, [kebab, 1]);
    expect((await ok('POST', `/api/restaurant/orders/${empty.id}/cancel`, { reason: 'Left', pc: TILL })).tickets).toEqual([]);
  });

  it('a ticket whose only dish was cancelled stays a few minutes too, unless it had left the kitchen', async () => {
    const o = await open();
    const lines = (await add(o.id, [kebab, 1], [tea, 1])).lines as { id: string }[];
    await send(o.id);
    await ok('POST', `/api/restaurant/orders/${o.id}/ready`, { ticket: 1, station: 'bar', ready: true });
    for (const l of lines) await ok('POST', `/api/restaurant/orders/${o.id}/lines/${l.id}/void`, { reason: 'Changed' });
    const kitchen = await ok('GET', '/api/restaurant/kitchen');
    expect(kitchen.cooking).toMatchObject([{ station: 'kitchen', readyAt: null, lines: [{ voided: true }] }]);
    expect(kitchen.cooking[0].cancelledAt).not.toBeNull();
    expect(kitchen.done).toEqual([]);
  });
});

describe('the orders of a day', () => {
  it('are those of the shop\'s own day: closed just after midnight is today, not yesterday', async () => {
    const o = await open();
    await add(o.id, [kebab, 1]);
    const at = (h: number, day = 0) => { const d = new Date(); d.setDate(d.getDate() + day); d.setHours(h, 30, 0, 0); return d.toISOString(); };
    // opened last night, closed half an hour after midnight
    db.prepare("UPDATE rs_orders SET status = 'closed', opened_at = ?, closed_at = ? WHERE id = ?").run(at(22, -1), at(0), o.id);
    const today = todayIso();
    const list = async (q: string) => ((await ok('GET', `/api/restaurant/orders?${q}`)).orders as { id: string }[]).map((x) => x.id);
    expect(await list(`status=closed&from=${today}&to=${today}`)).toEqual([o.id]);
    db.prepare('UPDATE rs_orders SET closed_at = ? WHERE id = ?').run(at(23, -1), o.id);
    expect(await list(`status=closed&from=${today}&to=${today}`)).toEqual([]);
    expect(await list(`from=${today}`)).toEqual([]);
  });
});
