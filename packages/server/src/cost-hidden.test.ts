import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { addDays, todayIso } from '@qasa/core';
import { buildApp } from './app.ts';
import { openDatabase, type Db } from './db.ts';
import { resetLoginThrottle } from './auth.ts';
import { audit } from './audit.ts';
import { apiRoutes } from './routes.ts';

// 1.4: what things cost, what the stock is worth and what a sale earns are for those who keep or read the books (who
// manage the company, buy, keep the stock, prepare, check or approve the entries, or read them as a viewer): whoever
// reads the books also sees cost. A cashier (a user with the sales role only) has neither, and gets none of it from
// any route they can read: this walks every GET route of the API as each kind of user.

let db: Db;
let app: FastifyInstance;
type Headers = Record<string, string>;
const owner: Headers = { 'x-qasa-user': encodeURIComponent('Mer'), 'x-qasa-client': '1' };
let admin: Headers = owner;
let cashier: Headers;
let keeper: Headers;
let buyer: Headers;
let accountant: Headers;
let viewer: Headers;

const post = (url: string, body: unknown = {}, h: Headers = admin) => app.inject({ method: 'POST', url, payload: body as object, headers: h });
const put = (url: string, body: unknown = {}, h: Headers = admin) => app.inject({ method: 'PUT', url, payload: body as object, headers: h });
const get = (url: string, h: Headers = admin) => app.inject({ url, headers: h });

async function made(res: Promise<{ statusCode: number; body: string; json(): any }>, status = 201): Promise<any> {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
}

async function signIn(username: string, password: string): Promise<Headers> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password }, headers: { 'x-qasa-client': '1' } });
  expect(res.statusCode, res.body).toBe(200);
  return { cookie: String(res.headers['set-cookie']).split(';')[0]!, 'x-qasa-client': '1' };
}

const one = (text: string) => ({ ar: text, en: text, ku: text });

// prices no sale price or total of this company happens to equal: found in an answer, they were sent
const OPENING_COST = 1_519;
const TEA_PURCHASE_PRICE = 1_537;
const TEA_BOUGHT_AT = 1_713;
const SYRUP_PURCHASE_PRICE = 3_011;
const SYRUP_BOUGHT_AT = 3_037;
const ORDERED_AT = 1_651;
const CUP_BOUGHT_AT = 733;
// the company's money: an expense someone else paid, and what the bank's statement says the bank holds
const RENT_PAID = 77_077;
const IN_THE_BANK = 913_913;
// (1.5) an expense recorded with the photo of its receipt
const PHOTO_EXPENSE = 66_067;
// the petrol station: a tanker of fuel bought at this a litre (1,000 L), its cost, a shift's cost and the stock's value
const FUEL_BOUGHT_AT = 777;
const FUEL_DELIVERED = 777_000;
const FUEL_SOLD_COST = 73_700;
const FUEL_STOCK_VALUE = 8_025_930; // after the dip took 10 L out at 737
/** Those, and what the server worked out from them (the cost of each line sold, the value of the stock). */
const secrets = new Set<number>([OPENING_COST, TEA_PURCHASE_PRICE, TEA_BOUGHT_AT, SYRUP_PURCHASE_PRICE, SYRUP_BOUGHT_AT, ORDERED_AT, CUP_BOUGHT_AT, RENT_PAID, IN_THE_BANK, PHOTO_EXPENSE, FUEL_BOUGHT_AT, FUEL_DELIVERED, FUEL_SOLD_COST, FUEL_STOCK_VALUE]);

/** What stands in for the ":id" of each route, the query a route needs, and more addresses than one per route. */
const ids: Record<string, string> = {};
const QUERY: Record<string, string> = {};
const EXTRA: string[] = [];
/** Addresses the checks below name. */
const at: Record<string, string> = {};
/** Routes whose record this company has none of (fixed assets, item pictures): 404 for everyone. */
const NO_RECORD = new Set(['/api/assets/depreciation/:id', '/api/assets/:id', '/api/items/:id/image',
  // 2.0 till rules: no picture or voucher is made here, and a screen's feed needs a real pairing code
  '/api/pos/display/image/:id', '/api/pos/display/image-admin/:id', '/api/pos/gift-vouchers/lookup', '/api/pos/display/feed',
  // wholesale (1.8): a rep's route, day, van and count, an order, a customer's credit (no rep or order in this company)
  '/api/wholesale/reps/:id/route', '/api/wholesale/reps/:id/day', '/api/wholesale/reps/:id/van-moves', '/api/wholesale/reps/:id/van-count',
  '/api/wholesale/orders/:id', '/api/wholesale/credit/:id', '/api/delivery/orders/:id',
  // 2.0.3: a picture a library offered for an item: none was looked for here (409: it is no longer kept)
  '/api/item-pictures/found/:id']);
/** Routes for a price checker's device token alone (2.0): no signed-in user reaches them. */
const DEVICE_ONLY = new Set(['/api/price-check', '/api/price-check/offers']);

beforeAll(async () => {
  resetLoginThrottle();
  db = openDatabase(':memory:');
  app = buildApp(db);
  await made(post('/api/plan/trial'), 200);
  const today = todayIso();
  const month = today.slice(0, 7);
  const warehouseId = (await get('/api/warehouses')).json()[0].id as string;
  const storeId = (await made(post('/api/warehouses', { code: 'W2', name: one('Store') }))).id as string;
  const customerId = (await made(post('/api/parties', { type: 'customer', name: 'Raz', accountCode: '1612' }))).id as string;
  const supplierId = (await made(post('/api/parties', { type: 'supplier', name: 'Las' }))).id as string;
  const categoryId = (await made(post('/api/item-categories', { name: one('Drinks'), reorderMilli: 900_000 }))).id as string;
  const brandId = (await made(post('/api/brands', { name: 'Chai' }))).id as string;
  const teaId = (await made(post('/api/items', {
    code: 'TEA', barcode: '6260000000017', name: one('Tea'), unit: 'piece', salePrice: 2_500, saleCurrency: 'IQD',
    purchasePrice: TEA_PURCHASE_PRICE, purchaseCurrency: 'IQD', reorderMilli: 500_000, categoryId, brandId,
    units: [{ unit: 'box', factorMilli: 12_000, barcode: '6260000000024', salePrice: 28_000 }]
  }))).id as string;
  const medId = (await made(post('/api/items', {
    code: 'MED', name: one('Syrup'), unit: 'piece', salePrice: 4_000, saleCurrency: 'IQD', purchasePrice: SYRUP_PURCHASE_PRICE, purchaseCurrency: 'IQD',
    trackBatches: true, trackExpiry: true, categoryId
  }))).id as string;

  // stock comes in: opening stock, a purchase (with a batch), a transfer to the second warehouse, a purchase return
  const invoice = (kind: string, partyId: string, lines: object[], extra: object = {}) =>
    ({ kind, date: today, partyId, warehouseId, currency: 'IQD', rateX100: 100, payment: 'credit', discount: 0, lines, ...extra });
  const opening = await made(post('/api/stock-docs', { kind: 'opening', date: today, warehouseId, counterAccountCode: '21', lines: [{ itemId: teaId, qtyMilli: 60_000, unitCost: OPENING_COST }] }));
  await made(post(`/api/stock-docs/${opening.id}/post`), 200);
  const purchase = await made(post('/api/invoices', invoice('purchase', supplierId, [
    { itemId: teaId, qtyMilli: 40_000, unitPrice: TEA_BOUGHT_AT }, { itemId: medId, qtyMilli: 30_000, unitPrice: SYRUP_BOUGHT_AT, batchNo: 'B-1', expiry: addDays(today, 20) }
  ])));
  await made(post(`/api/invoices/${purchase.id}/post`), 200);
  const transfer = await made(post('/api/stock-docs', { kind: 'transfer', date: today, warehouseId, toWarehouseId: storeId, lines: [{ itemId: teaId, qtyMilli: 5_000 }] }));
  await made(post(`/api/stock-docs/${transfer.id}/post`), 200);
  const purchaseReturn = await made(post(`/api/invoices/${purchase.id}/returns`, { date: today, payment: 'credit', lines: [{ lineNo: 1, qtyMilli: 1_000 }] }));

  // stock goes out: a sale, a return of part of it, a draft, a till shift with a sale, a quotation
  const sale = await made(post('/api/invoices', invoice('sale', customerId, [{ itemId: teaId, qtyMilli: 10_000, unitPrice: 2_500 }, { itemId: medId, qtyMilli: 2_000, unitPrice: 4_000 }])));
  await made(post(`/api/invoices/${sale.id}/post`), 200);
  const saleReturn = await made(post(`/api/invoices/${sale.id}/returns`, { date: today, payment: 'credit', lines: [{ lineNo: 1, qtyMilli: 1_000 }] }));
  const draftSale = await made(post('/api/invoices', invoice('sale', customerId, [{ itemId: teaId, qtyMilli: 1_000, unitPrice: 2_500 }])));
  // 2.1: a sale with free goods beside the paid ones ("2 + 1"): what the free one cost is a cost
  const bonusSale = await made(post('/api/invoices', invoice('sale', customerId, [{ itemId: teaId, qtyMilli: 2_000, unitPrice: 2_500 }, { itemId: teaId, qtyMilli: 1_000, unitPrice: 0 }])));
  await made(post(`/api/invoices/${bonusSale.id}/post`), 200);
  const closedShift = await made(post('/api/pos/shifts', { register: 'Counter 1', cashAccountCode: '1811', warehouseId, openingCash: 50_000 }));
  const tillSale = await made(post(`/api/pos/shifts/${closedShift.id}/sales`, { currency: 'IQD', lines: [{ itemId: teaId, qtyMilli: 3_000, unitPrice: 2_500 }] }));
  await made(post(`/api/pos/shifts/${closedShift.id}/close`, { countedCash: 57_500 }), 200);
  QUERY['/api/pos/shifts/:id/sale'] = `q=${encodeURIComponent(String((tillSale as { invoice: { number: string } }).invoice.number))}`;
  // an item bought and sold out: the list of what to order names it, with the last price paid
  const cupId = (await made(post('/api/items', { code: 'CUP', name: one('Cup'), unit: 'piece', salePrice: 1_250, saleCurrency: 'IQD' }))).id as string;
  const cups = await made(post('/api/invoices', invoice('purchase', supplierId, [{ itemId: cupId, qtyMilli: 2_000, unitPrice: CUP_BOUGHT_AT }])));
  await made(post(`/api/invoices/${cups.id}/post`), 200);
  const cupsSold = await made(post('/api/invoices', invoice('sale', customerId, [{ itemId: cupId, qtyMilli: 2_000, unitPrice: 1_250 }])));
  await made(post(`/api/invoices/${cupsSold.id}/post`), 200);
  // the petrol station: 10,000 L of opening stock at 733 a litre, a tanker of 1,000 L at 777 (the average is now 737),
  // a shift that sold 100 L of it (at 737: 73,700) and a dip a little under the book
  const fuel = await made(post('/api/fuel/types', { code: 'B-REG', name: one('Benzine'), price: 950 }));
  const fuelTank = await made(post('/api/fuel/tanks', { code: 'T1', name: 'Benzine', fuelTypeId: fuel.id, capacityMilli: 40_000_000, openingMilli: 10_000_000, openingCost: 733, openingDate: today }));
  const fuelDelivery = await made(post('/api/fuel/deliveries', { date: today, tankId: fuelTank.id, supplierId, noteNo: 'N-1', qtyMilli: 1_000_000, costPerLitre: FUEL_BOUGHT_AT, payment: 'credit' }));
  const fuelPump = await made(post('/api/fuel/pumps', { number: 1, nozzles: [{ number: 1, tankId: fuelTank.id, meterMilli: 5_000_000 }] }));
  const fuelShift = await made(post('/api/fuel/shifts', { date: today, shift: 'morning', attendant: 'Las', pumpIds: [fuelPump.id] }));
  await made(post(`/api/fuel/shifts/${fuelShift.id}/close`, { readings: [{ nozzleId: fuelPump.nozzles[0].id, closingMilli: 5_100_000 }], handed: 95_000 }), 200);
  await made(post('/api/fuel/dips', { date: today, tankId: fuelTank.id, measuredMilli: 10_890_000 }));
  // goods on consignment (1.7): a baker's bread received, one sold, and settled
  const breadId = (await made(post('/api/items', { code: 'BREAD', name: one('Bread'), unit: 'piece', salePrice: 1_000, saleCurrency: 'IQD' }))).id as string;
  await made(put(`/api/consignment/items/${breadId}`, { supplierId, currency: 'IQD', unitCost: 619 }), 200);
  const consigned = await made(post('/api/consignment/docs', { kind: 'receipt', date: today, supplierId, warehouseId, lines: [{ itemId: breadId, qtyMilli: 10_000 }] }));
  await made(post(`/api/consignment/docs/${consigned.id}/post`), 200);
  const breadSold = await made(post('/api/invoices', invoice('sale', customerId, [{ itemId: breadId, qtyMilli: 1_000, unitPrice: 1_000 }])));
  await made(post(`/api/invoices/${breadSold.id}/post`), 200);
  const consignmentSettlement = await made(post('/api/consignment/settlements', { supplierId, currency: 'IQD', date: today }));
  // a gold shop (1.8): a ring priced from the day's board, received from a supplier in gold
  const ringId = (await made(post('/api/items', { code: 'RING', name: one('Ring'), unit: 'piece', salePrice: 0, saleCurrency: 'IQD' }))).id as string;
  await made(put(`/api/gold/items/${ringId}`, { weightMg: 5_000, karat: 21, makingKind: 'gram', makingAmount: 5_000 }), 200);
  await made(put('/api/gold/board', { date: today, currency: 'IQD', prices: [{ karat: 21, buyPerGram: 95_000, sellPerGram: 100_000 }] }), 200);
  const goldReceipt = await made(post('/api/gold/docs', { kind: 'receipt', date: today, partyId: supplierId, warehouseId, pricePerGram: 120_000, lines: [{ itemId: ringId }] }));
  await made(post(`/api/gold/docs/${goldReceipt.id}/post`), 200);
  const quote = await made(post('/api/quotes', { date: today, partyId: customerId, currency: 'IQD', lines: [{ itemId: teaId, description: 'Tea', qtyMilli: 5_000, unitPrice: 2_400 }] }));

  // the stock is corrected and counted, an order waits at the supplier, a wholesale price is set
  const adjustment = await made(post('/api/adjustments', { date: today, warehouseId, reason: 'damaged', lines: [{ itemId: teaId, qtyMilli: -2_000 }] }));
  await made(post(`/api/adjustments/${adjustment.id}/post`), 200);
  const count = await made(post('/api/adjustments/counts', { date: today, warehouseId: storeId, full: true }));
  await made(put(`/api/adjustments/counts/${count.id}`, { counts: [{ itemId: teaId, countedMilli: 4_000 }] }), 200);
  const order = await made(post('/api/purchase-orders', { date: today, partyId: supplierId, warehouseId, currency: 'IQD', lines: [{ itemId: teaId, qtyMilli: 100_000, unitPrice: ORDERED_AT }] }));
  await made(post(`/api/purchase-orders/${order.id}/status`, { action: 'send' }), 200);
  await made(put(`/api/prices/item/${teaId}`, { wholesale: 2_200 }), 200);
  await made(put(`/api/prices/party/${customerId}`, { list: 'wholesale' }), 200);
  const entryId = (db.prepare('SELECT entry_id FROM invoices WHERE id = ?').get(sale.id) as { entry_id: string }).entry_id;
  // the company's money: rent paid from the safe (a payment voucher on an expense account), and a bank's statement to reconcile
  const postable = ((await get('/api/accounts')).json() as { code: string; postable: boolean }[]).filter((a) => a.postable).map((a) => a.code);
  const rentAccount = postable.find((c) => c.startsWith('3'))!;
  const bankAccount = postable.find((c) => c.startsWith('183'))!;
  await made(post('/api/vouchers', {
    kind: 'payment', date: today, cashAccountCode: '1811', description: 'Rent', currency: 'IQD', rateX100: 100, items: [{ accountCode: rentAccount, amount: RENT_PAID }]
  }));
  // 1.5: an expense with the photo of its receipt (the phone app's), whose photo is the books too
  const seg = (marker: number, body: number[]) => [0xff, marker, 0, body.length + 2, ...body];
  const photo = Buffer.from([0xff, 0xd8, ...seg(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]), ...seg(0xc0, [8, 0, 16, 0, 16, 1, 1, 0x11, 0]),
    ...seg(0xda, [1, 1, 0, 0, 0x3f, 0]), 1, 2, 3, 4, 0xff, 0xd9]).toString('base64');
  const photoEntryId = (await made(post('/api/expenses', { category: 'power', amount: PHOTO_EXPENSE, currency: 'IQD', cashAccountCode: '1811', date: today, lang: 'en', photo }))).id as string;
  const statement = await made(post('/api/banking/statements', {
    accountCode: bankAccount, currency: 'IQD', from: `${month}-01`, to: today, opening: 0, closing: IN_THE_BANK, lines: [{ date: today, description: 'Deposit', amount: IN_THE_BANK }]
  }));
  // 1.4.1: a customer's cheque in hand, due in three days (the brief and the dashboard name it)
  const cheque = await made(post('/api/banking/cheques', {
    direction: 'received', number: '700123', bank: 'Rafidain', partyId: customerId, currency: 'IQD', amount: 41_041, issueDate: today, dueDate: addDays(today, 3), lang: 'en'
  }));

  // 1.7: an offer (written straight in and switched off, so the sales below are as before), read back by its own route
  db.prepare(`INSERT INTO offers (id, code, name_ar, name_en, name_ku, kind, active, items, categories, get_items, get_categories, percent_off, created_by, created_at, updated_at)
              VALUES ('offer-1', 'TEA10', 'شاي', 'Tea', 'چا', 'price', 0, ?, '[]', '[]', '[]', 10, 'Mer', ?, ?)`).run(JSON.stringify([teaId]), today, today);

  // 2.0: a clothing model, with what it is bought for (a cost: kept from those who may not see it)
  const color = await made(post('/api/clothing/colors', { code: 'BLK', name: { ar: 'أسود', en: 'Black', ku: 'ڕەش' } }));
  const model = await made(post('/api/clothing/models', {
    code: 'POLO', name: { ar: 'بولو', en: 'Polo', ku: 'پۆلۆ' }, sizes: ['M', 'L'], colorIds: [color.id], salePrice: 25_000, saleCurrency: 'IQD', purchasePrice: 12_345, purchaseCurrency: 'IQD'
  }));

  // 2.1: a restaurant's table eating tea (an order shows the price it sells at, never a cost)
  const room = await made(post('/api/restaurant/room', { tables: 2, family: 0 }), 200);
  const tableOrder = await made(post('/api/restaurant/orders', { kind: 'table', tableId: room.tables[0].id, guests: 2 }));
  await made(post(`/api/restaurant/orders/${tableOrder.id}/lines`, { lines: [{ itemId: teaId, qtyMilli: 2_000 }] }), 200);
  await made(post(`/api/restaurant/orders/${tableOrder.id}/send`, {}), 200);
  // and a dish whose recipe takes tea: what the plate costs is a cost (kept from those who may not see it)
  const plate = (await made(post('/api/items', { code: 'PLATE', name: one('Plate'), unit: 'piece', salePrice: 9_000, saleCurrency: 'IQD', trackStock: false }))).id as string;
  await made(put(`/api/restaurant/recipes/${plate}`, { parts: [{ ingredientId: teaId, qtyMilli: 1_000 }] }), 200);

  // what the server worked out: the cost of every line sold or returned, the value of every stock movement and of the stock
  for (const r of db.prepare('SELECT cost AS n FROM invoice_lines WHERE cost IS NOT NULL').all() as { n: number }[]) secrets.add(Math.abs(Number(r.n)));
  for (const r of db.prepare('SELECT value AS n FROM stock_moves').all() as { n: number }[]) secrets.add(Math.abs(Number(r.n)));
  for (const r of db.prepare('SELECT SUM(value) AS n FROM stock_moves GROUP BY item_id, warehouse_id').all() as { n: number }[]) secrets.add(Number(r.n));
  secrets.add(Number((db.prepare('SELECT SUM(value) AS n FROM stock_moves').get() as { n: number }).n));
  secrets.delete(0);

  const batchId = (db.prepare('SELECT id FROM item_batches WHERE item_id = ?').get(medId) as { id: string }).id;
  Object.assign(ids, {
    '/api/entries/:id': entryId, '/api/entries/:id/image': photoEntryId,
    '/api/parties/:id': customerId, '/api/parties/:id/statement': customerId,
    '/api/items/:id': teaId, '/api/items/:id/image': teaId,
    '/api/invoices/:id': sale.id, '/api/verify/invoices/:id': sale.id,
    '/api/stock-docs/:id': opening.id,
    '/api/pos/shifts/:id': closedShift.id,
    // 2.0.0: a till sale by its receipt number (for a return at the till), asked on the shift it was sold on
    '/api/pos/shifts/:id/sale': closedShift.id,
    '/api/quotes/:id': quote.id,
    '/api/adjustments/:id': adjustment.id, '/api/adjustments/counts/:id': count.id,
    '/api/purchase-orders/:id': order.id,
    '/api/prices/party/:id': customerId, '/api/prices/item/:id': teaId,
    '/api/loyalty/parties/:id': customerId,
    '/api/banking/statements/:id': statement.id,
    '/api/banking/cheques/:id': cheque.id,
    '/api/fuel/shifts/:id': fuelShift.id, '/api/fuel/deliveries/:id': fuelDelivery.id,
    '/api/consignment/items/:id': breadId, '/api/consignment/docs/:id': consigned.id, '/api/consignment/settlements/:id': consignmentSettlement.id,
    '/api/consignment/statement/:id': supplierId,
    '/api/offers/:id': 'offer-1',
    '/api/pos/customer/:id': customerId,
    '/api/gold/items/:id': ringId, '/api/gold/docs/:id': goldReceipt.id, '/api/gold/suppliers/:id': supplierId, '/api/gold/slip/:id': sale.id,
    '/api/parties/:id/reminders': customerId, '/api/daily-suppliers/:id/sheet': supplierId, '/api/daily-suppliers/:id/receipts': supplierId,
    '/api/clothing/models/:id': model.id, '/api/clothing/invoices/:id/variants': purchase.id,
    '/api/restaurant/orders/:id': tableOrder.id, '/api/restaurant/orders/:id/ticket': tableOrder.id,
    // 2.1: one batch, where it is and who has it
    '/api/batches/:id/recall': batchId
  });
  Object.assign(QUERY, {
    '/api/reports/final-accounts': `from=${today.slice(0, 4)}-01-01&to=${today}`,
    '/api/reports/statement': 'account=1811',
    '/api/item-pictures/scan': 'code=6260000000017',
    '/api/pos/gift-vouchers/lookup': 'code=GVNONE2345',
    '/api/pos/display/feed': 'key=' + '0'.repeat(64),
    '/api/pos/display/image/:id': 'key=' + '0'.repeat(64),
    '/api/brief/reports/sales-by-group': 'by=category',
    '/api/brief/reports/aging': 'type=customer',
    '/api/parties/totals': 'type=customer',
    '/api/brief/expenses': `month=${month}`,
    '/api/assets/depreciation/preview': `period=${month}`,
    '/api/adjustments/count-sheet': `warehouseId=${warehouseId}`,
    '/api/adjustments/counts/open': `warehouseId=${storeId}`,
    '/api/prices': `itemId=${teaId}&partyId=${customerId}`,
    '/api/batches': `itemId=${medId}`,
    '/api/bonus/supplier-prices': `itemId=${teaId}`,
    '/api/batches/find': 'q=B-1',
    '/api/batches/report': 'state=all',
    '/api/fuel/attendants': `from=${month}-01&to=${today}`,
    '/api/fuel/reports': `from=${month}-01&to=${today}`,
    '/api/consignment/settlements/preview': `supplierId=${supplierId}&currency=IQD&date=${today}`,
    '/api/clothing/reports': `from=${month}-01&to=${today}`,
    '/api/clothing/variants': `itemIds=${teaId}`,
    '/api/restaurant/orders/:id/ticket': 'n=1', '/api/restaurant/print-pc': 'pc=pc-till-0001'
  });
  Object.assign(at, {
    scan: '/api/items?barcode=6260000000017', boxScan: '/api/items?barcode=6260000000024', search: `/api/items?q=tea&warehouseId=${warehouseId}`,
    item: `/api/items/${teaId}`, syrup: `/api/items/${medId}`,
    sale: `/api/invoices/${sale.id}`, purchase: `/api/invoices/${purchase.id}`, purchases: '/api/invoices?kind=purchase',
    saleReturn: `/api/invoices/${saleReturn.id}`, purchaseReturn: `/api/invoices/${purchaseReturn.id}`,
    draftSale: `/api/invoices/${draftSale.id}`, tillSale: `/api/invoices/${tillSale.invoice.id}`, bonusSale: `/api/invoices/${bonusSale.id}`,
    opening: `/api/stock-docs/${opening.id}`, transfer: `/api/stock-docs/${transfer.id}`,
    adjustment: `/api/adjustments/${adjustment.id}`, count: `/api/adjustments/counts/${count.id}`,
    batches: `/api/batches?itemId=${medId}`, order: `/api/purchase-orders/${order.id}`, entry: `/api/entries/${entryId}`,
    supplierStatement: `/api/parties/${supplierId}/statement`, customerStatement: `/api/parties/${customerId}/statement`,
    bankStatement: `/api/banking/statements/${statement.id}`, shift: `/api/pos/shifts/${closedShift.id}`, cheque: `/api/banking/cheques/${cheque.id}`,
    fuelShift: `/api/fuel/shifts/${fuelShift.id}`, fuelDelivery: `/api/fuel/deliveries/${fuelDelivery.id}`, fuelReport: `/api/fuel/reports?from=${month}-01&to=${today}`,
    warehouseId, customerId, teaId, medId
  });
  // more than one answer of a route: the other documents, the item lists as the till and the screens ask for them
  EXTRA.push(
    at.scan!, at.boxScan!, at.search!, at.syrup!, at.purchase!, at.saleReturn!, at.purchaseReturn!, at.draftSale!, at.tillSale!, at.bonusSale!, at.purchases!, at.transfer!,
    `/api/stock/reorder?warehouseId=${warehouseId}`, '/api/invoices?kind=sale', '/api/invoices?kind=purchase_return',
    '/api/brief/reports/sales-by-group?by=brand', '/api/brief/reports/aging?type=supplier', `/api/parties/${supplierId}`, at.supplierStatement!,
    '/api/reports/statement?account=35', '/api/entries?type=sale', '/api/batches/report?state=near', '/api/parties?type=supplier', '/api/parties/totals?type=supplier'
  );

  // from here on everyone signs in: the admin, a cashier, a storekeeper, a buyer, an accountant and a viewer
  const first = (await get('/api/users')).json()[0] as { id: string; username: string };
  await made(post(`/api/users/${first.id}/password`, { password: 'admin-pass-123' }), 200);
  for (const [username, name, role] of [['raz', 'Raz', 'sales'], ['las', 'Las', 'storekeeper'], ['las2', 'Las', 'purchasing'], ['mer', 'Mer', 'preparer'], ['mer2', 'Mer', 'viewer']] as const) {
    // the cashier sells at the till (1.5.2: the Point of sale role with the sales role)
    await made(post('/api/users', { username, name, password: `${username}-pass-123`, roles: role === 'sales' ? ['sales', 'pos'] : [role] }));
  }
  await made(put('/api/auth/signin', { on: true }), 200);
  admin = await signIn(first.username, 'admin-pass-123');
  cashier = await signIn('raz', 'raz-pass-123');
  keeper = await signIn('las', 'las-pass-123');
  buyer = await signIn('las2', 'las2-pass-123');
  accountant = await signIn('mer', 'mer-pass-123');
  viewer = await signIn('mer2', 'mer2-pass-123');
});

afterAll(async () => {
  await app.close();
  db.close();
});

/** Every key path of a JSON answer ("[]" for the rows of a list) and every number in it (with where it was found). */
function scan(value: unknown, path = '', out = { paths: new Set<string>(), numbers: new Map<number, string>() }): { paths: Set<string>; numbers: Map<number, string> } {
  if (typeof value === 'number') out.numbers.set(Math.abs(value), path);
  else if (Array.isArray(value)) value.forEach((v) => scan(v, `${path}[]`, out));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      out.paths.add(`${path}.${k}`);
      scan(v, `${path}.${k}`, out);
    }
  }
  return out;
}

interface Answer { route: string; url: string; status: number; paths: Set<string>; numbers: Map<number, string> }

/** Asks every GET route of the API (each with a real record where it takes one), and the extra addresses. */
async function walk(as: Headers): Promise<Answer[]> {
  const routes = apiRoutes(db).filter((r) => r.method === 'GET' && !DEVICE_ONLY.has(r.path)).map((r) => r.path);
  const asked = routes.map((route) => {
    const params = route.match(/:\w+/g) ?? [];
    // a new route with a record in its address must be given one here, so it is walked with a real answer
    if (params.length && !(route in ids) && !NO_RECORD.has(route)) throw new Error(`no record for ${route}`);
    const url = route.replace(/:\w+/g, ids[route] ?? 'none') + (QUERY[route] ? `?${QUERY[route]}` : '');
    return { route, url };
  });
  const answers: Answer[] = [];
  for (const { route, url } of [...asked, ...EXTRA.map((url) => ({ route: url.split('?')[0]!, url }))]) {
    const res = await get(url, as);
    const body = res.statusCode === 200 && String(res.headers['content-type']).includes('json') ? res.json() : null;
    answers.push({ route, url, status: res.statusCode, ...scan(body) });
  }
  return answers;
}

/** A key that names a cost, a value or a profit. */
const COST_KEY = /cost|profit|margin|value|worth|purchaseprice|purchasecurrency|lastprice/i;
/** Keys with such a name that are none: who sees cost, an account code in the settings, what open quotations and loyalty points are worth. */
const NOT_COST = new Set([
  '/api/auth/me .user.seesCost',
  '/api/settings .postingAccounts.costOfSales',
  '/api/quotes/summary .openValue', '/api/quotes/summary .openValue.IQD', '/api/quotes/summary .openValue.USD',
  '/api/fuel/setup .settings.costAccount',
  '/api/loyalty/settings .rules.pointValue', '/api/loyalty/parties/:id .rules.pointValue', '/api/loyalty/parties/:id .worth'
]);

/** The fields that carry cost, by address: [address, key path]. */
const COST_FIELDS = (): [string, string][] => [
  ['/api/items', '[].value'], ['/api/items', '[].purchasePrice'], ['/api/items', '[].purchaseCurrency'],
  [at.search!, '[].value'], [at.scan!, '.item.value'], [at.scan!, '.item.purchasePrice'], [at.boxScan!, '.item.value'],
  [at.item!, '.value'], [at.item!, '.purchasePrice'], [at.item!, '.stock[].value'], [at.item!, '.moves[].value'], [at.syrup!, '.value'],
  // 2.1: a dish's cost by its recipe, and each ingredient's
  ['/api/restaurant/recipes', '[].cost'], ['/api/restaurant/recipes', '[].parts[].cost'],
  ['/api/warehouses', '[].value'],
  ['/api/stock-docs', '[].totalValue'], [at.opening!, '.totalValue'], [at.opening!, '.lines[].unitCost'], [at.opening!, '.lines[].value'], [at.transfer!, '.lines[].value'],
  ['/api/adjustments', '[].valueOut'], ['/api/adjustments', '[].valueIn'], [at.adjustment!, '.valueOut'], [at.adjustment!, '.lines[].unitCost'], [at.adjustment!, '.lines[].value'],
  [at.count!, '.lines[].unitCost'],
  [at.batches!, '[].value'], ['/api/batches/report?state=all', '.rows[].value'],
  [at.sale!, '.lines[].cost'], [at.saleReturn!, '.lines[].cost'], [at.tillSale!, '.lines[].cost'], [at.draftSale!, '.lines[].cost'],
  // the petrol station: a tank's value and average cost, a shift's cost and profit, what a tanker cost, a dip's worth, the report's
  ['/api/fuel/setup', '.tanks[].value'], ['/api/fuel/setup', '.tanks[].avgCost'], ['/api/fuel/setup', '.tanks[].lastCost'],
  [at.fuelShift!, '.cost'], [at.fuelShift!, '.profit'], [at.fuelShift!, '.readings[].cost'], ['/api/fuel/shifts', '[].cost'],
  ['/api/fuel/deliveries', '[].cost'], ['/api/fuel/deliveries', '[].costPerLitre'], [at.fuelDelivery!, '.costPerLitre'], ['/api/fuel/dips', '[].value'],
  [at.fuelReport!, '.fuels[].cost'], [at.fuelReport!, '.fuels[].profit'], [at.fuelReport!, '.tanks[].value'],
  // goods on consignment: the agreed cost and the goods' value
  ['/api/consignment/items', '[].unitCost'], ['/api/consignment/items', '[].onHandValue']
];

/** The fields of the books and their reports, by address. */
const BOOKS_FIELDS = (): [string, string][] => [
  ['/api/accounts', '[].balance'],
  ['/api/brief', '.topItems[].cost'], ['/api/brief', '.topItems[].profit'], ['/api/brief', '.expiry.top[].value'],
  ['/api/brief/dashboard', '.profitMonth.profit'], ['/api/brief/dashboard', '.months[].profit'],
  ['/api/brief/reports/sales-by-item', '.rows[].cost'], ['/api/brief/reports/sales-by-item', '.rows[].profit'],
  ['/api/brief/reports/sales-by-group?by=category', '.rows[].profit'], ['/api/brief/reports/sales-by-group?by=category', '.total.cost'], ['/api/brief/reports/sales-by-group?by=brand', '.total.profit'],
  ['/api/brief/reports/stock-value', '.warehouses[].value'], ['/api/brief/reports/stock-value', '.items[].value'],
  ['/api/brief/day-close', '.topItems[].cost'], ['/api/brief/day-close', '.topItems[].profit'],
  [at.purchases!, '[].total'], [at.purchases!, '[].subtotal'], [at.purchase!, '.total'], [at.purchase!, '.lines[].unitPrice'], [at.purchase!, '.lines[].amount'],
  [at.purchaseReturn!, '.total'], [at.purchaseReturn!, '.lines[].unitPrice'],
  ['/api/purchase-orders/suggest', '[].lines[].lastPrice'], ['/api/purchase-orders', '[].total'], [at.order!, '.total'], [at.order!, '.lines[].unitPrice'], [at.order!, '.lines[].amount'],
  [at.supplierStatement!, '.lines[].credit'], [at.supplierStatement!, '.totalCredit'], [at.entry!, '.lines[].debit'], ['/api/reports/trial-balance', '.rows[].balance'], ['/api/reports/final-accounts', '.netResult'], ['/api/year-end', '.years[].result'],
  // the company's money: what each safe and bank holds, the money in and out of them, the expenses, a bank account's lines
  ['/api/brief', '.cash.total.IQD'], ['/api/brief', '.cash.base'], ['/api/brief', '.cash.accounts[].balance.IQD'], ['/api/brief', '.flow.in'], ['/api/brief', '.flow.out'],
  ['/api/brief/dashboard', '.cash.total.IQD'], ['/api/brief/dashboard', '.cash.base'],
  ['/api/brief/day-close', '.expenses.total'], ['/api/brief/day-close', '.expenses.rows[].amount'], ['/api/brief/day-close', '.expenses.rows[].description'], ['/api/brief/day-close', '.flow.in'],
  ['/api/brief/expenses', '.total'], ['/api/brief/expenses', '.rows[].amount'], ['/api/brief/expenses', '.byAccount[].amount'],
  ['/api/banking/accounts', '.accounts[].balance.IQD'], ['/api/banking/accounts', '.accounts[].base'],
  ['/api/banking/statements', '[].closing'], [at.bankStatement!, '.bookBalance'], [at.bankStatement!, '.book'], [at.bankStatement!, '.lines[].amount'],
  // 1.4.1: other people's cheques, in the cheque pages, the Daily Brief and the dashboard
  ['/api/banking/cheques', '[].amount'], ['/api/banking/cheques', '[].number'], [at.cheque!, '.amount'], ['/api/banking/cheques/summary', '.inHandCount'], ['/api/banking/cheques/summary', '.inHand.IQD'],
  ['/api/brief', '.cheques.due[].amount'], ['/api/brief', '.cheques.due[].party'], ['/api/brief', '.cheques.dueTotal.IQD'], ['/api/brief', '.cheques.bounced'],
  ['/api/brief/dashboard', '.cheques.due'], ['/api/brief/dashboard', '.cheques.dueTotal.IQD'],
  // a gold shop (1.8): the gold it holds at cost, what its suppliers are owed in gold, and what a receipt from one cost
  ['/api/gold/stock', '.value'], ['/api/gold/stock', '.byKarat[].piecesValue'], ['/api/gold/suppliers', '[].value'], ['/api/gold/docs', '[].amount'],
  // 2.1: what goods given free cost, and what each supplier's price came to
  ['/api/bonus/report', '.given[].cost'], ['/api/bonus/supplier-prices', '.rows[].unitPrice'], ['/api/bonus/supplier-prices', '.rows[].costIqd'], ['/api/bonus/supplier-prices', '.rows[].costPerUnitIqd']
];

/**
 * Refused to a user without the books: an entry of the journal (the list answers, with the vouchers that user prepared
 * and no other: below), the company's books, the stock valuation, the expenses, bank reconciliation and (1.4.1) the
 * cheques: the list, each cheque and the summary.
 */
const BOOKS_ROUTES = ['/api/entries/', '/api/reports/', '/api/year-end', '/api/fx/revaluation', '/api/assets', '/api/brief/reports/stock-value', '/api/brief/expenses', '/api/banking/statements', '/api/banking/cheques',
  '/api/fuel/attendants', '/api/fuel/deliveries', '/api/fuel/dips', '/api/fuel/reports',
  // goods on consignment (1.7): what the shop owes its suppliers, and at what cost it holds their goods
  '/api/consignment',
  // a gold shop (1.8): its gold at cost, the documents of what it paid and its suppliers' gold
  '/api/gold/stock', '/api/gold/suppliers', '/api/gold/docs',
  // free quantities given and received, and suppliers' prices after them (2.1)
  '/api/bonus',
  // the cash delivery drivers hand over (2.0)
  '/api/delivery/handovers'];
const ADMIN_ROUTES = ['/api/audit', '/api/auth/hello-reset', '/api/auth/recovery-code', '/api/feature-accounts', '/api/branches', '/api/pos/gift-vouchers', '/api/price-checker/devices', '/api/users', '/api/users/till-role'];
// the till's own reads (1.5.2): for the Point of sale permission only (an admin has it; a cashier at the till here too)
const TILL_ROUTES = ['/api/pos/current', '/api/pos/customer/:id', '/api/pos/display/image-admin/:id', '/api/pos/display/images', '/api/pos/gift-vouchers/lookup', '/api/pos/payment-accounts', '/api/pos/rules', '/api/pos/scale', '/api/pos/shifts/:id/sale', '/api/pos/tills'];
const NOT_THEIRS = [...ADMIN_ROUTES, ...TILL_ROUTES].sort();
// the pictures of items (2.0.3): for whoever may add items (of these people the storekeeper), as adding one is
const PICTURE_ROUTES = ['/api/item-pictures/found/:id', '/api/item-pictures/missing', '/api/item-pictures/scan'];
// a batch's customers with their phones, and where a transfer may go (2.1): for the stock team (of these people the storekeeper)
const STOCK_ROUTES = ['/api/batches/:id/recall', '/api/batches/find', '/api/warehouses/destinations'];
const isOneOf = (route: string, list: string[]) => list.some((p) => route === p || route.startsWith(p.endsWith('/') ? p : `${p}/`));

const find = (answers: Answer[], url: string): Answer => {
  const found = answers.find((a) => a.url === url || a.url.split('?')[0] === url);
  if (!found) throw new Error(`not walked: ${url}`);
  return found;
};
const has = (answers: Answer[], [url, path]: [string, string]) => find(answers, url).paths.has(path);
const missing = (answers: Answer[], fields: [string, string][]) => fields.filter((f) => !has(answers, f)).map((f) => f.join(' '));
const present = (answers: Answer[], fields: [string, string][]) => fields.filter((f) => has(answers, f)).map((f) => f.join(' '));
const refused = (answers: Answer[]) => [...new Set(answers.filter((a) => a.status === 403).map((a) => a.route))].sort();
const failed = (answers: Answer[]) => answers.filter((a) => a.status !== 200 && a.status !== 403 && !((a.status === 404 || a.status === 409) && NO_RECORD.has(a.route))).map((a) => `${a.status} ${a.url}`);

describe('cost, stock value and profit, by who asks', () => {
  it('an admin still gets every field, from every route', async () => {
    const answers = await walk(admin);
    expect(failed(answers)).toEqual([]);
    expect(refused(answers)).toEqual([]);
    expect(missing(answers, [...COST_FIELDS(), ...BOOKS_FIELDS()])).toEqual([]);
    // and the numbers behind them are the ones this test looks for in a cashier's answers
    const numbers = new Set(answers.flatMap((a) => [...a.numbers.keys()]));
    expect([...secrets].filter((n) => !numbers.has(n))).toEqual([]);
  });

  it('a cashier gets no cost, value or profit key from any route, and none of the numbers under another name', async () => {
    const answers = await walk(cashier);
    // the till's shift the admin opened is not a cashier's to read (1.4.1): answered as not there; nor is the petrol
    // station shift the admin closed
    expect(failed(answers)).toEqual([`404 ${at.shift}`, `404 ${at.fuelShift}`]);
    // refused: the books and what only an admin reads; everything else answers
    // (and of the ageing report the suppliers' side: whom the company owes; the customers' side answers)
    const expected = [...new Set([...answers.map((a) => a.route).filter((r) => isOneOf(r, BOOKS_ROUTES) || ADMIN_ROUTES.includes(r) || PICTURE_ROUTES.includes(r) || STOCK_ROUTES.includes(r)), '/api/brief/reports/aging'])].sort();
    expect(refused(answers)).toEqual(expected);
    expect(answers.filter((a) => a.route === '/api/brief/reports/aging').map((a) => `${a.url.split('?')[1]} ${a.status}`).sort()).toEqual(['type=customer 200', 'type=supplier 403']);
    expect(answers.filter((a) => a.status === 200).length).toBeGreaterThan(70);

    const keys = answers.flatMap((a) => [...a.paths].filter((p) => COST_KEY.test(p.split('.').pop()!) && !NOT_COST.has(`${a.route} ${p}`)).map((p) => `${a.url} ${p}`));
    expect(keys).toEqual([]);
    const numbers = answers.flatMap((a) => [...a.numbers].filter(([n]) => secrets.has(n)).map(([n, path]) => `${a.url} ${path} ${n}`));
    expect(numbers).toEqual([]);
    expect(present(answers, COST_FIELDS())).toEqual([]);
    expect(present(answers, BOOKS_FIELDS())).toEqual([]);

    // what a cashier works with is all there: items with their sale prices and stock, the sale with its prices and totals
    expect(has(answers, ['/api/items', '[].salePrice']) && has(answers, ['/api/items', '[].qtyMilli']) && has(answers, [at.item!, '.stock[].qtyMilli'])).toBe(true);
    expect(has(answers, [at.customerStatement!, '.lines[].debit'])).toBe(true);
    // what the customers owe in all, and what the suppliers are owed: balances, as in the two lists, for everyone
    for (const type of ['customer', 'supplier']) {
      expect(find(answers, `/api/parties/totals?type=${type}`).status).toBe(200);
      expect(has(answers, [`/api/parties/totals?type=${type}`, '.owed.IQD'])).toBe(true);
    }
    expect((await get('/api/parties/totals?type=supplier', cashier)).json()).toEqual((await get('/api/parties/totals?type=supplier')).json());
    // the journal's list answers with nothing: this cashier has prepared no voucher, and the rest is not theirs to read
    expect((await get('/api/entries', cashier)).json()).toEqual([]);
    expect((await get('/api/entries?type=sale', cashier)).json()).toEqual([]);
    expect((await get('/api/entries?type=sale')).json().length).toBeGreaterThan(0);
    // a supplier's page opens too: the supplier and the balance owed, without the lines that say what each purchase cost
    expect(find(answers, at.supplierStatement!).status).toBe(200);
    expect(has(answers, [at.supplierStatement!, '.party.name']) && has(answers, [at.supplierStatement!, '.closing'])).toBe(true);
    expect(present(answers, [[at.supplierStatement!, '.totalCredit'], [at.supplierStatement!, '.opening'], [at.supplierStatement!, '.lines[].credit']])).toEqual([]);
    expect(has(answers, [at.sale!, '.total']) && has(answers, [at.sale!, '.lines[].unitPrice']) && has(answers, [at.sale!, '.lines[].amount'])).toBe(true);
    // (the day close's best sellers are of their own shifts: below)
    expect(has(answers, ['/api/brief/reports/sales-by-item', '.rows[].sales'])).toBe(true);
    // a purchase invoice opens (who may open it is unchanged), without its money
    expect(find(answers, at.purchase!).status).toBe(200);
    expect(has(answers, [at.purchase!, '.lines[].qtyMilli']) && has(answers, [at.purchase!, '.number'])).toBe(true);
    // the company's money is not theirs to read: no balance of a safe or a bank, no money in and out, no expenses,
    // under any address they can ask. Other things have a balance, and stay: what a customer or a supplier owes (the
    // parties, their statements, the aging report, the brief's late customers), an item's stock, loyalty points
    // (the brief's customers who owe the most, phone app 1.1: what customers owe, as its late customers)
    // (2.0: the till reads what the customer it picked owes, for a credit sale: /api/pos/customer/:id)
    const notMoney = /^\/api\/(parties|brief\/reports\/aging|items|loyalty|pos\/customer|debt-reminders|daily-suppliers)[/ ]|^\/api\/brief \.(lateCustomers|topDebtors)\[\]\.balance$/;
    const money = answers.flatMap((a) => [...a.paths].filter((p) => /balance|flow|expenses/i.test(p.split('.').pop()!)).map((p) => `${a.route} ${p}`));
    expect(money.filter((p) => !notMoney.test(p))).toEqual([]);
    // what the till needs stays: the safes by name (to pick one), and the day close's sales and debts (1.4.1: of the
    // shifts this cashier opened, none yet here: their registers and drawers, and the cash of their own shifts, are
    // checked below; the admin's shift answers nothing)
    expect(find(answers, at.shift!).paths.size).toBe(0);
    expect(missing(answers, [
      ['/api/banking/accounts', '.accounts[].code'], ['/api/banking/accounts', '.accounts[].name.en'], ['/api/banking/accounts', '.accounts[].kind'],
      ['/api/brief/day-close', '.sales.net'], ['/api/brief/day-close', '.debts.collected'], ['/api/brief/day-close', '.registers'],
      ['/api/brief', '.sales.today'], ['/api/brief', '.receivables'], ['/api/brief/dashboard', '.salesMonth'], ['/api/brief/dashboard', '.receivables']
    ])).toEqual([]);
    // 1.4.1: no cheque of anyone's, by any address, and another cashier's shift is not in their day close
    expect(answers.flatMap((a) => [...a.paths].filter((p) => /cheque/i.test(p)).map((p) => `${a.route} ${p}`))).toEqual([]);
    expect(find(answers, '/api/brief/day-close').paths.has('.registers[].shiftId')).toBe(false);
  });

  it('a storekeeper and a buyer see cost and the reports, as before', async () => {
    for (const who of [keeper, buyer]) {
      const answers = await walk(who);
      expect(failed(answers)).toEqual([]);
      expect(refused(answers)).toEqual(who === keeper ? NOT_THEIRS : [...NOT_THEIRS, ...PICTURE_ROUTES, ...STOCK_ROUTES].sort());
      expect(missing(answers, [...COST_FIELDS(), ...BOOKS_FIELDS()])).toEqual([]);
    }
  });

  it('an accountant and a viewer read the books, so they see cost too: the same fields as the reports they read are made of', async () => {
    for (const who of [accountant, viewer]) {
      const answers = await walk(who);
      expect(failed(answers)).toEqual([]);
      expect(refused(answers)).toEqual([...NOT_THEIRS, ...PICTURE_ROUTES, ...STOCK_ROUTES].sort());
      expect(missing(answers, [...COST_FIELDS(), ...BOOKS_FIELDS()])).toEqual([]);
      // the suppliers' ageing with the rest of the books
      expect(find(answers, '/api/brief/reports/aging?type=supplier').status).toBe(200);
    }
  });

  it('2.1: the bonus report and the suppliers’ prices are for the books: refused at the till and to a salesperson, read by a viewer', async () => {
    // someone with the sales role alone (the cashier above has the till's role too)
    await made(post('/api/users', { username: 'las3', name: 'Las', password: 'las3-pass-123', roles: ['sales'] }));
    const seller = await signIn('las3', 'las3-pass-123');
    for (const url of ['/api/bonus/report', `/api/bonus/supplier-prices?itemId=${at.teaId}`, '/api/bonus/supplier-prices?itemId=none']) {
      for (const who of [cashier, seller]) expect((await get(url, who)).statusCode, url).toBe(403);
    }
    expect((await get('/api/bonus/report', viewer)).json().given).toEqual([expect.objectContaining({ itemCode: 'TEA', partyName: 'Raz', qtyMilli: 1_000, cost: expect.any(Number) })]);
    expect((await get(`/api/bonus/supplier-prices?itemId=${at.teaId}`, viewer)).json().rows).toEqual([
      expect.objectContaining({ partyName: 'Las', unitPrice: TEA_BOUGHT_AT, paidQtyMilli: 40_000, freeQtyMilli: 0, returnedMilli: 1_000, costPerUnitIqd: TEA_BOUGHT_AT })
    ]);
  });

  it('tells the app who sees what', async () => {
    const flags = async (h: Headers) => { const u = (await get('/api/auth/me', h)).json().user; return [u.seesCost, u.seesBooks]; };
    expect(await flags(admin)).toEqual([true, true]);
    expect(await flags(keeper)).toEqual([true, true]);
    expect(await flags(buyer)).toEqual([true, true]);
    // one rule: whoever keeps or reads the books also sees cost; whoever has neither sees none of it
    expect(await flags(accountant)).toEqual([true, true]);
    expect(await flags(viewer)).toEqual([true, true]);
    expect(await flags(cashier)).toEqual([false, false]);
  });
});

describe('a cashier sells without seeing cost', () => {
  it('the answers to a sale carry no cost, and the server posts the cost of sales from its own stock', async () => {
    const today = todayIso();
    const average = (): number => {
      const s = db.prepare('SELECT SUM(qty_milli) AS q, SUM(value) AS v FROM stock_moves WHERE item_id = ? AND warehouse_id = ?').get(at.teaId!, at.warehouseId!) as { q: number; v: number };
      return Number(s.v) / (Number(s.q) / 1000);
    };
    const account = (await get('/api/settings')).json().postingAccounts.costOfSales as string;
    const costOfSales = () => Number((db.prepare('SELECT COALESCE(SUM(base_debit) - SUM(base_credit), 0) AS v FROM entry_lines WHERE account_code = ?').get(account) as { v: number }).v);
    const lineCosts = (invoiceId: string) => (db.prepare('SELECT cost FROM invoice_lines WHERE invoice_id = ? ORDER BY line_no').all(invoiceId) as { cost: number | null }[]).map((r) => Number(r.cost));

    // an invoice: a cost sent by the client is not read (the line has no such field), the stock's average cost is posted
    const before = average();
    const draft = await post('/api/invoices', {
      kind: 'sale', date: today, partyId: at.customerId, warehouseId: at.warehouseId, currency: 'IQD', rateX100: 100, payment: 'credit', discount: 0,
      lines: [{ itemId: at.teaId, qtyMilli: 4_000, unitPrice: 2_500, cost: 1, unitCost: 1 }]
    }, cashier);
    expect(draft.statusCode, draft.body).toBe(201);
    const posted = await post(`/api/invoices/${draft.json().id}/post`, {}, cashier);
    expect(posted.statusCode, posted.body).toBe(200);
    for (const answer of [draft.json(), posted.json()]) expect([...scan(answer).paths].filter((p) => COST_KEY.test(p.split('.').pop()!))).toEqual([]);
    expect(posted.json()).toMatchObject({ status: 'posted', total: 10_000 });
    expect(lineCosts(draft.json().id)).toEqual([Math.round(before * 4)]);
    expect(lineCosts(draft.json().id)[0]).toBeGreaterThan(6_000);

    // the till: the same, and the cost of sales account grows by exactly the cost of what left the stock
    const shift = await post('/api/pos/shifts', { register: 'Counter 2', cashAccountCode: '1811', warehouseId: at.warehouseId, openingCash: 0 }, cashier);
    expect(shift.statusCode, shift.body).toBe(201);
    const [cosBefore, avg] = [costOfSales(), average()];
    const sold = await post(`/api/pos/shifts/${shift.json().id}/sales`, { currency: 'IQD', lines: [{ itemId: at.teaId, qtyMilli: 2_000, unitPrice: 2_500 }] }, cashier);
    expect(sold.statusCode, sold.body).toBe(201);
    expect([...scan(sold.json()).paths].filter((p) => COST_KEY.test(p.split('.').pop()!))).toEqual([]);
    expect(sold.json().invoice).toMatchObject({ status: 'posted', total: 5_000 });
    expect(lineCosts(sold.json().invoice.id)).toEqual([Math.round(avg * 2)]);
    expect(costOfSales() - cosBefore).toBe(Math.round(avg * 2));

    // a return of it, and the shift's report
    const back = await post(`/api/invoices/${sold.json().invoice.id}/returns`, { date: today, payment: 'cash', cashAccountCode: '1811', lines: [{ lineNo: 1, qtyMilli: 1_000 }] }, cashier);
    expect(back.statusCode, back.body).toBe(201);
    expect([...scan(back.json()).paths].filter((p) => COST_KEY.test(p.split('.').pop()!))).toEqual([]);
    // (half of what was sold comes back at half of what it cost)
    expect(lineCosts(back.json().id)).toEqual([Math.round(Math.round(avg * 2) / 2)]);
    const report = await get(`/api/pos/shifts/${shift.json().id}`, cashier);
    expect(report.statusCode, report.body).toBe(200);
    // the cash of their own shift is theirs to read
    expect(report.json().expected).toEqual({ IQD: 2_500, USD: 0 });
    expect([...scan(report.json()).paths].filter((p) => COST_KEY.test(p.split('.').pop()!))).toEqual([]);

    // the same documents, read by the admin, have their cost
    expect((await get(`/api/invoices/${sold.json().invoice.id}`)).json().lines[0].cost).toBe(Math.round(avg * 2));
    // (2.0: a cashier holds one open shift at a time; this one is closed for the tests after it)
    expect((await post(`/api/pos/shifts/${shift.json().id}/close`, { countedCash: 2_500 }, cashier)).statusCode).toBe(200);
  });

  it('reads the vouchers they prepared, with the approval and the reason of a rejection, and nothing else of the journal', async () => {
    const receipt = { kind: 'receipt', partyId: at.customerId, amount: 12_000, currency: 'IQD', cashAccountCode: '1811', date: todayIso() };
    const mine = await made(post('/api/quick-vouchers', receipt, cashier));
    const theirs = await made(post('/api/quick-vouchers', { ...receipt, amount: 9_000 }, accountant));
    expect(mine).toMatchObject({ type: 'receipt', status: 'draft', preparedBy: 'Raz' });

    // their own, by its id: the whole voucher, and no button (they may not change, check or approve it)
    const own = await get(`/api/entries/${mine.id}`, cashier);
    expect(own.statusCode, own.body).toBe(200);
    expect(own.json()).toMatchObject({ id: mine.id, total: 12_000, preparedBy: 'Raz', actions: [] });
    expect(own.json().lines).toHaveLength(2);
    // another person's voucher, an invoice's entry, an entry that does not exist: refused alike
    for (const id of [theirs.id, at.entry!.split('/').pop()!, 'none']) expect((await get(`/api/entries/${id}`, cashier)).statusCode).toBe(403);
    // the list is their own vouchers, whatever is asked for
    const listed = async (query = '') => ((await get(`/api/entries${query}`, cashier)).json() as { id: string }[]).map((e) => e.id);
    expect(await listed()).toEqual([mine.id]);
    expect(await listed('?type=receipt')).toEqual([mine.id]);
    expect(await listed('?type=sale')).toEqual([]);
    expect(await listed('?q=Raz')).toEqual([mine.id]);
    expect(((await get('/api/entries?type=receipt')).json() as { id: string }[]).map((e) => e.id).sort()).toEqual([mine.id, theirs.id].sort());
    // and they change nothing of it, nor anyone else's
    expect((await put(`/api/vouchers/${mine.id}`, {}, cashier)).statusCode).toBe(403);
    expect((await app.inject({ method: 'DELETE', url: `/api/entries/${mine.id}`, headers: cashier })).statusCode).toBe(403);
    for (const action of ['check', 'approve', 'approve-waiting', 'reject']) expect((await post(`/api/entries/${mine.id}/${action}`, { reason: 'x' }, cashier)).statusCode).toBe(403);

    // with "Vouchers need approval": theirs waits; rejected, they read who rejected it and why
    await made(put('/api/voucher-approval', { on: true }), 200);
    // (sent with a key, as the app sends it: the same form sent again answers with the same voucher, and makes no second one)
    const keyed = { ...cashier, 'x-qasa-idempotency': '7c9e6679-7425-40de-944b-e07fc1f90ae7' };
    const waits = await made(post('/api/quick-vouchers', { ...receipt, amount: 7_000 }, keyed));
    expect(waits.approval).toMatchObject({ state: 'waiting', requestedBy: 'Raz' });
    expect(await made(post('/api/quick-vouchers', { ...receipt, amount: 7_000 }, keyed))).toMatchObject({ id: waits.id, total: 7_000 });
    expect(await listed('?approval=waiting')).toEqual([waits.id]);
    await made(post(`/api/entries/${waits.id}/reject`, { reason: 'Wrong amount' }), 200);
    expect((await get(`/api/entries/${waits.id}`, cashier)).json()).toMatchObject({ status: 'draft', actions: [], approval: { state: 'rejected', reason: 'Wrong amount' } });
    expect(await listed('?approval=rejected')).toEqual([waits.id]);
    expect((await get('/api/entries?approval=rejected', cashier)).json()[0].approval).toMatchObject({ state: 'rejected', reason: 'Wrong amount' });
    // corrected by someone who prepares vouchers, it is that person's: no longer in the cashier's list
    const fixed = await put(`/api/vouchers/${waits.id}`, {
      kind: 'receipt', date: todayIso(), cashAccountCode: '1811', description: 'Receipt', currency: 'IQD', rateX100: 100, items: [{ accountCode: '1612', amount: 7_500, partyId: at.customerId }]
    }, accountant);
    expect(fixed.statusCode, fixed.body).toBe(200);
    expect((await get(`/api/entries/${waits.id}`, cashier)).statusCode).toBe(403);
    expect(await listed()).toEqual([mine.id]);
    // nor by sending the form again with its key: the answer would be the voucher as the accountant left it
    const again = await post('/api/quick-vouchers', { ...receipt, amount: 7_000 }, keyed);
    expect(again.statusCode, again.body).toBe(403);
    expect(again.body).not.toContain('7500');
    expect(((await get('/api/entries?type=receipt')).json() as { id: string }[]).filter((e) => e.id === waits.id)).toHaveLength(1);
    await made(put('/api/voucher-approval', { on: false }), 200);

    // the books stay closed, and the receipt printed with the customer's balance reads the statement, which is open
    for (const url of ['/api/reports/trial-balance', '/api/reports/statement?account=1811', '/api/brief/reports/stock-value']) expect((await get(url, cashier)).statusCode).toBe(403);
    for (const url of [`/api/parties/${at.customerId}`, at.customerStatement!, '/api/parties?type=customer&active=true', '/api/voucher-approval', '/api/accounts', '/api/settings']) {
      expect((await get(url, cashier)).statusCode, url).toBe(200);
    }
  });

  it('cannot give an item a purchase price or stock a cost (those need the stock role), and an item change keeps the price', async () => {
    expect((await put(`/api/items/${at.teaId}`, { name: one('Tea'), unit: 'piece', salePrice: 2_500, saleCurrency: 'IQD', purchasePrice: 1 }, cashier)).statusCode).toBe(403);
    expect((await post('/api/stock-docs', { kind: 'opening', date: todayIso(), warehouseId: at.warehouseId, counterAccountCode: '21', lines: [{ itemId: at.teaId, qtyMilli: 1_000, unitCost: 1 }] }, cashier)).statusCode).toBe(403);
    expect((await get(at.item!)).json().purchasePrice).toBe(TEA_PURCHASE_PRICE);
  });
});

describe('cheques and the end-of-day close of someone who does not keep the books (1.4.1)', () => {
  it('refuses a cashier every cheque route, reading or changing, and the brief and the dashboard carry no cheque for them', async () => {
    const chequeId = at.cheque!.split('/').pop()!;
    for (const url of ['/api/banking/cheques', '/api/banking/cheques?status=open', '/api/banking/cheques/summary', at.cheque!]) {
      expect((await get(url, cashier)).statusCode, url).toBe(403);
      expect((await get(url)).statusCode, url).toBe(200);
    }
    for (const step of ['deposit', 'clear', 'bounce', 'cancel', 'undo']) {
      expect((await post(`/api/banking/cheques/${chequeId}/${step}`, { date: todayIso(), lang: 'en' }, cashier)).statusCode, step).toBe(403);
    }
    const made2 = await post('/api/banking/cheques', { direction: 'received', number: '700124', bank: 'Rafidain', partyId: at.customerId, currency: 'IQD', amount: 1_000, issueDate: todayIso(), dueDate: todayIso(), lang: 'en' }, cashier);
    expect(made2.statusCode).toBe(403);
    expect((await get('/api/brief', cashier)).json()).not.toHaveProperty('cheques');
    expect((await get('/api/brief/dashboard', cashier)).json()).not.toHaveProperty('cheques');
    // those who keep the books still get them
    for (const who of [admin, accountant, viewer, keeper]) {
      expect((await get('/api/brief', who)).json().cheques.due.map((c: { number: string }) => c.number)).toContain('700123');
      expect((await get('/api/brief/dashboard', who)).json().cheques.due).toBeGreaterThan(0);
    }
  });

  it('shows a cashier only the registers they opened, with the sales, best sellers and debts of those shifts', async () => {
    const today = todayIso();
    // a second cashier with the same name: the shifts are told apart by who opened them, not by the name
    await made(post('/api/users', { username: 'raz2', name: 'Raz', password: 'raz2-pass-123', roles: ['sales', 'pos'] }));
    const other = await signIn('raz2', 'raz2-pass-123');
    const shift = async (register: string, h: Headers, sales: object[], counted: number) => {
      const s = await made(post('/api/pos/shifts', { register, cashAccountCode: '1811', warehouseId: at.warehouseId, openingCash: 10_000 }, h));
      const invoices: string[] = [];
      for (const sale of sales) invoices.push((await made(post(`/api/pos/shifts/${s.id}/sales`, sale, h))).invoice.id);
      await made(post(`/api/pos/shifts/${s.id}/close`, { countedCash: counted }, h), 200);
      return { id: s.id as string, invoices };
    };
    const tea = (qtyMilli: number) => [{ itemId: at.teaId, qtyMilli, unitPrice: 2_500 }];
    const mine = await shift('Till R1', cashier, [
      { currency: 'IQD', lines: tea(1_000) },
      { currency: 'IQD', partyId: at.customerId, lines: tea(2_000), payments: [{ method: 'account', amount: 5_000 }] }
    ], 12_500);
    const theirs = await shift('Till R2', other, [
      { currency: 'IQD', partyId: at.customerId, lines: tea(3_000), payments: [{ method: 'account', amount: 7_500 }] }
    ], 10_000);
    // a receipt each, approved by the admin: a cashier's own counts in their close, the other's does not
    const receipt = { kind: 'receipt', partyId: at.customerId, currency: 'IQD', cashAccountCode: '1811', date: today };
    const ownReceipt = await made(post('/api/quick-vouchers', { ...receipt, amount: 4_321 }, cashier));
    const otherReceipt = await made(post('/api/quick-vouchers', { ...receipt, amount: 6_543 }, other));
    for (const r of [ownReceipt, otherReceipt]) {
      await made(post(`/api/entries/${r.id}/check`), 200);
      await made(post(`/api/entries/${r.id}/approve`), 200);
    }

    const close = (h: Headers) => get(`/api/brief/day-close?date=${today}`, h).then((r) => { expect(r.statusCode, r.body).toBe(200); return r.json(); });
    const all = await close(admin);
    const own = await close(cashier);
    const others = await close(other);

    // the registers: the admin sees every one; each cashier the ones they opened (both are called Raz)
    const registers = (c: { registers: { shiftId: string }[] }) => c.registers.map((r) => r.shiftId);
    expect(registers(all)).toEqual(expect.arrayContaining([mine.id, theirs.id, at.shift!.split('/').pop()]));
    expect(registers(own)).toContain(mine.id);
    expect(registers(own)).not.toContain(theirs.id);
    expect(registers(own)).not.toContain(at.shift!.split('/').pop());
    expect(registers(others)).toEqual([theirs.id]);
    // the drawers add up their own registers only
    expect(others.drawers).toEqual({ expected: { IQD: 10_000, USD: 0 }, counted: { IQD: 10_000, USD: 0 }, difference: { IQD: 0, USD: 0 } });

    // the sales: only the invoices of their shifts (with the returns paid out of their drawers)
    expect(others.sales).toMatchObject({ gross: 7_500, invoices: 1, returns: 0, net: 7_500 });
    expect(others.methods).toEqual([{ method: 'credit', amount: 7_500, invoices: 1 }]);
    const ownShifts = registers(own);
    const ownInvoices = (db.prepare(`SELECT COUNT(*) AS n FROM pos_sales s JOIN invoices i ON i.id = s.invoice_id
                                     WHERE i.status = 'posted' AND i.date = ? AND s.shift_id IN (${ownShifts.map(() => '?').join(', ')})`)
      .get(today, ...ownShifts) as { n: number }).n;
    expect(own.sales.invoices).toBe(Number(ownInvoices));
    expect(own.sales.invoices).toBeLessThan(all.sales.invoices);
    expect(own.methods.find((m: { method: string }) => m.method === 'credit')).toEqual({ method: 'credit', amount: 5_000, invoices: 1 });
    // best sellers of their own sales
    expect(others.topItems.map((i: { code: string; qtyMilli: number; sales: number }) => [i.code, i.qtyMilli, i.sales])).toEqual([['TEA', 3_000, 7_500]]);

    // the debts: new debts of their shifts only, and the receipts they prepared themselves
    expect(others.debts).toMatchObject({ added: 7_500, collected: 6_543 });
    expect(own.debts.addedRows.map((r: { amount: number }) => r.amount)).toEqual([5_000]);
    expect(own.debts.collected).toBe(4_321);
    expect(all.debts.added).toBeGreaterThanOrEqual(5_000 + 7_500);
    expect(all.debts.collected).toBeGreaterThanOrEqual(4_321 + 6_543);
    // the same for those who keep the books, as before: the whole day
    for (const who of [accountant, viewer, keeper]) expect(registers(await close(who)).sort()).toEqual(registers(all).sort());

    // a shift whose "open" record names no user (opened before the id was kept) is neither Raz's by name (1.4.1)
    // (the log is append-only: a newer "open" record without the id stands in for such an old one)
    audit(db, 'Raz', 'open', 'pos_shift', theirs.id, { register: 'Till R2' });
    expect(registers(await close(cashier))).not.toContain(theirs.id);
    expect(registers(await close(other))).not.toContain(theirs.id);
    expect(registers(await close(admin))).toContain(theirs.id);
  });

  it('shows a cashier at the till only the shifts they opened: the list, each shift and its report (1.4.1)', async () => {
    // the shifts of the test above: Till R1 is this cashier's; Till R2 the other Raz's (its newest "open" record names
    // no user now, so it is nobody's by id); the admin's register from the start
    const shifts = (h: Headers, q = '') => get(`/api/pos/shifts${q}`, h).then((r) => { expect(r.statusCode, r.body).toBe(200); return r.json() as { id: string; register: string; openedBy: string }[]; });
    const all = await shifts(admin);
    const mine = all.find((s) => s.register === 'Till R1')!;
    const theirs = all.find((s) => s.register === 'Till R2')!;
    const adminShift = at.shift!.split('/').pop()!;
    expect(all.map((s) => s.id)).toEqual(expect.arrayContaining([mine.id, theirs.id, adminShift]));

    const own = await shifts(cashier);
    expect(own.map((s) => s.id)).toContain(mine.id);
    expect(own.map((s) => s.id)).not.toContain(theirs.id);
    expect(own.map((s) => s.id)).not.toContain(adminShift);
    // their cash sales are not in the answer either, under any filter or limit
    expect((await shifts(cashier, '?status=closed&limit=1')).map((s) => s.id)).toEqual([mine.id]);
    const raz2 = await signIn('raz2', 'raz2-pass-123');
    expect((await shifts(raz2)).map((s) => s.id)).not.toContain(mine.id);

    // a shift and its report: their own answers; another's is not there for them
    expect((await get(`/api/pos/shifts/${mine.id}`, cashier)).statusCode).toBe(200);
    for (const id of [theirs.id, adminShift]) {
      const res = await get(`/api/pos/shifts/${id}`, cashier);
      expect(res.statusCode, id).toBe(404);
      expect(res.body).not.toContain('invoices');
    }
    expect((await get(`/api/pos/shifts/${mine.id}`, raz2)).statusCode).toBe(404);

    // those who keep the books read every shift, as before
    for (const who of [admin, accountant, viewer, keeper, buyer]) {
      expect((await shifts(who)).map((s) => s.id)).toEqual(expect.arrayContaining([mine.id, theirs.id, adminShift]));
      for (const id of [mine.id, theirs.id, adminShift]) expect((await get(`/api/pos/shifts/${id}`, who)).statusCode).toBe(200);
    }
  });
});
