import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { pairBonus, todayIso } from '@qasa/core';
import { initDatabase, type Db } from './db.ts';
import { seedDemo, seedPharmacyDemo } from './demo-data.ts';
import { batchReport } from './batches.ts';
import { seedClothingDemo, seedGoldDemo, seedMarketDemo, seedMedicineWarehouseDemo, seedRestaurantDemo, seedWholesaleDemo, startDemoMonth } from './demo-samples.ts';
import { planStatus } from './license.ts';
import { customerLicence, medicineSettings } from './medicine-rules.ts';
import { getSettings } from './settings.ts';

function fresh(): Db {
  const db = new DatabaseSync(':memory:') as unknown as Db;
  db.exec('PRAGMA foreign_keys = ON');
  initDatabase(db);
  seedDemo(db);
  return db;
}
const count = (db: Db, sql: string) => Number((db.prepare(sql).get() as { n: number }).n);

// 2.0.0: the website demo shows the new business types, in the free first month (a demo on the Free plan showed every
// new page as "needs a plan")
describe('the website demo samples of 2.0', () => {
  it('runs every demo in the free first month', () => {
    const db = fresh();
    startDemoMonth(db);
    expect(planStatus(db).source).toBe('trial');
    expect(planStatus(db).features).toEqual(expect.arrayContaining(['promotions', 'multiTill', 'goldShop', 'wholesale', 'clothingShop']));
  });

  it('?market: groceries with barcodes, weighed produce, two tills, two offers and a gift voucher on an open shift', () => {
    const db = fresh();
    seedMarketDemo(db);
    expect(getSettings(db).businessType).toBe('market');
    expect(count(db, "SELECT COUNT(*) AS n FROM items WHERE barcode LIKE '21%' AND unit = 'kg'")).toBe(3);
    expect(count(db, 'SELECT COUNT(*) AS n FROM pos_tills WHERE active = 1')).toBe(2);
    expect(count(db, 'SELECT COUNT(*) AS n FROM offers')).toBe(2);
    expect(count(db, 'SELECT COUNT(*) AS n FROM gift_vouchers')).toBe(1);
    expect(count(db, "SELECT COUNT(*) AS n FROM pos_shifts WHERE status = 'open'")).toBe(1);
  });

  it('?gold: today’s board and pieces priced from it', () => {
    const db = fresh();
    seedGoldDemo(db);
    expect(getSettings(db).businessType).toBe('goldShop');
    expect(count(db, 'SELECT COUNT(*) AS n FROM gold_items')).toBe(5);
    expect(count(db, "SELECT COUNT(*) AS n FROM items i JOIN gold_items g ON g.item_id = i.id WHERE i.sale_price > 0")).toBe(5);
  });

  it('?wholesale: a rep with a van, a route for today and an order waiting', () => {
    const db = fresh();
    seedWholesaleDemo(db);
    expect(getSettings(db).businessType).toBe('wholesale');
    expect(count(db, 'SELECT COUNT(*) AS n FROM ws_reps')).toBe(1);
    expect(count(db, 'SELECT COUNT(*) AS n FROM ws_route_stops')).toBe(3);
    expect(count(db, 'SELECT COUNT(*) AS n FROM ws_orders')).toBe(1);
  });

  it('?clothing: two models in sizes and colours, in stock', () => {
    const db = fresh();
    seedClothingDemo(db);
    expect(getSettings(db).businessType).toBe('clothingShop');
    expect(count(db, 'SELECT COUNT(*) AS n FROM cl_models')).toBe(2);
    expect(count(db, 'SELECT COUNT(*) AS n FROM cl_variants')).toBe(12);
  });

  it('?restaurant (2.1): a menu, a hall and a family section, two tables eating, stations and recipes', () => {
    const db = fresh();
    seedRestaurantDemo(db);
    expect(getSettings(db).businessType).toBe('restaurant');
    expect(count(db, 'SELECT COUNT(*) AS n FROM rs_tables')).toBe(14);
    expect(count(db, "SELECT COUNT(*) AS n FROM rs_orders WHERE status = 'open'")).toBe(2);
    expect(count(db, 'SELECT COUNT(*) AS n FROM rs_order_lines WHERE ticket IS NULL')).toBe(0);
    // 2.1: the grill and the bar make their own, three dishes have recipes, and a tea is ready at the bar
    expect(count(db, "SELECT COUNT(*) AS n FROM rs_order_lines WHERE station = 'grill'")).toBe(3);
    expect(count(db, 'SELECT COUNT(DISTINCT item_id) AS n FROM item_recipes')).toBe(3);
    expect(count(db, 'SELECT COUNT(*) AS n FROM rs_order_lines WHERE ready_at IS NOT NULL')).toBe(1);
  });

  it('?medicine (2.1): a medicine warehouse: batches with one near its date, a rep with a van, a licence recorded and a missing one, an order with 10 + 2', () => {
    const db = fresh();
    seedMedicineWarehouseDemo(db);
    expect(getSettings(db)).toMatchObject({ businessType: 'medicineWarehouse', businessTypes: ['medicineWarehouse'], companyName: { en: 'Meroxis Medicine Warehouse' } });
    // both medicines keep batches with an expiry date, by the company's type alone
    expect(count(db, 'SELECT COUNT(*) AS n FROM items WHERE active = 1 AND track_expiry = 1 AND track_batches = 1')).toBe(2);
    expect(count(db, 'SELECT COUNT(*) AS n FROM items WHERE active = 1')).toBe(2);
    expect(batchReport(db).map((r) => `${r.batch} ${r.warehouseCode} ${r.state}`).sort()).toEqual(['AMX-A1 MAIN near', 'AMX-B2 MAIN ok', 'PAR-C3 MAIN ok', 'PAR-C3 VAN1 ok']);
    // no maker is named, and nothing says that a medicine is controlled
    expect(count(db, "SELECT COUNT(*) AS n FROM pharma_details WHERE manufacturer = '' AND controlled = 0")).toBe(2);
    // the customers: one licence recorded, two not (a warning by default, nothing refused)
    const licences = (db.prepare("SELECT id, name FROM parties WHERE type = 'customer' ORDER BY name").all() as { id: string; name: string }[])
      .map((c) => [c.name, customerLicence(db, c.id, todayIso()).state]);
    expect(licences).toEqual([['Las', 'missing'], ['Mer', 'ok'], ['Raz', 'missing']]);
    expect(medicineSettings(db)).toEqual({ licencePolicy: 'warn', controlledPolicy: 'warn' });
    // the order waits for the office, its free quantity right after the line it goes with
    expect(count(db, "SELECT COUNT(*) AS n FROM ws_orders WHERE status = 'draft'")).toBe(1);
    const lines = (db.prepare('SELECT item_id, qty_milli, unit, unit_price FROM ws_order_lines ORDER BY line_no').all() as { item_id: string; qty_milli: number; unit: string | null; unit_price: number }[])
      .map((l) => ({ itemId: l.item_id, qtyMilli: l.qty_milli, unit: l.unit, unitPrice: l.unit_price }));
    expect(pairBonus(lines).map((r) => [r.paid?.qtyMilli ?? null, r.free?.qtyMilli ?? null])).toEqual([[10_000, 2_000], [20_000, null]]);
  });

  it('?medicine names no one but Mer, Las and Raz', () => {
    const db = fresh();
    seedMedicineWarehouseDemo(db);
    const names = ['SELECT name FROM parties', 'SELECT name FROM ws_reps', "SELECT name FROM users WHERE username = 'las'", 'SELECT DISTINCT created_by AS name FROM ws_orders']
      .flatMap((sql) => (db.prepare(sql).all() as { name: string }[]).map((r) => r.name));
    expect([...new Set(names)].sort()).toEqual(['Las', 'Mer', 'Raz']);
  });

  it('?pharmacy: the pharmacy sample', () => {
    const db = fresh();
    startDemoMonth(db);
    seedPharmacyDemo(db);
    expect(count(db, 'SELECT COUNT(*) AS n FROM pharma_details')).toBe(2);
  });
});
