import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { copyCompany } from './db-copy.ts';
import type { Db, SqlValue } from './db.ts';
import { COMPANY_TABLES, migrate, openDatabase, SCHEMA_VERSION } from './db.ts';
import { seedDemo } from './demo-data.ts';
import { seedMedicineWarehouseDemo } from './demo-samples.ts';
import { foreignKeys, MYSQL_TABLES, pendingMysqlSteps, tableColumns, V24_MYSQL_STEPS } from './schema-mysql.ts';

// Version 24 (2.1): medicine warehouses: a batch on hold (item_batches), a customer's licence (parties), the tick for a
// seen prescription and a licensed buyer (pharma_controlled_log); and the lookups that read whole tables in a company
// file: a till shift's totals, and the invoice a voucher belongs to. Empty columns and indexes: no row changes.
const onServer = !!process.env.QASA_TEST_DB;
const NEW_COLUMNS: Record<string, string[]> = {
  item_batches: ['held_at', 'held_by', 'hold_reason'],
  parties: ['licence_no', 'licence_expiry'],
  pharma_controlled_log: ['rx_seen', 'party_licence']
};
const NEW_INDEXES = ['entries_status_approved', 'invoices_cancel_entry', 'invoices_entry', 'pos_shifts_cash_opened'];

const columnsOf = (db: Db, table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
const indexesOf = (db: Db) => (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name IN (${NEW_INDEXES.map(() => '?').join(', ')}) ORDER BY name`).all(...NEW_INDEXES) as { name: string }[]).map((r) => r.name);
const versionOf = (db: Db) => Number((db.prepare('SELECT version FROM schema_version').get() as { version: number }).version);

/** Books with something in every table version 24 touches: batches, customers, entries, invoices, a shift, a controlled sale. */
function books(): Db {
  const db = openDatabase(':memory:');
  seedDemo(db);
  seedMedicineWarehouseDemo(db);
  const sale = db.prepare("SELECT id FROM invoices WHERE kind = 'sale' AND status = 'posted' ORDER BY id LIMIT 1").get() as { id: string };
  db.prepare("INSERT INTO pharma_controlled_log (invoice_id, line_no, patient, recorded_by, recorded_at) VALUES (?, 1, 'Raz', 'Mer', '2026-12-01T09:00:00.000Z')").run(sale.id);
  const warehouse = db.prepare('SELECT id FROM warehouses ORDER BY code LIMIT 1').get() as { id: string };
  db.prepare(`INSERT INTO pos_shifts (id, number, register, cash_account, warehouse_id, status, opened_by, opened_at)
              VALUES ('shift-24', 'S-24', 'Counter 1', '1811', ?, 'open', 'Mer', '2026-12-01T08:00:00.000Z')`).run(warehouse.id);
  return db;
}

/** The same books in a company file of version 23 (of 2.1 before it was released), without what 24 adds. */
function asVersion23(full: Db, file: string): void {
  const old = new DatabaseSync(file);
  migrate(old as unknown as Db, 23);
  old.exec('PRAGMA foreign_keys = OFF');
  // one write for all rows: a disk that is waited for after each row took this test past its time on a busy PC
  old.exec('BEGIN');
  // children first: the "posted is permanent" triggers look at the parent, which is not there yet
  for (const table of [...COMPANY_TABLES].reverse()) {
    const cols = columnsOf(old as unknown as Db, table).map((c) => `"${c}"`);
    const insert = old.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`);
    old.exec(`DELETE FROM ${table}`);
    for (const r of full.prepare(`SELECT ${cols.join(', ')} FROM ${table}`).all() as Record<string, SqlValue>[]) insert.run(...Object.values(r));
  }
  old.exec('COMMIT');
  old.close();
}

const rowsOf = (db: Db, table: string, columns: readonly string[]) =>
  db.prepare(`SELECT ${columns.map((c) => `"${c}"`).join(', ')} FROM ${table} ORDER BY ${tableColumns(table).primaryKey.map((c) => `"${c}"`).join(', ')}`).all();

describe.skipIf(onServer)('version 24', () => {
  it('is the current version', () => { expect(SCHEMA_VERSION).toBe(24); });

  it('comes on top of a version 23 company file: every row as it was, nothing held, no licence, no tick; and opening it again changes nothing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qasa-v24-'));
    const file = join(dir, 'company.sqlite');
    const full = books();
    try {
      asVersion23(full, file);
      const v23 = new DatabaseSync(file) as unknown as Db;
      expect(versionOf(v23)).toBe(23);
      expect(indexesOf(v23)).toEqual([]);
      for (const [table, added] of Object.entries(NEW_COLUMNS)) for (const c of added) expect(columnsOf(v23, table), table).not.toContain(c);
      const touched = ['item_batches', 'parties', 'pharma_controlled_log', 'entries', 'pos_shifts', 'invoices'];
      const columns = new Map(touched.map((t) => [t, columnsOf(v23, t)]));
      const before = new Map(touched.map((t) => [t, rowsOf(v23, t, columns.get(t)!)]));
      for (const t of touched) expect(before.get(t)!.length, t).toBeGreaterThan(0);
      v23.close();

      for (const time of ['first', 'second']) {
        const db = openDatabase(file);
        try {
          expect(versionOf(db), time).toBe(SCHEMA_VERSION);
          for (const t of touched) expect(rowsOf(db, t, columns.get(t)!), `${time}: ${t}`).toEqual(before.get(t));
          expect(db.prepare('SELECT COUNT(*) AS n FROM item_batches WHERE held_at IS NOT NULL OR held_by IS NOT NULL OR hold_reason IS NOT NULL').get()).toEqual({ n: 0 });
          expect(db.prepare('SELECT COUNT(*) AS n FROM parties WHERE licence_no IS NOT NULL OR licence_expiry IS NOT NULL').get()).toEqual({ n: 0 });
          expect(db.prepare('SELECT rx_seen, party_licence FROM pharma_controlled_log').all()).toEqual([{ rx_seen: 0, party_licence: null }]);
          expect(indexesOf(db), time).toEqual(NEW_INDEXES);
          expect(db.prepare('PRAGMA foreign_key_check').all(), time).toEqual([]);
        } finally {
          db.close();
        }
      }
      // and the tick is a yes or a no
      const db = openDatabase(file);
      try {
        expect(() => db.prepare('UPDATE pharma_controlled_log SET rx_seen = 2').run()).toThrow(/CHECK/);
        expect(db.prepare('UPDATE pharma_controlled_log SET rx_seen = 1').run().changes).toBe(1);
      } finally {
        db.close();
      }
    } finally {
      full.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('has the same columns in the server schema, in the same order, each on a line of its own', () => {
    const db = openDatabase(':memory:');
    try {
      for (const [table, added] of Object.entries(NEW_COLUMNS)) {
        const sqlite = columnsOf(db, table);
        expect(tableColumns(table).columns, table).toEqual(sqlite);
        expect(sqlite.slice(-added.length), table).toEqual(added);
      }
    } finally {
      db.close();
    }
  });

  it('a new server database has what the steps add to an old one', () => {
    for (const step of V24_MYSQL_STEPS) {
      const table = MYSQL_TABLES.find((t) => t.name === step.table)!;
      if (step.kind === 'column') {
        const definition = step.sql.slice(`ALTER TABLE ${step.table} ADD COLUMN `.length);
        expect(table.sql.split('\n').map((l) => l.trim().replace(/,$/, '')), step.sql).toContain(definition);
      } else if (step.kind === 'index') {
        expect(table.sql, step.sql).toContain(`INDEX ${step.name} (status, approved_at)`);
      }
    }
    // the three indexes only a company file needs: a server indexes every foreign key by itself
    const keys = foreignKeys().map((k) => `${k.table}.${k.column}`);
    for (const k of ['pos_shifts.cash_account', 'invoices.entry_id', 'invoices.cancel_entry_id']) expect(keys).toContain(k);
  });

  it('runs on a server at version 23: its seven columns and one index, nothing else, then the version is written', () => {
    let version = 23;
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
    expect(version).toBe(SCHEMA_VERSION);
    expect(ran.filter((s) => s.startsWith('CREATE TABLE ') && !s.includes('schema_version'))).toEqual([]);
    expect(ran.filter((s) => s.startsWith('ALTER TABLE'))).toEqual(V24_MYSQL_STEPS.map((x) => x.sql));
    expect(V24_MYSQL_STEPS.map((x) => x.sql)).toEqual([
      'ALTER TABLE item_batches ADD COLUMN held_at VARCHAR(40)',
      'ALTER TABLE item_batches ADD COLUMN held_by TEXT',
      'ALTER TABLE item_batches ADD COLUMN hold_reason TEXT',
      'ALTER TABLE parties ADD COLUMN licence_no TEXT',
      'ALTER TABLE parties ADD COLUMN licence_expiry VARCHAR(40)',
      'ALTER TABLE pharma_controlled_log ADD COLUMN rx_seen INT NOT NULL DEFAULT 0 CHECK (rx_seen IN (0, 1))',
      'ALTER TABLE pharma_controlled_log ADD COLUMN party_licence TEXT',
      'ALTER TABLE entries ADD INDEX entries_status_approved (status, approved_at)'
    ]);
  });

  it('goes on where it stopped when a server lost its connection half-way', () => {
    const half = { columns: new Set(['item_batches.held_at', 'item_batches.held_by', 'item_batches.hold_reason', 'parties.licence_no']), foreignKeys: new Set<string>(), indexes: new Set<string>() };
    expect(pendingMysqlSteps(V24_MYSQL_STEPS, half)).toEqual(V24_MYSQL_STEPS.slice(4).map((s) => s.sql));
    const all = {
      columns: new Set(Object.entries(NEW_COLUMNS).flatMap(([t, cols]) => cols.map((c) => `${t}.${c}`))), foreignKeys: new Set<string>(), indexes: new Set(['entries.entries_status_approved'])
    };
    expect(pendingMysqlSteps(V24_MYSQL_STEPS, all)).toEqual([]);
  });

  it('finds a shift’s documents, a safe’s shifts and a voucher’s invoice through the new indexes', () => {
    const db = openDatabase(':memory:');
    try {
      const plan = (sql: string) => (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((r) => r.detail).join(' | ');
      // the documents approved while a shift was open, and the older ones that have no approval time of their own
      expect(plan("SELECT id FROM entries WHERE status = 'approved' AND approved_at >= '2026-12-01' AND approved_at <= '2026-12-02'")).toMatch(/USING (COVERING )?INDEX entries_status_approved \(status=\? AND approved_at>\? AND approved_at<\?\)/);
      expect(plan("SELECT id FROM entries WHERE status = 'approved' AND approved_at IS NULL AND prepared_at >= '2026-12-01'")).toMatch(/USING INDEX entries_status_approved \(status=\? AND approved_at=\?\)/);
      expect(plan("SELECT 1 FROM pos_shifts WHERE cash_account = '1811' AND opened_at > '2026-12-01' AND opened_at <= '2026-12-02'")).toMatch(/INDEX pos_shifts_cash_opened \(cash_account=\? AND opened_at>\? AND opened_at<\?\)/);
      expect(plan("SELECT id FROM invoices WHERE entry_id = 'e'")).toContain('INDEX invoices_entry (entry_id=?)');
      const either = plan("SELECT id FROM invoices WHERE entry_id = 'e' OR cancel_entry_id = 'e'");
      expect(either).toContain('INDEX invoices_entry (entry_id=?)');
      expect(either).toContain('INDEX invoices_cancel_entry (cancel_entry_id=?)');
      expect(either).not.toContain('SCAN');
    } finally {
      db.close();
    }
  });

  it('a company copied to another database takes its holds, licences and register with it', () => {
    const from = books();
    from.prepare("UPDATE item_batches SET held_at = '2026-12-20T10:00:00.000Z', held_by = 'Mer', hold_reason = 'recall' WHERE number = 'AMX-A1'").run();
    from.prepare("UPDATE pharma_controlled_log SET rx_seen = 1, party_licence = 'PH-1207'").run();
    const to = new DatabaseSync(':memory:') as unknown as Db;
    to.exec('PRAGMA foreign_keys = ON');
    migrate(to);
    try {
      copyCompany(from, to);
      for (const t of Object.keys(NEW_COLUMNS)) expect(rowsOf(to, t, columnsOf(from, t)), t).toEqual(rowsOf(from, t, columnsOf(from, t)));
      expect(to.prepare('SELECT held_by, hold_reason FROM item_batches WHERE held_at IS NOT NULL').all()).toEqual([{ held_by: 'Mer', hold_reason: 'recall' }]);
      expect(to.prepare('SELECT name, licence_no FROM parties WHERE licence_expiry IS NOT NULL').all()).toEqual([{ name: 'Mer', licence_no: 'PH-1207' }]);
      expect(to.prepare('SELECT rx_seen, party_licence FROM pharma_controlled_log').all()).toEqual([{ rx_seen: 1, party_licence: 'PH-1207' }]);
    } finally {
      from.close();
      to.close();
    }
  });
});
