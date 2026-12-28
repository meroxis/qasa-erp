import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.ts';
import { resetLoginThrottle } from './auth.ts';
import { openDatabase, type Db } from './db.ts';
import { writeSetting } from './settings.ts';
import { todayIso } from '@qasa/core';

let db: Db;
let app: FastifyInstance;
const APP = { 'x-qasa-client': '1' };
const mer = { 'x-qasa-user': encodeURIComponent('Mer') };
const call = (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown, h: Record<string, string> = mer) =>
  app.inject({ method, url, headers: { ...APP, ...h }, ...(body !== undefined ? { payload: body as object } : {}) });

beforeEach(() => {
  resetLoginThrottle();
  db = openDatabase(':memory:');
  app = buildApp(db);
});
afterEach(async () => {
  await app.close();
  db.close();
});

const row = (code: string, extra: Record<string, string> = {}) => ({ code, nameEn: `Item ${code}`, unit: 'piece', price: '1000', currency: 'IQD', ...extra });
const count = (sql: string) => Number((db.prepare(sql).get() as { n: number }).n);

describe('importing items from Excel or CSV (1.1)', () => {
  it('makes unknown categories, subcategories and brands, and puts opening quantities on one draft opening-stock document', async () => {
    await call('POST', '/api/brands', { name: 'Mann-Filter' });
    const rows = [
      row('F-1', { category: 'Engine', subcategory: 'Filters', brand: 'MANN-FILTER', cost: '9000', qty: '24' }),
      row('F-2', { category: 'engine', subcategory: 'filters', brand: 'Bosch', cost: '7000', qty: '10' }),
      row('B-1', { category: 'Brakes', brand: 'bosch' }),
      row('S-1', { unit: 'service' })
    ];
    const preview = await call('POST', '/api/import/items', { rows, dryRun: true });
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json()).toMatchObject({ created: 4, dryRun: true, documents: [{ type: 'stock_doc' }] });
    // a preview saves nothing
    expect(count('SELECT COUNT(*) AS n FROM items') + count('SELECT COUNT(*) AS n FROM item_categories') + count('SELECT COUNT(*) AS n FROM stock_docs')).toBe(0);
    expect(count('SELECT COUNT(*) AS n FROM brands')).toBe(1);

    const done = (await call('POST', '/api/import/items', { rows, dryRun: false })).json();
    expect(done).toMatchObject({ created: 4, dryRun: false });
    const cats = db.prepare('SELECT c.name_en, p.name_en AS parent FROM item_categories c LEFT JOIN item_categories p ON p.id = c.parent_id ORDER BY c.sort').all();
    expect(cats).toEqual([{ name_en: 'Engine', parent: null }, { name_en: 'Filters', parent: 'Engine' }, { name_en: 'Brakes', parent: null }]);
    expect((db.prepare('SELECT name FROM brands ORDER BY sort').all() as { name: string }[]).map((b) => b.name)).toEqual(['Mann-Filter', 'Bosch']);
    const items = db.prepare('SELECT i.code, c.name_en AS cat, b.name AS brand FROM items i LEFT JOIN item_categories c ON c.id = i.category_id LEFT JOIN brands b ON b.id = i.brand_id ORDER BY i.code').all();
    expect(items).toEqual([
      { code: 'B-1', cat: 'Brakes', brand: 'Bosch' }, { code: 'F-1', cat: 'Filters', brand: 'Mann-Filter' }, { code: 'F-2', cat: 'Filters', brand: 'Bosch' }, { code: 'S-1', cat: null, brand: null }
    ]);
    const doc = (await call('GET', `/api/stock-docs/${done.documents[0].id}`)).json();
    expect(doc).toMatchObject({ kind: 'opening', status: 'draft' });
    expect(doc.lines.map((l: { qtyMilli: number; unitCost: number }) => [l.qtyMilli, l.unitCost])).toEqual([[24_000, 9_000], [10_000, 7_000]]);
    expect(count("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'import'")).toBe(1);
  });

  it('shows every row\'s problem before anything is saved, and saves nothing when one row is wrong', async () => {
    const rows = [
      row('A-1', { category: 'Tools', qty: '5', cost: '100' }),
      row('A-2', { subcategory: 'Lost' }),
      row('A-3', { qty: 'lots' }),
      row('A-4', { unit: 'service', qty: '2' }),
      row('A-5', { brand: 'x'.repeat(101) }),
      row('A-1')
    ];
    const r = (await call('POST', '/api/import/items', { rows, dryRun: true })).json();
    expect(r.error).toBe('validation');
    expect(r.details.map((d: { code: string; line: number }) => [d.line, d.code])).toEqual([
      [3, 'md_subcategory_without_category'], [4, 'md_qty_invalid'], [5, 'md_item_not_stocked'], [6, 'brand_name_too_long'], [7, 'md_duplicate_in_file']
    ]);
    expect((await call('POST', '/api/import/items', { rows, dryRun: false })).statusCode).toBe(400);
    expect(count('SELECT COUNT(*) AS n FROM items') + count('SELECT COUNT(*) AS n FROM item_categories')).toBe(0);
  });

  it('gives an opening quantity to an item listed before only while it has never moved; a second import adds nothing twice', async () => {
    await call('POST', '/api/import/items', { rows: [row('K-1')], dryRun: false });
    const again = (await call('POST', '/api/import/items', { rows: [row('K-1', { qty: '3', cost: '50', category: 'Kits' })], dryRun: false })).json();
    expect(again).toMatchObject({ created: 0, skipped: [{ line: 2, reason: 'exists' }], documents: [{ type: 'stock_doc' }] });
    await call('POST', `/api/stock-docs/${again.documents[0].id}/post`);
    const moved = (await call('POST', '/api/import/items', { rows: [row('K-1', { qty: '3' })], dryRun: true })).json();
    expect(moved.details).toEqual([expect.objectContaining({ code: 'md_item_has_moves', line: 2 })]);
  });

  it('needs the stock permission (not only an admin), and the other imports still need an admin', async () => {
    const ownerId = (await call('GET', '/api/users')).json()[0].id;
    await call('POST', '/api/plan/trial');
    await call('POST', `/api/users/${ownerId}/password`, { password: 'owner-pass-1' });
    for (const [username, roles] of [['las', ['sales']], ['raz', ['storekeeper']]] as const) {
      expect((await call('POST', '/api/users', { username, name: username === 'las' ? 'Las' : 'Raz', roles, password: `${username}-pass-1` })).statusCode).toBe(201);
    }
    expect((await call('PUT', '/api/auth/signin', { on: true })).statusCode).toBe(200);
    const session = async (u: string) => ({ cookie: String((await call('POST', '/api/auth/login', { username: u, password: `${u}-pass-1` })).headers['set-cookie']).split(';')[0]! });
    const las = await session('las');
    const raz = await session('raz');
    expect((await call('POST', '/api/import/items', { rows: [row('X-1')], dryRun: true }, las)).json()).toMatchObject({ error: 'forbidden', details: { need: 'stock' } });
    expect((await call('POST', '/api/import/items', { rows: [row('X-1')], dryRun: true }, raz)).statusCode).toBe(200);
    expect((await call('POST', '/api/import', { kind: 'items', rows: [row('X-1')], dryRun: true }, raz)).statusCode).toBe(403);
  });

  it('says a file with more than 5,000 rows is too long, on both addresses, and takes 5,000 (2.1)', async () => {
    const rows = Array.from({ length: 5001 }, (_, i) => ({ name: `Shop ${i}` }));
    for (const r of [
      await call('POST', '/api/import/items', { rows, dryRun: true }),
      await call('POST', '/api/import', { kind: 'customers', rows, dryRun: true })
    ]) {
      expect(r.statusCode).toBe(400);
      expect(r.json()).toMatchObject({ error: 'validation', details: [{ code: 'md_too_many_rows', n: 5000 }] });
    }
    const all = await call('POST', '/api/import', { kind: 'customers', rows: rows.slice(1), dryRun: true });
    expect(all.json()).toMatchObject({ rows: 5000, created: 5000 });
  });
});

describe("the purchase price of an imported item is in the row's currency (2.1)", () => {
  const items = () => db.prepare('SELECT code, purchase_price, purchase_currency FROM items ORDER BY code').all();
  const openingLines = async (id: string) => {
    const doc = (await call('GET', `/api/stock-docs/${id}`)).json();
    return { total: doc.totalValue, lines: doc.lines.map((l: { itemCode: string; qtyMilli: number; unitCost: number }) => [l.itemCode, l.qtyMilli, l.unitCost]) };
  };

  it('is kept on the item, and an opening quantity bought in dollars is valued in dinars at the company rate', async () => {
    await call('PUT', '/api/settings', { defaultRateX100: 131_000 });
    const rows = [
      row('D-1', { cost: '9000' }), // dinars, no opening quantity: kept all the same
      row('D-2', { cost: '9000', qty: '24' }),
      row('N-1'), // none written
      row('U-1', { price: '120', currency: 'USD', cost: '95', qty: '10' }),
      row('U-2', { price: '12', currency: 'دولار', cost: '8.50' })
    ];
    const check = (await call('POST', '/api/import/items', { rows, dryRun: true })).json();
    expect(check).toMatchObject({ created: 5, rateX100: 131_000 });
    const done = (await call('POST', '/api/import/items', { rows, dryRun: false })).json();
    expect(done).toMatchObject({ created: 5, rateX100: 131_000 });
    expect(items()).toEqual([
      { code: 'D-1', purchase_price: 9_000, purchase_currency: 'IQD' }, { code: 'D-2', purchase_price: 9_000, purchase_currency: 'IQD' },
      { code: 'N-1', purchase_price: null, purchase_currency: null },
      { code: 'U-1', purchase_price: 9_500, purchase_currency: 'USD' }, { code: 'U-2', purchase_price: 850, purchase_currency: 'USD' }
    ]);
    // $95 at 1,310 is 124,450 dinars, never 95
    expect(await openingLines(done.documents[0].id)).toEqual({ total: 216_000 + 1_244_500, lines: [['D-2', 24_000, 9_000], ['U-1', 10_000, 124_450]] });
    // nothing in dollars was valued: no rate is named
    expect((await call('POST', '/api/import/items', { rows: [row('D-3', { cost: '500', qty: '1' })], dryRun: true })).json()).not.toHaveProperty('rateX100');
  });

  it("values an opening stock of an earlier day at that day's dollar rate when the board has it", async () => {
    expect((await call('POST', '/api/fx/rates', { date: '2026-01-01', rateX100: 148_000 })).statusCode).toBeLessThan(300);
    expect((await call('PUT', '/api/settings', { defaultRateX100: 131_000 })).statusCode).toBe(200); // the company's rate now
    const rows = [row('U-1', { currency: 'USD', cost: '10', qty: '1' })];
    const at = async (date: string) => (await call('POST', '/api/import/items', { rows, dryRun: true, options: { date } })).json().rateX100;
    expect(await at('2026-01-05')).toBe(148_000);
    expect(await at('2025-12-31')).toBe(131_000); // before the board's first rate
    expect(await at(todayIso())).toBe(131_000);
  });

  it('refuses a dollar purchase price with an opening quantity when the company has no dollar rate: the check and the import alike', async () => {
    writeSetting(db, 'default_rate_x100', '0');
    const rows = [
      row('D-1', { cost: '9000', qty: '2' }),
      row('U-1', { currency: 'USD', cost: '95', qty: '10' }),
      row('U-2', { currency: 'USD', cost: '95' }) // nothing to value: the price itself needs no rate
    ];
    for (const dryRun of [true, false]) {
      const r = await call('POST', '/api/import/items', { rows, dryRun });
      expect(r.statusCode).toBe(400);
      expect(r.json().details).toEqual([{ code: 'md_item_rate_required', line: 3 }]);
    }
    expect(items()).toEqual([]);
    expect((await call('POST', '/api/import/items', { rows: [rows[0], rows[2]], dryRun: false })).json()).toMatchObject({ created: 2 });
  });

  it('puts the opening quantities in the first warehouse in use when none is named, and refuses a closed one', async () => {
    const main = (await call('GET', '/api/warehouses')).json()[0].id as string;
    // (a second warehouse is a paid plan's: written straight into the books)
    db.prepare("INSERT INTO warehouses (id, code, name_ar, name_en, name_ku, account_code, active, created_at) SELECT 'w-old', 'A-OLD', 'قديم', 'Old shop', 'کۆن', account_code, 0, created_at FROM warehouses WHERE id = ?").run(main);
    const rows = [row('W-1', { cost: '100', qty: '1' })];
    expect((await call('POST', '/api/import/items', { rows, dryRun: true, options: { warehouseId: 'w-old' } })).json().details).toEqual([{ code: 'warehouse_invalid' }]);
    const done = (await call('POST', '/api/import/items', { rows, dryRun: false })).json();
    expect((await call('GET', `/api/stock-docs/${done.documents[0].id}`)).json().warehouseId).toBe(main);
  });
});
