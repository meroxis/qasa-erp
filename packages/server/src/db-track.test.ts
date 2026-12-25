import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, PAGE_CACHE_KB, transaction, type Db } from './db.ts';
import { keptStatements, tablesStamp, writeTarget } from './db-track.ts';

// A busy office server: statements are compiled once and kept, and the tables that may have changed are followed, so
// the little that is remembered between requests is forgotten at any change (db-track.ts). What a statement answers
// must stay what the database would answer to the same text asked anew.

let db: Db;
beforeEach(() => { db = openDatabase(':memory:'); });
afterEach(() => db.close());

describe('what a statement may change', () => {
  it('reads change nothing', () => {
    for (const sql of [
      'SELECT 1', '  select value FROM settings WHERE "key" = ?', 'EXPLAIN QUERY PLAN SELECT 1', 'PRAGMA data_version', 'PRAGMA table_info(items)',
      'PRAGMA foreign_key_list("items")', 'WITH s AS (SELECT 1 AS n) SELECT n FROM s', "SELECT REPLACE(name, 'a', 'b') FROM brands"
    ]) expect(writeTarget(sql), sql).toBeNull();
  });

  it('a write names its table, in lower case', () => {
    expect(writeTarget('INSERT INTO items (id) VALUES (?)')).toBe('items');
    expect(writeTarget('insert or ignore into Brands (id) VALUES (?)')).toBe('brands');
    expect(writeTarget('REPLACE INTO item_units (item_id) VALUES (?)')).toBe('item_units');
    expect(writeTarget('UPDATE items SET active = 0 WHERE id = ?')).toBe('items');
    expect(writeTarget('UPDATE OR IGNORE "items" SET active = 0')).toBe('items');
    expect(writeTarget('\n   DELETE FROM `sessions` WHERE token_hash = ?')).toBe('sessions');
    expect(writeTarget('INSERT INTO settings ("key", value) VALUES (?, ?) ON CONFLICT ("key") DO UPDATE SET value = ?')).toBe('settings');
  });

  it('anything it can not read counts as a change of every table', () => {
    for (const sql of [
      'PRAGMA foreign_keys = OFF', 'WITH s AS (SELECT 1) INSERT INTO items (id) SELECT * FROM s', 'WITH s AS (SELECT 1) UPDATE items SET active = 0',
      'WITH s AS (SELECT 1) DELETE FROM items', 'CREATE TABLE x (a)', 'DROP TABLE items', 'ALTER TABLE items ADD COLUMN x', 'VACUUM', '-- a note\nUPDATE items SET active = 0',
      'INSERT INTO main.items (id) VALUES (?)'
    ]) expect(['*', 'main'], sql).toContain(writeTarget(sql));
  });
});

describe('statements kept', () => {
  it('the same text gives the same statement, and what it answers follows the data', () => {
    const first = db.prepare('SELECT value FROM settings WHERE "key" = ?');
    expect(db.prepare('SELECT value FROM settings WHERE "key" = ?')).toBe(first);
    expect(first.get('bench_key')).toBeUndefined();
    db.prepare('INSERT INTO settings ("key", value) VALUES (?, ?)').run('bench_key', 'one');
    expect(first.get('bench_key')).toEqual({ value: 'one' });
    db.prepare('UPDATE settings SET value = ? WHERE "key" = ?').run('two', 'bench_key');
    expect(db.prepare('SELECT value FROM settings WHERE "key" = ?').get('bench_key')).toEqual({ value: 'two' });
  });

  it('a statement that failed is used again as if new', () => {
    const insert = db.prepare('INSERT INTO settings ("key", value) VALUES (?, ?)');
    insert.run('k1', 'a');
    expect(() => insert.run('k1', 'b')).toThrow(/UNIQUE/);
    expect(() => db.prepare('INSERT INTO settings ("key", value) VALUES (?, ?)').run('k2', 'c')).not.toThrow();
    expect(db.prepare('SELECT value FROM settings WHERE "key" = ?').get('k1')).toEqual({ value: 'a' });
    expect(db.prepare('SELECT value FROM settings WHERE "key" = ?').get('k2')).toEqual({ value: 'c' });
  });

  it('a change of the tables themselves forgets every kept statement', () => {
    const before = db.prepare('SELECT * FROM settings WHERE "key" = ?');
    db.prepare('INSERT INTO settings ("key", value) VALUES (?, ?)').run('k', 'v');
    expect(Object.keys(before.get('k')!)).toEqual(['key', 'value']);
    db.exec('ALTER TABLE settings ADD COLUMN bench_note TEXT');
    expect(keptStatements(db)).toBe(0);
    const after = db.prepare('SELECT * FROM settings WHERE "key" = ?');
    expect(after).not.toBe(before);
    expect(Object.keys(after.get('k')!)).toEqual(['key', 'value', 'bench_note']);
  });

  it('keeps a bounded number, the ones in use the longest', () => {
    const often = db.prepare('SELECT 1 AS often');
    for (let i = 0; i < 1500; i++) {
      db.prepare(`SELECT ${i} AS n`).get();
      if (i % 100 === 0) expect(db.prepare('SELECT 1 AS often')).toBe(often);
    }
    expect(keptStatements(db)).toBeLessThanOrEqual(600);
    expect(db.prepare('SELECT 1 AS often')).toBe(often);
    // a list of several hundred ids is different each time: never kept
    const long = `SELECT 1 WHERE 'x' IN (${Array.from({ length: 2000 }, () => '?').join(', ')})`;
    expect(db.prepare(long)).not.toBe(db.prepare(long));
  });

  it('transactions begin, commit and roll back as before', () => {
    transaction(db, () => { db.prepare('INSERT INTO settings ("key", value) VALUES (?, ?)').run('in', '1'); });
    expect(() => transaction(db, () => {
      db.prepare('INSERT INTO settings ("key", value) VALUES (?, ?)').run('out', '1');
      throw new Error('stop');
    })).toThrow('stop');
    const read = db.prepare('SELECT value FROM settings WHERE "key" = ?');
    expect(read.get('in')).toEqual({ value: '1' });
    expect(read.get('out')).toBeUndefined();
  });
});

describe('which tables may have changed', () => {
  const stamp = (...tables: string[]) => tablesStamp(db, tables);

  it('moves for a write of the table, not for a read or a write of another table', () => {
    const items = stamp('items');
    const settings = stamp('settings');
    db.prepare('SELECT COUNT(*) AS n FROM items').get();
    db.prepare('INSERT INTO settings ("key", value) VALUES (?, ?)').run('k', 'v');
    expect(stamp('items')).toBe(items);
    expect(stamp('settings')).not.toBe(settings);
    db.prepare("UPDATE items SET active = 1 WHERE id = 'none'").run();
    // (a write that matched no row still counts: forgetting too much is the safe side)
    expect(stamp('items')).not.toBe(items);
    expect(stamp('items', 'settings')).not.toBe(stamp('items'));
  });

  it('moves for the rows a foreign key changes with their parent', () => {
    db.prepare("INSERT INTO users (id, username, name, password_hash, roles, active, created_at) VALUES ('u2', 'las', 'Las', 'x', '[]', 1, '2026-01-01T00:00:00Z')").run();
    db.prepare("INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at) VALUES ('t', 'u2', 'a', 'a', 'b')").run();
    const sessions = stamp('sessions');
    const items = stamp('items');
    // sessions go with their user (ON DELETE CASCADE)
    db.prepare("DELETE FROM users WHERE id = 'u2'").run();
    expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toEqual({ n: 0 });
    expect(stamp('sessions')).not.toBe(sessions);
    expect(stamp('items')).toBe(items);
  });

  it('moves for every table after a rollback, and after anything run outside a statement', () => {
    let items = stamp('items');
    expect(() => transaction(db, () => { throw new Error('stop'); })).toThrow('stop');
    expect(stamp('items')).not.toBe(items);
    items = stamp('items');
    transaction(db, () => undefined);
    expect(stamp('items')).toBe(items);
    db.exec("UPDATE items SET active = 1 WHERE id = 'none'");
    expect(stamp('items')).not.toBe(items);
    items = stamp('items');
    db.prepare('PRAGMA foreign_keys = ON').run();
    expect(stamp('items')).not.toBe(items);
  });

  it('a table made later counts as every table until the tables are read again', () => {
    const items = stamp('items');
    db.exec('CREATE TABLE bench_notes (id TEXT PRIMARY KEY, note TEXT)');
    const made = stamp('items');
    expect(made).not.toBe(items);
    db.prepare("INSERT INTO bench_notes (id, note) VALUES ('1', 'a')").run();
    expect(stamp('bench_notes')).not.toBe(tablesStamp(db, ['bench_notes', 'items']));
    expect(stamp('items')).toBe(made);
  });

  it('a table whose trigger writes rows counts as every table', () => {
    db.exec(`CREATE TABLE bench_log (n INTEGER);
             CREATE TRIGGER bench_brand_log AFTER INSERT ON brands BEGIN INSERT INTO bench_log (n) VALUES (1); END;`);
    const log = stamp('bench_log');
    const items = stamp('items');
    db.prepare("INSERT INTO brands (id, code, name, name_key, name_ar, name_ku, country, sort, active, created_at, updated_at) VALUES ('b', NULL, 'B', 'b', '', '', NULL, 1, 1, 'a', 'a')").run();
    expect(db.prepare('SELECT COUNT(*) AS n FROM bench_log').get()).toEqual({ n: 1 });
    expect(stamp('bench_log')).not.toBe(log);
    expect(stamp('items')).not.toBe(items);
  });

  it('is unknown for a database that is not followed', () => {
    const plain = new DatabaseSync(':memory:');
    try { expect(tablesStamp(plain as unknown as Db, ['items'])).toBeNull(); } finally { plain.close(); }
    const server = { dialect: 'mysql' as const, exec: () => undefined, prepare: () => { throw new Error('not asked'); }, close: () => undefined };
    expect(tablesStamp(server, ['items'])).toBeNull();
  });
});

describe('the company file', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'qasa-track-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('a change made through another connection moves the stamp', () => {
    const file = join(dir, 'qasa.sqlite');
    const mine = openDatabase(file);
    const other = new DatabaseSync(file);
    try {
      const items = tablesStamp(mine, ['items']);
      expect(tablesStamp(mine, ['items'])).toBe(items);
      other.prepare("UPDATE settings SET value = value WHERE \"key\" = 'none'").run();
      other.prepare("INSERT INTO settings (\"key\", value) VALUES ('from_other', '1')").run();
      expect(tablesStamp(mine, ['items'])).not.toBe(items);
      expect(mine.prepare('SELECT value FROM settings WHERE "key" = ?').get('from_other')).toEqual({ value: '1' });
    } finally {
      other.close();
      mine.close();
    }
  });

  it('keeps what a power cut must not lose as it was, with more of the file in memory', () => {
    const file = join(dir, 'qasa.sqlite');
    const mine = openDatabase(file);
    try {
      expect(mine.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
      // 2 = FULL: a confirmed sale is on the disk before it is answered
      expect(mine.prepare('PRAGMA synchronous').get()).toEqual({ synchronous: 2 });
      expect(mine.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 });
      expect(mine.prepare('PRAGMA cache_size').get()).toEqual({ cache_size: -PAGE_CACHE_KB });
    } finally {
      mine.close();
    }
    // the cache size is this connection's only: nothing of it is written in the file (2.0.2 opens it as before)
    const plain = new DatabaseSync(file);
    try { expect(plain.prepare('PRAGMA cache_size').get()).toEqual({ cache_size: -2000 }); } finally { plain.close(); }
  });
});
