import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { todayIso } from '@qasa/core';
import { buildApp } from './app.ts';
import { openDatabase, type Db } from './db.ts';
import { resetLoginThrottle } from './auth.ts';

// 2.0.1: an item on an open delivery or wholesale order is not removed and keeps its units; goods that have already
// left the shop (an order on its way, a sale a cut-off till kept) are still sold when the item was switched off meanwhile.

let db: Db;
let app: FastifyInstance;
let warehouseId: string;
let riceId: string;
let customerId: string;
const headers = { 'x-qasa-user': 'Mer' };
const TODAY = todayIso();
const call = (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) => app.inject({ method, url, headers, ...(body === undefined ? {} : { payload: body as object }) });
async function ok(method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) {
  const r = await call(method, url, body);
  expect(r.statusCode, `${method} ${url}: ${r.body}`).toBeLessThan(300);
  return r.json();
}
const RICE = { code: 'RICE', name: { ar: 'رز', en: 'Rice', ku: 'برنج' }, unit: 'kg', salePrice: 2_000, saleCurrency: 'IQD', units: [{ unit: 'bag', factorMilli: 25_000, salePrice: null }] };
const errorOf = async (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) => (await call(method, url, body)).json();

beforeEach(async () => {
  resetLoginThrottle();
  db = openDatabase(':memory:');
  app = buildApp(db);
  await ok('POST', '/api/plan/trial', {});
  warehouseId = (await ok('GET', '/api/warehouses'))[0].id;
  customerId = (await ok('POST', '/api/parties', { type: 'customer', name: 'Las' })).id;
  riceId = (await ok('POST', '/api/items', RICE)).id;
});
afterEach(async () => {
  await app.close();
  db.close();
});

async function stock() {
  const doc = await ok('POST', '/api/stock-docs', { kind: 'opening', date: '2026-01-01', warehouseId, counterAccountCode: '21', lines: [{ itemId: riceId, qtyMilli: 100_000, unitCost: 1_000 }] });
  await ok('POST', `/api/stock-docs/${doc.id}/post`, {});
}
const delivery = (extra: object = {}) => ({ customerName: 'Las', phone: '07501234567', address: 'Erbil', warehouseId, payment: 'account', partyId: customerId, fee: 0, lines: [{ itemId: riceId, qtyMilli: 5_000, unitPrice: 2_000 }], ...extra });
async function outForDelivery(extra: object = {}) {
  const driver = await ok('POST', '/api/delivery/drivers', { name: 'Raz' });
  const o = await ok('POST', '/api/delivery/orders', delivery(extra));
  await ok('POST', `/api/delivery/orders/${o.id}/status`, { status: 'out', driverId: driver.id });
  return o as { id: string; number: string };
}

describe('an item on an open order', () => {
  it('on a delivery order: not removed and its base unit kept, whether it is new, being prepared or out; free once it is cancelled', async () => {
    const driver = await ok('POST', '/api/delivery/drivers', { name: 'Raz' });
    const o = await ok('POST', '/api/delivery/orders', delivery());
    const drafts = [{ type: 'delivery_order', id: o.id, number: o.number, date: TODAY }];
    for (const status of ['new', 'preparing', 'out']) {
      if (status !== 'new') await ok('POST', `/api/delivery/orders/${o.id}/status`, { status, driverId: driver.id });
      expect(await errorOf('POST', `/api/items/${riceId}/remove`), status).toMatchObject({ error: 'item_on_open_document', details: { drafts } });
      expect(await errorOf('PUT', `/api/items/${riceId}`, { ...RICE, unit: 'g', units: [] }), status).toMatchObject({ error: 'base_unit_in_use', details: { drafts } });
    }
    await ok('POST', `/api/delivery/orders/${o.id}/status`, { status: 'cancelled', reason: 'changed their mind' });
    await ok('POST', `/api/items/${riceId}/remove`, {});
  });

  it('on a wholesale order: not removed and its base unit kept while it is a draft or approved', async () => {
    await stock();
    const o = await ok('POST', '/api/wholesale/orders', { partyId: customerId, date: TODAY, warehouseId, currency: 'IQD', rateX100: 100, lines: [{ itemId: riceId, qtyMilli: 5_000, unitPrice: 2_000 }] });
    const drafts = [{ type: 'ws_order', id: o.id, number: o.number, date: TODAY }];
    for (const status of ['draft', 'approved']) {
      db.prepare('UPDATE ws_orders SET status = ? WHERE id = ?').run(status, o.id);
      expect(await errorOf('POST', `/api/items/${riceId}/remove`), status).toMatchObject({ error: 'item_on_open_document', details: { drafts } });
    }
    db.prepare("UPDATE ws_orders SET status = 'cancelled' WHERE id = ?").run(o.id);
    await ok('POST', `/api/items/${riceId}/remove`, {});
  });

  it('keeps the unit its lines are typed in, and that unit’s factor', async () => {
    await ok('POST', '/api/delivery/orders', delivery({ lines: [{ itemId: riceId, unit: 'bag', unitQtyMilli: 2_000, unitPrice: 50_000 }] }));
    expect(await errorOf('PUT', `/api/items/${riceId}`, { ...RICE, units: [] })).toMatchObject({ error: 'unit_in_use', details: { drafts: [{ type: 'delivery_order' }] } });
    expect(await errorOf('PUT', `/api/items/${riceId}`, { ...RICE, units: [{ unit: 'bag', factorMilli: 20_000, salePrice: null }] })).toMatchObject({ error: 'unit_factor_in_use' });
  });
});

describe('goods that have left the shop', () => {
  it('are sold when the order is delivered, though the item was switched off (or removed) on the way', async () => {
    await stock();
    const first = await outForDelivery();
    await ok('PUT', `/api/items/${riceId}`, { ...RICE, active: false });
    expect(await ok('POST', `/api/delivery/orders/${first.id}/status`, { status: 'delivered' })).toMatchObject({ status: 'delivered', total: 10_000 });
    // a new order still can't name it
    expect(await errorOf('POST', '/api/delivery/orders', delivery())).toMatchObject({ details: [{ code: 'item_invalid', line: 1 }] });
    await ok('PUT', `/api/items/${riceId}`, RICE);
    const second = await outForDelivery();
    // (removed by 2.0.0, which did not look at delivery orders)
    db.prepare('UPDATE items SET active = 0, removed_at = ? WHERE id = ?').run(new Date().toISOString(), riceId);
    expect(await ok('POST', `/api/delivery/orders/${second.id}/status`, { status: 'delivered' })).toMatchObject({ status: 'delivered' });
    expect(db.prepare('SELECT active FROM items WHERE id = ?').get(riceId)).toEqual({ active: 0 });
  });

  it.each([['switched off', false], ['removed', true]])('the delivery fee’s own item comes back when it was %s', async (_how, removed) => {
    await stock();
    const first = await outForDelivery({ fee: 2_000 });
    await ok('POST', `/api/delivery/orders/${first.id}/status`, { status: 'delivered' });
    const fee = db.prepare("SELECT id FROM items WHERE code = 'DELIVERY-FEE'").get() as { id: string };
    if (removed) await ok('POST', `/api/items/${fee.id}/remove`, {});
    else db.prepare('UPDATE items SET active = 0 WHERE id = ?').run(fee.id);
    const second = await outForDelivery({ fee: 2_000 });
    expect(await ok('POST', `/api/delivery/orders/${second.id}/status`, { status: 'delivered' })).toMatchObject({ status: 'delivered', total: 12_000 });
    expect(db.prepare('SELECT active, removed_at FROM items WHERE id = ?').get(fee.id)).toEqual({ active: 1, removed_at: null });
  });

  it('are taken from a till that was cut off when the item was removed after the sale, never when it was removed before', async () => {
    await stock();
    const shift = await ok('POST', '/api/pos/shifts', { register: 'C1', cashAccountCode: '1811', warehouseId, openingCash: 0 });
    const now = Date.now();
    const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
    db.prepare('UPDATE pos_shifts SET opened_at = ? WHERE id = ?').run(at(-120), shift.id);
    await ok('POST', `/api/items/${riceId}/remove`, {});
    db.prepare('UPDATE items SET removed_at = ? WHERE id = ?').run(at(-60), riceId);
    let n = 0;
    const kept = (soldAt: string | null) => call('POST', `/api/pos/shifts/${shift.id}/sales`, {
      currency: 'IQD', discount: 0, lines: [{ itemId: riceId, qtyMilli: 1_000, unitPrice: 2_000 }],
      ...(soldAt ? { offline: { reference: `OFF-C1-00000${++n}`, soldAt, soldOn: TODAY } } : {})
    });
    const refused = { details: [{ code: 'item_invalid', line: 1 }] };
    expect((await kept(at(-30))).json()).toMatchObject(refused);
    expect((await kept(null)).json()).toMatchObject(refused);
    // a moment before the shift was opened is not this till's sale
    expect((await kept(at(-180))).json()).toMatchObject(refused);
    const taken = await kept(at(-90));
    expect(taken.statusCode, taken.body).toBe(201);
    expect(taken.json().invoice).toMatchObject({ total: 2_000, status: 'posted' });
    expect(db.prepare('SELECT active FROM items WHERE id = ?').get(riceId)).toEqual({ active: 0 });
  });
});
