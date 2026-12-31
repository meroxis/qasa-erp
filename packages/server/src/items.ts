import { randomUUID } from 'node:crypto';
import { addDays, isCurrency, isMinorAmount, isUnit, isWeighedUnit, normalizeForSearch, parseScaleBarcode, todayIso, type CurrencyCode, type ItemUnit, type Names, type UnitCode } from '@qasa/core';
import type { Db } from './db.ts';
import { readSetting } from './settings.ts';
import { nextSequence, transaction } from './db.ts';
import { tablesStamp } from './db-track.ts';
import { audit } from './audit.ts';
import { conflict, invalid, notFound } from './errors.ts';
import { assertWithinLimit } from './license.ts';
import { dropShelfFlags, notePriceChanges, shelfPrices } from './shelf-labels.ts';
import { dropPriceHistory, listPrices, notePriceHistory } from './price-history.ts';
import { assertItemUnits, itemUnits, openDocumentsWithItem, recipesTaking, replaceItemUnits, unitsByItem, type ItemUnitView } from './item-units.ts';
import { startTracking } from './batches.ts';
import { assertItemCategory, IN_CATEGORY_SQL } from './categories.ts';
import { assertItemBrand } from './brands.ts';
import { onStockMove } from './consignment.ts';

// ——— Warehouses (المخازن) ———

export interface WarehouseView {
  id: string;
  code: string;
  name: Names;
  accountCode: string;
  active: boolean;
  /** Stock value in IQD. */
  value: number;
}

interface WarehouseRow { id: string; code: string; name_ar: string; name_en: string; name_ku: string; account_code: string; active: number }

export function listWarehouses(db: Db): WarehouseView[] {
  const rows = db.prepare('SELECT * FROM warehouses ORDER BY code').all() as unknown as WarehouseRow[];
  const values = new Map((db.prepare('SELECT warehouse_id, SUM(value) AS value FROM stock_moves GROUP BY warehouse_id').all() as { warehouse_id: string; value: number }[])
    .map((r) => [r.warehouse_id, r.value]));
  return rows.map((r) => ({
    id: r.id, code: r.code, name: { ar: r.name_ar, en: r.name_en, ku: r.name_ku }, accountCode: r.account_code, active: r.active === 1,
    value: values.get(r.id) ?? 0
  }));
}

export function getWarehouse(db: Db, id: string): WarehouseView {
  const found = listWarehouses(db).find((w) => w.id === id);
  if (!found) throw notFound('warehouse');
  return found;
}

function assertNames(name: Names): void {
  if (!name.ar.trim() && !name.en.trim() && !name.ku.trim()) throw invalid([{ code: 'name_required' }]);
}

/** Fixed-width leaves stay siblings. Skip entire branches already occupied by other accounts. */
function nextWarehouseAccount(db: Db): string {
  const codes = (db.prepare("SELECT code FROM accounts WHERE code LIKE '137%' AND code <> '137'").all() as { code: string }[]).map((r) => r.code);
  for (let n = 1; n <= 999_999;) {
    const code = `137${String(n).padStart(6, '0')}`;
    const parent = codes.find((c) => code.startsWith(c));
    if (parent) {
      const block = 10 ** (code.length - parent.length);
      n = (Math.floor(n / block) + 1) * block;
    } else if (codes.some((c) => c.startsWith(code))) n += 1;
    else return code;
  }
  throw conflict('warehouse_accounts_full');
}

/** A new warehouse gets its own inventory account under 137, so the trial balance shows stock per warehouse. */
export function createWarehouse(db: Db, input: { code: string; name: Names }, user: string): WarehouseView {
  const code = input.code.trim().toUpperCase();
  if (!/^[A-Z0-9-]{1,12}$/.test(code)) throw invalid([{ code: 'code_invalid' }]);
  assertNames(input.name);
  if (db.prepare('SELECT 1 FROM warehouses WHERE code = ?').get(code)) throw conflict('code_exists');
  assertWithinLimit(db, 'warehouses', (db.prepare('SELECT COUNT(*) AS n FROM warehouses').get() as { n: number }).n);
  if (db.prepare("SELECT 1 FROM entry_lines WHERE account_code = '137' LIMIT 1").get()) throw conflict('parent_has_entries');
  const id = randomUUID();
  transaction(db, () => {
    const accountCode = nextWarehouseAccount(db);
    const now = new Date().toISOString();
    db.prepare('INSERT INTO accounts (code, name_ar, name_en, name_ku, "system", created_at) VALUES (?, ?, ?, ?, 0, ?)')
      .run(accountCode, input.name.ar.trim() || input.name.en.trim(), input.name.en.trim() || input.name.ar.trim(), input.name.ku.trim() || input.name.ar.trim(), now);
    db.prepare('INSERT INTO warehouses (id, code, name_ar, name_en, name_ku, account_code, active, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)')
      .run(id, code, input.name.ar.trim(), input.name.en.trim(), input.name.ku.trim(), accountCode, now);
    audit(db, user, 'create', 'warehouse', id, { code, accountCode });
  });
  return getWarehouse(db, id);
}

export function updateWarehouse(db: Db, id: string, input: { name: Names; active?: boolean | undefined }, user: string): WarehouseView {
  getWarehouse(db, id);
  assertNames(input.name);
  transaction(db, () => {
    db.prepare('UPDATE warehouses SET name_ar = ?, name_en = ?, name_ku = ?, active = ? WHERE id = ?')
      .run(input.name.ar.trim(), input.name.en.trim(), input.name.ku.trim(), input.active === false ? 0 : 1, id);
    audit(db, user, 'update', 'warehouse', id, input);
  });
  return getWarehouse(db, id);
}

// ——— Items (المواد) and stock ———

export interface ItemInput {
  code?: string | undefined;
  barcode?: string | undefined;
  name: Names;
  unit: UnitCode;
  salePrice: number;
  saleCurrency: CurrencyCode;
  trackStock?: boolean | undefined;
  active?: boolean | undefined;
  /** 1.1: the other units (absent on an update: kept as they are) */
  units?: ItemUnit[] | undefined;
  /** the unit sale and purchase lines start in (null: the base unit; absent on an update: kept) */
  saleUnit?: UnitCode | null | undefined;
  purchaseUnit?: UnitCode | null | undefined;
  /** 1.1: stock kept per batch number; an expiry date asked on the way in (implies batches). Absent: new items follow the setting, updates keep them */
  trackBatches?: boolean | undefined;
  trackExpiry?: boolean | undefined;
  /** the item's category (null: none; absent on an update: kept) */
  categoryId?: string | null | undefined;
  /** 1.1: the item's brand (null: none; absent on an update: kept) */
  brandId?: string | null | undefined;
  /** 1.1: reorder when stock falls to this, thousandths (null: the category's level, or none; absent on an update: kept) */
  reorderMilli?: number | null | undefined;
  /** 1.4: what the item is bought for, in purchaseCurrency (null: not written; absent on an update: kept) */
  purchasePrice?: number | null | undefined;
  purchaseCurrency?: CurrencyCode | null | undefined;
}

export interface ItemView {
  id: string;
  code: string;
  barcode: string;
  name: Names;
  unit: UnitCode;
  salePrice: number;
  saleCurrency: CurrencyCode;
  trackStock: boolean;
  active: boolean;
  /** Stock in thousandths, and its value in IQD (all warehouses, or the one asked for). */
  qtyMilli: number;
  value: number;
  hasMoves: boolean;
  /** 1.1: the other units, the default sale and purchase units (null: the base unit), and when the item last changed */
  units: ItemUnitView[];
  saleUnit: UnitCode | null;
  purchaseUnit: UnitCode | null;
  updatedAt: string | null;
  trackBatches: boolean;
  trackExpiry: boolean;
  categoryId: string | null;
  brandId: string | null;
  reorderMilli: number | null;
  /**
   * 1.4: the purchase price written on the item (null: none), in purchaseCurrency (the sale currency when none was
   * chosen). Absent for someone who may not see what things cost (routes.ts).
   */
  purchasePrice?: number | null;
  purchaseCurrency?: CurrencyCode;
  /**
   * 2.0.0: removed by an admin (removeItem): hidden wherever new work is done, kept in every old document and report.
   * A removed item is also inactive.
   */
  removed: boolean;
  removedAt: string | null;
}

interface ItemRow {
  id: string; code: string; barcode: string | null; name_ar: string; name_en: string; name_ku: string; unit: UnitCode;
  sale_price: number; sale_currency: CurrencyCode; track_stock: number; active: number;
  sale_unit: UnitCode | null; purchase_unit: UnitCode | null; updated_at: string | null; track_batches: number; track_expiry: number; category_id: string | null;
  brand_id: string | null; reorder_milli: number | null; brand_name: string | null;
  purchase_price: number | null; purchase_currency: CurrencyCode | null;
  removed_at?: string | null;
  qty: number | null; value: number | null; moves: number | null;
}

function toView(r: ItemRow, units: ItemUnitView[] = []): ItemView {
  return {
    id: r.id, code: r.code, barcode: r.barcode ?? '', name: { ar: r.name_ar, en: r.name_en, ku: r.name_ku }, unit: r.unit,
    salePrice: r.sale_price, saleCurrency: r.sale_currency, trackStock: r.track_stock === 1, active: r.active === 1,
    qtyMilli: r.qty ?? 0, value: r.value ?? 0, hasMoves: (r.moves ?? 0) > 0,
    units, saleUnit: r.sale_unit ?? null, purchaseUnit: r.purchase_unit ?? null, updatedAt: r.updated_at ?? null,
    trackBatches: Number(r.track_batches) === 1, trackExpiry: Number(r.track_expiry) === 1, categoryId: r.category_id ?? null,
    brandId: r.brand_id ?? null, reorderMilli: r.reorder_milli === null || r.reorder_milli === undefined ? null : Number(r.reorder_milli),
    purchasePrice: r.purchase_price === null || r.purchase_price === undefined ? null : Number(r.purchase_price),
    purchaseCurrency: r.purchase_currency ?? r.sale_currency,
    removed: !!r.removed_at, removedAt: r.removed_at ?? null
  };
}

/**
 * Warehouses to count stock in: undefined or null = every warehouse; a list = only those (an empty list = none, for
 * a user limited to branches that have no warehouse).
 */
export type WarehouseFilter = readonly string[] | null | undefined;
const whereWarehouse = (col: string, warehouses: WarehouseFilter): [string, string[]] =>
  warehouses ? [` AND ${col} IN (${warehouses.length ? warehouses.map(() => '?').join(', ') : 'NULL'})`, [...warehouses]] : ['', []];

/**
 * The items with their stock, read in one pass over the stock moves (2.0.0, bench/big-company.ts: 100,000 items and a
 * year of sales, a till's whole item list read in seconds before). The moves' quantities and values come from the
 * stock_moves_stock index alone (version 21), and the count of moves (every warehouse: it decides whether stock
 * tracking may still be switched) from the same pass. `only`: the item (or items) asked for, read from their own moves.
 */
function itemRows(db: Db, where: string, params: string[], warehouses?: WarehouseFilter, only?: string | readonly string[]): ItemRow[] {
  const inStock = warehouses ? `m.warehouse_id IN (${warehouses.length ? warehouses.map(() => '?').join(', ') : 'NULL'})` : '1 = 1';
  const stockParams = warehouses ? [...warehouses] : [];
  const one = only === undefined ? '' : typeof only === 'string' ? 'WHERE m.item_id = ?' : `WHERE m.item_id IN (${only.map(() => '?').join(', ')})`;
  const oneParams = only === undefined ? [] : typeof only === 'string' ? [only] : [...only];
  // a warehouse's own figures stay empty (NULL) when the item has no move there, as a sum over no rows is
  return db.prepare(`SELECT i.*, b.name AS brand_name, s.qty, s.value, s.moves FROM items i
                     LEFT JOIN brands b ON b.id = i.brand_id
                     LEFT JOIN (SELECT m.item_id, SUM(CASE WHEN ${inStock} THEN m.qty_milli END) AS qty, SUM(CASE WHEN ${inStock} THEN m.value END) AS value,
                                       COUNT(*) AS moves
                                FROM stock_moves m ${one} GROUP BY m.item_id) s ON s.item_id = i.id
                     ${where} ORDER BY i.code`).all(...stockParams, ...stockParams, ...oneParams, ...params) as unknown as ItemRow[];
}

/**
 * The items with their stock: in the warehouse asked for, or else in `warehouses` (a user limited to branches: their
 * branches' warehouses only), or else in every warehouse.
 */
export function listItems(
  db: Db, filters: {
    q?: string | undefined; warehouseId?: string | undefined; active?: boolean | undefined; categoryId?: string | undefined; brandId?: string | undefined;
    /** these items only (a printed document's lines: not the whole list for a few barcodes) */
    ids?: readonly string[] | undefined;
    /** at most this many, the first by code (a phone's search: its link carries a megabyte at most) */
    limit?: number | undefined;
    /**
     * 2.0.0: true: the items an admin removed, only; false or absent: the others. Asked by id (a document's lines),
     * removed items come too: an old document still names them.
     */
    removed?: boolean | undefined;
  } = {},
  warehouses: WarehouseFilter = null
): ItemView[] {
  const conditions: string[] = [];
  const params: string[] = [];
  if (filters.active !== undefined) conditions.push(`i.active = ${filters.active ? 1 : 0}`);
  if (filters.removed) conditions.push('i.removed_at IS NOT NULL');
  else if (!filters.ids) conditions.push('i.removed_at IS NULL');
  // "none": items with no category; a category: its own items and its subcategories'
  if (filters.categoryId === 'none') conditions.push('i.category_id IS NULL');
  else if (filters.categoryId) { conditions.push(IN_CATEGORY_SQL('i.category_id')); params.push(filters.categoryId, filters.categoryId); }
  if (filters.brandId === 'none') conditions.push('i.brand_id IS NULL');
  else if (filters.brandId) { conditions.push('i.brand_id = ?'); params.push(filters.brandId); }
  if (filters.ids) {
    if (!filters.ids.length) return [];
    conditions.push(`i.id IN (${filters.ids.map(() => '?').join(', ')})`);
    params.push(...filters.ids);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const q = filters.q ? normalizeForSearch(filters.q) : '';
  const stockIn = filters.warehouseId ? [filters.warehouseId] : warehouses;
  const limit = filters.limit ?? Number.POSITIVE_INFINITY;
  if (!q) {
    const units = unitsByItem(db);
    return itemRows(db, where, params, stockIn, filters.ids).slice(0, limit).map((r) => toView(r, units.get(r.id)));
  }
  // a search: the words of the items first, then the stock of those found only (2.0.0: a big company's search read the
  // stock of all 100,000 items to show a few, bench/big-company.ts). A unit's barcode finds its item too.
  const found = searchItemIds(db, where, params, q, limit, !filters.ids);
  // the units of the items found (all of them only when the search found very many)
  const units = found.length <= 400 ? unitsByItem(db, found) : unitsByItem(db);
  const rows: ItemRow[] = [];
  // in code order, a few hundred at a time (a short search finds many: "a" is in most names)
  for (let at = 0; at < found.length; at += 400) {
    const ids = found.slice(at, at + 400);
    rows.push(...itemRows(db, `WHERE i.id IN (${ids.map(() => '?').join(', ')})`, ids, stockIn, ids));
  }
  return rows.map((r) => toView(r, units.get(r.id)));
}

/** The words an item is found by, as every search reads them (its code, barcodes, its units' barcodes, names and brand). */
const searchWords = (r: SearchRow, unitBarcodes: string): string =>
  normalizeForSearch(`${r.code} ${r.barcode ?? ''} ${unitBarcodes} ${r.name_ar} ${r.name_en} ${r.name_ku} ${r.brand_name ?? ''}`);

interface SearchRow { id: string; code: string; barcode: string | null; name_ar: string; name_en: string; name_ku: string; brand_name: string | null }

/**
 * What a search remembers between requests on the company file's own connection: each item's folded words, and for
 * the last few filters (active items, a category, a brand …) the ids they give in code order. Folding the words of
 * every item at each typed letter kept a big company's server busy for a quarter of a second, during which no till
 * was answered (bench: 100,000 items). It is good only while no row of the items, their units, the brands and the
 * categories has changed (db-track.ts tablesStamp): any change of one of them forgets all of it. Never the stock, the
 * prices or anything shown: the items found are read again each time.
 */
interface SearchMemory { stamp: string; words: Map<string, string> | null; lists: Map<string, { ids: string[]; words: string[] }> }
const SEARCH_MEMORY = new WeakMap<Db, SearchMemory>();
const SEARCH_TABLES = ['items', 'item_units', 'brands', 'item_categories'] as const;
/** how many filters' lists are remembered (each holds one reference per item) */
const SEARCH_LISTS = 6;

/** The ids of the items `where` gives whose words hold `q` (already folded), the first `limit` in code order. */
function searchItemIds(db: Db, where: string, params: string[], q: string, limit: number, remember: boolean): string[] {
  const stamp = remember ? tablesStamp(db, SEARCH_TABLES) : null;
  if (stamp === null) {
    // a database server, the website demo, or a list of ids: read and folded each time, as before
    const units = unitsByItem(db);
    const unitBarcodes = (id: string) => (units.get(id) ?? []).map((u) => u.barcode).join(' ');
    return (db.prepare(`SELECT i.id, i.code, i.barcode, i.name_ar, i.name_en, i.name_ku, b.name AS brand_name FROM items i
                        LEFT JOIN brands b ON b.id = i.brand_id ${where} ORDER BY i.code`).all(...params) as unknown as SearchRow[])
      .filter((r) => searchWords(r, unitBarcodes(r.id)).includes(q))
      .map((r) => r.id)
      .slice(0, limit);
  }
  let memory = SEARCH_MEMORY.get(db);
  if (!memory || memory.stamp !== stamp) SEARCH_MEMORY.set(db, memory = { stamp, words: null, lists: new Map() });
  if (!memory.words) {
    const units = unitsByItem(db);
    const words = new Map<string, string>();
    for (const r of db.prepare(`SELECT i.id, i.code, i.barcode, i.name_ar, i.name_en, i.name_ku, b.name AS brand_name FROM items i
                               LEFT JOIN brands b ON b.id = i.brand_id`).all() as unknown as SearchRow[]) {
      words.set(r.id, searchWords(r, (units.get(r.id) ?? []).map((u) => u.barcode).join(' ')));
    }
    memory.words = words;
  }
  const key = `${where}\u0000${params.join('\u0000')}`;
  let list = memory.lists.get(key);
  if (list) {
    memory.lists.delete(key);
    memory.lists.set(key, list);
  } else {
    const ids = (db.prepare(`SELECT i.id FROM items i ${where} ORDER BY i.code`).all(...params) as { id: string }[]).map((r) => r.id);
    const all = memory.words;
    list = { ids, words: ids.map((id) => all.get(id) ?? '') };
    memory.lists.set(key, list);
    if (memory.lists.size > SEARCH_LISTS) memory.lists.delete(memory.lists.keys().next().value as string);
  }
  const found: string[] = [];
  for (let i = 0; i < list.ids.length && found.length < limit; i++) if (list.words[i]!.includes(q)) found.push(list.ids[i]!);
  return found;
}

/** The ids of the items in use that a search finds, in code order (the same words and the same memory as the Items page's search). */
export function findActiveItemIds(db: Db, q: string): string[] {
  return searchItemIds(db, 'WHERE i.active = 1 AND i.removed_at IS NULL', [], normalizeForSearch(q), Number.POSITIVE_INFINITY, true);
}

/** An item with its stock in `warehouses` (null: every warehouse). */
export function getItem(db: Db, id: string, warehouses: WarehouseFilter = null): ItemView {
  const row = itemRows(db, 'WHERE i.id = ?', [id], warehouses, id)[0];
  if (!row) throw notFound('item');
  return toView(row, unitsByItem(db, [id]).get(id));
}

/**
 * An item has one name (1.4): the text typed is kept for every language, so a list, an invoice or a print in any of
 * the three never shows an empty name. A language that has its own text (items from before, an import) keeps it.
 */
export function itemNames(name: Names): Names {
  const ar = name.ar.trim();
  const en = name.en.trim();
  const ku = name.ku.trim();
  const any = ar || en || ku;
  return { ar: ar || any, en: en || any, ku: ku || any };
}

/**
 * A barcode may not clash with a scale's labels (1.4.2, markets: scale-label.ts in @qasa/core). A full label (13
 * digits, starting with 2, the weight inside) whose first seven digits are a weighed item's barcode is that item's
 * label: as another item's barcode it would ring up the wrong item at the till, and only for that one weight. And a
 * weighed item's seven digits may not be the start of a label that is already another item's own barcode.
 * The barcodes of an item's other units count the same (the till finds a unit's barcode first): a unit's barcode may
 * not be a weighed item's label, and a weighed item's seven digits may not start a label that is a unit's barcode.
 */
function assertNoScaleClash(db: Db, input: { barcode: string | undefined; unit: UnitCode; units: readonly ItemUnit[] | undefined }, id: string | null): void {
  const barcode = input.barcode?.trim() || null;
  const weighed = isWeighedUnit(input.unit);
  // an item saved again with the barcodes and unit it already has is not held up by what was there before
  const current = id ? (db.prepare('SELECT barcode, unit FROM items WHERE id = ?').get(id) as { barcode: string | null; unit: string } | undefined) : undefined;
  const sameBase = !!current && current.barcode === barcode && current.unit === input.unit;
  const before = new Set(id && sameBase
    ? (db.prepare('SELECT barcode FROM item_units WHERE item_id = ? AND barcode IS NOT NULL').all(id) as { barcode: string }[]).map((r) => r.barcode)
    : []);
  const checked = [
    ...(barcode && !sameBase ? [barcode] : []),
    ...(input.units ?? (id ? itemUnits(db, id) : [])).map((u) => u.barcode?.trim() ?? '').filter((b) => b && !before.has(b))
  ];
  // 2.0.0: the company's scale label layout (4 or 5 digits for the item: Settings → Tills and till rules)
  const digits = Number(readSetting(db, 'pos_scale_item_digits') ?? 5) === 4 ? 4 : 5;
  for (const code of checked) {
    const label = parseScaleBarcode(code, digits);
    if (!label) continue;
    // this item's own label, as one of its units' barcodes, would ring up one unit instead of the weight
    if (code !== barcode && weighed && label.prefix === barcode) throw conflict('barcode_scale_label');
    const owner = db.prepare("SELECT unit FROM items WHERE barcode = ? AND id <> COALESCE(?, '')").all(label.prefix, id ?? null) as { unit: string }[];
    if (owner.some((o) => isWeighedUnit(o.unit))) throw conflict('barcode_scale_label');
  }
  if (barcode && !sameBase && weighed && new RegExp(`^2\\d{${digits + 1}}$`).test(barcode)) {
    const labels = db.prepare(`SELECT barcode FROM items WHERE barcode LIKE ? AND length(barcode) = 13 AND id <> COALESCE(?, '')
                               UNION ALL SELECT barcode FROM item_units WHERE barcode LIKE ? AND length(barcode) = 13 AND item_id <> COALESCE(?, '')`)
      .all(`${barcode}%`, id ?? null, `${barcode}%`, id ?? null) as { barcode: string }[];
    if (labels.some((l) => parseScaleBarcode(l.barcode, digits) !== null)) throw conflict('barcode_scale_label');
  }
}

function assertItem(db: Db, input: ItemInput, id: string | null): void {
  const errors: { code: string }[] = [];
  if (input.purchasePrice !== undefined && input.purchasePrice !== null && (!isMinorAmount(input.purchasePrice) || input.purchasePrice < 0)) errors.push({ code: 'purchase_price_invalid' });
  if (input.purchaseCurrency !== undefined && input.purchaseCurrency !== null && !isCurrency(input.purchaseCurrency)) errors.push({ code: 'currency_invalid' });
  if (!input.name || (!input.name.ar.trim() && !input.name.en.trim() && !input.name.ku.trim())) errors.push({ code: 'name_required' });
  if (!isUnit(input.unit)) errors.push({ code: 'unit_invalid' });
  if (!isMinorAmount(input.salePrice) || input.salePrice < 0) errors.push({ code: 'price_invalid' });
  if (!isCurrency(input.saleCurrency)) errors.push({ code: 'currency_invalid' });
  if (input.code !== undefined && input.code.trim() && !/^[\p{L}\p{N}._\/-]{1,24}$/u.test(input.code.trim())) errors.push({ code: 'code_invalid' });
  if (errors.length) throw invalid(errors);
  const code = input.code?.trim();
  if (code && db.prepare("SELECT 1 FROM items WHERE code = ? AND id <> COALESCE(?, '')").get(code, id ?? null)) throw conflict('code_exists');
  const barcode = input.barcode?.trim();
  if (barcode && db.prepare("SELECT 1 FROM items WHERE barcode = ? AND id <> COALESCE(?, '')").get(barcode, id ?? null)) throw conflict('barcode_exists');
  assertNoScaleClash(db, { barcode, unit: input.unit, units: input.units }, id);
  if (input.unit === 'service' && input.units?.length) throw invalid([{ code: 'unit_invalid' }]);
  assertItemCategory(db, input.categoryId, id);
  assertItemBrand(db, input.brandId, id);
  if (input.reorderMilli !== undefined && input.reorderMilli !== null && !(Number.isSafeInteger(input.reorderMilli) && input.reorderMilli >= 0)) throw invalid([{ code: 'reorder_invalid' }]);
  const current = id ? (db.prepare('SELECT sale_unit, purchase_unit FROM items WHERE id = ?').get(id) as { sale_unit: string | null; purchase_unit: string | null } | undefined) : undefined;
  assertItemUnits(db, {
    unit: input.unit, barcode: input.barcode, units: input.units,
    saleUnit: input.saleUnit === undefined ? current?.sale_unit : input.saleUnit,
    purchaseUnit: input.purchaseUnit === undefined ? current?.purchase_unit : input.purchaseUnit
  }, id);
}

export function createItem(db: Db, input: ItemInput, user: string): ItemView {
  assertItem(db, input, null);
  const id = randomUUID();
  const name = itemNames(input.name);
  transaction(db, () => {
    let code = input.code?.trim();
    while (!code || db.prepare('SELECT 1 FROM items WHERE code = ?').get(code)) {
      code = `I-${String(nextSequence(db, 'item')).padStart(4, '0')}`;
    }
    const now = new Date().toISOString();
    const stocked = !(input.unit === 'service' || input.trackStock === false);
    // a new item starts with the company's choice for expiry dates (a pharmacy: on); expiry implies batches
    const expiry = stocked && (input.trackExpiry ?? readTrackExpiryDefault(db));
    const batches = stocked && (expiry || input.trackBatches === true);
    db.prepare(`INSERT INTO items (id, code, barcode, name_ar, name_en, name_ku, unit, sale_price, sale_currency, track_stock, active, created_at,
                                   sale_unit, purchase_unit, updated_at, track_batches, track_expiry, category_id, brand_id, reorder_milli,
                                   purchase_price, purchase_currency)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, code, input.barcode?.trim() || null, name.ar, name.en, name.ku, input.unit,
        input.salePrice, input.saleCurrency, stocked ? 1 : 0, input.active === false ? 0 : 1,
        now, input.saleUnit ?? null, input.purchaseUnit ?? null, now, batches ? 1 : 0, expiry ? 1 : 0, input.categoryId ?? null, input.brandId ?? null,
        input.reorderMilli ?? null, input.purchasePrice ?? null,
        input.purchasePrice === undefined || input.purchasePrice === null ? null : input.purchaseCurrency ?? input.saleCurrency);
    if (input.units?.length) replaceItemUnits(db, id, input.units);
    // a new item has no shelf label yet (shelf-labels.ts)
    notePriceChanges(db, id, null, user);
    audit(db, user, 'create', 'item', id, { code });
  });
  return getItem(db, id);
}

export function updateItem(db: Db, id: string, input: ItemInput, user: string): ItemView {
  const current = getItem(db, id);
  // a removed item is not changed (nor switched back on through its form): an admin restores it first
  if (current.removed) throw conflict('item_removed');
  assertItem(db, input, id);
  // the base unit is what stock and every posted line count in: it changes only while nothing has moved
  if (input.unit !== current.unit && current.hasMoves) throw conflict('item_has_moves');
  // nor while an open document names the item: its quantities, typed in the old base unit, would be read in the new one
  if (input.unit !== current.unit) {
    const drafts = [...openDocumentsWithItem(db, id), ...recipesTaking(db, id)].slice(0, 20);
    if (drafts.length) throw conflict('base_unit_in_use', { drafts });
  }
  const trackStock = input.unit === 'service' || input.trackStock === false ? false : true;
  // Switching stock tracking on or off would leave the stock and the books telling different stories.
  if (trackStock !== current.trackStock && current.hasMoves) throw conflict('item_has_moves');
  // a dish (2.1) is made when it is ordered: its recipe takes the ingredients, and a sale's line carries their cost. Kept
  // in stock from now on, cancelling or returning that sale would bring back a plate that never was in stock, at that
  // cost. (An item sold with no cost on its line, as any service, may still start its stock.)
  if (trackStock && !current.trackStock && db.prepare(`SELECT 1 FROM item_recipes WHERE item_id = ?
      UNION ALL SELECT 1 FROM invoice_lines WHERE item_id = ? AND cost IS NOT NULL LIMIT 1`).get(id, id)) throw conflict('item_has_recipe');
  const trackExpiry = trackStock && (input.trackExpiry ?? current.trackExpiry);
  const trackBatches = trackStock && (trackExpiry || (input.trackBatches ?? current.trackBatches));
  // 2.1: without batches no sale asks which one it takes, so a batch on hold would be sold again: released first
  if (current.trackBatches && !trackBatches && db.prepare('SELECT 1 FROM item_batches WHERE item_id = ? AND held_at IS NOT NULL LIMIT 1').get(id)) throw conflict('batch_on_hold');
  const name = itemNames(input.name);
  // the purchase price: absent keeps what is written; null clears it; a price takes the currency sent, else the sale currency
  const purchasePrice = input.purchasePrice === undefined ? current.purchasePrice ?? null : input.purchasePrice;
  const purchaseCurrency = purchasePrice === null ? null
    : input.purchasePrice === undefined ? current.purchaseCurrency ?? input.saleCurrency : input.purchaseCurrency ?? input.saleCurrency;
  transaction(db, () => {
    // the prices the shelf labels show now, to list those that change (shelf-labels.ts)
    const shelfBefore = shelfPrices(db, id);
    const pricesBefore = listPrices(db, id);
    db.prepare(`UPDATE items SET code = ?, barcode = ?, name_ar = ?, name_en = ?, name_ku = ?, unit = ?, sale_price = ?, sale_currency = ?,
                track_stock = ?, active = ?, sale_unit = ?, purchase_unit = ?, updated_at = ? WHERE id = ?`)
      .run(input.code?.trim() || current.code, input.barcode?.trim() || null, name.ar, name.en, name.ku,
        input.unit, input.salePrice, input.saleCurrency, trackStock ? 1 : 0, input.active === false ? 0 : 1,
        input.saleUnit === undefined ? current.saleUnit : input.saleUnit, input.purchaseUnit === undefined ? current.purchaseUnit : input.purchaseUnit,
        new Date().toISOString(), id);
    if (input.units) replaceItemUnits(db, id, input.units);
    db.prepare('UPDATE items SET track_batches = ?, track_expiry = ?, category_id = ?, brand_id = ?, reorder_milli = ?, purchase_price = ?, purchase_currency = ? WHERE id = ?')
      .run(trackBatches ? 1 : 0, trackExpiry ? 1 : 0, input.categoryId === undefined ? current.categoryId : input.categoryId,
        input.brandId === undefined ? current.brandId : input.brandId, input.reorderMilli === undefined ? current.reorderMilli : input.reorderMilli,
        purchasePrice, purchaseCurrency, id);
    // switched on: what is in stock goes into the batch with no number, so the batches add up to the stock from now on
    if (trackBatches && !current.trackBatches) startTracking(db, id);
    notePriceChanges(db, id, shelfBefore, user);
    // the item's prices over time (price-history.ts): the till's price rule reads them for sales kept while cut off
    notePriceHistory(db, id, pricesBefore);
    audit(db, user, 'update', 'item', id, input);
  });
  return getItem(db, id);
}

function readTrackExpiryDefault(db: Db): boolean {
  return (db.prepare('SELECT value FROM settings WHERE "key" = ?').get('default_track_expiry') as { value: string } | undefined)?.value === '1';
}

export function deleteItem(db: Db, id: string, user: string): void {
  getItem(db, id);
  if (db.prepare('SELECT 1 FROM invoice_lines WHERE item_id = ? UNION SELECT 1 FROM stock_moves WHERE item_id = ? LIMIT 1').get(id, id)) {
    throw conflict('item_has_moves');
  }
  // documents that are not in the books yet still name the item: deleting it would break them
  // (2.1: a restaurant's orders, and another dish's recipe that takes it)
  const usedByTables = ['quote_lines', 'purchase_order_lines', 'stock_doc_lines', 'stock_adjustment_lines', 'serials', 're_projects', 'consignment_doc_lines', 'rs_order_lines'];
  const usedBy = [...usedByTables.map((table) => `SELECT 1 FROM ${table} WHERE item_id = ?`), 'SELECT 1 FROM item_recipes WHERE ingredient_id = ?'].join(' UNION ALL ');
  if (db.prepare(`${usedBy} LIMIT 1`).get(...usedByTables.map(() => id), id)) throw conflict('item_in_use');
  transaction(db, () => {
    // what belongs to the item alone goes with it: its picture, its price-list prices and its car-part details
    // (and its place on the item list a stock count fixed when it started: that is no document)
    for (const table of ['item_recipes', 'item_images', 'item_image_sources', 'item_prices', 'part_fitments', 'part_numbers', 'part_details', 'stock_count_items', 'item_units', 'pharma_details', 'item_batches', 'consignment_items']) {
      db.prepare(`DELETE FROM ${table} WHERE item_id = ?`).run(id);
    }
    dropShelfFlags(db, id);
    dropPriceHistory(db, id);
    db.prepare('DELETE FROM items WHERE id = ?').run(id);
    audit(db, user, 'delete', 'item', id);
  });
}

/**
 * 2.0.0: an admin removes an item that can't be deleted (it has moved, or documents name it). It is hidden wherever
 * new work is done: the item list (unless asked for the removed ones), the pickers and the till (they list active items),
 * a scanned barcode, the price checker and the shelf labels. Every old invoice, report, statement,
 * stock card and the audit log keep it, and its stock (and that stock's value) stays in the books. Refused while an
 * open document (a draft, an open order or quote, an open stock count) names it, as a change of its base unit is.
 */
export function removeItem(db: Db, id: string, user: string): ItemView {
  const current = getItem(db, id);
  if (current.removed) throw conflict('item_removed');
  // (2.1: nor an ingredient of a dish still sold: its dishes would go on taking it, with nobody able to buy or count it)
  const drafts = [...openDocumentsWithItem(db, id), ...recipesTaking(db, id, true)].slice(0, 20);
  if (drafts.length) throw conflict('item_on_open_document', { drafts });
  transaction(db, () => {
    const now = new Date().toISOString();
    db.prepare('UPDATE items SET active = 0, removed_at = ?, removed_by = ?, updated_at = ? WHERE id = ?').run(now, user, now, id);
    // a label waiting to be printed for it is no longer wanted
    dropShelfFlags(db, id);
    audit(db, user, 'remove', 'item', id, { code: current.code, wasActive: current.active, qtyMilli: current.qtyMilli, value: current.value });
  });
  return getItem(db, id);
}

/** 2.0.0: an admin brings a removed item back: listed, offered and sold again (active). */
export function restoreItem(db: Db, id: string, user: string): ItemView {
  const current = getItem(db, id);
  if (!current.removed) throw conflict('item_not_removed');
  transaction(db, () => {
    db.prepare('UPDATE items SET active = 1, removed_at = NULL, removed_by = NULL, updated_at = ? WHERE id = ?').run(new Date().toISOString(), id);
    audit(db, user, 'reinstate', 'item', id, { code: current.code });
  });
  return getItem(db, id);
}

/** Quantity and IQD value of one item in one warehouse. */
export function stockOf(db: Db, itemId: string, warehouseId: string): { qtyMilli: number; value: number } {
  const row = db.prepare('SELECT SUM(qty_milli) AS qty, SUM(value) AS value FROM stock_moves WHERE item_id = ? AND warehouse_id = ?')
    .get(itemId, warehouseId) as { qty: number | null; value: number | null };
  return { qtyMilli: row.qty ?? 0, value: row.value ?? 0 };
}

export interface StockByWarehouse { warehouseId: string; warehouseCode: string; warehouseName: Names; qtyMilli: number; value: number }

/** An item's stock per warehouse (only `warehouses` when given: a user limited to branches sees their own). */
export function itemStock(db: Db, itemId: string, warehouses: WarehouseFilter = null): StockByWarehouse[] {
  const [w, wp] = whereWarehouse('m.warehouse_id', warehouses);
  return (db.prepare(`SELECT w.id, w.code, w.name_ar, w.name_en, w.name_ku, SUM(m.qty_milli) AS qty, SUM(m.value) AS value
                      FROM stock_moves m JOIN warehouses w ON w.id = m.warehouse_id WHERE m.item_id = ?${w}
                      GROUP BY w.id, w.code, w.name_ar, w.name_en, w.name_ku ORDER BY w.code`).all(itemId, ...wp) as
    { id: string; code: string; name_ar: string; name_en: string; name_ku: string; qty: number; value: number }[])
    .map((r) => ({ warehouseId: r.id, warehouseCode: r.code, warehouseName: { ar: r.name_ar, en: r.name_en, ku: r.name_ku }, qtyMilli: r.qty, value: r.value }));
}

export interface StockMoveView {
  id: number;
  date: string;
  warehouseCode: string;
  qtyMilli: number;
  value: number;
  sourceType: string;
  sourceId: string | null;
  sourceNumber: string | null;
  /** Stock after this move, in the same warehouse. */
  balanceQtyMilli: number;
}

/**
 * بطاقة المادة — every stock move of an item, oldest first, with a running quantity per warehouse (only the moves of
 * `warehouses` when given; the running quantity is per warehouse, so it is the same either way).
 */
export function itemMoves(db: Db, itemId: string, warehouses: WarehouseFilter = null): StockMoveView[] {
  getItem(db, itemId);
  const [w, wp] = whereWarehouse('m.warehouse_id', warehouses);
  const rows = db.prepare(`SELECT m.id, m.date, m.qty_milli, m.value, m.source_type, m.source_id, m.warehouse_id, w.code AS warehouse_code,
                                  COALESCE(i.number, d.number, a.number, c.number, g.number) AS number
                           FROM stock_moves m JOIN warehouses w ON w.id = m.warehouse_id
                           LEFT JOIN invoices i ON i.id = m.source_id
                           LEFT JOIN stock_docs d ON d.id = m.source_id
                           LEFT JOIN stock_adjustments a ON a.id = m.source_id
                           LEFT JOIN consignment_docs c ON c.id = m.source_id
                           LEFT JOIN gold_docs g ON g.id = m.source_id
                           WHERE m.item_id = ?${w} ORDER BY m.date, m.id`).all(itemId, ...wp) as
    { id: number; date: string; qty_milli: number; value: number; source_type: string; source_id: string | null; warehouse_id: string; warehouse_code: string; number: string | null }[];
  const running = new Map<string, number>();
  return rows.map((r) => {
    const balance = (running.get(r.warehouse_id) ?? 0) + r.qty_milli;
    running.set(r.warehouse_id, balance);
    return {
      id: r.id, date: r.date, warehouseCode: r.warehouse_code, qtyMilli: r.qty_milli, value: r.value, sourceType: r.source_type,
      sourceId: r.source_id, sourceNumber: r.number, balanceQtyMilli: balance
    };
  });
}

/**
 * A scanned barcode: an item's own (its base unit) or one of its units' (that unit). Inactive items are found too, as
 * by the item list; the screen decides. An item an admin removed is not (2.0.0).
 */
export function findByBarcode(db: Db, barcode: string, warehouses: WarehouseFilter = null): { item: ItemView | null; unit: UnitCode | null } {
  const code = barcode.trim();
  if (!code) return { item: null, unit: null };
  const own = db.prepare('SELECT id FROM items WHERE barcode = ? AND removed_at IS NULL').get(code) as { id: string } | undefined;
  if (own) return { item: getItem(db, own.id, warehouses), unit: null };
  const unit = db.prepare(`SELECT u.item_id, u.unit FROM item_units u JOIN items i ON i.id = u.item_id
                           WHERE u.barcode = ? AND i.removed_at IS NULL`).get(code) as { item_id: string; unit: UnitCode } | undefined;
  return unit ? { item: getItem(db, unit.item_id, warehouses), unit: unit.unit } : { item: null, unit: null };
}

/**
 * How far ahead of today a stock move may be dated. Every later move of the same item in the same warehouse must be on
 * or after the newest one, and moves are never changed or deleted, so a move dated far ahead (a mistyped year, or on
 * purpose) would block that item there until that day, with no way back short of a backup.
 */
export const STOCK_DATE_AHEAD_DAYS = 31;

export function addStockMove(db: Db, move: { itemId: string; warehouseId: string; date: string; qtyMilli: number; value: number; sourceType: string; sourceId: string }): void {
  const latestAllowed = addDays(todayIso(), STOCK_DATE_AHEAD_DAYS);
  if (move.date > latestAllowed) throw invalid([{ code: 'stock_date_too_far', date: latestAllowed }]);
  // Costs are calculated in posting order. A backdated move would invalidate the dated stock history.
  const latest = (db.prepare('SELECT MAX(date) AS date FROM stock_moves WHERE item_id = ? AND warehouse_id = ?')
    .get(move.itemId, move.warehouseId) as { date: string | null }).date;
  if (latest && move.date < latest) throw invalid([{ code: 'stock_date_before_latest', date: latest }]);
  // goods on consignment: a purchase of them is refused, and every move is kept as the supplier sees it
  onStockMove(db, move);
  db.prepare('INSERT INTO stock_moves (item_id, warehouse_id, date, qty_milli, value, source_type, source_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(move.itemId, move.warehouseId, move.date, move.qtyMilli, move.value, move.sourceType, move.sourceId, new Date().toISOString());
}
