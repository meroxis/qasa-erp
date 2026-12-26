import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, SCHEMA_VERSION, type Db } from './db.ts';
import { createItem } from './items.ts';
import { fileFactsBeside, snapshotCompanyFile, snapshotCounts } from './snapshot.ts';

// A backup is copied and checked beside the server (snapshot.ts), so the tills are answered while it runs. The copy
// must be what the copy made on the server's own connection was: every saved row, at one moment, a sound file.

let dir: string;
let db: Db;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'qasa-snapshot-'));
  snapshotCounts.beside = 0;
  snapshotCounts.inline = 0;
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

const item = (n: number) => createItem(db, { code: `I-${n}`, name: { ar: `مادة ${n}`, en: `Item ${n}`, ku: `کاڵا ${n}` }, unit: 'piece', salePrice: 1000 + n, saleCurrency: 'IQD' }, 'Mer');
const rowsOf = (file: string, sql: string) => {
  const copy = new DatabaseSync(file, { readOnly: true });
  try { return copy.prepare(sql).all(); } finally { copy.close(); }
};

describe('a copy of the company file made beside the server', () => {
  it('holds every row saved before it began, the ones still in the write-ahead log too, and is a sound company file', async () => {
    db = openDatabase(join(dir, 'qasa.sqlite'));
    for (let n = 0; n < 40; n++) item(n);
    const target = join(dir, 'copy.sqlite');
    await snapshotCompanyFile(db, target);
    expect(snapshotCounts).toEqual({ beside: 1, inline: 0 });
    const sql = 'SELECT code, name_en, sale_price FROM items ORDER BY code';
    expect(rowsOf(target, sql)).toEqual(db.prepare(sql).all());
    expect(rowsOf(target, 'SELECT COUNT(*) AS n FROM audit_log')).toEqual(db.prepare('SELECT COUNT(*) AS n FROM audit_log').all());
    const facts = await fileFactsBeside(target);
    expect(facts).toMatchObject({ integrity: 'ok', version: SCHEMA_VERSION });
    expect(facts!.tables).toEqual(expect.arrayContaining(['schema_version', 'settings', 'accounts', 'entries', 'items']));
    // the same file as the copy made on the server's own connection
    const inline = join(dir, 'inline.sqlite');
    db.exec(`VACUUM INTO '${inline.replace(/'/g, "''")}'`);
    expect(statSync(target).size).toBe(statSync(inline).size);
    for (const table of ['items', 'settings', 'accounts', 'users', 'sequences']) {
      expect(rowsOf(target, `SELECT * FROM ${table} ORDER BY 1`), table).toEqual(rowsOf(inline, `SELECT * FROM ${table} ORDER BY 1`));
    }
  });

  it('is one moment\'s state: what is saved while it copies is in the company file, and the copy stays sound', async () => {
    db = openDatabase(join(dir, 'qasa.sqlite'));
    for (let n = 0; n < 200; n++) item(n);
    const target = join(dir, 'copy.sqlite');
    const copying = snapshotCompanyFile(db, target);
    // the server goes on working while the copy is made
    for (let n = 200; n < 230; n++) item(n);
    await copying;
    expect(snapshotCounts.beside).toBe(1);
    const copied = (rowsOf(target, 'SELECT COUNT(*) AS n FROM items')[0] as { n: number }).n;
    expect(copied).toBeGreaterThanOrEqual(200);
    expect(copied).toBeLessThanOrEqual(230);
    // each item with its audit record, or neither: never half of one saving
    expect((rowsOf(target, "SELECT COUNT(*) AS n FROM audit_log WHERE entity = 'item' AND action = 'create'")[0] as { n: number }).n).toBe(copied);
    expect((await fileFactsBeside(target))?.integrity).toBe('ok');
    expect(db.prepare('SELECT COUNT(*) AS n FROM items').get()).toEqual({ n: 230 });
  });

  it('is made on the server\'s own connection when the company is not a file', async () => {
    db = openDatabase(':memory:');
    item(1);
    const target = join(dir, 'copy.sqlite');
    await snapshotCompanyFile(db, target);
    expect(snapshotCounts).toEqual({ beside: 0, inline: 1 });
    expect(rowsOf(target, 'SELECT code FROM items')).toEqual([{ code: 'I-1' }]);
    // a target that can't be written fails as it always did, and leaves nothing behind
    const nowhere = join(dir, 'no-such-folder', 'copy.sqlite');
    await expect(snapshotCompanyFile(db, nowhere)).rejects.toThrow();
    expect(existsSync(nowhere)).toBe(false);
  });

  it('never copies over a file that is there, and says nothing sound about a file that is not a company file', async () => {
    db = openDatabase(join(dir, 'qasa.sqlite'));
    const target = join(dir, 'copy.sqlite');
    await snapshotCompanyFile(db, target);
    await expect(snapshotCompanyFile(db, target)).rejects.toThrow();
    expect(await fileFactsBeside(join(dir, 'missing.sqlite'))).toBeNull();
    const other = new DatabaseSync(join(dir, 'other.sqlite'));
    other.exec('CREATE TABLE notes (a)');
    other.close();
    expect(await fileFactsBeside(join(dir, 'other.sqlite'))).toEqual({ integrity: 'ok', tables: ['notes'], version: undefined });
  });
});
