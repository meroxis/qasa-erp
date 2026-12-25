import type { Db, DbStatement } from './db.ts';

/**
 * Two savings for a busy office server, on the company file's own connection (SQLite; a database server has neither):
 *
 * 1. Each statement is compiled once and kept (the app asks for the same few hundred statements at every request: a
 *    till sale alone compiled several hundred, bench: 15 tills selling). A kept statement is the one the database
 *    would have made again from the same text, so nothing it answers changes.
 *
 * 2. Which tables may have changed, for the few things worth remembering between requests (the item search's folded
 *    words). Every statement run on this connection that is not plainly a read counts as a change of the table it
 *    names, and of every table a foreign key lets it reach (ON DELETE CASCADE, SET NULL); one whose table can't be read
 *    from its text, anything run through exec() that is not BEGIN or COMMIT, a ROLLBACK (what was read inside the
 *    transaction is no longer true) and a table with a trigger that writes count as a change of every table. Changes
 *    made by another connection are seen through PRAGMA data_version. So a stamp that has not moved means no row of
 *    those tables changed; a stamp may move without a change (a statement that matched no row), which only costs the
 *    reader its memory.
 */

/** Statements kept per connection (the app has about 1,500 distinct ones; lists of ids make more, the oldest go). */
const KEPT_STATEMENTS = 600;
/** A longer text is a list of several hundred ids, different each time: not worth keeping. */
const KEPT_SQL_LENGTH = 4000;

interface Tracker {
  kept: Map<string, DbStatement>;
  /** changes of one table, by its name in lower case */
  tables: Map<string, number>;
  /** changes that may have touched any table */
  all: number;
  /** for each table, the tables a change of it can reach (itself included); null: every table. Read once from the schema. */
  reach: Map<string, readonly string[] | null> | null;
  dataVersion: DbStatement | null;
  rawPrepare: (sql: string) => DbStatement;
}

const TRACKERS = new WeakMap<Db, Tracker>();

const READ = /^\s*(?:SELECT|EXPLAIN)\b/i;
const READ_PRAGMA = /^\s*PRAGMA\s+[\w.]+\s*(?:\(\s*["'`]?[\w.]+["'`]?\s*\))?\s*;?\s*$/i;
const WITH = /^\s*WITH\b/i;
const WRITES_INSIDE = /\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|REPLACE\s+INTO|UPDATE\s+(?:OR\s+\w+\s+)?["`[]?\w+["`\]]?\s+SET|DELETE\s+FROM)\b/i;
const WRITE = /^\s*(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+(?:"(\w+)"|`(\w+)`|\[(\w+)\]|(\w+))/i;
/** exec() of these changes no row and no table's shape (a ROLLBACK is not one of them: see above) */
const TRANSACTION_CONTROL = /^\s*(?:BEGIN(?:\s+(?:IMMEDIATE|DEFERRED|EXCLUSIVE))?(?:\s+TRANSACTION)?|COMMIT|END(?:\s+TRANSACTION)?)\s*;?\s*$/i;
const ROLLBACK = /^\s*ROLLBACK\s*;?\s*$/i;

/**
 * What a statement may change, from its text: null when it only reads, a table's name (lower case) when it writes
 * that table, '*' when it can't be told. Anything not recognised is '*': wrong only towards forgetting too much.
 */
export function writeTarget(sql: string): string | null {
  if (READ.test(sql)) return null;
  if (READ_PRAGMA.test(sql)) return null;
  if (WITH.test(sql)) return WRITES_INSIDE.test(sql) ? '*' : null;
  const m = WRITE.exec(sql);
  const table = m ? (m[1] ?? m[2] ?? m[3] ?? m[4]) : undefined;
  return table ? table.toLowerCase() : '*';
}

/** The tables each table's changes can reach through foreign-key actions, and null for a table whose trigger writes. */
function readReach(t: Tracker): Map<string, readonly string[] | null> {
  const names = (t.rawPrepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name.toLowerCase());
  // parent → the children an action on the parent changes
  const children = new Map<string, Set<string>>();
  for (const child of names) {
    for (const fk of t.rawPrepare(`PRAGMA foreign_key_list("${child.replace(/"/g, '""')}")`).all() as { table: string; on_update: string; on_delete: string }[]) {
      // NO ACTION and RESTRICT refuse the change of the parent: only the actions that change the child's rows count
      const refuses = (action: string) => action === 'NO ACTION' || action === 'RESTRICT';
      if (refuses(String(fk.on_update)) && refuses(String(fk.on_delete))) continue;
      const parent = String(fk.table).toLowerCase();
      (children.get(parent) ?? children.set(parent, new Set()).get(parent)!).add(child);
    }
  }
  // a trigger that writes rows could change any table when its own is written
  const writers = new Set<string>();
  for (const trigger of t.rawPrepare("SELECT tbl_name, sql FROM sqlite_master WHERE type = 'trigger'").all() as { tbl_name: string; sql: string | null }[]) {
    const body = String(trigger.sql ?? '').replace(/^[\s\S]*?\bBEGIN\b/i, '');
    if (WRITES_INSIDE.test(body)) writers.add(String(trigger.tbl_name).toLowerCase());
  }
  const reach = new Map<string, readonly string[] | null>();
  for (const name of names) {
    const seen = new Set<string>([name]);
    const queue = [name];
    let any = false;
    while (queue.length) {
      const at = queue.pop()!;
      if (writers.has(at)) { any = true; break; }
      for (const child of children.get(at) ?? []) if (!seen.has(child)) { seen.add(child); queue.push(child); }
    }
    reach.set(name, any ? null : [...seen]);
  }
  return reach;
}

function changed(t: Tracker, target: string): void {
  if (target === '*') { t.all += 1; return; }
  t.reach ??= readReach(t);
  const reach = t.reach.get(target);
  // a table the schema does not know (made since it was read): every table
  if (!reach) { t.all += 1; return; }
  for (const name of reach) t.tables.set(name, (t.tables.get(name) ?? 0) + 1);
}

/**
 * Keeps this connection's statements and follows its changes (openDatabase calls it once the file is at the current
 * schema). The connection is used as before: prepare() and exec() answer what they always did.
 */
export function trackConnection(db: Db): void {
  if (TRACKERS.has(db) || db.dialect === 'mysql') return;
  const rawPrepare = db.prepare.bind(db);
  const rawExec = db.exec.bind(db);
  const t: Tracker = { kept: new Map(), tables: new Map(), all: 0, reach: null, dataVersion: null, rawPrepare };
  TRACKERS.set(db, t);
  const followed = (raw: DbStatement, target: string): DbStatement => ({
    // counted before it runs: one that fails half way has still been counted
    run: (...params) => { changed(t, target); return raw.run(...params); },
    get: (...params) => { changed(t, target); return raw.get(...params); },
    all: (...params) => { changed(t, target); return raw.all(...params); }
  });
  db.prepare = (sql: string): DbStatement => {
    const kept = t.kept.get(sql);
    if (kept) {
      // the ones in use stay: the oldest unused go first
      t.kept.delete(sql);
      t.kept.set(sql, kept);
      return kept;
    }
    const raw = rawPrepare(sql);
    const target = writeTarget(sql);
    const statement = target === null ? raw : followed(raw, target);
    if (sql.length <= KEPT_SQL_LENGTH) {
      t.kept.set(sql, statement);
      if (t.kept.size > KEPT_STATEMENTS) t.kept.delete(t.kept.keys().next().value as string);
    }
    return statement;
  };
  db.exec = (sql: string): void => {
    if (!TRANSACTION_CONTROL.test(sql)) {
      t.all += 1;
      if (!ROLLBACK.test(sql)) {
        // it may have changed the tables themselves: nothing compiled or read from the schema before is kept
        t.kept.clear();
        t.reach = null;
        t.dataVersion = null;
      }
    }
    rawExec(sql);
  };
}

/**
 * A text that is the same as last time only when no row of `tables` changed in between (see the top of this file);
 * null when this database's changes are not followed (a database server, the website demo): remember nothing then.
 */
export function tablesStamp(db: Db, tables: readonly string[]): string | null {
  const t = TRACKERS.get(db);
  if (!t) return null;
  t.dataVersion ??= t.rawPrepare('PRAGMA data_version');
  const others = (t.dataVersion.get() as { data_version: number | bigint } | undefined)?.data_version;
  if (others === undefined) return null;
  let stamp = `${others}:${t.all}`;
  for (const name of tables) stamp += `:${t.tables.get(name.toLowerCase()) ?? 0}`;
  return stamp;
}

/** How many statements this connection keeps (tests). */
export function keptStatements(db: Db): number {
  return TRACKERS.get(db)?.kept.size ?? 0;
}
