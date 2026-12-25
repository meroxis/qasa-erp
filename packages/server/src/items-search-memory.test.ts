import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, transaction, type Db } from './db.ts';
import { tablesStamp } from './db-track.ts';
import { createItem, listItems, removeItem, restoreItem, updateItem, type ItemInput } from './items.ts';
import { createBrand, updateBrand } from './brands.ts';
import { createCategory, updateCategory } from './categories.ts';

// on a database server (QASA_TEST_DB) nothing is remembered: every search reads anew, and must find the same
const onServer = !!process.env.QASA_TEST_DB;

// A search remembers the items' folded words between requests on the company file's connection (items.ts
// searchItemIds), and forgets them at any change of the items, their units, the brands or the categories. What it
// finds must be what a search that reads and folds everything anew finds, at every moment.

let db: Db;
/** the same company through a connection that is not followed: every search reads and folds everything, as before */
let anew: Db;
const user = 'Mer';

beforeEach(() => {
  db = openDatabase(':memory:');
  anew = { exec: (sql) => db.exec(sql), prepare: (sql) => db.prepare(sql), close: () => undefined };
});
afterEach(() => db.close());

const item = (code: string, name: string, more: Partial<ItemInput> = {}) =>
  createItem(db, { code, name: { ar: name, en: name, ku: name }, unit: 'piece', salePrice: 1000, saleCurrency: 'IQD', ...more }, user);
const codes = (q: string, filters: Parameters<typeof listItems>[1] = {}) => listItems(db, { ...filters, q }).map((i) => i.code);
/** the search as remembered and as read anew: the same items, the same figures, the same order */
function same(q: string, filters: Parameters<typeof listItems>[1] = {}): string[] {
  const remembered = listItems(db, { ...filters, q });
  expect(tablesStamp(anew, ['items'])).toBeNull();
  expect(remembered, `${q} ${JSON.stringify(filters)}`).toEqual(listItems(anew, { ...filters, q }));
  return remembered.map((i) => i.code);
}

describe('a search remembered between requests', () => {
  it('finds what a search read anew finds, before and after each kind of change', () => {
    const tea = item('T-1', 'Black tea', { barcode: '6290000000017' });
    item('T-2', 'Green tea');
    const sugar = item('S-1', 'Sugar');
    if (onServer) expect(tablesStamp(db, ['items'])).toBeNull();
    else expect(tablesStamp(db, ['items'])).not.toBeNull();
    expect(same('tea')).toEqual(['T-1', 'T-2']);
    expect(same('tea')).toEqual(['T-1', 'T-2']);

    // a new item, a new name, a new barcode
    item('T-3', 'Mint tea');
    expect(same('tea')).toEqual(['T-1', 'T-2', 'T-3']);
    updateItem(db, sugar.id, { code: 'S-1', name: { ar: 'Brown sugar', en: 'Brown sugar', ku: 'Brown sugar' }, unit: 'piece', salePrice: 1500, saleCurrency: 'IQD' }, user);
    expect(same('brown')).toEqual(['S-1']);
    expect(same('sugar')).toEqual(['S-1']);
    updateItem(db, tea.id, { code: 'T-1', barcode: '6290000000024', name: { ar: 'Black tea', en: 'Black tea', ku: 'Black tea' }, unit: 'piece', salePrice: 1000, saleCurrency: 'IQD' }, user);
    expect(same('6290000000017')).toEqual([]);
    expect(same('6290000000024')).toEqual(['T-1']);

    // another unit's barcode finds the item, and no longer once the unit is gone
    updateItem(db, tea.id, { code: 'T-1', barcode: '6290000000024', name: { ar: 'Black tea', en: 'Black tea', ku: 'Black tea' }, unit: 'piece', salePrice: 1000, saleCurrency: 'IQD',
      units: [{ unit: 'box', factorMilli: 12_000, barcode: '6290000000031' }] }, user);
    expect(same('6290000000031')).toEqual(['T-1']);
    updateItem(db, tea.id, { code: 'T-1', barcode: '6290000000024', name: { ar: 'Black tea', en: 'Black tea', ku: 'Black tea' }, unit: 'piece', salePrice: 1000, saleCurrency: 'IQD', units: [] }, user);
    expect(same('6290000000031')).toEqual([]);
  });

  it('follows the brand\'s name', () => {
    const brand = createBrand(db, { name: 'Alwazah' }, user);
    item('T-1', 'Black tea', { brandId: brand.id });
    item('T-2', 'Green tea');
    expect(same('alwazah')).toEqual(['T-1']);
    updateBrand(db, brand.id, { name: 'Mahmood' }, user);
    expect(same('alwazah')).toEqual([]);
    expect(same('mahmood')).toEqual(['T-1']);
    expect(same('tea', { brandId: brand.id })).toEqual(['T-1']);
    expect(same('tea', { brandId: 'none' })).toEqual(['T-2']);
  });

  it('follows what is active, removed, and in a category or under it', () => {
    const drinks = createCategory(db, { name: { ar: 'Drinks', en: 'Drinks', ku: 'Drinks' } }, user);
    const hot = createCategory(db, { name: { ar: 'Hot', en: 'Hot', ku: 'Hot' }, parentId: drinks.id }, user);
    const other = createCategory(db, { name: { ar: 'Other', en: 'Other', ku: 'Other' } }, user);
    const tea = item('T-1', 'Black tea', { categoryId: hot.id });
    const iced = item('T-2', 'Iced tea', { categoryId: drinks.id });
    item('T-3', 'Tea towel');
    expect(same('tea', { categoryId: drinks.id })).toEqual(['T-1', 'T-2']);
    expect(same('tea', { categoryId: hot.id })).toEqual(['T-1']);
    expect(same('tea', { categoryId: 'none' })).toEqual(['T-3']);
    // the subcategory moves under another category: its items leave the first one's list
    updateCategory(db, hot.id, { name: { ar: 'Hot', en: 'Hot', ku: 'Hot' }, parentId: other.id }, user);
    expect(same('tea', { categoryId: drinks.id })).toEqual(['T-2']);
    expect(same('tea', { categoryId: other.id })).toEqual(['T-1']);

    expect(same('tea', { active: true })).toEqual(['T-1', 'T-2', 'T-3']);
    updateItem(db, iced.id, { code: 'T-2', name: { ar: 'Iced tea', en: 'Iced tea', ku: 'Iced tea' }, unit: 'piece', salePrice: 1000, saleCurrency: 'IQD', active: false }, user);
    expect(same('tea', { active: true })).toEqual(['T-1', 'T-3']);
    expect(same('tea', { active: false })).toEqual(['T-2']);
    removeItem(db, tea.id, user);
    expect(same('tea')).toEqual(['T-2', 'T-3']);
    expect(same('tea', { removed: true })).toEqual(['T-1']);
    restoreItem(db, tea.id, user);
    expect(same('tea', { removed: true })).toEqual([]);
    expect(same('tea')).toEqual(['T-1', 'T-2', 'T-3']);
  });

  it('never keeps an item whose saving was undone', () => {
    item('T-1', 'Black tea');
    expect(codes('tea')).toEqual(['T-1']);
    expect(() => transaction(db, () => {
      item('T-2', 'Green tea');
      // read inside the transaction: the new item is there for now
      expect(codes('tea')).toEqual(['T-1', 'T-2']);
      throw new Error('stop');
    })).toThrow('stop');
    expect(same('tea')).toEqual(['T-1']);
    // and one changed by a statement of its own, outside the app's functions
    db.prepare("UPDATE items SET name_en = 'Coffee' WHERE code = 'T-1'").run();
    expect(same('tea')).toEqual(['T-1']); // (its Arabic and Kurdish names still say tea)
    db.exec("UPDATE items SET name_ar = 'Coffee', name_ku = 'Coffee' WHERE code = 'T-1'");
    expect(same('tea')).toEqual([]);
    expect(same('coffee')).toEqual(['T-1']);
  });

  it('gives the stock and the price as they are now, never as they were when the words were read', () => {
    const tea = item('T-1', 'Black tea');
    const w = (db.prepare('SELECT id FROM warehouses').get() as { id: string }).id;
    expect(listItems(db, { q: 'tea' }).map((i) => [i.qtyMilli, i.salePrice])).toEqual([[0, 1000]]);
    db.prepare("INSERT INTO stock_moves (item_id, warehouse_id, date, qty_milli, value, source_type, source_id, created_at) VALUES (?, ?, '2026-10-01', 5000, 2500, 'opening', 'x', 'a')").run(tea.id, w);
    expect(listItems(db, { q: 'tea' }).map((i) => [i.qtyMilli, i.value])).toEqual([[5000, 2500]]);
    updateItem(db, tea.id, { code: 'T-1', name: { ar: 'Black tea', en: 'Black tea', ku: 'Black tea' }, unit: 'piece', salePrice: 1750, saleCurrency: 'IQD' }, user);
    expect(same('tea')).toEqual(['T-1']);
    expect(listItems(db, { q: 'tea' })[0]!.salePrice).toBe(1750);
  });

  it('many searches and changes in any order, each as a search read anew', () => {
    let seed = 20261226;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const words = ['tea', 'شاي', 'چا', 'sugar', 'سكر', 'rice', 'برنج', 'oil', 'زيت', 'milk'];
    const brands = ['Mer', 'Las', 'Raz'].map((name) => createBrand(db, { name }, user));
    const cats = ['A', 'B'].map((n) => createCategory(db, { name: { ar: n, en: n, ku: n } }, user));
    const made: { id: string; code: string }[] = [];
    const pick = <T,>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)]!;
    const input = (code: string): ItemInput => {
      const name = `${pick(words)} ${pick(words)} ${Math.floor(rnd() * 50)}`;
      return {
        code, name: { ar: name, en: name, ku: name }, unit: 'piece', salePrice: 1000, saleCurrency: 'IQD', active: rnd() < 0.85,
        brandId: rnd() < 0.5 ? pick(brands).id : null, categoryId: rnd() < 0.5 ? pick(cats).id : null
      };
    };
    for (let step = 0; step < 400; step++) {
      const roll = rnd();
      if (roll < 0.25 || made.length < 5) {
        const code = `R-${String(made.length).padStart(4, '0')}`;
        made.push({ id: createItem(db, input(code), user).id, code });
      } else if (roll < 0.4) {
        const it = pick(made);
        updateItem(db, it.id, input(it.code), user);
      } else {
        const q = rnd() < 0.2 ? String(Math.floor(rnd() * 50)) : rnd() < 0.2 ? pick(['mer', 'las', 'raz']) : pick(words);
        const filters = pick<Parameters<typeof listItems>[1]>([
          {}, { active: true }, { active: false }, { brandId: brands[0]!.id }, { brandId: 'none' }, { categoryId: cats[1]!.id }, { categoryId: 'none' }, { limit: 3 },
          { active: true, categoryId: cats[0]!.id }, { ids: made.slice(0, 7).map((m) => m.id) }
        ]);
        same(q, filters);
      }
    }
  });
});
