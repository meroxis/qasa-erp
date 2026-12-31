import { generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { openDatabase, transaction, type Db } from './db.ts';
import { buildApp } from './app.ts';
import { resetLoginThrottle } from './auth.ts';
import { setLicensePublicKeyForTests } from './license.ts';

// Branches and the 2.0 features (books review #6): someone limited to a branch reads, posts and cancels only the
// consignment, gold, wholesale, delivery and daily-supplier records of that branch — by id and in the lists.

let db: Db;
let app: FastifyInstance;
let businessKey: string;
let hq: string; // the head office's warehouse
let erbil: string; // the branch's warehouse
let supplierId: string;
let customerId: string;
let breadId: string;
let owner: Headers;
let sam: Headers; // limited to Erbil; sells, buys, keeps stock and prepares entries

type Headers = Record<string, string>;
const APP = { 'x-qasa-client': '1' };
const req = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown, headers: Headers = {}) =>
  app.inject({ method, url, headers: { ...APP, ...headers }, ...(body !== undefined ? { payload: body as object } : {}) });
const post = (url: string, body: unknown = {}, h?: Headers) => req('POST', url, body, h);
const put = (url: string, body: unknown = {}, h?: Headers) => req('PUT', url, body, h);
const get = (url: string, h?: Headers) => req('GET', url, undefined, h);
async function made(r: Awaited<ReturnType<typeof req>>) {
  expect(r.statusCode, r.body).toBeLessThan(300);
  return r.json();
}
/** Refused because it is another branch's (not for want of a permission). */
function elsewhere(r: Awaited<ReturnType<typeof req>>) {
  expect(r.statusCode, r.body).toBe(403);
  expect(r.json()).toMatchObject({ error: 'branch_forbidden' });
}

beforeAll(() => {
  const pair = generateKeyPairSync('ed25519');
  setLicensePublicKeyForTests(pair.publicKey.export({ format: 'jwk' }).x!);
  const body = `QASA1.${Buffer.from(JSON.stringify({ v: 1, id: 'QL-TEST-business', plan: 'business', to: 'Test Company', issued: '2026-01-01', expires: null })).toString('base64url')}`;
  businessKey = `${body}.${sign(null, Buffer.from(body), pair.privateKey).toString('base64url')}`;
});

beforeEach(async () => {
  resetLoginThrottle();
  db = openDatabase(':memory:');
  app = buildApp(db);
  const ownerId = (await get('/api/users')).json()[0].id;
  hq = (await get('/api/warehouses')).json()[0].id;
  await made(await post('/api/plan/license', { key: businessKey }));
  erbil = (await made(await post('/api/warehouses', { code: 'ERB', name: { ar: 'أربيل', en: 'Erbil', ku: 'هەولێر' } }))).id;
  for (const [code, en] of [['1812', 'Erbil safe'], ['1813', 'Rep cash'], ['1814', 'Erbil rep cash'], ['1815', 'Driver cash']]) {
    await made(await post('/api/accounts', { parentCode: '181', code, name: { ar: en, en, ku: en } }));
  }
  supplierId = (await made(await post('/api/parties', { type: 'supplier', name: 'Hawler Bakery' }))).id;
  customerId = (await made(await post('/api/parties', { type: 'customer', name: 'Shop A' }))).id;
  breadId = (await made(await post('/api/items', { code: 'SAMOON', name: { ar: 'صمون', en: 'Samoon', ku: 'سەموون' }, unit: 'piece', salePrice: 250, saleCurrency: 'IQD' }))).id;
  const branchId = (await made(await post('/api/branches', { code: 'ERB', name: 'Erbil', city: 'Erbil' }))).id;
  await made(await put(`/api/branches/${branchId}/warehouses`, { warehouseIds: [erbil] }));
  await made(await put(`/api/branches/${branchId}/accounts`, { accounts: ['1812', '1814'] }));
  await post(`/api/users/${ownerId}/password`, { password: 'owner-pass-1' });
  const samId = (await made(await post('/api/users', { username: 'sam', name: 'Sam', roles: ['sales', 'pos', 'preparer', 'storekeeper', 'purchasing'], password: 'sam-pass-1' }))).id;
  await made(await put(`/api/users/${samId}/branches`, { branchIds: [branchId] }));
  await made(await put('/api/auth/signin', { on: true }));
  const login = async (username: string, password: string) => {
    const res = await post('/api/auth/login', { username, password });
    expect(res.statusCode, res.body).toBe(200);
    return { cookie: String(res.headers['set-cookie']).split(';')[0]! };
  };
  owner = await login((db.prepare('SELECT username FROM users WHERE id = ?').get(ownerId) as { username: string }).username, 'owner-pass-1');
  sam = await login('sam', 'sam-pass-1');
});

afterEach(async () => {
  await app.close();
  db.close();
});

/** `n` more rows like this one, a day newer: written straight into the books, as hundreds of requests are slow */
function newer(table: string, like: string, n: number, extra: (i: number) => Record<string, string> = () => ({})) {
  const base = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(like) as Record<string, string | number | null>;
  const columns = Object.keys(base);
  const insert = db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`);
  transaction(db, () => {
    for (let i = 0; i < n; i++) {
      const row: Record<string, string | number | null> = { ...base, id: `${table}-${i}`, date: '2026-11-11', ...extra(i) };
      insert.run(...columns.map((c) => row[c] ?? null));
    }
  });
}

describe('branches and the 2.0 features', () => {
  it("consignment: another branch's documents, and a supplier whose goods are elsewhere, are not a limited user's", async () => {
    await made(await put(`/api/consignment/items/${breadId}`, { supplierId, currency: 'IQD', unitCost: 150 }, owner));
    const receipt = (warehouseId: string) => ({ kind: 'receipt', date: '2026-11-10', supplierId, warehouseId, lines: [{ itemId: breadId, qtyMilli: 10_000 }] });
    const atHq = await made(await post('/api/consignment/docs', receipt(hq), owner));
    const draftAtHq = await made(await post('/api/consignment/docs', receipt(hq), owner));
    await made(await post(`/api/consignment/docs/${atHq.id}/post`, { lang: 'en' }, owner));

    // by id: read, change, post, cancel, delete
    elsewhere(await get(`/api/consignment/docs/${atHq.id}`, sam));
    elsewhere(await put(`/api/consignment/docs/${draftAtHq.id}`, receipt(erbil), sam));
    elsewhere(await post(`/api/consignment/docs/${draftAtHq.id}/post`, { lang: 'en' }, sam));
    elsewhere(await post(`/api/consignment/docs/${atHq.id}/cancel`, {}, sam));
    elsewhere(await req('DELETE', `/api/consignment/docs/${draftAtHq.id}`, undefined, sam));
    // a new one into the head office's warehouse
    elsewhere(await post('/api/consignment/docs', receipt(hq), sam));
    // in the lists
    expect((await get('/api/consignment/docs', sam)).json()).toEqual([]);
    expect((await get('/api/consignment/docs', owner)).json()).toHaveLength(2);
    // the supplier's goods are in the head office: the statement and a settlement are the head office's
    expect((await get('/api/consignment', sam)).json().suppliers).toEqual([]);
    elsewhere(await get(`/api/consignment/statement/${supplierId}`, sam));
    elsewhere(await get(`/api/consignment/settlements/preview?supplierId=${supplierId}&currency=IQD&date=2026-11-20`, sam));
    elsewhere(await post('/api/consignment/settlements', { supplierId, currency: 'IQD', date: '2026-11-20', lang: 'en' }, sam));

    // their own branch's document is theirs
    const mine = await post('/api/consignment/docs', receipt(erbil), sam);
    expect(mine.statusCode, mine.body).toBe(201);
    expect((await get('/api/consignment/docs', sam)).json().map((d: { id: string }) => d.id)).toEqual([mine.json().id]);
    expect((await get(`/api/consignment/docs/${mine.json().id}`, sam)).statusCode).toBe(200);
  });

  it("consignment documents and wholesale orders of the branch stay listed however many newer ones the head office has (2.1)", async () => {
    await made(await put(`/api/consignment/items/${breadId}`, { supplierId, currency: 'IQD', unitCost: 150 }, owner));
    const receipt = (warehouseId: string) => ({ kind: 'receipt', date: '2026-11-10', supplierId, warehouseId, lines: [{ itemId: breadId, qtyMilli: 10_000 }] });
    const order = (warehouseId: string) => ({ partyId: customerId, warehouseId, date: '2026-11-10', currency: 'IQD', rateX100: 100, lines: [{ itemId: breadId, qtyMilli: 1_000, unitPrice: 250 }] });
    const doc = (await made(await post('/api/consignment/docs', receipt(erbil), owner))).id;
    const mine = (await made(await post('/api/wholesale/orders', order(erbil), owner))).id;
    // the head office's newer ones, written straight into the books
    newer('consignment_docs', (await made(await post('/api/consignment/docs', receipt(hq), owner))).id, 200);
    newer('ws_orders', (await made(await post('/api/wholesale/orders', order(hq), owner))).id, 500, (i) => ({ number: `X-${i}` }));
    const listed = async (url: string) => (await made(await get(url, sam))).map((d: { id: string }) => d.id);
    expect(await listed('/api/consignment/docs')).toEqual([doc]);
    expect(await listed('/api/wholesale/orders')).toEqual([mine]);
  });

  it("settlements, collections, handovers and daily sheets of the branch stay listed however many newer ones the head office has (2.1)", async () => {
    const listed = async (url: string, h = sam) => (await made(await get(url, h))).map((d: { id: string }) => d.id);
    const numbered = (i: number) => ({ number: `X-${i}` });
    // rows of their own: what is tested is the lists, not how each document is made
    const row = (table: string, values: Record<string, string | number | null>) => {
      const columns = Object.keys(values);
      db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...Object.values(values));
      return values.id as string;
    };
    const at = '2026-11-10T08:00:00.000Z';
    const made_ = { created_by: 'Mer', created_at: at };
    const hqSupplier = (await made(await post('/api/parties', { type: 'supplier', name: 'Las Trading' }, owner))).id;

    // consignment: the supplier whose goods are all in Erbil, and one with goods at the head office
    const settlement = (id: string, supplier: string) => row('consignment_settlements', {
      id, number: id, date: '2026-11-10', supplier_id: supplier, currency: 'IQD', rate_x100: 100, amount: 1_500, book_value: 1_500, status: 'open', ...made_, updated_at: at
    });
    for (const [supplier, warehouse] of [[supplierId, erbil], [hqSupplier, erbil], [hqSupplier, hq]] as const) {
      row('consignment_moves', {
        id: `${supplier}-${warehouse}`, item_id: breadId, supplier_id: supplier, warehouse_id: warehouse, date: '2026-11-10', kind: 'received', source_type: 'consignment', source_id: 'x',
        qty_milli: 1_000, value: 150, currency: 'IQD', ccy_value: 150, created_at: at
      });
    }
    const settled = settlement('mine', supplierId);
    newer('consignment_settlements', settlement('theirs', hqSupplier), 500, numbered);
    expect(await listed('/api/consignment/settlements')).toEqual([settled]);
    expect(await listed('/api/consignment/settlements', owner)).toHaveLength(500);

    // wholesale: Erbil's rep and the head office's
    const rep = async (name: string, code: string, cashAccount: string) => {
      const van = (await made(await post('/api/warehouses', { code, name: { ar: name, en: name, ku: name } }, owner))).id;
      const user = (await made(await post('/api/users', { username: name.toLowerCase(), name, roles: ['sales'], password: `${name}-pass-1` }, owner))).id;
      return { van, id: (await made(await post('/api/wholesale/reps', { userId: user, name, warehouseId: van, loadWarehouseId: hq, cashAccount }, owner))).id as string };
    };
    const raz = await rep('Raz', 'VAN1', '1814');
    const las = await rep('Las', 'VAN2', '1813');
    const branchId = (await get('/api/branches', owner)).json().branches[0].id;
    await made(await put(`/api/branches/${branchId}/warehouses`, { warehouseIds: [erbil, raz.van] }, owner));
    const collection = (id: string, repId: string) => row('ws_collections', { id, number: id, rep_id: repId, party_id: customerId, date: '2026-11-10', currency: 'IQD', rate_x100: 100, amount: 1_000, ...made_ });
    const handover = (id: string, repId: string, to: string) => row('ws_handovers', { id, number: id, rep_id: repId, date: '2026-11-10', to_account: to, currency: 'IQD', rate_x100: 100, amount: 1_000, ...made_ });
    const collected = collection('C-mine', raz.id);
    newer('ws_collections', collection('C-theirs', las.id), 1_000, numbered);
    const handed = handover('H-mine', raz.id, '1812');
    // Erbil's rep's cash that went into the head office's safe is the head office's business
    newer('ws_handovers', handover('H-theirs', raz.id, '1811'), 500, numbered);
    expect(await listed('/api/wholesale/collections')).toEqual([collected]);
    expect(await listed(`/api/wholesale/collections?repId=${raz.id}&from=2026-11-01`)).toEqual([collected]);
    expect(await listed('/api/wholesale/collections', owner)).toHaveLength(1_000);
    expect(await listed('/api/wholesale/handovers')).toEqual([handed]);
    expect(await listed('/api/wholesale/handovers', owner)).toHaveLength(500);

    // delivery: a driver with no cash account belongs to no branch
    const entry = (await made(await post('/api/entries', {
      date: '2026-11-10', description: 'Handover', currency: 'IQD', rateX100: 100, lines: [{ accountCode: '21', debit: 1_000, credit: 0 }, { accountCode: '42', debit: 0, credit: 1_000 }]
    }, owner))).id;
    const driver = async (name: string, cashAccount?: string) => (await made(await post('/api/delivery/drivers', { name, ...(cashAccount ? { cashAccount } : {}) }, owner))).id as string;
    const handedOver = (id: string, driverId: string) => row('delivery_handovers', { id, driver_id: driverId, entry_id: entry, amount: 1_000, ...made_ });
    const drivers = [handedOver('D-1', await driver('Raz', '1812')), handedOver('D-2', await driver('Mer'))];
    newer('delivery_handovers', handedOver('D-3', await driver('Las', '1815')), 200, () => ({ created_at: '2026-11-11T08:00:00.000Z' }));
    expect((await listed('/api/delivery/handovers')).sort()).toEqual(drivers);
    expect(await listed('/api/delivery/handovers', owner)).toHaveLength(200);

    // a daily supplier's sheets
    const sheet = (id: string, warehouse: string) => row('daily_receipts', { id, party_id: supplierId, date: '2026-11-10', warehouse_id: warehouse, ...made_ });
    const taken = sheet('R-mine', erbil);
    newer('daily_receipts', sheet('R-theirs', hq), 60);
    expect(await listed(`/api/daily-suppliers/${supplierId}/receipts`)).toEqual([taken]);
    expect(await listed(`/api/daily-suppliers/${supplierId}/receipts`, owner)).toHaveLength(60);
  });

  it("till returns: another branch's till sale is not found, read back or paid back from this branch's drawer (2.0.1)", async () => {
    for (const warehouseId of [hq, erbil]) {
      const doc = await made(await post('/api/stock-docs', { kind: 'opening', date: '2026-01-01', warehouseId, counterAccountCode: '21', lines: [{ itemId: breadId, qtyMilli: 100_000, unitCost: 100 }] }, owner));
      await made(await post(`/api/stock-docs/${doc.id}/post`, {}, owner));
    }
    const shiftAt = async (register: string, cashAccountCode: string, warehouseId: string, h: Headers) => (await made(await post('/api/pos/shifts', { register, cashAccountCode, warehouseId, openingCash: 0 }, h))).id as string;
    const sale = async (shift: string, h: Headers) => (await made(await post(`/api/pos/shifts/${shift}/sales`, { currency: 'IQD', discount: 0, lines: [{ itemId: breadId, qtyMilli: 4_000, unitPrice: 250 }] }, h))).invoice as { id: string; number: string };
    const atHq = await sale(await shiftAt('HQ', '1811', hq, owner), owner);
    const mine = await shiftAt('ERB', '1812', erbil, sam);
    const own = await sale(mine, sam);
    const lines = [{ lineNo: 1, qtyMilli: 1_000 }];
    for (const q of [atHq.number, atHq.id]) {
      const r = await get(`/api/pos/shifts/${mine}/sale?q=${encodeURIComponent(q)}`, sam);
      expect(r.statusCode, r.body).toBe(404);
      expect(r.json()).toEqual({ error: 'pos_return_sale_not_found', details: null });
    }
    expect((await post(`/api/pos/shifts/${mine}/returns`, { invoiceId: atHq.id, lines }, sam)).json()).toMatchObject({ error: 'pos_return_sale_not_found' });
    expect((await post(`/api/clothing/shifts/${mine}/exchange`, { invoiceId: atHq.id, back: lines }, sam)).json()).toMatchObject({ error: 'pos_return_sale_not_found' });
    // their own branch's sale, and the whole company's for the owner, as before
    expect((await get(`/api/pos/shifts/${mine}/sale?q=${own.number}`, sam)).json()).toMatchObject({ id: own.id });
    expect((await post(`/api/pos/shifts/${mine}/returns`, { invoiceId: own.id, lines }, sam)).statusCode).toBe(201);
    expect((await get(`/api/pos/shifts/${mine}/sale?q=${atHq.number}`, owner)).json()).toMatchObject({ id: atHq.id });
  });

  it("gold: another branch's documents by id and in the list; the gold on hand and owed are the whole company's", async () => {
    const ring = (await made(await post('/api/items', { code: 'RING', name: { ar: 'خاتم', en: 'Ring', ku: 'ئەنگوستیلە' }, unit: 'piece', salePrice: 0, saleCurrency: 'IQD' }, owner))).id;
    await made(await put(`/api/gold/items/${ring}`, { weightMg: 5000, karat: 21, makingKind: 'gram', makingAmount: 5_000 }, owner));
    const receipt = (warehouseId: string) => ({ kind: 'receipt', date: '2026-11-10', partyId: supplierId, warehouseId, pricePerGram: 120_000, lines: [{ itemId: ring }] });
    const atHq = await made(await post('/api/gold/docs', receipt(hq), owner));
    // old gold bought with the head office's safe
    const bought = await made(await post('/api/gold/docs', { kind: 'buy', date: '2026-11-10', customerName: 'Walk-in', karat: 21, weightMg: 10_000, pricePerGram: 90_000, cashAccount: '1811' }, owner));

    for (const id of [atHq.id, bought.id]) {
      elsewhere(await get(`/api/gold/docs/${id}`, sam));
      elsewhere(await post(`/api/gold/docs/${id}/post`, { lang: 'en' }, sam));
      elsewhere(await req('DELETE', `/api/gold/docs/${id}`, undefined, sam));
    }
    elsewhere(await post('/api/gold/docs', receipt(hq), sam));
    elsewhere(await post('/api/gold/docs', { kind: 'buy', date: '2026-11-10', customerName: 'Walk-in', karat: 21, weightMg: 10_000, pricePerGram: 90_000, cashAccount: '1811' }, sam));
    expect((await get('/api/gold/docs', sam)).json()).toEqual([]);
    expect((await get('/api/gold/docs', owner)).json()).toHaveLength(2);
    elsewhere(await get('/api/gold/stock', sam));
    elsewhere(await get('/api/gold/suppliers', sam));

    // 2.1: the branch's own stays listed, however many newer ones the head office has
    const mine = (await made(await post('/api/gold/docs', { ...receipt(erbil), lines: [{ itemId: ring }] }, owner))).id;
    const base = db.prepare('SELECT * FROM gold_docs WHERE id = ?').get(atHq.id) as Record<string, string | number | null>;
    const columns = Object.keys(base);
    const insert = db.prepare(`INSERT INTO gold_docs (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`);
    transaction(db, () => { for (let i = 0; i < 201; i++) insert.run(...columns.map((c) => (c === 'id' ? `gold-${i}` : c === 'date' ? '2026-11-11' : base[c] ?? null))); });
    expect((await made(await get('/api/gold/docs?kind=receipt&limit=201', sam))).map((d: { id: string }) => d.id)).toEqual([mine]);
  });

  it("wholesale: another branch's rep, van, orders, collections and handovers; cash is handed over to the branch's own safe", async () => {
    const van = (await made(await post('/api/warehouses', { code: 'VAN1', name: { ar: 'سيارة', en: 'Van 1', ku: 'ئۆتۆمبێل' } }, owner))).id;
    const users = (await get('/api/users', owner)).json() as { id: string; username: string }[];
    const repUser = (await made(await post('/api/users', { username: 'las', name: 'Las', roles: ['sales'], password: 'las-pass-1' }, owner))).id;
    const hqRep = (await made(await post('/api/wholesale/reps', { userId: repUser, name: 'Las', warehouseId: van, loadWarehouseId: hq, cashAccount: '1813' }, owner))).id;
    await made(await put('/api/wholesale/settings', { officeCashAccount: '1811' }, owner));
    const order = await made(await post('/api/wholesale/orders', {
      repId: hqRep, partyId: customerId, date: '2026-11-10', currency: 'IQD', rateX100: 100, lines: [{ itemId: breadId, qtyMilli: 10_000, unitPrice: 250 }]
    }, owner));
    const collection = await made(await post('/api/wholesale/collections', { repId: hqRep, partyId: customerId, date: '2026-11-10', currency: 'IQD', rateX100: 100, amount: 1_000 }, owner));
    expect(users.length).toBeGreaterThan(0);

    // the rep and his van
    expect((await get('/api/wholesale/reps', sam)).json()).toEqual([]);
    elsewhere(await get(`/api/wholesale/reps/${hqRep}/day`, sam));
    elsewhere(await get(`/api/wholesale/reps/${hqRep}/van-moves`, sam));
    elsewhere(await post(`/api/wholesale/reps/${hqRep}/van`, { direction: 'load', date: '2026-11-10', lines: [{ itemId: breadId, qtyMilli: 1000 }] }, sam));
    // his orders
    elsewhere(await get(`/api/wholesale/orders/${order.id}`, sam));
    elsewhere(await post(`/api/wholesale/orders/${order.id}/cancel`, {}, sam));
    expect((await get('/api/wholesale/orders', sam)).json()).toEqual([]);
    // his collections and handovers
    expect((await get('/api/wholesale/collections', sam)).json()).toEqual([]);
    expect((await get('/api/wholesale/collections', owner)).json()).toHaveLength(1);
    elsewhere(await get(`/api/wholesale/collections?repId=${hqRep}`, sam));
    elsewhere(await post('/api/wholesale/collections', { repId: hqRep, partyId: customerId, date: '2026-11-10', currency: 'IQD', rateX100: 100, amount: 500 }, sam));
    elsewhere(await post(`/api/wholesale/collections/${collection.id}/cancel`, {}, sam));
    elsewhere(await post('/api/wholesale/handovers', { repId: hqRep, date: '2026-11-10', currency: 'IQD', rateX100: 100 }, sam));
    const sales = (await get('/api/wholesale/reports', sam)).json();
    expect([sales.sales, sales.collections, sales.visits]).toEqual([[], [], []]);

    // a rep of the branch (his van and cash are Erbil's): his cash goes into Erbil's safe, not the head office's
    const erbilVan = (await made(await post('/api/warehouses', { code: 'VAN2', name: { ar: 'سيارة ٢', en: 'Van 2', ku: 'ئۆتۆمبێل ٢' } }, owner))).id;
    const branchId = (await get('/api/branches', owner)).json().branches[0].id;
    await made(await put(`/api/branches/${branchId}/warehouses`, { warehouseIds: [erbil, erbilVan] }, owner));
    const erbilUser = (await made(await post('/api/users', { username: 'raz', name: 'Raz', roles: ['sales'], password: 'raz-pass-1' }, owner))).id;
    const erbilRep = (await made(await post('/api/wholesale/reps', { userId: erbilUser, name: 'Raz', warehouseId: erbilVan, loadWarehouseId: hq, cashAccount: '1814' }, owner))).id;
    expect((await get('/api/wholesale/reps', sam)).json().map((r: { id: string }) => r.id)).toEqual([erbilRep]);
    elsewhere(await post('/api/wholesale/handovers', { repId: erbilRep, date: '2026-11-10', currency: 'IQD', rateX100: 100, toAccount: '1811' }, sam));
    // (into Erbil's safe the branch check lets it through; what the handler then says is its own business)
    expect((await post('/api/wholesale/handovers', { repId: erbilRep, date: '2026-11-10', currency: 'IQD', rateX100: 100, toAccount: '1812' }, sam)).json().error).not.toBe('branch_forbidden');
    // loading his van takes stock out of the head office's warehouse: the head office's storekeeper does that
    elsewhere(await post(`/api/wholesale/reps/${erbilRep}/van`, { direction: 'load', date: '2026-11-10', lines: [{ itemId: breadId, qtyMilli: 1000 }] }, sam));
    expect((await get(`/api/wholesale/reps/${erbilRep}/van-moves`, sam)).json().error).not.toBe('branch_forbidden');
  });

  it("delivery and daily suppliers: another branch's driver, handovers, orders and sheets", async () => {
    const driver = (await made(await post('/api/delivery/drivers', { name: 'Karwan', cashAccount: '1815' }, owner))).id;
    const noCash = (await made(await post('/api/delivery/drivers', { name: 'Dana' }, owner))).id;
    const order = await made(await post('/api/delivery/orders', {
      customerName: 'Rizgar', phone: '07501234567', address: 'Ankawa', warehouseId: hq, payment: 'cod', fee: 1_000, lines: [{ itemId: breadId, qtyMilli: 4000, unitPrice: 250 }]
    }, owner));

    // the head office's driver; one with no cash account belongs to no branch
    expect((await get('/api/delivery/drivers?all=1', sam)).json().map((d: { id: string }) => d.id)).toEqual([noCash]);
    elsewhere(await post('/api/delivery/handovers', { driverId: driver, amount: 1_000, cashAccountCode: '1812' }, sam));
    elsewhere(await get(`/api/delivery/handovers?driverId=${driver}`, sam));
    elsewhere(await get(`/api/delivery/orders/${order.id}`, sam));
    elsewhere(await post(`/api/delivery/orders/${order.id}/status`, { status: 'preparing' }, sam));
    expect((await get('/api/delivery/orders', sam)).json().orders).toEqual([]);

    // a daily supplier's sheet taken in at the head office
    await made(await put(`/api/daily-suppliers/${supplierId}/items`, { items: [{ itemId: breadId, unitCost: 150 }] }, owner));
    const sheet = (warehouseId: string, date: string) => ({ partyId: supplierId, date, warehouseId, lines: [{ itemId: breadId, receivedMilli: 10_000, returnedMilli: 0, unitCost: 150 }] });
    await made(await post('/api/daily-suppliers/receipts', sheet(hq, '2026-11-10'), owner));
    expect((await get(`/api/daily-suppliers/${supplierId}/receipts`, sam)).json()).toEqual([]);
    elsewhere(await post('/api/daily-suppliers/receipts', sheet(hq, '2026-11-11'), sam));
    const mine = await post('/api/daily-suppliers/receipts', sheet(erbil, '2026-11-11'), sam);
    expect(mine.statusCode, mine.body).toBe(201);
    expect((await get(`/api/daily-suppliers/${supplierId}/receipts`, sam)).json().map((r: { id: string }) => r.id)).toEqual([mine.json().id]);
    expect((await get(`/api/daily-suppliers/${supplierId}/receipts`, owner)).json()).toHaveLength(2);
  });

  it("clothing: the sizes and colours of another branch's invoice", async () => {
    const sale = await made(await post('/api/invoices', {
      kind: 'sale', date: '2026-11-10', partyId: customerId, warehouseId: hq, currency: 'IQD', rateX100: 100, payment: 'credit', discount: 0, lines: [{ itemId: breadId, qtyMilli: 1000, unitPrice: 250 }]
    }, owner));
    elsewhere(await get(`/api/clothing/invoices/${sale.id}/variants`, sam));
    expect((await get(`/api/clothing/invoices/${sale.id}/variants`, owner)).statusCode).toBe(200);
  });
});
