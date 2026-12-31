import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { dayStart, localDay } from '@qasa/core';
import { buildApp } from './app.ts';
import { openDatabase, type Db } from './db.ts';
import { resetLoginThrottle } from './auth.ts';

// 2.0.1: between midnight and 3 am in Iraq (UTC+3) the UTC day is still yesterday. Lists, numbers and the documents
// named in a refusal go by the day on the office PC's calendar.

process.env.TZ = 'Asia/Baghdad';

let db: Db;
let app: FastifyInstance;
let warehouseId: string;
let milkId: string;
const headers = { 'x-qasa-user': 'Mer' };
async function ok(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) {
  const r = await app.inject({ method, url, headers, ...(body === undefined ? {} : { payload: body as object }) });
  expect(r.statusCode, `${method} ${url}: ${r.body}`).toBeLessThan(300);
  return r.statusCode === 204 ? null : r.json();
}
const order = () => ({ customerName: 'Las', phone: '07501234567', address: 'Erbil', warehouseId, payment: 'cod', fee: 0, lines: [{ itemId: milkId, qtyMilli: 1_000, unitPrice: 1_500 }] });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  resetLoginThrottle();
  vi.setSystemTime(new Date('2026-12-10T09:00:00Z'));
  db = openDatabase(':memory:');
  app = buildApp(db);
  await ok('POST', '/api/plan/trial', {});
  warehouseId = (await ok('GET', '/api/warehouses'))[0].id;
  milkId = (await ok('POST', '/api/items', { code: 'MILK', name: { ar: 'حليب', en: 'Milk', ku: 'شیر' }, unit: 'piece', salePrice: 1_500, saleCurrency: 'IQD' })).id;
});
afterEach(async () => {
  vi.useRealTimers();
  await app.close();
  db.close();
});

describe('days on the office PC’s calendar', () => {
  it('runs in Iraq’s time', () => {
    expect(new Date('2026-12-16T09:00:00Z').getTimezoneOffset()).toBe(-180);
    expect(localDay('2026-12-15T22:30:00.000Z')).toBe('2026-12-16');
    expect(dayStart('2026-12-16')).toBe('2026-12-15T21:00:00.000Z');
  });

  it('lists a delivery order taken at 00:30 under that day, not the day before', async () => {
    for (const at of ['2026-12-15T20:59:00Z', '2026-12-15T21:30:00Z', '2026-12-16T20:30:00Z', '2026-12-16T21:30:00Z']) {
      vi.setSystemTime(new Date(at));
      await ok('POST', '/api/delivery/orders', order());
    }
    const on = async (from: string, to: string) => (await ok('GET', `/api/delivery/orders?from=${from}&to=${to}`)).orders.map((o: { createdAt: string }) => o.createdAt.slice(0, 16));
    expect(await on('2026-12-16', '2026-12-16')).toEqual(['2026-12-16T20:30', '2026-12-15T21:30']);
    expect(await on('2026-12-15', '2026-12-15')).toEqual(['2026-12-15T20:59']);
    expect(await on('2026-12-17', '2026-12-17')).toEqual(['2026-12-16T21:30']);
  });

  it('lists an order cancelled at 00:30 as finished that day, not the day before', async () => {
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z'));
    const [late, early] = [await ok('POST', '/api/delivery/orders', order()), await ok('POST', '/api/delivery/orders', order())];
    vi.setSystemTime(new Date('2026-12-15T20:59:00Z'));
    await ok('POST', `/api/delivery/orders/${late.id}/status`, { status: 'cancelled', reason: 'No answer' });
    vi.setSystemTime(new Date('2026-12-15T21:30:00Z'));
    await ok('POST', `/api/delivery/orders/${early.id}/status`, { status: 'cancelled', reason: 'No answer' });
    const on = async (day: string) => (await ok('GET', `/api/delivery/orders?finishedOn=${day}`)).orders.map((o: { number: string }) => o.number);
    expect(await on('2026-12-15')).toEqual([late.number]);
    expect(await on('2026-12-16')).toEqual([early.number]);
  });

  it('numbers a delivery order by the local year', async () => {
    vi.setSystemTime(new Date('2026-12-31T21:30:00Z'));
    expect((await ok('POST', '/api/delivery/orders', order())).number).toBe('DLV-2027-0001');
  });

  it('names an open delivery order by the local day it was taken', async () => {
    vi.setSystemTime(new Date('2026-12-15T21:30:00Z'));
    const o = await ok('POST', '/api/delivery/orders', order());
    const refused = await app.inject({ method: 'POST', url: `/api/items/${milkId}/remove`, headers });
    expect(refused.json()).toMatchObject({ error: 'item_on_open_document', details: { drafts: [{ type: 'delivery_order', number: o.number, date: '2026-12-16' }] } });
  });
});
