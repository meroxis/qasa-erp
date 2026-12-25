import { existsSync, rmSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { isMysql, type Db } from './db.ts';

/**
 * A backup made while people sell. SQLite's VACUUM INTO on the server's own connection copies the whole company file
 * in one go, and the check of the copy (PRAGMA integrity_check) reads all of it again: on the one thread that answers
 * every till, so for those seconds (two for a 150 MB file, more for a bigger one) no sale was answered, and a till that
 * waits longer than its patience keeps the sale for later. Here both run beside the server, on a thread of their own
 * with a connection of its own that only reads: the copy is still one moment's state (everything saved before it
 * began, work still in the write-ahead log included; a reader never sees half a sale), and the tills go on selling.
 *
 * Whatever goes wrong beside the server (no thread, a file that can't be opened a second time), the work is done the
 * way it always was, on the server's own connection: slower for the tills, never a backup less.
 */

/** What the thread runs: plain JavaScript in a text, so it needs no file of its own in the packed app. */
const BESIDE = `
const { parentPort, workerData } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(workerData.file, { readOnly: true });
let out;
try {
  if (workerData.job === 'copy') {
    db.exec("VACUUM INTO '" + String(workerData.target).replace(/'/g, "''") + "'");
    out = { copied: true };
  } else {
    out = { integrity: (db.prepare('PRAGMA integrity_check').get() || {}).integrity_check };
    out.tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name);
    out.version = out.tables.includes('schema_version') ? (db.prepare('SELECT version FROM schema_version').get() || {}).version : undefined;
  }
} finally {
  db.close();
}
parentPort.postMessage(out);
`;

type Job = { job: 'copy'; file: string; target: string } | { job: 'facts'; file: string };

function beside<T>(job: Job): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const end = (fn: () => void) => { if (!done) { done = true; fn(); } };
    let worker: Worker;
    try {
      worker = new Worker(BESIDE, { eval: true, workerData: job });
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    worker.once('message', (out: T) => end(() => resolve(out)));
    worker.once('error', (error) => end(() => reject(error)));
    worker.once('exit', (code) => end(() => reject(new Error(`the copying thread stopped (${code})`))));
  });
}

/** The file a connection is on, when it is a company file (not a database in memory, not a database server). */
function fileOf(db: Db): string | null {
  if (isMysql(db)) return null;
  const location = (db as { location?: () => string | null }).location;
  if (typeof location !== 'function') return null;
  try {
    const file = location.call(db);
    return typeof file === 'string' && file !== '' && file !== ':memory:' ? file : null;
  } catch {
    return null;
  }
}

/** Test hook: counts the copies and checks made on the server's own connection because the thread could not. */
export const snapshotCounts = { beside: 0, inline: 0 };

/**
 * A whole copy of the company file in `target` (which must not exist), as it is at this moment. Beside the server
 * when the company is a file; on the server's own connection otherwise, or when that fails. Not for a company on a
 * database server (the caller copies its rows: db-copy.ts).
 */
export async function snapshotCompanyFile(db: Db, target: string): Promise<void> {
  if (isMysql(db)) throw new Error('a database server has no company file to copy');
  const file = fileOf(db);
  // a file that is there already is never written over, and never removed: the copy below refuses it, as it always did
  if (file && !existsSync(target)) {
    try {
      await beside<{ copied: true }>({ job: 'copy', file, target });
      snapshotCounts.beside += 1;
      return;
    } catch {
      // half a copy (this try's own: nothing was there before) is no copy: the one below starts from nothing
      rmSync(target, { force: true });
    }
  }
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  snapshotCounts.inline += 1;
}

/** What a check of a company file reads: SQLite's own verdict, its tables and its schema version. */
export interface FileFacts { integrity: string | undefined; tables: string[]; version: number | undefined }

/**
 * A company file's soundness, read beside the server (the check reads the whole file). Null when it could not be
 * read there: the caller then reads it itself, as it always did.
 */
export async function fileFactsBeside(file: string): Promise<FileFacts | null> {
  try {
    const facts = await beside<FileFacts>({ job: 'facts', file });
    if (!facts || !Array.isArray(facts.tables)) return null;
    return { integrity: typeof facts.integrity === 'string' ? facts.integrity : undefined, tables: facts.tables.map(String), version: typeof facts.version === 'number' ? facts.version : undefined };
  } catch {
    return null;
  }
}
