import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { openDatabase, type Db } from './db.ts';
import { buildApp } from './app.ts';
import { resetLoginThrottle } from './auth.ts';
import { priceCheck } from './price-checker.ts';

// 2.0.0: an item that has moved can't be deleted; an admin removes it instead. Removed, it is hidden wherever new work
// is done (the item list, the pickers, the till, a scan, the price checker) and stays in every old invoice, report
// and stock card. An admin restores it.

let db: Db;
let app: FastifyInstance;
let warehouseId: string;
let customerId: string;
let riceId: string;
type H = Record<string, string>;
const owner: H = { 'x-qasa-user': encodeURIComponent('Mer'), 'x-qasa-client': '1' };
const send = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, h: H = owner, body?: unknown) =>
  app.inject({ method, url, headers: h, ...(body === undefined ? {} : { payload: body as object }) });

async function postNew(body: object) {
  const draft = await send('POST', '/api/invoices', owner, body);
  expect(draft.statusCode, draft.body).toBe(201);
  const posted = await send('POST', `/api/invoices/${draft.json().id}/post`, owner, {});
  expect(posted.statusCode, posted.body).toBe(200);
  return posted.json() as { id: string; lines: { itemId: string }[] };
}

beforeEach(async () => {
  resetLoginThrottle();
  db = openDatabase(':memory:');
  app = buildApp(db);
  warehouseId = (await send('GET', '/api/warehouses')).json()[0].id;
  customerId = (await send('POST', '/api/parties', owner, { type: 'customer', name: 'Raz' })).json().id;
  riceId = (await send('POST', '/api/items', owner, { code: 'RICE', barcode: '6291041500551', name: { ar: 'رز', en: 'Rice 5 kg', ku: 'برنج' }, unit: 'piece', salePrice: 12_000, saleCurrency: 'IQD' })).json().id;
  const doc = await send('POST', '/api/stock-docs', owner, { kind: 'opening', date: '2026-01-01', warehouseId, counterAccountCode: '21', lines: [{ itemId: riceId, qtyMilli: 10_000, unitCost: 9_000 }] });
  expect((await send('POST', `/api/stock-docs/${doc.json().id}/post`, owner, {})).statusCode).toBe(200);
});

afterEach(async () => {
  await app.close();
  db.close();
});

const sale = () => ({
  kind: 'sale', date: '2026-02-01', partyId: customerId, warehouseId, currency: 'IQD', rateX100: 100, payment: 'credit', discount: 0,
  lines: [{ itemId: riceId, qtyMilli: 2_000, unitPrice: 12_000 }]
});

describe('removing an item that has moved', () => {
  it('is refused as a delete, and done as a remove: hidden from new work, kept in the old invoice, the stock card and the reports', async () => {
    const invoice = await postNew(sale());
    expect((await send('DELETE', `/api/items/${riceId}`)).json().error).toBe('item_has_moves');

    const removed = await send('POST', `/api/items/${riceId}/remove`, owner, {});
    expect(removed.statusCode, removed.body).toBe(200);
    expect(removed.json()).toMatchObject({ removed: true, active: false, qtyMilli: 8_000 });

    // hidden: the item list, a search, the pickers (active items), a scan, a phone's search
    const ids = async (url: string) => ((await send('GET', url)).json() as { id: string }[]).map((i) => i.id);
    expect(await ids('/api/items')).not.toContain(riceId);
    expect(await ids('/api/items?q=rice')).not.toContain(riceId);
    expect(await ids('/api/items?active=true')).not.toContain(riceId);
    expect(await ids('/api/items?active=false')).not.toContain(riceId);
    expect(await ids('/api/items?q=rice&active=true&limit=20')).not.toContain(riceId);
    expect((await send('GET', '/api/items?barcode=6291041500551')).json()).toEqual({ item: null, unit: null });
    expect(priceCheck(db, { warehouse_id: warehouseId }, '6291041500551')).toEqual({ found: false });
    expect(priceCheck(db, { warehouse_id: warehouseId }, 'RICE')).toEqual({ found: false });
    // and refused on a new sale
    const draft = await send('POST', '/api/invoices', owner, sale());
    expect(draft.statusCode).toBe(400);
    expect(JSON.stringify(draft.json())).toContain('item_invalid');

    // kept: the "Removed items" list, the item itself, a document's lines asked by id, the old invoice, the stock card
    expect(await ids('/api/items?removed=true')).toEqual([riceId]);
    expect(await ids(`/api/items?ids=${riceId}`)).toEqual([riceId]);
    const card = (await send('GET', `/api/items/${riceId}`)).json() as { removed: boolean; moves: unknown[] };
    expect(card.removed).toBe(true);
    expect(card.moves).toHaveLength(2);
    const old = (await send('GET', `/api/invoices/${invoice.id}`)).json() as { lines: { itemId: string }[] };
    expect(old.lines[0]!.itemId).toBe(riceId);
    // its stock stays in the books: the warehouse account still holds 8 × 9,000
    const tb = (await send('GET', '/api/reports/trial-balance')).json() as { rows: { code: string; balance: number }[]; totalDebit: number; totalCredit: number };
    expect(tb.totalDebit).toBe(tb.totalCredit);
    expect(tb.rows.filter((r) => r.code.startsWith('137')).reduce((s, r) => s + r.balance, 0)).toBe(72_000);

    // an edit is refused until it is restored
    const edit = await send('PUT', `/api/items/${riceId}`, owner, { code: 'RICE', name: { ar: 'رز', en: 'Rice', ku: 'برنج' }, unit: 'piece', salePrice: 12_000, saleCurrency: 'IQD', active: true });
    expect(edit.json().error).toBe('item_removed');
    expect((await send('POST', `/api/items/${riceId}/remove`, owner, {})).json().error).toBe('item_removed');

    const back = await send('POST', `/api/items/${riceId}/restore`, owner, {});
    expect(back.statusCode, back.body).toBe(200);
    expect(back.json()).toMatchObject({ removed: false, active: true });
    expect(await ids('/api/items?active=true')).toContain(riceId);
    expect((await send('GET', '/api/items?barcode=6291041500551')).json().item.id).toBe(riceId);
    expect((await send('POST', `/api/items/${riceId}/restore`, owner, {})).json().error).toBe('item_not_removed');

    const audit = db.prepare("SELECT action FROM audit_log WHERE entity = 'item' AND entity_id = ? ORDER BY id").all(riceId) as { action: string }[];
    expect(audit.map((a) => a.action)).toEqual(['create', 'remove', 'reinstate']);
  });

  it('is refused while a draft names the item, and lists the draft', async () => {
    const draft = await send('POST', '/api/invoices', owner, sale());
    expect(draft.statusCode, draft.body).toBe(201);
    const res = await send('POST', `/api/items/${riceId}/remove`, owner, {});
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'item_on_open_document', details: { drafts: [{ type: 'invoice', id: draft.json().id }] } });
  });

  it('a removed item\'s units are not found by their barcode either', async () => {
    const box = await send('PUT', `/api/items/${riceId}`, owner, {
      code: 'RICE', barcode: '6291041500551', name: { ar: 'رز', en: 'Rice 5 kg', ku: 'برنج' }, unit: 'piece', salePrice: 12_000, saleCurrency: 'IQD',
      units: [{ unit: 'box', factorMilli: 10_000, barcode: '6291041500568' }]
    });
    expect(box.statusCode, box.body).toBe(200);
    expect((await send('GET', '/api/items?barcode=6291041500568')).json().unit).toBe('box');
    expect((await send('POST', `/api/items/${riceId}/remove`, owner, {})).statusCode).toBe(200);
    expect((await send('GET', '/api/items?barcode=6291041500568')).json()).toEqual({ item: null, unit: null });
  });
});

describe('who may remove and restore', () => {
  it('an admin only: whoever keeps the stock is refused (403) both ways', async () => {
    await send('POST', '/api/plan/trial', owner, {});
    const ownerId = (await send('GET', '/api/users')).json()[0].id;
    expect((await send('POST', `/api/users/${ownerId}/password`, owner, { password: 'admin-pass-123' })).statusCode).toBe(200);
    expect((await send('POST', '/api/users', owner, { username: 'las', name: 'Las', password: 'las-pass-123', roles: ['storekeeper'] })).statusCode).toBe(201);
    expect((await app.inject({ method: 'PUT', url: '/api/auth/signin', payload: { on: true }, headers: owner })).statusCode).toBe(200);
    const login = async (username: string) => {
      const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: `${username}-pass-123` }, headers: { 'x-qasa-client': '1' } });
      expect(res.statusCode, res.body).toBe(200);
      return { cookie: String(res.headers['set-cookie']).split(';')[0]!, 'x-qasa-client': '1' };
    };
    const las = await login('las');
    const admin = await login('admin');
    expect((await send('POST', `/api/items/${riceId}/remove`, las, {})).statusCode).toBe(403);
    expect((await send('POST', `/api/items/${riceId}/remove`, admin, {})).statusCode).toBe(200);
    expect((await send('POST', `/api/items/${riceId}/restore`, las, {})).statusCode).toBe(403);
    // (nor does the storekeeper's item form bring it back)
    const edit = await send('PUT', `/api/items/${riceId}`, las, { code: 'RICE', name: { ar: 'رز', en: 'Rice', ku: 'برنج' }, unit: 'piece', salePrice: 12_000, saleCurrency: 'IQD', active: true });
    expect(edit.json().error).toBe('item_removed');
    expect((await send('POST', `/api/items/${riceId}/restore`, admin, {})).statusCode).toBe(200);
  });
});
