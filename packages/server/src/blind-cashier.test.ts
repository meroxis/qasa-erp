import { afterAll, beforeAll, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { todayIso } from '@qasa/core';
import { buildApp } from './app.ts';
import { openDatabase, type Db } from './db.ts';
import { resetLoginThrottle } from './auth.ts';
import { apiRoutes } from './routes.ts';

// 2.0.1: a cashier who closes blind counts the drawer without knowing the day's takings. Every route they may read is
// asked here, so a new report can't give them away: none names the day's total, or the amounts it is made of.

let db: Db;
let app: FastifyInstance;
type H = Record<string, string>;
const owner: H = { 'x-qasa-user': 'Mer', 'x-qasa-client': '1' };
let raz: H;
let admin: H;
let shiftId: string;
let modelId: string;
let customerId: string;
let teaId: string;
let warehouseId: string;
const TODAY = todayIso();
const MONTH = TODAY.slice(0, 7);
const PRICES = [7_331, 1_117, 3_019] as const;
const TOTAL = 11_467;

const call = (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown, h: H = owner) => app.inject({ method, url, headers: h, ...(body === undefined ? {} : { payload: body as object }) });
async function ok(method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown, h: H = owner) {
  const r = await call(method, url, body, h);
  expect(r.statusCode, `${method} ${url}: ${r.body}`).toBeLessThan(300);
  return r.json();
}
const one = (s: string) => ({ ar: s, en: s, ku: s });
async function signIn(username: string, password: string): Promise<H> {
  const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password }, headers: { 'x-qasa-client': '1' } });
  return { cookie: String(r.headers['set-cookie']).split(';')[0]!, 'x-qasa-client': '1' };
}

beforeAll(async () => {
  resetLoginThrottle();
  db = openDatabase(':memory:');
  app = buildApp(db);
  await ok('POST', '/api/plan/trial', {});
  warehouseId = (await ok('GET', '/api/warehouses'))[0].id;
  teaId = (await ok('POST', '/api/items', { code: 'TEA', name: one('Tea'), unit: 'piece', salePrice: PRICES[0], saleCurrency: 'IQD' })).id;
  const milkId = (await ok('POST', '/api/items', { code: 'MILK', name: one('Milk'), unit: 'piece', salePrice: PRICES[1], saleCurrency: 'IQD' })).id;
  modelId = (await ok('POST', '/api/clothing/models', { name: one('Shirt'), sizes: ['M'], colorIds: [], salePrice: PRICES[2], saleCurrency: 'IQD' })).id;
  const shirtId = (db.prepare("SELECT id FROM items WHERE code NOT IN ('TEA', 'MILK')").get() as { id: string }).id;
  const items = [teaId, milkId, shirtId];
  const doc = await ok('POST', '/api/stock-docs', { kind: 'opening', date: '2026-01-01', warehouseId, counterAccountCode: '21', lines: items.map((itemId) => ({ itemId, qtyMilli: 100_000, unitCost: 100 })) });
  await ok('POST', `/api/stock-docs/${doc.id}/post`, {});
  customerId = (await ok('POST', '/api/parties', { type: 'customer', name: 'Las' })).id;
  await ok('PUT', '/api/pos/rules', { blindClose: true });
  const me = (await ok('GET', '/api/users'))[0];
  await ok('POST', `/api/users/${me.id}/password`, { password: 'admin-pass-123' });
  await ok('POST', '/api/users', { username: 'raz', name: 'Raz', password: 'raz-pass-123', roles: ['pos', 'sales'] });
  await ok('PUT', '/api/auth/signin', { on: true });
  raz = await signIn('raz', 'raz-pass-123');
  admin = await signIn(me.username, 'admin-pass-123');
  shiftId = (await ok('POST', '/api/pos/shifts', { register: 'C1', cashAccountCode: '1811', warehouseId, openingCash: 0 }, raz)).id;
  for (const [i, itemId] of items.entries()) {
    await ok('POST', `/api/pos/shifts/${shiftId}/sales`, { currency: 'IQD', discount: 0, partyId: customerId, lines: [{ itemId, qtyMilli: 1_000, unitPrice: PRICES[i]! }] }, raz);
  }
});
afterAll(async () => { await app.close(); db.close(); });

it('sends a blind cashier no figures of the clothing report nor the totals of the sales reports', async () => {
  const url = `/api/clothing/reports?from=${MONTH}-01&to=${TODAY}`;
  expect(await ok('GET', url, undefined, raz)).toMatchObject({ models: [], sizes: [], colors: [], blind: true });
  expect((await ok('GET', url, undefined, admin)).models[0].sales).toBe(PRICES[2]);
  const groups = `/api/brief/reports/sales-by-group?by=category&from=${MONTH}-01&to=${TODAY}`;
  expect(await ok('GET', groups, undefined, raz)).toMatchObject({ rows: [], total: { qtyMilli: 0, sales: 0 }, blind: true });
  expect((await ok('GET', groups, undefined, admin)).total.sales).toBe(TOTAL);
});

it('gives the day’s takings away in no route a blind cashier may read', async () => {
  const period = `from=${MONTH}-01&to=${TODAY}`;
  const found: string[] = [];
  let read = 0;
  for (const route of apiRoutes(db).filter((r) => r.method === 'GET').map((r) => r.path)) {
    const id = route.includes('/shifts/') ? shiftId : route.includes('/models/') ? modelId : /part(y|ies)|credit/.test(route) ? customerId : teaId;
    const base = route.replace(/:\w+/g, id);
    for (const query of ['', `?${period}`, `?month=${MONTH}`, '?type=customer', `?by=category&${period}`, `?by=brand&${period}`, `?warehouseId=${warehouseId}`, '?kind=sale']) {
      const r = await call('GET', base + query, undefined, raz);
      if (r.statusCode !== 200) continue;
      read += 1;
      const has = (n: number) => new RegExp(`\\b${n}\\b`).test(r.body);
      // (the items' own prices are no secret: the item list and the shelf labels name all three)
      if (has(TOTAL) || (PRICES.every(has) && !/^\/api\/(items|shelf-labels)/.test(base))) found.push(base + query);
    }
  }
  expect(found).toEqual([]);
  expect(read).toBeGreaterThan(50);
  // the same figures are there for the admin: the walk would see them
  expect((await call('GET', `/api/brief/reports/sales-by-item?${period}`, undefined, admin)).body).toContain(String(PRICES[0]));
});
