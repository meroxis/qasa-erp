import { generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { openDatabase, transaction, type Db } from './db.ts';
import { buildApp } from './app.ts';
import { resetLoginThrottle } from './auth.ts';
import { setLicensePublicKeyForTests } from './license.ts';
import { branchesApi } from './branches.ts';
import { allowCardPaymentsForTests } from './pos.ts';

// card and wallet parts at the till are switched off for now (TILL_CARD_PAYMENTS): these tests keep the dormant code working
allowCardPaymentsForTests(true);

let db: Db;
let app: FastifyInstance;
let businessKey: string;
let proKey: string;
let ownerId: string;
let hq: string; // the default warehouse (head office)
let erbil: string; // a branch's warehouse
let customerId: string;
let itemId: string;

type Headers = Record<string, string>;
const APP = { 'x-qasa-client': '1' };
const req = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown, headers: Headers = {}) =>
  app.inject({ method, url, headers: { ...APP, ...headers }, ...(body !== undefined ? { payload: body as object } : {}) });
const post = (url: string, body: unknown = {}, h?: Headers) => req('POST', url, body, h);
const put = (url: string, body: unknown = {}, h?: Headers) => req('PUT', url, body, h);
const get = (url: string, h?: Headers) => req('GET', url, undefined, h);

beforeAll(() => {
  const pair = generateKeyPairSync('ed25519');
  setLicensePublicKeyForTests(pair.publicKey.export({ format: 'jwk' }).x!);
  const key = (plan: string) => {
    const body = `QASA1.${Buffer.from(JSON.stringify({ v: 1, id: `QL-TEST-${plan}`, plan, to: 'Test Company', issued: '2026-01-01', expires: null })).toString('base64url')}`;
    return `${body}.${sign(null, Buffer.from(body), pair.privateKey).toString('base64url')}`;
  };
  businessKey = key('business');
  proKey = key('pro');
});

beforeEach(async () => {
  resetLoginThrottle();
  db = openDatabase(':memory:');
  // until branchesApi is in BUILT_IN_FEATURES; then plain buildApp(db)
  app = buildApp(db);
  ownerId = (await get('/api/users')).json()[0].id;
  hq = (await get('/api/warehouses')).json()[0].id;
  // a second warehouse needs a paid plan
  { const lic = await post('/api/plan/license', { key: businessKey }); expect(lic.statusCode, lic.body).toBe(200); }
  erbil = (await post('/api/warehouses', { code: 'ERB', name: { ar: 'أربيل', en: 'Erbil', ku: 'هەولێر' } })).json().id;
  expect((await post('/api/accounts', { parentCode: '181', code: '1812', name: { ar: 'قاصة أربيل', en: 'Erbil safe', ku: 'قاسەی هەولێر' } })).statusCode).toBe(201);
  customerId = (await post('/api/parties', { type: 'customer', name: 'Mer', accountCode: '1612' })).json().id;
  itemId = (await post('/api/items', { code: 'AC', name: { ar: 'مكيف', en: 'AC', ku: 'سپلیت' }, unit: 'service', salePrice: 100_000, saleCurrency: 'IQD' })).json().id;
});

afterEach(async () => {
  await app.close();
  db.close();
});

const sale = (warehouseId: string) => ({
  kind: 'sale', date: '2026-10-01', partyId: customerId, warehouseId, currency: 'IQD', rateX100: 100, payment: 'credit', discount: 0,
  lines: [{ itemId, qtyMilli: 1000, unitPrice: 100_000 }]
});
const receipt = (cashAccountCode: string) => ({
  kind: 'receipt', date: '2026-10-01', cashAccountCode, description: 'Receipt', currency: 'IQD', rateX100: 100, items: [{ accountCode: '1612', amount: 50_000, partyId: customerId }]
});

/** A Business company with an Erbil branch (its warehouse and safe) and a salesman limited to it, signed in. */
async function erbilBranch(): Promise<{ branchId: string; raz: Headers; owner: Headers }> {
  { const lic = await post('/api/plan/license', { key: businessKey }); expect(lic.statusCode, lic.body).toBe(200); }
  const branch = await post('/api/branches', { code: 'ERB', name: 'Erbil', city: 'Erbil' });
  expect(branch.statusCode, branch.body).toBe(201);
  const branchId = branch.json().id;
  expect((await put(`/api/branches/${branchId}/warehouses`, { warehouseIds: [erbil] })).statusCode).toBe(200);
  expect((await put(`/api/branches/${branchId}/accounts`, { accounts: ['1812'] })).statusCode).toBe(200);
  await post(`/api/users/${ownerId}/password`, { password: 'owner-pass-1' });
  const razId = (await post('/api/users', { username: 'raz', name: 'Raz', roles: ['sales', 'pos', 'preparer', 'storekeeper'], password: 'raz-pass-1' })).json().id;
  expect((await put(`/api/users/${razId}/branches`, { branchIds: [branchId] })).statusCode).toBe(200);
  expect((await put('/api/auth/signin', { on: true })).statusCode).toBe(200);
  const login = async (username: string, password: string) => {
    const res = await post('/api/auth/login', { username, password });
    expect(res.statusCode, res.body).toBe(200);
    return { cookie: String(res.headers['set-cookie']).split(';')[0]! };
  };
  return { branchId, raz: await login('raz', 'raz-pass-1'), owner: await login((db.prepare('SELECT username FROM users WHERE id = ?').get(ownerId) as { username: string }).username, 'owner-pass-1') };
}

describe('a restaurant with branches', () => {
  it('never calls a table free that another branch\'s guests sit at, and says nothing of their order', async () => {
    const { raz, owner } = await erbilBranch();
    const room = await req('POST', '/api/restaurant/room', { tables: 2, family: 0 }, owner);
    expect(room.statusCode, room.body).toBe(200);
    const [one, two] = room.json().tables as { id: string }[];
    const open = async (tableId: string, h: Headers, warehouseId: string) => {
      const res = await req('POST', '/api/restaurant/orders', { kind: 'table', tableId, guests: 2, warehouseId }, h);
      expect(res.statusCode, res.body).toBe(201);
      return res.json().id as string;
    };
    await open(one!.id, owner, hq);
    const mine = await open(two!.id, raz, erbil);
    const tables = async (h: Headers) => (await get('/api/restaurant/floor', h)).json().areas[0].tables as { id: string; order: { id: string } | null; taken?: true }[];
    const seen = await tables(raz);
    expect(seen.find((x) => x.id === one!.id)).toMatchObject({ order: null, taken: true });
    expect(seen.find((x) => x.id === two!.id)).toMatchObject({ order: { id: mine } });
    expect(seen.find((x) => x.id === two!.id)).not.toHaveProperty('taken');
    // whoever sees every branch sees the order itself
    const all = await tables(owner);
    expect(all.every((x) => x.order && !('taken' in x))).toBe(true);
    const busy = await req('POST', '/api/restaurant/orders', { kind: 'table', tableId: one!.id }, raz);
    expect(busy.json().error).toBe('rs_table_busy');
  });
});

/** `n` more documents like this one, a day newer: written straight into the books, as 500 requests are slow */
function newer(table: string, like: string, n: number, extra: (i: number) => Record<string, string> = () => ({})) {
  const base = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(like) as Record<string, string | number | null>;
  const columns = Object.keys(base);
  const insert = db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`);
  transaction(db, () => {
    for (let i = 0; i < n; i++) {
      const row: Record<string, string | number | null> = { ...base, id: `${table}-${i}`, date: '2026-10-02', ...extra(i) };
      insert.run(...columns.map((c) => row[c] ?? null));
    }
  });
}

describe('branches', () => {
  it('a warehouse or a safe belongs to one branch only; safes must be postable accounts under 18', async () => {
    { const lic = await post('/api/plan/license', { key: businessKey }); expect(lic.statusCode, lic.body).toBe(200); }
    const a = (await post('/api/branches', { code: 'A', name: 'A' })).json().id;
    const b = (await post('/api/branches', { code: 'B', name: 'B' })).json().id;
    expect((await post('/api/branches', { code: 'A', name: 'Again' })).json().details).toContainEqual({ code: 'bn_code_taken' });
    expect((await put(`/api/branches/${a}/warehouses`, { warehouseIds: [erbil] })).statusCode).toBe(200);
    expect((await put(`/api/branches/${b}/warehouses`, { warehouseIds: [erbil] })).json()).toMatchObject({ error: 'bn_warehouse_in_other_branch' });
    expect((await put(`/api/branches/${a}/accounts`, { accounts: ['181'] })).statusCode).toBe(400);
    expect((await put(`/api/branches/${a}/accounts`, { accounts: ['1612'] })).statusCode).toBe(400);
    expect((await put(`/api/branches/${a}/accounts`, { accounts: ['1812'] })).json().accounts).toEqual(['1812']);
    expect((await put(`/api/branches/${b}/accounts`, { accounts: ['1812'] })).json()).toMatchObject({ error: 'bn_account_in_other_branch' });
    // moving it: take it off A first
    expect((await put(`/api/branches/${a}/warehouses`, { warehouseIds: [] })).statusCode).toBe(200);
    expect((await put(`/api/branches/${b}/warehouses`, { warehouseIds: [erbil] })).json().warehouses).toEqual([{ id: erbil, code: 'ERB' }]);
  });

  it('needs the Business plan to make and change branches and to limit users; lifting a limit always works', async () => {
    expect((await post('/api/plan/license', { key: proKey })).statusCode).toBe(200);
    expect((await post('/api/branches', { code: 'A', name: 'A' })).json()).toMatchObject({ error: 'plan_limit', details: { limit: 'branches' } });
    expect((await get('/api/branches')).json()).toMatchObject({ available: false, branches: [] });
    expect((await put(`/api/users/${ownerId}/branches`, { branchIds: [] })).statusCode).toBe(200);
  });

  it('a cashier limited to a branch takes card and wallet payments only into their branch\'s accounts', async () => {
    const { branchId, raz, owner } = await erbilBranch();
    expect((await post('/api/accounts', { parentCode: '181', code: '1814', name: { ar: 'محفظة أربيل', en: 'Erbil wallet', ku: 'جزدانی هەولێر' } }, owner)).statusCode).toBe(201);
    expect((await put(`/api/branches/${branchId}/accounts`, { accounts: ['1812', '1814'] }, owner)).statusCode).toBe(200);
    // the head office's card account and the Erbil wallet, for the whole company
    expect((await put('/api/pos/payment-accounts', { card: '1811', fib: '1814' }, owner)).statusCode).toBe(200);
    // the counter offers Raz only the method whose account is Erbil's; the owner sees both
    expect((await get('/api/pos/payment-accounts', raz)).json()).toEqual({ accounts: { fib: '1814' }, methods: ['cash', 'fib', 'account'] });
    expect((await get('/api/pos/payment-accounts', owner)).json().methods).toEqual(['cash', 'card', 'fib', 'account']);
    const shift = await post('/api/pos/shifts', { register: 'Erbil 1', cashAccountCode: '1812', warehouseId: erbil, openingCash: 0 }, raz);
    expect(shift.statusCode, shift.body).toBe(201);
    const sell = (method: string) => post(`/api/pos/shifts/${shift.json().id}/sales`, {
      currency: 'IQD', discount: 0, lines: [{ itemId, qtyMilli: 1000, unitPrice: 100_000 }], payments: [{ method, amount: 100_000 }]
    }, raz);
    // a card payment would debit the head office's account: refused, nothing posted
    const card = await sell('card');
    expect(card.statusCode, card.body).toBe(400);
    expect(card.json().details).toEqual([{ code: 'pos_method_other_branch', method: 'card' }]);
    const debited = (code: string) => (db.prepare('SELECT COALESCE(SUM(base_debit), 0) AS v FROM entry_lines WHERE account_code = ?').get(code) as { v: number }).v;
    expect(debited('1811')).toBe(0);
    const fib = await sell('fib');
    expect(fib.statusCode, fib.body).toBe(201);
    expect(debited('1814')).toBe(100_000);
  });

  it('a user limited to a branch sees and uses only its warehouses and safes', async () => {
    const { raz, owner } = await erbilBranch();
    // pickers
    expect((await get('/api/warehouses', raz)).json().map((w: { id: string }) => w.id)).toEqual([erbil]);
    const safes = (await get('/api/accounts', raz)).json().filter((a: { code: string; postable: boolean }) => a.code.startsWith('18') && a.postable).map((a: { code: string }) => a.code);
    expect(safes).toEqual(['1812']);
    // documents outside the branch are refused
    expect((await post('/api/invoices', sale(hq), raz)).json()).toMatchObject({ error: 'branch_forbidden' });
    const mine = await post('/api/invoices', sale(erbil), raz);
    expect(mine.statusCode, mine.body).toBe(201);
    expect((await post('/api/vouchers', receipt('1811'), raz)).json()).toMatchObject({ error: 'branch_forbidden' });
    expect((await post('/api/vouchers', receipt('1812'), raz)).statusCode).toBe(201);
    // the head office's documents are neither listed nor opened
    const theirs = (await post('/api/invoices', sale(hq), owner)).json();
    const hqVoucher = (await post('/api/vouchers', receipt('1811'), owner)).json();
    expect((await get('/api/invoices', raz)).json().map((i: { id: string }) => i.id)).toEqual([mine.json().id]);
    expect((await get(`/api/invoices/${theirs.id}`, raz)).statusCode).toBe(403);
    expect((await post(`/api/invoices/${theirs.id}/post`, {}, raz)).statusCode).toBe(403);
    const entries = (await get('/api/entries', raz)).json().map((e: { id: string }) => e.id);
    expect(entries).not.toContain(hqVoucher.id);
    expect(entries).toHaveLength(1);
    expect((await get(`/api/entries/${hqVoucher.id}`, raz)).statusCode).toBe(403);
    // the owner (an admin) is not limited
    expect((await get('/api/invoices', owner)).json()).toHaveLength(2);
    expect((await get('/api/warehouses', owner)).json()).toHaveLength(2);
  });

  it('transfers go from the user’s branch to any branch; the receiving branch sees them', async () => {
    const { raz, owner } = await erbilBranch();
    const goods = (await post('/api/items', { code: 'PANEL', name: { ar: 'لوح', en: 'Panel', ku: 'پانێڵ' }, unit: 'piece', salePrice: 90_000, saleCurrency: 'IQD' }, owner)).json().id;
    const toHq = { kind: 'transfer', date: '2026-10-02', warehouseId: erbil, toWarehouseId: hq, lines: [{ itemId: goods, qtyMilli: 1000 }] };
    const out = await post('/api/stock-docs', toHq, raz);
    expect(out.statusCode, out.body).toBe(201);
    expect((await post('/api/stock-docs', { ...toHq, warehouseId: hq, toWarehouseId: erbil }, raz)).json()).toMatchObject({ error: 'branch_forbidden' });
    const incoming = (await post('/api/stock-docs', { ...toHq, warehouseId: hq, toWarehouseId: erbil }, owner)).json();
    const listed = (await get('/api/stock-docs', raz)).json().map((d: { id: string }) => d.id);
    expect(listed).toContain(incoming.id);
    expect((await get(`/api/stock-docs/${incoming.id}`, raz)).statusCode).toBe(200);
    expect((await post(`/api/stock-docs/${incoming.id}/post`, {}, raz)).statusCode).toBe(403);
  });

  it('a user limited to a branch gets every active warehouse to send a transfer to, by name alone (2.1, fault 24)', async () => {
    const { raz, owner } = await erbilBranch();
    const old = (await post('/api/warehouses', { code: 'OLD', name: { ar: 'قديم', en: 'Old', ku: 'کۆن' } }, owner)).json().id;
    expect((await put(`/api/warehouses/${old}`, { name: { ar: 'قديم', en: 'Old', ku: 'کۆن' }, active: false }, owner)).statusCode).toBe(200);
    const list = (await get('/api/warehouses/destinations', raz)).json() as { id: string }[];
    expect(list.map((w) => w.id).sort()).toEqual([hq, erbil].sort());
    // no stock account and no value of a warehouse that isn't theirs, whose own list stays as it is
    for (const w of list) expect(Object.keys(w).sort()).toEqual(['code', 'id', 'name']);
    expect((await get('/api/warehouses', raz)).json().map((w: { id: string }) => w.id)).toEqual([erbil]);
  });

  it('stock adjustments and counts, purchase orders and till shifts of another branch are neither listed, opened nor changed', async () => {
    const { raz, owner } = await erbilBranch();
    const pipe = (await post('/api/items', { code: 'PIPE', name: { ar: 'أنبوب', en: 'Pipe', ku: 'بۆری' }, unit: 'piece', salePrice: 30_000, saleCurrency: 'IQD' }, owner)).json().id;
    const adjustment = (warehouseId: string) => ({ date: '2026-10-01', warehouseId, reason: 'other', lines: [{ itemId: pipe, qtyMilli: 2000, unitCost: 20_000 }] });
    const hqDraft = (await post('/api/adjustments', adjustment(hq), owner)).json();
    const hqPosted = (await post('/api/adjustments', adjustment(hq), owner)).json();
    expect((await post(`/api/adjustments/${hqPosted.id}/post`, {}, owner)).statusCode).toBe(200);
    const mine = await post('/api/adjustments', adjustment(erbil), raz);
    expect(mine.statusCode, mine.body).toBe(201);
    // the head office's adjustments: not listed, not opened, not posted, cancelled, changed or deleted
    expect((await get('/api/adjustments', raz)).json().map((a: { id: string }) => a.id)).toEqual([mine.json().id]);
    expect((await get('/api/adjustments', owner)).json()).toHaveLength(3);
    for (const res of [
      await get(`/api/adjustments/${hqDraft.id}`, raz),
      await post(`/api/adjustments/${hqDraft.id}/post`, {}, raz),
      await post(`/api/adjustments/${hqPosted.id}/cancel`, {}, raz),
      await put(`/api/adjustments/${hqDraft.id}`, adjustment(erbil), raz),
      await req('DELETE', `/api/adjustments/${hqDraft.id}`, undefined, raz)
    ]) expect(res.json()).toMatchObject({ error: 'branch_forbidden' });
    expect((await get(`/api/adjustments/${hqDraft.id}`, owner)).json().status).toBe('draft');
    expect((await get(`/api/adjustments/${hqPosted.id}`, owner)).json().status).toBe('posted');
    expect((await get(`/api/adjustments/${mine.json().id}`, raz)).statusCode).toBe(200);
    // a count sheet shows what the books hold in a warehouse: only the branch's own
    expect((await get(`/api/adjustments/count-sheet?warehouseId=${hq}`, raz)).json()).toMatchObject({ error: 'branch_forbidden' });
    expect((await get(`/api/adjustments/count-sheet?warehouseId=${erbil}`, raz)).statusCode).toBe(200);
    // a purchase order for the head office's warehouse; one with no warehouse yet belongs to no branch
    const supplier = (await post('/api/parties', { type: 'supplier', name: 'Las Trading' }, owner)).json().id;
    const order = (warehouseId?: string) => ({ date: '2026-10-01', partyId: supplier, currency: 'IQD', ...(warehouseId ? { warehouseId } : {}), lines: [{ itemId: pipe, qtyMilli: 1000, unitPrice: 20_000 }] });
    const hqOrder = (await post('/api/purchase-orders', order(hq), owner)).json();
    const anyOrder = (await post('/api/purchase-orders', order(), owner)).json();
    expect((await get(`/api/purchase-orders/${hqOrder.id}`, raz)).json()).toMatchObject({ error: 'branch_forbidden' });
    expect((await get(`/api/purchase-orders/${anyOrder.id}`, raz)).statusCode).toBe(200);
    expect((await get('/api/purchase-orders', raz)).json().map((o: { id: string }) => o.id)).toEqual([anyOrder.id]);
    // the head office's till shift
    const shift = await post('/api/pos/shifts', { register: 'Counter 1', cashAccountCode: '1811', warehouseId: hq, openingCash: 0 }, owner);
    expect(shift.statusCode, shift.body).toBe(201);
    expect((await get(`/api/pos/shifts/${shift.json().id}`, raz)).json()).toMatchObject({ error: 'branch_forbidden' });
    expect((await get('/api/pos/shifts', raz)).json()).toEqual([]);
    expect((await get('/api/pos/shifts', owner)).json()).toHaveLength(1);
  });

  it("a branch's own documents stay in its lists however many newer ones the head office has (2.1)", async () => {
    const { raz, owner } = await erbilBranch();
    const pipe = (await post('/api/items', { code: 'PIPE', name: { ar: 'أنبوب', en: 'Pipe', ku: 'بۆری' }, unit: 'piece', salePrice: 30_000, saleCurrency: 'IQD' }, owner)).json().id;
    const supplier = (await post('/api/parties', { type: 'supplier', name: 'Las Trading' }, owner)).json().id;
    const id = async (url: string, body: unknown) => {
      const r = await post(url, body, owner);
      expect(r.statusCode, r.body).toBe(201);
      return r.json().id as string;
    };
    const listed = async (url: string, h: Headers) => (await get(url, h)).json().map((d: { id: string }) => d.id) as string[];

    const adjustment = (warehouseId: string) => ({ date: '2026-10-01', warehouseId, reason: 'other', lines: [{ itemId: pipe, qtyMilli: 2000, unitCost: 20_000 }] });
    const opening = (warehouseId: string) => ({ kind: 'opening', date: '2026-10-01', warehouseId, counterAccountCode: '21', lines: [{ itemId: pipe, qtyMilli: 1000, unitCost: 20_000 }] });
    const transfer = (warehouseId: string, toWarehouseId: string) => ({ kind: 'transfer', date: '2026-10-01', warehouseId, toWarehouseId, lines: [{ itemId: pipe, qtyMilli: 1000 }] });
    const order = (warehouseId?: string) => ({ date: '2026-10-01', partyId: supplier, currency: 'IQD', ...(warehouseId ? { warehouseId } : {}), lines: [{ itemId: pipe, qtyMilli: 1000, unitPrice: 20_000 }] });
    const mine = {
      invoice: await id('/api/invoices', sale(erbil)), adjustment: await id('/api/adjustments', adjustment(erbil)), opening: await id('/api/stock-docs', opening(erbil)),
      sent: await id('/api/stock-docs', transfer(erbil, hq)), received: await id('/api/stock-docs', transfer(hq, erbil)),
      order: await id('/api/purchase-orders', order(erbil)), anyOrder: await id('/api/purchase-orders', order())
    };
    newer('invoices', await id('/api/invoices', sale(hq)), 500);
    newer('stock_adjustments', await id('/api/adjustments', adjustment(hq)), 200);
    newer('stock_docs', await id('/api/stock-docs', opening(hq)), 500);
    newer('purchase_orders', await id('/api/purchase-orders', order(hq)), 500, (i) => ({ number: `PO-X-${i}` }));

    expect(await listed('/api/invoices?kind=sale', raz)).toEqual([mine.invoice]);
    // the customer's page and a search go through the same list
    expect(await listed(`/api/invoices?partyId=${customerId}`, raz)).toEqual([mine.invoice]);
    expect(await listed('/api/invoices?q=mer', raz)).toEqual([mine.invoice]);
    expect(await listed('/api/adjustments', raz)).toEqual([mine.adjustment]);
    // a transfer is seen from either side, as when it is opened
    expect((await listed('/api/stock-docs', raz)).sort()).toEqual([mine.opening, mine.sent, mine.received].sort());
    expect((await listed('/api/stock-docs?kind=transfer', raz)).sort()).toEqual([mine.sent, mine.received].sort());
    // an order with no warehouse yet belongs to no branch: it stays listed, and counted
    expect((await listed('/api/purchase-orders', raz)).sort()).toEqual([mine.order, mine.anyOrder].sort());
    expect((await get('/api/purchase-orders/summary', raz)).json()).toMatchObject({ draft: 2 });
    // the owner's lists are the newest of the whole company, as before
    expect(await listed('/api/invoices', owner)).toHaveLength(500);
    expect(await listed('/api/adjustments', owner)).toHaveLength(200);
  });

  it("a branch's entries, cheques and till shifts stay in its lists however many newer ones the head office has (2.1)", async () => {
    const { raz, owner } = await erbilBranch();
    const id = async (url: string, body: unknown, h = owner) => {
      const r = await post(url, body, h);
      expect(r.statusCode, r.body).toBe(201);
      return r.json().id as string;
    };
    const listed = async (url: string, h: Headers) => (await get(url, h)).json().map((d: { id: string }) => d.id) as string[];
    const journal = (debit: string) => ({
      date: '2026-10-01', description: 'Journal', currency: 'IQD', rateX100: 100, lines: [{ accountCode: debit, debit: 5_000, credit: 0 }, { accountCode: '42', debit: 0, credit: 5_000 }]
    });
    const cheque = (over: object) => ({ direction: 'received', number: 'C-1', bank: 'Rafidain', partyId: customerId, currency: 'IQD', amount: 5_000, issueDate: '2026-10-01', dueDate: '2026-10-05', ...over });
    const supplierId = await id('/api/parties', { type: 'supplier', name: 'Las Trading' });
    const shift = (register: string, cashAccountCode: string, warehouseId: string) => ({ register, cashAccountCode, warehouseId, openingCash: 0 });

    // a cheque on no bank yet belongs to no branch: it stays listed, as here
    const mineCheque = await id('/api/banking/cheques', cheque({}));
    const hqCheque = await id('/api/banking/cheques', cheque({ direction: 'issued', number: 'C-2', partyId: supplierId, bankAccount: '1831' }));
    const mine = [await id('/api/vouchers', receipt('1812')), await id('/api/entries', journal('1812')), await id('/api/entries', journal('21')), ...await listed('/api/entries', raz)];
    const mineShift = await id('/api/pos/shifts', shift('Erbil 1', '1812', erbil), raz);
    // the branch's own, and a plain journal, which belongs to no branch
    const seen = [...new Set(mine)].sort();
    expect((await listed('/api/entries', raz)).sort()).toEqual(seen);

    // 500 newer receipts on the head office's safe, and as many journals of its own
    for (const [like, name] of [[await id('/api/vouchers', receipt('1811')), 'hq-r'], [await id('/api/entries', journal('1811')), 'hq-j']] as const) {
      newer('entries', like, 500, (i) => ({ id: `${name}-${i}` }));
      db.prepare(`INSERT INTO entry_lines (entry_id, line_no, account_code, debit, credit, base_debit, base_credit)
                  SELECT e.id, l.line_no, l.account_code, l.debit, l.credit, l.base_debit, l.base_credit FROM entries e JOIN entry_lines l ON l.entry_id = ? WHERE e.id LIKE '${name}-%'`).run(like);
    }
    // cheques are listed by the day they are due, the first ones first
    newer('cheques', hqCheque, 1_000, (i) => ({ number: `X-${i}`, due_date: '2026-10-02' }));
    newer('pos_shifts', await id('/api/pos/shifts', shift('Counter 1', '1811', hq)), 100, (i) => ({ number: `S-X-${i}`, opened_at: '2099-01-01T00:00:00.000Z' }));

    expect((await listed('/api/entries', raz)).sort()).toEqual(seen);
    expect(await listed('/api/entries?type=receipt', raz)).toEqual([mine[0]]);
    expect((await listed('/api/entries?q=journal', raz)).sort()).toEqual([mine[1], mine[2]].sort());
    expect(await listed('/api/banking/cheques', raz)).toEqual([mineCheque]);
    expect(await listed('/api/pos/shifts', raz)).toEqual([mineShift]);
    expect(await listed('/api/pos/shifts?status=open&limit=1', raz)).toEqual([mineShift]);
    // the owner's lists are the whole company's, as before
    expect(await listed('/api/entries', owner)).toHaveLength(500);
    expect(await listed('/api/banking/cheques', owner)).toHaveLength(1_000);
    expect(await listed('/api/pos/shifts', owner)).toHaveLength(100);
  });

  it("imports items' opening stock into a warehouse of the user's own branch only (2.1)", async () => {
    const { raz, owner } = await erbilBranch();
    const send = (code: string, options: Record<string, unknown>, h: Headers) => post('/api/import/items', { rows: [{ code, nameEn: `Item ${code}`, cost: '100', qty: '5' }], dryRun: false, options }, h);
    // none named: the first in use of their own, not the head office's
    const done = (await send('A-1', {}, raz)).json();
    expect((await get(`/api/stock-docs/${done.documents[0].id}`, owner)).json().warehouseId).toBe(erbil);
    const refused = await send('A-2', { warehouseId: hq }, raz);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: 'branch_forbidden' });
    expect((await send('A-2', { warehouseId: erbil }, raz)).statusCode).toBe(200);
    expect((await send('A-3', { warehouseId: hq }, owner)).statusCode).toBe(200);
  });

  it('receiving an order with no warehouse falls back to a warehouse of the user\'s own branch, or asks for one', async () => {
    const { branchId, raz, owner } = await erbilBranch();
    db.prepare("UPDATE users SET roles = ? WHERE username = 'raz'").run(JSON.stringify(['purchasing', 'storekeeper']));
    // a head office warehouse that comes first by code: the old fallback (first active warehouse) picked it
    expect((await post('/api/warehouses', { code: 'AAA', name: { ar: 'أ', en: 'A', ku: 'ئ' } }, owner)).statusCode).toBe(201);
    const pipe = (await post('/api/items', { code: 'PIPE', name: { ar: 'أنبوب', en: 'Pipe', ku: 'بۆری' }, unit: 'piece', salePrice: 30_000, saleCurrency: 'IQD' }, owner)).json().id;
    const supplier = (await post('/api/parties', { type: 'supplier', name: 'Las Trading' }, owner)).json().id;
    const openOrder = async () => {
      const po = (await post('/api/purchase-orders', { date: '2026-10-01', partyId: supplier, currency: 'IQD', lines: [{ itemId: pipe, qtyMilli: 1000, unitPrice: 20_000 }] }, owner)).json();
      expect((await post(`/api/purchase-orders/${po.id}/status`, { action: 'send' }, owner)).statusCode).toBe(200);
      return po.id as string;
    };
    const received = await post(`/api/purchase-orders/${await openOrder()}/receive`, { date: '2026-10-05' }, raz);
    expect(received.statusCode, received.body).toBe(201);
    const invoice = (db.prepare('SELECT warehouse_id FROM invoices WHERE id = ?').get(received.json().invoiceId) as { warehouse_id: string }).warehouse_id;
    expect(invoice).toBe(erbil);
    // an unrestricted user keeps the company's first active warehouse
    const byOwner = await post(`/api/purchase-orders/${await openOrder()}/receive`, { date: '2026-10-05' }, owner);
    expect(byOwner.statusCode, byOwner.body).toBe(201);
    expect((db.prepare('SELECT w.code FROM invoices i JOIN warehouses w ON w.id = i.warehouse_id WHERE i.id = ?').get(byOwner.json().invoiceId) as { code: string }).code).toBe('AAA');
    // a branch with no warehouse: the user is asked to choose one, nothing is made in another branch's
    expect((await put(`/api/branches/${branchId}/warehouses`, { warehouseIds: [] }, owner)).statusCode).toBe(200);
    const none = await post(`/api/purchase-orders/${await openOrder()}/receive`, { date: '2026-10-05' }, raz);
    expect(none.statusCode).toBe(400);
    expect(none.json().details).toContainEqual({ code: 'bn_warehouse_choose' });
  });

  it('turning a quote into an invoice with no warehouse uses a warehouse of the user\'s own branch, or asks for one', async () => {
    const { branchId, raz, owner } = await erbilBranch();
    // a head office warehouse that comes first by code: the old fallback (first active warehouse) picked it
    expect((await post('/api/warehouses', { code: 'AAA', name: { ar: 'أ', en: 'A', ku: 'ئ' } }, owner)).statusCode).toBe(201);
    const customer = (await post('/api/parties', { type: 'customer', name: 'Mer' }, owner)).json().id;
    const accepted = async () => {
      const q = (await post('/api/quotes', { date: '2026-10-01', validUntil: '2026-10-30', partyId: customer, currency: 'IQD', discount: 0, lines: [{ description: 'Installation', qtyMilli: 1000, unitPrice: 50_000 }] }, owner)).json();
      expect((await post(`/api/quotes/${q.id}/status`, { action: 'accept' }, owner)).statusCode).toBe(200);
      return q.id as string;
    };
    const done = await post(`/api/quotes/${await accepted()}/convert`, { date: '2026-10-05' }, raz);
    expect(done.statusCode, done.body).toBe(200);
    expect((db.prepare('SELECT warehouse_id FROM invoices WHERE id = ?').get(done.json().invoice.id) as { warehouse_id: string }).warehouse_id).toBe(erbil);
    // a branch with no warehouse: asked to choose one, no invoice in another branch's warehouse
    expect((await put(`/api/branches/${branchId}/warehouses`, { warehouseIds: [] }, owner)).statusCode).toBe(200);
    const none = await post(`/api/quotes/${await accepted()}/convert`, { date: '2026-10-05' }, raz);
    expect(none.statusCode).toBe(400);
    expect(none.json().details).toContainEqual({ code: 'bn_warehouse_choose' });
  });

  it('reports follow the branch: picked by an admin, forced for a limited user', async () => {
    const { branchId, raz, owner } = await erbilBranch();
    for (const [w, h] of [[erbil, raz], [hq, owner]] as const) {
      const inv = (await post('/api/invoices', sale(w), h)).json();
      expect((await post(`/api/invoices/${inv.id}/post`, {}, owner)).statusCode).toBe(200);
    }
    const sales = async (h: Headers, q = '') => (await get(`/api/brief/reports/sales-by-customer?from=2026-10-01&to=2026-10-31${q}`, h)).json();
    expect((await sales(owner)).rows[0].sales).toBe(200_000);
    expect((await sales(owner, `&branchId=${branchId}`)).rows[0].sales).toBe(100_000);
    expect((await sales(raz)).rows[0].sales).toBe(100_000);
    // the header the app sends from the branch switcher works like the query
    expect((await get('/api/brief/reports/sales-by-customer?from=2026-10-01&to=2026-10-31', { ...owner, 'x-qasa-branch': branchId })).json().rows[0].sales).toBe(100_000);
    const other = (await post('/api/branches', { code: 'BGD', name: 'Baghdad' }, owner)).json().id;
    expect((await get(`/api/brief?date=2026-10-01&branchId=${other}`, raz)).statusCode).toBe(403);
    const brief = (await get('/api/brief?date=2026-10-01', raz)).json();
    expect(brief.sales.today).toBe(100_000);
    expect(brief.cash.accounts.every((a: { code: string }) => a.code === '1812')).toBe(true);
    const stock = (await get('/api/brief/reports/stock-value?date=2026-10-31', raz)).json();
    expect(stock.warehouses.map((w: { warehouseId: string }) => w.warehouseId)).toEqual([erbil]);
  });

  it('ages what customers owe to the branch: the aging report, the brief and the dashboard', async () => {
    const { branchId, raz, owner } = await erbilBranch();
    for (const [w, h] of [[erbil, raz], [hq, owner]] as const) {
      const inv = (await post('/api/invoices', sale(w), h)).json();
      expect((await post(`/api/invoices/${inv.id}/post`, {}, owner)).statusCode).toBe(200);
    }
    // the branch's safe took 50,000 of it; the head office's safe another 50,000 (the brief counts approved entries)
    for (const [safe, h] of [['1812', raz], ['1811', owner]] as const) {
      const v = (await post('/api/vouchers', receipt(safe), h)).json();
      expect((await post(`/api/entries/${v.id}/check`, {}, owner)).statusCode).toBe(200);
      expect((await post(`/api/entries/${v.id}/approve`, {}, owner)).statusCode).toBe(200);
    }
    const owed = async (h: Headers, q = '') => (await get(`/api/brief/reports/aging?type=customer&date=2026-10-31${q}`, h)).json().rows.map((r: { balance: number }) => r.balance);
    expect(await owed(owner)).toEqual([100_000]);
    expect(await owed(owner, `&branchId=${branchId}`)).toEqual([50_000]);
    expect(await owed(raz)).toEqual([50_000]);
    expect((await get('/api/brief?date=2026-10-31', raz)).json().receivables).toBe(50_000);
    expect((await get('/api/brief/dashboard?date=2026-10-31', raz)).json().receivables).toBe(50_000);
    expect((await get('/api/brief/dashboard?date=2026-10-31', owner)).json().receivables).toBe(100_000);
  });

  it('lists what the switcher offers', async () => {
    const { branchId, raz, owner } = await erbilBranch();
    expect((await get('/api/branches/mine', raz)).json()).toMatchObject({ limited: true, branches: [{ id: branchId, code: 'ERB' }] });
    expect((await get('/api/branches/mine', owner)).json()).toMatchObject({ limited: false, branches: [{ id: branchId }] });
  });
});

describe('the company books and other branches stay out of a limited user\'s reach', () => {
  /** Erbil sells 100,000 to Mer (raz), the head office another 100,000 (owner); each safe takes 50,000 of it. */
  async function twoBranchesOfSales() {
    const ctx = await erbilBranch();
    const { raz, owner } = ctx;
    for (const [w, h] of [[erbil, raz], [hq, owner]] as const) {
      const inv = (await post('/api/invoices', sale(w), h)).json();
      expect((await post(`/api/invoices/${inv.id}/post`, {}, owner)).statusCode).toBe(200);
    }
    for (const [safe, h] of [['1812', raz], ['1811', owner]] as const) {
      const v = (await post('/api/vouchers', receipt(safe), h)).json();
      expect((await post(`/api/entries/${v.id}/check`, {}, owner)).statusCode).toBe(200);
      expect((await post(`/api/entries/${v.id}/approve`, {}, owner)).statusCode).toBe(200);
    }
    return ctx;
  }

  it('refuses the company-wide accounting reports to a limited user; an admin still reads them', async () => {
    const { raz, owner } = await twoBranchesOfSales();
    const books = [
      '/api/reports/trial-balance?to=2026-10-31', '/api/reports/final-accounts?from=2026-01-01&to=2026-12-31',
      '/api/reports/statement?account=1812', '/api/reports/statement?account=1811', '/api/year-end', '/api/fx/revaluation?date=2026-10-31',
      '/api/assets', '/api/assets/summary'
    ];
    for (const url of books) {
      expect((await get(url, raz)).json(), url).toMatchObject({ error: 'branch_forbidden' });
      expect((await get(url, owner)).statusCode, url).toBe(200);
    }
    // the app hides those pages for them
    expect((await get('/api/auth/me', raz)).json().user.branchLimited).toBe(true);
    expect((await get('/api/auth/me', owner)).json().user.branchLimited).toBe(false);
  });

  it('a customer statement and balance show only the branch\'s own entries, as the aging does', async () => {
    const { raz, owner } = await twoBranchesOfSales();
    const mine = (await get(`/api/parties/${customerId}/statement`, raz)).json();
    expect(mine).toMatchObject({ totalDebit: 100_000, totalCredit: 50_000, closing: 50_000, party: { balance: 50_000 } });
    expect(mine.lines).toHaveLength(2);
    const all = (await get(`/api/parties/${customerId}/statement`, owner)).json();
    expect(all).toMatchObject({ totalDebit: 200_000, totalCredit: 100_000, closing: 100_000 });
    expect(all.lines).toHaveLength(4);
    expect((await get('/api/parties?type=customer', raz)).json().find((p: { id: string }) => p.id === customerId).balance).toBe(50_000);
    expect((await get(`/api/parties/${customerId}`, raz)).json().balance).toBe(50_000);
    expect((await put(`/api/parties/${customerId}`, { name: 'Mer', accountCode: '1612' }, owner)).json().balance).toBe(100_000);
    expect((await get(`/api/parties/${customerId}`, owner)).json().balance).toBe(100_000);
    // the chart of accounts' balances (the trial balance in another form) follow the same rule
    const balanceOf = async (h: Headers, code: string) => (await get('/api/accounts', h)).json().find((a: { code: string }) => a.code === code).balance;
    expect(await balanceOf(raz, '1612')).toBe(50_000);
    expect(await balanceOf(owner, '1612')).toBe(100_000);
  });

  it('an item\'s stock, value, warehouses and stock card are the branch\'s own', async () => {
    const { raz, owner } = await erbilBranch();
    const panel = (await post('/api/items', { code: 'PANEL', name: { ar: 'لوح', en: 'Panel', ku: 'پانێڵ' }, unit: 'piece', salePrice: 90_000, saleCurrency: 'IQD' }, owner)).json().id;
    for (const [w, qty] of [[erbil, 2_000], [hq, 5_000]] as const) {
      const doc = (await post('/api/stock-docs', { kind: 'opening', date: '2026-10-01', warehouseId: w, counterAccountCode: '21', lines: [{ itemId: panel, qtyMilli: qty, unitCost: 10_000 }] }, owner)).json();
      expect((await post(`/api/stock-docs/${doc.id}/post`, {}, owner)).statusCode).toBe(200);
    }
    const listed = (await get('/api/items', raz)).json().find((i: { id: string }) => i.id === panel);
    expect(listed).toMatchObject({ qtyMilli: 2_000, value: 20_000, hasMoves: true });
    expect((await get('/api/items', owner)).json().find((i: { id: string }) => i.id === panel)).toMatchObject({ qtyMilli: 7_000, value: 70_000 });
    const detail = (await get(`/api/items/${panel}`, raz)).json();
    expect(detail).toMatchObject({ qtyMilli: 2_000, value: 20_000 });
    expect(detail.stock.map((s: { warehouseId: string }) => s.warehouseId)).toEqual([erbil]);
    expect(detail.moves.map((m: { warehouseCode: string }) => m.warehouseCode)).toEqual(['ERB']);
    const all = (await get(`/api/items/${panel}`, owner)).json();
    expect(all.stock).toHaveLength(2);
    expect(all.moves).toHaveLength(2);
    // the head office's warehouse asked for by name is refused, as before
    expect((await get(`/api/items?warehouseId=${hq}`, raz)).json()).toMatchObject({ error: 'branch_forbidden' });
  });

  it('a manual journal on another branch\'s (or the head office\'s) safe is neither listed nor opened', async () => {
    const { raz, owner } = await erbilBranch();
    expect((await post('/api/accounts', { parentCode: '181', code: '1813', name: { ar: 'قاصة بغداد', en: 'Baghdad safe', ku: 'قاسەی بەغدا' } }, owner)).statusCode).toBe(201);
    const baghdad = (await post('/api/branches', { code: 'BGD', name: 'Baghdad' }, owner)).json().id;
    expect((await put(`/api/branches/${baghdad}/accounts`, { accounts: ['1813'] }, owner)).statusCode).toBe(200);
    const journal = async (debit: string) => {
      const res = await post('/api/entries', { date: '2026-10-01', description: `to ${debit}`, currency: 'IQD', rateX100: 100, lines: [{ accountCode: debit, debit: 5_000, credit: 0 }, { accountCode: '42', debit: 0, credit: 5_000 }] }, owner);
      expect(res.statusCode, res.body).toBe(201);
      return res.json().id as string;
    };
    const theirs = await journal('1813');
    const headOffice = await journal('1811');
    const mine = await journal('1812');
    const plain = await journal('21');
    const listed = (await get('/api/entries', raz)).json().map((e: { id: string }) => e.id);
    expect(listed).toEqual(expect.arrayContaining([mine, plain]));
    expect(listed).not.toContain(theirs);
    expect(listed).not.toContain(headOffice);
    expect((await get(`/api/entries/${theirs}`, raz)).json()).toMatchObject({ error: 'branch_forbidden' });
    expect((await get(`/api/entries/${headOffice}`, raz)).statusCode).toBe(403);
    expect((await get(`/api/entries/${mine}`, raz)).statusCode).toBe(200);
    expect((await get(`/api/entries/${plain}`, raz)).statusCode).toBe(200);
    expect((await get('/api/entries', owner)).json().map((e: { id: string }) => e.id)).toEqual(expect.arrayContaining([theirs, headOffice, mine, plain]));
  });

  it('expenses, cheques due, low stock and reorder suggestions count the branch\'s own only', async () => {
    const { branchId, raz, owner } = await erbilBranch();
    expect((await put(`/api/branches/${branchId}/accounts`, { accounts: ['1812', '1832'] }, owner)).statusCode).toBe(200);
    for (const [safe, h, amount] of [['1812', raz, 10_000], ['1811', owner, 70_000]] as const) {
      const v = await post('/api/vouchers', { kind: 'payment', date: '2026-10-05', cashAccountCode: safe, description: 'Fuel', currency: 'IQD', rateX100: 100, items: [{ accountCode: '39', amount }] }, h);
      expect(v.statusCode, v.body).toBe(201);
    }
    expect((await get('/api/brief/expenses?month=2026-10', raz)).json().total).toBe(10_000);
    expect((await get('/api/brief/expenses?month=2026-10', owner)).json().total).toBe(80_000);
    // a cheque written on the head office's bank: not in the branch's summary
    const supplierId = (await post('/api/parties', { type: 'supplier', name: 'Las Trading' }, owner)).json().id;
    const cheque = (bankAccount: string, amount: number) => ({ direction: 'issued', number: `N${bankAccount}`, bank: 'Rafidain', partyId: supplierId, currency: 'IQD', amount, issueDate: '2026-10-01', dueDate: '2026-10-05', bankAccount });
    expect((await post('/api/banking/cheques', cheque('1831', 9_000), owner)).statusCode).toBe(201);
    expect((await post('/api/banking/cheques', cheque('1832', 4_000), owner)).statusCode).toBe(201);
    expect((await get('/api/banking/cheques/summary', raz)).json()).toMatchObject({ issuedPending: { IQD: 4_000 }, issuedPendingCount: 1 });
    expect((await get('/api/banking/cheques/summary', owner)).json()).toMatchObject({ issuedPending: { IQD: 13_000 }, issuedPendingCount: 2 });
    // stock only in the head office: the branch has none of it to sell, so it is suggested there and not at the head office
    const pipe = (await post('/api/items', { code: 'PIPE', name: { ar: 'أنبوب', en: 'Pipe', ku: 'بۆری' }, unit: 'piece', salePrice: 30_000, saleCurrency: 'IQD' }, owner)).json().id;
    const doc = (await post('/api/stock-docs', { kind: 'opening', date: '2026-10-01', warehouseId: hq, counterAccountCode: '21', lines: [{ itemId: pipe, qtyMilli: 5_000, unitCost: 10_000 }] }, owner)).json();
    expect((await post(`/api/stock-docs/${doc.id}/post`, {}, owner)).statusCode).toBe(200);
    const sold = (await post('/api/invoices', { ...sale(hq), lines: [{ itemId: pipe, qtyMilli: 5_000, unitPrice: 30_000 }] }, owner)).json();
    expect((await post(`/api/invoices/${sold.id}/post`, {}, owner)).statusCode).toBe(200);
    const low = async (h: Headers) => (await get('/api/brief?date=2026-10-05', h)).json().lowStock.map((i: { itemId: string }) => i.itemId);
    expect(await low(owner)).toContain(pipe);
    expect(await low(raz)).not.toContain(pipe);
    const suggested = async (h: Headers) => (await get('/api/purchase-orders/suggest', h)).json().flatMap((g: { lines: { itemId: string }[] }) => g.lines.map((l) => l.itemId));
    expect(await suggested(owner)).toContain(pipe);
    expect(await suggested(raz)).not.toContain(pipe);
  });

  it('deactivating a branch takes its warehouses and safes away from its users, and never opens the whole company', async () => {
    const { branchId, raz, owner } = await erbilBranch();
    const hqInvoice = (await post('/api/invoices', sale(hq), owner)).json().id;
    expect((await post('/api/invoices', sale(erbil), raz)).statusCode).toBe(201);
    expect((await put(`/api/branches/${branchId}`, { code: 'ERB', name: 'Erbil', city: 'Erbil', active: false }, owner)).statusCode).toBe(200);
    // the warehouse and the safe of the inactive branch are refused
    expect((await post('/api/invoices', sale(erbil), raz)).json()).toMatchObject({ error: 'branch_forbidden' });
    expect((await post('/api/vouchers', receipt('1812'), raz)).json()).toMatchObject({ error: 'branch_forbidden' });
    expect((await post('/api/invoices', sale(hq), raz)).json()).toMatchObject({ error: 'branch_forbidden' });
    // an empty scope: nothing listed, not everything
    expect((await get('/api/warehouses', raz)).json()).toEqual([]);
    expect((await get('/api/invoices', raz)).json()).toEqual([]);
    expect((await get(`/api/invoices/${hqInvoice}`, raz)).statusCode).toBe(403);
    expect((await get('/api/branches/mine', raz)).json()).toEqual({ limited: true, branches: [] });
    expect((await get('/api/reports/trial-balance', raz)).statusCode).toBe(403);
    expect((await get('/api/brief/reports/sales-by-customer?from=2026-10-01&to=2026-10-31', raz)).json().rows).toEqual([]);
    expect((await get('/api/auth/me', raz)).json().user.branchLimited).toBe(true);
    // made active again, the branch is theirs again
    expect((await put(`/api/branches/${branchId}`, { code: 'ERB', name: 'Erbil', active: true }, owner)).statusCode).toBe(200);
    expect((await get('/api/warehouses', raz)).json().map((w: { id: string }) => w.id)).toEqual([erbil]);
  });
});

describe('banking inside a branch', () => {
  it('a limited user moves money and handles cheques only on the branch’s safes and banks, and sees only theirs', async () => {
    const { branchId, raz, owner } = await erbilBranch();
    expect((await put(`/api/branches/${branchId}/accounts`, { accounts: ['1812', '1832'] }, owner)).statusCode).toBe(200);
    const move = (from: string, to: string) => post('/api/banking/transfers', { date: '2026-10-01', from, to, currency: 'IQD', amount: 1_000 }, raz);
    expect((await move('1811', '1812')).json()).toMatchObject({ error: 'branch_forbidden' });
    expect((await move('1812', '1831')).json()).toMatchObject({ error: 'branch_forbidden' });
    expect((await move('1812', '1832')).statusCode).toBe(201);
    // the banking page lists the branch's own accounts only
    expect((await get('/api/banking/accounts', raz)).json().accounts.map((a: { code: string }) => a.code)).toEqual(['1812', '1832']);
    expect((await get('/api/banking/accounts', owner)).json().accounts.map((a: { code: string }) => a.code)).toEqual(expect.arrayContaining(['1811', '1812', '1831', '1832']));
    // a cheque written on another branch's bank is neither made, listed nor opened
    const supplierId = (await post('/api/parties', { type: 'supplier', name: 'Las Trading' }, owner)).json().id;
    const cheque = (bankAccount: string) => ({ direction: 'issued', number: `N${bankAccount}`, bank: 'Rafidain', partyId: supplierId, currency: 'IQD', amount: 5_000, issueDate: '2026-10-01', dueDate: '2026-10-05', bankAccount });
    expect((await post('/api/banking/cheques', cheque('1831'), raz)).json()).toMatchObject({ error: 'branch_forbidden' });
    const hqCheque = (await post('/api/banking/cheques', cheque('1831'), owner)).json();
    expect((await post('/api/banking/cheques', cheque('1832'), raz)).statusCode).toBe(201);
    expect((await get('/api/banking/cheques', raz)).json().map((c: { number: string }) => c.number)).toEqual(['N1832']);
    expect((await get(`/api/banking/cheques/${hqCheque.id}`, raz)).statusCode).toBe(403);
    expect((await post(`/api/banking/cheques/${hqCheque.id}/cancel`, {}, raz)).statusCode).toBe(403);
  });
});

describe('accounts and invoices a limited user names by code or id', () => {
  it('an opening stock document credits no safe of another branch, nor any safe at all', async () => {
    const { raz } = await erbilBranch();
    const opening = (counterAccountCode: string) => ({ kind: 'opening', date: '2026-10-01', warehouseId: erbil, counterAccountCode, lines: [{ itemId, qtyMilli: 1000, unitCost: 1 }] });
    // the head office's safe, from the user's own warehouse
    expect((await post('/api/stock-docs', opening('1811'), raz)).json()).toMatchObject({ error: 'branch_forbidden' });
    // the branch's own safe: not an account opening stock may credit
    expect((await post('/api/stock-docs', opening('1812'), raz)).json().details).toContainEqual({ code: 'account_invalid', field: 'counterAccountCode' });
  });

  it('the verification code of another branch\'s invoice is refused like the invoice itself', async () => {
    const { raz, owner } = await erbilBranch();
    const theirs = (await post('/api/invoices', sale(hq), owner)).json();
    expect((await post(`/api/invoices/${theirs.id}/post`, {}, owner)).statusCode).toBe(200);
    expect((await get(`/api/invoices/${theirs.id}`, raz)).statusCode).toBe(403);
    expect((await get(`/api/verify/invoices/${theirs.id}`, raz)).json()).toMatchObject({ error: 'branch_forbidden' });
    const mine = (await post('/api/invoices', sale(erbil), raz)).json();
    expect((await get(`/api/verify/invoices/${mine.id}`, raz)).statusCode).not.toBe(403);
  });
});
