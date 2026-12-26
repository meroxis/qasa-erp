import type { Db } from './db.ts';

export interface AuditRow {
  id: number;
  at: string;
  user: string;
  action: string;
  entity: string;
  entityId: string | null;
  details: unknown;
}

export function audit(db: Db, user: string, action: string, entity: string, entityId: string | null, details?: unknown): void {
  db.prepare('INSERT INTO audit_log (at, user, action, entity, entity_id, details) VALUES (?, ?, ?, ?, ?, ?)')
    .run(new Date().toISOString(), user, action, entity, entityId, details === undefined ? null : JSON.stringify(details));
}

/** Work that saves itself again and again (a count, an open order): saves that follow one another are one entry in this time. */
const WORK_NOTE_MS = 15 * 60_000;
const workNoted = new WeakMap<Db, string>();

/**
 * The log says that something was worked on: it is what tells that the books changed since the last backup (closing the
 * app asks, or makes one). Left out only while the newest entry is this very one, written since the app was opened and
 * less than a quarter of an hour ago: after a backup, or anything else, the next save writes one again.
 */
export function auditWork(db: Db, user: string, entity: string, id: string): void {
  const key = `${entity}|${id}|${user}`;
  if (workNoted.get(db) === key) {
    const last = db.prepare('SELECT at, user, action, entity, entity_id FROM audit_log ORDER BY id DESC LIMIT 1').get() as
      { at: string; user: string; action: string; entity: string; entity_id: string | null } | undefined;
    const age = last ? Date.now() - Date.parse(last.at) : NaN;
    if (last && last.entity === entity && last.action === 'save' && last.entity_id === id && last.user === user && age >= 0 && age < WORK_NOTE_MS) return;
  }
  audit(db, user, 'save', entity, id);
  workNoted.set(db, key);
}

/**
 * Entries that record no change to the books: a sign-in, a refused one, a refused recovery or start-over, and a backup
 * that was made. A changed password, a new recovery code and every other action count as changes worth a backup.
 */
export const NOT_BOOK_CHANGES = ['login', 'login_failed', 'login_over_limit', 'recovery_failed', 'start_over_refused', 'backup'] as const;

/**
 * What the app writes in the log for itself about the PC's plan: the day it was used, its first day, its registration
 * and the start of the free month. One of these comes on every day the app is opened on an unregistered PC, with
 * nothing entered, so none of them says that the books changed.
 */
export const PLAN_ENTRIES = ['free_registration', 'trial'] as const;

/**
 * The last change to the books: the newest entry that is none of the above, or null. "Back up before closing?" asks by
 * it, and so does the Pro module's automatic backup at closing.
 */
export function lastBookChange(db: { prepare(sql: string): { get(...params: string[]): unknown } }): { id: number; at: string } | null {
  const row = db.prepare(`SELECT id, at FROM audit_log WHERE action NOT IN (${NOT_BOOK_CHANGES.map(() => '?').join(', ')})
    AND entity NOT IN (${PLAN_ENTRIES.map(() => '?').join(', ')}) ORDER BY id DESC LIMIT 1`)
    .get(...NOT_BOOK_CHANGES, ...PLAN_ENTRIES) as { id: number; at: string } | undefined;
  return row ? { id: Number(row.id), at: row.at } : null;
}

export function listAudit(db: Db, limit = 200): AuditRow[] {
  const rows = db.prepare('SELECT id, at, user, action, entity, entity_id, details FROM audit_log ORDER BY id DESC LIMIT ?').all(limit) as {
    id: number; at: string; user: string; action: string; entity: string; entity_id: string | null; details: string | null;
  }[];
  return rows.map((r) => ({ id: r.id, at: r.at, user: r.user, action: r.action, entity: r.entity, entityId: r.entity_id, details: r.details ? JSON.parse(r.details) : null }));
}
