import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Db, SqlValue } from './db.ts';
import { migrate, openDatabase, SCHEMA_VERSION } from './db.ts';
import { MYSQL_TABLES, tableColumns, V22_MYSQL_STEPS, V23_MYSQL_STEPS, V24_MYSQL_STEPS } from './schema-mysql.ts';

// Version 22 (2.0.0): an item an admin removed (items.ts removeItem): when, and by whom. A 2.0 beta company file
// (version 21) gets the two columns, empty: none of its items is removed.
const onServer = !!process.env.QASA_TEST_DB;

describe.skipIf(onServer)('version 22', () => {
  it('comes after version 21 (23: restaurants and recipes, 2.1)', () => { expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(22); });

  it('comes on top of a 2.0 beta company file (version 21): its items stay, none removed, and can be removed after', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qasa-v22-'));
    const file = join(dir, 'company.sqlite');
    try {
      const raw = new DatabaseSync(file);
      raw.exec('PRAGMA foreign_keys = ON');
      migrate(raw as unknown as Db, 21);
      expect((raw.prepare('PRAGMA table_info(items)').all() as { name: string }[]).map((c) => c.name)).not.toContain('removed_at');
      raw.prepare("INSERT INTO items (id, code, barcode, name_ar, name_en, name_ku, unit, sale_price, sale_currency, track_stock, active, created_at) VALUES ('i1', 'I-0001', '2100017', 'لحم', 'Lamb', 'گۆشت', 'kg', 18000, 'IQD', 1, 1, '2026-11-01')").run();
      raw.close();
      const db = openDatabase(file);
      try {
        // (2.1 goes on to 23, restaurants: what 22 did is the same)
        expect(Number((db.prepare('SELECT version FROM schema_version').get() as { version: number }).version)).toBe(SCHEMA_VERSION);
        expect(db.prepare("SELECT id, active, removed_at, removed_by FROM items WHERE id = 'i1'").get()).toEqual({ id: 'i1', active: 1, removed_at: null, removed_by: null });
        db.prepare("UPDATE items SET removed_at = '2026-12-01T10:00:00.000Z', removed_by = 'Mer' WHERE id = 'i1'").run();
        expect(db.prepare("SELECT removed_by FROM items WHERE id = 'i1'").get()).toEqual({ removed_by: 'Mer' });
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('has the same columns in the server schema, in the same order', () => {
    const db = openDatabase(':memory:');
    try {
      const sqlite = (db.prepare('PRAGMA table_info(items)').all() as { name: string }[]).map((c) => c.name);
      expect(tableColumns('items').columns).toEqual(sqlite);
      expect(sqlite.slice(-2)).toEqual(['removed_at', 'removed_by']);
    } finally {
      db.close();
    }
  });

  it('runs on a server at version 21: its two columns, nothing else, then the version is written', () => {
    let version = 21;
    const existing = new Set(MYSQL_TABLES.map((t) => t.name));
    const ran: string[] = [];
    const fake = {
      dialect: 'mysql',
      close() {},
      exec(sql: string) { ran.push(sql.trim().split('\n')[0]!.replace(/\s+/g, ' ')); },
      prepare(sql: string) {
        return {
          run: (...p: unknown[]) => { if (/UPDATE schema_version/.test(sql)) version = Number(p[0]); return { changes: 1, lastInsertRowid: 0 }; },
          get: (): Record<string, SqlValue> | undefined => (/schema_version/.test(sql) ? { version } : /VERSION\(\)/.test(sql) ? { v: '11.4.2-MariaDB' } : undefined),
          all: (): Record<string, SqlValue>[] => /information_schema\.tables/.test(sql) ? [...existing].map((name) => ({ name })) : []
        };
      }
    } as unknown as Db;
    migrate(fake);
    // (2.1 goes on to 23, the restaurant's tables: a server that has them already makes none, and alters nothing more)
    expect(version).toBe(SCHEMA_VERSION);
    expect(ran.filter((s) => s.startsWith('CREATE TABLE ') && !s.includes('schema_version'))).toEqual([]);
    expect(ran.filter((s) => s.startsWith('ALTER TABLE'))).toEqual([...V22_MYSQL_STEPS, ...V23_MYSQL_STEPS, ...V24_MYSQL_STEPS].map((x) => x.sql));
    expect(V22_MYSQL_STEPS.map((x) => x.sql)).toEqual(['ALTER TABLE items ADD COLUMN removed_at VARCHAR(40)', 'ALTER TABLE items ADD COLUMN removed_by TEXT']);
  });
});
