import { openSync, closeSync, mkdtempSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IRAQI_UNIFIED_CHART } from '@qasa/core';
import { migrate, openDatabase, SCHEMA_VERSION, type Db } from '@qasa/server';
import { damagedFileChoices } from './companies.ts';
import { companyFileProblem } from './server-process.ts';

// What the app says when a company file does not open at the start: a file that could not be updated is whole, so it is
// never called damaged and never offered to be set aside; a file SQLite can't read is damaged, and stays that.

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'qasa-upgrade-errors-'));
  file = join(dir, 'qasa.sqlite');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A company file as an older version left it: its schema, and a posted entry with two lines. */
function booksAt(version: number): void {
  change((raw) => {
    raw.exec('PRAGMA journal_mode = WAL');
    migrate(raw as unknown as Db, version);
    raw.exec("INSERT INTO settings (key, value) VALUES ('company_name', '{\"ar\":\"\",\"en\":\"Mer Trading\",\"ku\":\"\"}')");
    const account = raw.prepare('INSERT INTO accounts (code, name_ar, name_en, name_ku, system, created_at) VALUES (?, ?, ?, ?, 1, ?)');
    for (const a of IRAQI_UNIFIED_CHART) account.run(a.code, a.name.ar, a.name.en, a.name.ku, '2026-01-01T00:00:00.000Z');
    raw.exec(`INSERT INTO entries (id, type, number, date, description, currency, rate_x100, status, prepared_by, prepared_at, updated_at)
              VALUES ('e1', 'journal', 'JV-1', '2026-01-02', 'Sold for cash', 'IQD', 142000, 'draft', 'Las', '2026-01-02T08:00:00.000Z', '2026-01-02T08:00:00.000Z')`);
    raw.exec("INSERT INTO entry_lines (entry_id, line_no, account_code, debit, credit, base_debit, base_credit) VALUES ('e1', 1, '181', 25000, 0, 25000, 0), ('e1', 2, '41', 0, 25000, 0, 25000)");
    raw.exec("UPDATE entries SET status = 'approved' WHERE id = 'e1'");
  });
}

function change(fn: (raw: DatabaseSync) => void): void {
  const raw = new DatabaseSync(file);
  try { fn(raw); } finally { raw.close(); }
}

/** Everything in the file: its tables, views and triggers as written, and every row. */
function contents(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  change((raw) => {
    const objects = raw.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY type, name').all() as { type: string; name: string; sql: string }[];
    out.objects = objects.map((o) => `${o.type} ${o.name} ${o.sql}`);
    for (const t of objects.filter((o) => o.type === 'table')) out[t.name] = raw.prepare(`SELECT * FROM "${t.name}"`).all().map((r) => ({ ...r }));
  });
  return out;
}

/** The start: what the main process is told, and the buttons it shows. Null when the file opens. */
function start(): { cause: string; reason: string; buttons: string[] } | null {
  try {
    openDatabase(file).close();
    return null;
  } catch (error) {
    const { cause, reason } = companyFileProblem(error, true);
    return { cause, reason, buttons: damagedFileChoices(true, cause).choices };
  }
}

/** A page of the file overwritten, as a failing disk leaves one: the first page of this table. */
function breakTable(table: string): void {
  let at = 0;
  let size = 0;
  change((raw) => {
    raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    at = Number((raw.prepare('SELECT rootpage FROM sqlite_master WHERE name = ?').get(table) as { rootpage: number }).rootpage);
    size = Number((raw.prepare('PRAGMA page_size').get() as { page_size: number }).page_size);
  });
  const fd = openSync(file, 'r+');
  try { writeSync(fd, Buffer.alloc(size, 0xab), 0, size, (at - 1) * size); } finally { closeSync(fd); }
}

const entry = () => {
  let row: unknown;
  change((raw) => { row = { ...raw.prepare('SELECT e.number, e.status, SUM(l.debit) AS debit, SUM(l.credit) AS credit FROM entries e JOIN entry_lines l ON l.entry_id = e.id GROUP BY e.id').get() }; });
  return row;
};
const POSTED = { number: 'JV-1', status: 'approved', debit: 25_000, credit: 25_000 };

describe('a company file that could not be updated', () => {
  // the versions that rebuild a table: 3 meets books of 0.1.0 and 0.1.1, 5 those of 0.1.3 and 0.1.4
  it.each([[1, 2], [2, 3], [4, 5]])('from schema %i: version %i, which rebuilds a table, fails: whole, unchanged, and it opens once the cause is gone', (from, next) => {
    booksAt(from);
    // the rebuilt table's place is taken
    change((raw) => raw.exec(`CREATE VIEW entries_v${next} AS SELECT 1 AS id`));
    const before = contents();
    for (let i = 0; i < 2; i += 1) {
      const said = start();
      expect(said).toMatchObject({ cause: 'update', buttons: ['retry', 'quit'] });
      expect(said!.reason).toMatch(new RegExp(`^${next}: .*entries_v${next}`));
    }
    expect(contents()).toEqual(before);
    change((raw) => raw.exec(`DROP VIEW entries_v${next}`));
    expect(start()).toBeNull();
    expect(entry()).toEqual(POSTED);
  });

  it('says the same when a rebuilt table does not pass its check', () => {
    booksAt(2);
    // a line on an account that is not there: made with foreign keys off, found by the check after the rebuild
    change((raw) => {
      raw.exec('PRAGMA foreign_keys = OFF');
      raw.exec("INSERT INTO entries (id, type, date, description, currency, rate_x100, status, prepared_by, prepared_at, updated_at, cash_account) VALUES ('e2', 'receipt', '2026-01-03', '', 'IQD', 142000, 'draft', 'Las', 'x', 'x', '189')");
    });
    const before = contents();
    expect(start()).toMatchObject({ cause: 'update', buttons: ['retry', 'quit'] });
    expect(contents()).toEqual(before);
    change((raw) => raw.exec("DELETE FROM entries WHERE id = 'e2'"));
    expect(start()).toBeNull();
  });

  it.each([2, SCHEMA_VERSION - 1])('from schema %i: the defaults filled in after the versions fail, on the first try and on every later one', (from) => {
    booksAt(from);
    change((raw) => raw.exec("CREATE TRIGGER no_room BEFORE INSERT ON settings BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END"));
    // the second try finds the file at this version already: still not a damaged file
    for (let i = 0; i < 3; i += 1) expect(start()).toEqual({ cause: 'update', reason: `${SCHEMA_VERSION}: database or disk is full`, buttons: ['retry', 'quit'] });
    expect(entry()).toEqual(POSTED);
    change((raw) => raw.exec('DROP TRIGGER no_room'));
    expect(start()).toBeNull();
    expect(entry()).toEqual(POSTED);
  });

  it('that was at this version already: a failing step of the start is no damage either, and changes nothing', () => {
    expect(start()).toBeNull();
    // the search keys of an earlier 2.0, made again once by 2.0.2 and later without a new schema
    change((raw) => {
      raw.exec("UPDATE settings SET value = '1' WHERE key = 'search_fold'");
      raw.exec("CREATE TRIGGER held BEFORE UPDATE ON settings BEGIN SELECT RAISE(ABORT, 'database is locked'); END");
    });
    const before = contents();
    expect(start()).toEqual({ cause: 'update', reason: `${SCHEMA_VERSION}: database is locked`, buttons: ['retry', 'quit'] });
    expect(contents()).toEqual(before);
    change((raw) => raw.exec('DROP TRIGGER held'));
    expect(start()).toBeNull();
  });
});

describe('a company file that is damaged', () => {
  const DAMAGED = { cause: 'damaged', buttons: ['retry', 'aside', 'quit'] };

  it('is said to be, before an update too: a page that can’t be read, met while the copy is made', () => {
    booksAt(4);
    breakTable('entries');
    const said = start();
    expect(said).toMatchObject(DAMAGED);
    expect(said!.reason).toMatch(/malformed/);
  });

  it('is said to be at this version: a page that can’t be read, a table that is gone, a file that is no database', () => {
    expect(start()).toBeNull();
    breakTable('settings');
    expect(start()).toMatchObject(DAMAGED);

    rmSync(file);
    expect(start()).toBeNull();
    change((raw) => raw.exec('DROP TABLE settings'));
    expect(start()).toMatchObject({ ...DAMAGED, reason: 'no such table: settings' });

    rmSync(file);
    writeFileSync(file, 'this is no company file. '.repeat(400));
    expect(start()).toMatchObject({ ...DAMAGED, reason: 'file is not a database' });
  });

  it('is said to be when the disk can’t read a part of it, at this version and before an update; a write that fails is no damage', () => {
    const prepare = DatabaseSync.prototype.prepare;
    const exec = DatabaseSync.prototype.exec;
    // SQLite's own error for it: the same words for every kind, told apart by the extended code
    const io = (errcode: number) => Object.assign(new Error('disk I/O error'), { code: 'ERR_SQLITE_ERROR', errcode, errstr: 'disk I/O error' });
    const failing = (errcode: number) => {
      vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql: string) {
        if (/FROM brands ORDER BY/.test(sql)) throw io(errcode);
        return prepare.call(this, sql);
      });
      vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (this: DatabaseSync, sql: string) {
        if (/^VACUUM INTO/.test(sql)) throw io(errcode);
        return exec.call(this, sql);
      });
    };
    try {
      expect(start()).toBeNull();
      change((raw) => raw.exec("UPDATE settings SET value = '1' WHERE key = 'search_fold'"));
      for (const read of [266, 522]) {
        failing(read);
        expect(start()).toEqual({ ...DAMAGED, reason: 'disk I/O error' });
        vi.restoreAllMocks();
      }
      failing(778); // a write that failed
      expect(start()).toEqual({ cause: 'update', reason: `${SCHEMA_VERSION}: disk I/O error`, buttons: ['retry', 'quit'] });
      vi.restoreAllMocks();
      expect(start()).toBeNull();

      rmSync(file);
      booksAt(4);
      failing(266);
      expect(start()).toEqual({ ...DAMAGED, reason: 'disk I/O error' });
      vi.restoreAllMocks();
      failing(778);
      expect(start()).toMatchObject({ cause: 'update_copy' });
    } finally {
      vi.restoreAllMocks();
    }
    expect(start()).toBeNull();
  });
});
