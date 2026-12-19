import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { brandKey, normalizeForSearch } from '@qasa/core';
import { openDatabase, refoldSearchKeys, SEARCH_FOLD_VERSION, type Db } from './db.ts';
import { createItem, listItems } from './items.ts';
import { createParty, listParties } from './parties.ts';
import { listEntries } from './journal.ts';
import { foldedLike, foldedSql, likeFolded } from './search-sql.ts';

// 2.0.2: every search reads ه, ە and ھ as one letter, ي/ی/ى and ك/ک alike, without harakat or tatweel: the searches done
// in JavaScript (items, customers and suppliers, invoices) with normalizeForSearch, and the ones done in SQL (entries,
// cheques, quotes, purchase orders, clothing models, gold) with the same fold written as SQL.

let db: Db;
beforeEach(() => { db = openDatabase(':memory:'); });
afterEach(() => db.close());

const user = 'Mer';

describe('search fold in SQL', () => {
  it('folds a stored text in SQL exactly as normalizeForSearch folds the typed one', () => {
    const fold = db.prepare(`SELECT ${foldedSql('?')} AS v`);
    for (const text of ['هەولێر', 'ھەولێر', 'شهكر', 'شەکر', 'مادة', 'علي', 'مستشفى', 'كتاب', 'مُحَمَّدٌ', 'كـــتاب', 'INV-١٢٣', '۴۵', 'Mer Las', 'ڕاز']) {
      expect((fold.get(text) as { v: string }).v, text).toBe(normalizeForSearch(text));
    }
  });

  it('takes the typed text as a bound pattern, with % and _ as themselves', () => {
    expect(likeFolded(' ھەولێر ')).toBe('%ەەولیر%');
    expect(likeFolded('50%_off!')).toBe('%50!%!_off!!%');
    db.exec("CREATE TABLE t (name TEXT)");
    db.prepare('INSERT INTO t (name) VALUES (?), (?), (?)').run('50% off', '50 and off', "Las's shop");
    const find = (q: string) => (db.prepare(`SELECT name FROM t WHERE ${foldedLike('name')} ORDER BY name`).all(likeFolded(q)) as { name: string }[]).map((r) => r.name);
    expect(find('50%')).toEqual(['50% off']);
    expect(find("las's")).toEqual(["Las's shop"]);
  });

  it('finds stored text with two spaces, a no-break space or a hamza written as a separate mark, as 2.0.1 did', () => {
    db.exec('CREATE TABLE t (name TEXT)');
    const stored = ['Rafidain  Bank', 'Mer\u00A0Las', '\u0627\u0654حمد', 'هە\u06D5\u0654ولێر'];
    db.prepare('INSERT INTO t (name) VALUES (?), (?), (?), (?)').run(...stored);
    const find = (q: string) => (db.prepare(`SELECT name FROM t WHERE ${foldedLike('name')} ORDER BY name`).all(likeFolded(q)) as { name: string }[]).map((r) => r.name);
    expect(find('Rafidain  Bank')).toEqual(['Rafidain  Bank']);
    expect(find('rafidain')).toEqual(['Rafidain  Bank']);
    expect(find('Mer Las')).toEqual(['Mer\u00A0Las']);
    expect(find('Mer\u00A0Las')).toEqual(['Mer\u00A0Las']);
    // a decomposed hamza is read as the joined letter, which folds as the plain alef
    expect(find('أحمد')).toEqual(['\u0627\u0654حمد']);
    expect(find('احمد')).toEqual(['\u0627\u0654حمد']);
    expect(find('\u0627\u0654حمد')).toEqual(['\u0627\u0654حمد']);
    // the SQL fold of a decomposed letter equals the JavaScript fold of it
    const fold = db.prepare(`SELECT ${foldedSql('?')} AS v`);
    for (const text of ['\u0627\u0654حمد', '\u0627\u0653من', 'ە\u0654', 'Mer\u00A0Las']) expect((fold.get(text) as { v: string }).v, text).toBe(normalizeForSearch(text));
  });

  it('builds the fold from the fixed letters only, each as a closed literal', () => {
    expect(foldedSql('x')).not.toContain("''''");
    expect(foldedSql('x').match(/REPLACE\(/g)!.length).toBeGreaterThan(40);
  });

  it('finds an entry by its description or party whichever heh, yeh or kaf was typed', () => {
    const now = '2026-12-01T00:00:00Z';
    const add = (id: string, description: string, party: string) => db.prepare(`INSERT INTO entries (id, type, number, date, description, party, currency, rate_x100, status, prepared_by, prepared_at, updated_at)
      VALUES (?, 'journal', ?, '2026-12-01', ?, ?, 'IQD', 142000, 'draft', 'Mer', ?, ?)`).run(id, `JV-${id}`, description, party, now, now);
    add('1', 'کرێی دووکانی هەولێر', 'Mer');
    add('2', 'إيجار مخزن البصرة', 'شركة راز');
    add('3', 'Fuel', 'Las');
    const found = (q: string) => listEntries(db, { q }).map((e) => e.id).sort();
    expect(found('ھەولێر')).toEqual(['1']);
    expect(found('هەولير')).toEqual(['1']);
    expect(found('كرێ')).toEqual(['1']);
    expect(found('شرکە راز')).toEqual(['2']);
    expect(found('إِيجار')).toEqual(['2']);
    expect(found('jv-٣')).toEqual(['3']);
  });
});

describe('search fold in JavaScript', () => {
  it('finds items and customers whichever heh was typed', () => {
    createItem(db, { code: 'S-1', name: { ar: 'سكر', en: 'Sugar', ku: 'شەکر' }, unit: 'piece', salePrice: 1500, saleCurrency: 'IQD' }, user);
    createItem(db, { code: 'T-1', name: { ar: 'شاي', en: 'Tea', ku: 'چا' }, unit: 'piece', salePrice: 2000, saleCurrency: 'IQD' }, user);
    expect(listItems(db, { q: 'شهكر' }).map((i) => i.code)).toEqual(['S-1']);
    expect(listItems(db, { q: 'شھکر' }).map((i) => i.code)).toEqual(['S-1']);
    createParty(db, 'customer', { name: 'دووکانی هەژار' }, user);
    expect(listParties(db, { type: 'customer', q: 'ھەژار' }).map((p) => p.name)).toEqual(['دووکانی هەژار']);
  });
});

describe('search keys saved before 2.0.2', () => {
  it('makes brand and generic keys again once, never merging two brands', () => {
    const now = '2026-11-01T00:00:00Z';
    db.prepare('DELETE FROM settings WHERE "key" = ?').run('search_fold');
    const brand = db.prepare(`INSERT INTO brands (id, code, name, name_key, name_ar, name_ku, country, sort, active, created_at, updated_at) VALUES (?, NULL, ?, ?, '', '', NULL, ?, 1, ?, ?)`);
    // saved with the old fold: ه kept apart from ە
    brand.run('b1', 'شهد', 'شهد', 10, now, now);
    brand.run('b2', 'شەد', 'شەد', 20, now, now);
    brand.run('b3', 'نوره', 'نوره', 30, now, now);
    refoldSearchKeys(db);
    const keys = Object.fromEntries((db.prepare('SELECT id, name_key FROM brands').all() as { id: string; name_key: string }[]).map((b) => [b.id, b.name_key]));
    expect(keys['b3']).toBe(brandKey('نوره'));
    // b1 and b2 now fold alike: b2 already holds the new key, so b1 keeps its own (the two are never merged)
    expect(keys['b2']).toBe(brandKey('شهد'));
    expect(keys['b1']).toBe('شهد');
    expect((db.prepare('SELECT value FROM settings WHERE "key" = ?').get('search_fold') as { value: string }).value).toBe(SEARCH_FOLD_VERSION);
    // once done it does nothing again
    db.prepare("UPDATE brands SET name_key = 'x' WHERE id = 'b3'").run();
    refoldSearchKeys(db);
    expect((db.prepare("SELECT name_key FROM brands WHERE id = 'b3'").get() as { name_key: string }).name_key).toBe('x');
  });
});
