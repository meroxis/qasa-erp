/**
 * The server process: Qasa ERP's API server, the company database and the Pro module, in an Electron utilityProcess
 * of its own. Heavy work (a big report, an import, a backup, the year-end) runs here, so the window (the main
 * process) never stops answering. The main process starts it (main.ts), asks it to start the server ('init'), and
 * answers what only it can do: dialogs, pickers, restarting the app (bridge.ts).
 */
import { appendFileSync, closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { extname, isAbsolute, join, normalize, sep } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp, configureLicensing, configureVerifyKeyVault, configureViewOnly, lastBookChange, openDatabase, planStatus, saveFreeRegistrationDays, startUsagePings, type Db, type ViewOnlyReason } from '@qasa/server';
import { companyDirOf, isCompanyId, MAIN_COMPANY, readRegistry, rememberNo, viewOnlyReason, writeRegistry } from './companies.ts';
import { companyApi, takeNewerLicence } from './company-api.ts';
import { handleRecoverRequest, recoverableAdmins } from './recover.ts';
import { startOver } from './start-over.ts';
import { closeAskNeeded } from './close-backup.ts';
import { Bridge, type Carrier } from './bridge.ts';
import { makeSecretBox, type SecretBox } from './secrets.ts';
import type { DatabaseStartContext, ProContext, RestartOptions } from './pro-types.ts';
// the official builds include the Pro module; public builds get pro-none.ts (see build.mjs)
import { proModule } from '@qasa/pro-module';

/** What the main process tells the server process at the start. */
export interface ServerInit {
  userDataDir: string;
  documentsDir: string;
  /** %LOCALAPPDATA%\Qasa ERP\Backups: backups while the default folder is synced and there is no backup password. */
  localBackupDir?: string;
  /**
   * 1.2: %LOCALAPPDATA%\Qasa ERP, a second place (outside the app's own folder) that keeps this PC's trial record, so
   * deleting one copy never gives a new free month (deleting every copy still does: both are the user's own files).
   */
  localDataDir?: string;
  /**
   * %PROGRAMDATA%\Qasa ERP: a third place for this PC's records, which every Windows user of the PC and a new data
   * folder find (activation.ts sharedDirs). Only ever evidence, with the limits written there.
   */
  sharedDataDirs?: string[];
  appVersion: string;
  /** The key the window's cookie holds: only that window may use this server. */
  sessionKey: string;
  /** The key of the server process's secrets (secrets.ts), or null when Windows can't protect one. */
  secretsKey: string | null;
  /** Where the licence addon is (resources\qasa_licence.node in the installed app). */
  resourcesPath: string;
  fromStore: boolean;
  /** The company to open (companies.ts): 'main' (the app's own folder) or another company's id. */
  companyId?: string;
}

export const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer'
};

const WEB_DIR = join(__dirname, 'web');
const DEFAULT_PORT = 47417;
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon', '.json': 'application/json',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.wasm': 'application/wasm'
};
/** Only plain file names of the data folder (the Pro module names them). */
const SAFE_NAME = /^qasa-[\w.-]{1,80}\.sqlite$/;

let init: ServerInit | null = null;
let secrets: SecretBox | null = null;
let server: FastifyInstance | null = null;
let db: Db | null = null;
let pings: { stop(): void } | null = null;
let stopping: Promise<void> | null = null;

const cfg = (): ServerInit => {
  if (!init) throw new Error('the server process has not been started');
  return init;
};
/** The company open now: its id, and its folder (the app's own folder for the first company). */
const companyId = () => (isCompanyId(cfg().companyId) ? cfg().companyId! : MAIN_COMPANY);
const companyDir = () => companyDirOf(cfg().userDataDir, companyId());
const dataDir = () => join(companyDir(), 'data');

/** %APPDATA%\Qasa ERP\logs\server.log (main.log is the window process's). */
export function log(...parts: unknown[]): void {
  const line = `${new Date().toISOString()} ${parts.map((p) => (p instanceof Error ? p.stack ?? p.message : String(p))).join(' ')}`;
  try { console.log(line); } catch { /* no console in the installed app */ }
  if (!init) return;
  try {
    const dir = join(init.userDataDir, 'logs');
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, 'server.log'), line + '\n');
  } catch { /* logging must never stop the server */ }
}

// ——— the port (the same per installation, so the window keeps its saved settings) ———

const portFile = () => join(cfg().userDataDir, 'port.json');

function isFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, '127.0.0.1');
  });
}

async function choosePort(): Promise<number> {
  let saved = DEFAULT_PORT;
  try { saved = Number(JSON.parse(readFileSync(portFile(), 'utf8')).port) || DEFAULT_PORT; } catch { /* first run */ }
  if (await isFree(saved)) return saved;
  for (let port = 47418; port < 47500; port += 1) {
    if (await isFree(port)) {
      try { writeFileSync(portFile(), JSON.stringify({ port })); } catch { /* keep going */ }
      return port;
    }
  }
  return 0;
}

// ——— company files ———

const protectSecret = (plain: string) => secrets!.protect(plain);
const revealSecret = (stored: string) => secrets!.reveal(stored);

/**
 * The database worker for a company database on a server (built into dist/ with Pro). It runs from its text: a
 * worker thread can't load its script from inside the app's package, but reading the text works.
 */
function workerSource(): { code: string } {
  return { code: readFileSync(join(__dirname, 'db-worker.cjs'), 'utf8') };
}

function startContext(): DatabaseStartContext {
  // the Pro module keeps each company's own settings (backups, database server, office network) in its folder
  return { userDataDir: companyDir(), dataDir: dataDir(), get workerSource() { return workerSource(); }, revealSecret, log };
}

const stampNow = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');

/** Renames a file (renameSync; tests pass one that fails, as a -wal file locked by another program does). */
export type Rename = (from: string, to: string) => void;
const COMPANY_FILE_PARTS = ['', '-wal', '-shm'] as const;

/**
 * Moves a company file (with SQLite's -wal and -shm files) to another name, all or nothing: when one of them can't
 * be moved (a -wal file locked by another program), the ones already moved are moved back, last first, before the
 * error is thrown. A file that can't even be moved back stays under the new name, never deleted.
 */
function moveCompanyFile(from: string, to: string, rename: Rename = renameSync): void {
  const moved: string[] = [];
  try {
    for (const suffix of COMPANY_FILE_PARTS) {
      if (!existsSync(from + suffix)) continue;
      rename(from + suffix, to + suffix);
      moved.push(suffix);
    }
  } catch (error) {
    for (const suffix of moved.reverse()) {
      try { rename(to + suffix, from + suffix); } catch { /* kept under the new name; the caller looks at what is where */ }
    }
    throw error;
  }
}

/**
 * A restore that failed and could not put the company file back: `keptAside` is the name it is kept under in the data
 * folder (with its -wal and -shm), so the app says so instead of "nothing changed", and puts it back at the next start.
 */
export interface StrandedRestore extends Error { keptAside: string }
export const keptAsideOf = (error: unknown): string | null =>
  error && typeof error === 'object' && typeof (error as Partial<StrandedRestore>).keptAside === 'string' ? (error as StrandedRestore).keptAside : null;

/** The note a failed restore leaves when the company file could not be put back: the next start puts it back. */
const PUT_BACK_NOTE = 'restore-put-back.json';
const ASIDE_NAME = /^qasa-before-(?:restore|start-over)-[\d-]{1,40}\.sqlite$/;

/**
 * Puts a copy of `file` in place of the data folder's company file. The copy is made and flushed to disk under a
 * temporary name first, so a copy that fails (a USB disk pulled out, a full disk, a locked file) leaves the company
 * file exactly as it was. Only then is the company file (with its -wal and -shm) moved aside as
 * qasa-before-restore-<stamp>.sqlite (never deleted) and the copy renamed into its place. Moving it aside is all or
 * nothing, and when any step fails every file moved is moved back (last first) before the error is thrown. In the
 * rare case that a file can't be moved back either, the error carries `keptAside` (and a note for the next start).
 */
export function swapInCompanyFile(dir: string, file: string, stamp: string, rename: Rename = renameSync, why: 'restore' | 'start-over' = 'restore'): void {
  const live = join(dir, 'qasa.sqlite');
  const incoming = live + '.restoring';
  rmSync(incoming, { force: true });
  try {
    copyFileSync(file, incoming);
    const fd = openSync(incoming, 'r+');
    try { fsyncSync(fd); } finally { closeSync(fd); }
  } catch (error) {
    rmSync(incoming, { force: true });
    throw error;
  }
  const name = `qasa-before-${why}-${stamp}.sqlite`;
  const aside = join(dir, name);
  try {
    moveCompanyFile(live, aside, rename);
    rename(incoming, live);
  } catch (error) {
    rmSync(incoming, { force: true });
    // the copy is not in place: whatever of the company file is still aside goes back (moveCompanyFile already tried)
    try { putBackParts(aside, live, rename); } catch { /* checked just below */ }
    if (COMPANY_FILE_PARTS.some((s) => existsSync(aside + s))) {
      // still (partly) aside: say so, and leave a note so the next start puts it back
      try { writeFileSync(join(dir, PUT_BACK_NOTE), JSON.stringify({ aside: name })); } catch { /* the message still tells */ }
      throw Object.assign(error instanceof Error ? error : new Error(String(error)), { keptAside: name });
    }
    throw error;
  }
}

/**
 * At the start, after a restore that could not put the company file back (swapInCompanyFile): moves it back from
 * where it was kept, before the company file is opened (so no empty company is made in its place). Returns the name
 * it came back from, or null when there was nothing to do; throws when it still can't be moved (nothing is opened).
 */
export function putBackCompanyFile(dir: string, rename: Rename = renameSync): string | null {
  const note = join(dir, PUT_BACK_NOTE);
  if (!existsSync(note)) return null;
  let name = '';
  try { name = String((JSON.parse(readFileSync(note, 'utf8')) as { aside?: unknown }).aside ?? ''); } catch { /* checked below */ }
  const live = join(dir, 'qasa.sqlite');
  const aside = join(dir, name);
  if (!ASIDE_NAME.test(name) || !COMPANY_FILE_PARTS.some((s) => existsSync(aside + s))) {
    rmSync(note, { force: true });
    return null;
  }
  putBackParts(aside, live, rename);
  rmSync(note, { force: true });
  return name;
}

/**
 * Moves each part of a company file kept aside (the file, its -wal, its -shm) back to the company file's name, last
 * first. A part whose place is taken is never overwritten: that is an error, and the part stays aside.
 */
function putBackParts(aside: string, live: string, rename: Rename): void {
  for (const s of [...COMPANY_FILE_PARTS].reverse()) {
    if (!existsSync(aside + s)) continue;
    if (existsSync(live + s)) throw new Error(`${live + s} is in the way of ${aside + s}`);
    rename(aside + s, live + s);
  }
}

/**
 * Before a restart on a database server: the company file is kept aside under `name` in the data folder. When it can't
 * be moved (another program holds it open: Windows then refuses the rename), it stays where it is, whole
 * (moveCompanyFile is all or nothing), and false is the answer: the app must still restart, on the server its
 * settings already name, and never stay open with its own server stopped.
 */
export function setAsideCompanyFile(dir: string, name: string, say: (...args: unknown[]) => void, rename: Rename = renameSync): boolean {
  if (!SAFE_NAME.test(name)) return false;
  try {
    moveCompanyFile(join(dir, 'qasa.sqlite'), join(dir, name), rename);
    return true;
  } catch (error) {
    say('the company file could not be kept aside as', name, 'and stays as qasa.sqlite:', error);
    return false;
  }
}

/** Makes a file of the data folder the company file; a company file already there is kept aside, never deleted. */
function placeCompanyFile(name: string): void {
  if (!SAFE_NAME.test(name)) throw new Error(`not a company file name: ${name}`);
  const live = join(dataDir(), 'qasa.sqlite');
  if (existsSync(live)) moveCompanyFile(live, join(dataDir(), `qasa-before-${stampNow()}.sqlite`));
  moveCompanyFile(join(dataDir(), name), live);
}

/**
 * What the main process is told when the company file can't be opened at the start. `cause` tells a file that is
 * damaged (or not a company file) from one that is fine but could not be updated, because the copy kept before a
 * schema update could not be written (a full disk, no access), or because a version of the update could not be
 * applied (`update`: the file is as it was before that version). Neither must ever be set aside as damaged: the books
 * in it are fine, and an empty company in their place would look like lost books.
 */
export function companyFileProblem(error: unknown, main: boolean): { main: boolean; reason: string; cause: 'update_copy' | 'update' | 'damaged' } {
  const e = error as { code?: unknown; details?: { reason?: unknown; version?: unknown } | null } | null;
  if (e && e.code === 'update_copy_failed') {
    return { main, reason: String(e.details?.reason ?? '').slice(0, 200), cause: 'update_copy' };
  }
  if (e && e.code === 'update_failed') {
    const version = Number(e.details?.version);
    return { main, reason: `${Number.isFinite(version) ? `${version}: ` : ''}${String(e.details?.reason ?? '')}`.slice(0, 200), cause: 'update' };
  }
  return { main, reason: error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200), cause: 'damaged' };
}

/**
 * The company database: the company file, or (Pro) the company's MariaDB/MySQL server. When the server can't be
 * used, the main process asks the admin: try again, go back to the company file kept aside, or quit (it then ends the
 * app, this process included).
 */
async function openCompanyDatabase(bridge: Bridge): Promise<Db> {
  const file = join(dataDir(), 'qasa.sqlite');
  for (;;) {
    try {
      return proModule?.openDatabase?.(startContext()) ?? openDatabase(file);
    } catch (error) {
      const problem = error as { code?: string; host?: string; database?: string; localCopy?: { file: string; since: string } | null; details?: unknown };
      if (problem.code === 'database_newer') {
        // the main process says so and quits: this waits for the end
        await bridge.call('newerBooks', [problem.details ?? null], { timeoutMs: 0 });
        return new Promise<never>(() => {});
      }
      if (typeof problem.host !== 'string') {
        // the company file itself can't be opened (damaged, or not a company file): never a raw error and a quit,
        // because restoring a backup is exactly what this needs. A file that is fine but had no room for its copy
        // before an update, or that a version of the update could not be applied to, is said so, and is never set
        // aside (companyFileProblem).
        const fileProblem = companyFileProblem(error, companyId() === MAIN_COMPANY);
        const choice = await bridge.call<'retry' | 'aside' | 'first' | 'quit'>('dbDamaged', [fileProblem], { timeoutMs: 0 });
        if (choice === 'aside' && fileProblem.cause === 'damaged') {
          // kept, never deleted; an empty company opens so Settings → Backups can restore a copy over it
          const aside = join(dataDir(), `qasa-damaged-${stampNow()}.sqlite`);
          moveCompanyFile(file, aside);
          log('the company file could not be opened and was set aside as', aside, error);
        } else if (choice === 'first' && companyId() !== MAIN_COMPANY) {
          writeRegistry(cfg().userDataDir, { ...readRegistry(cfg().userDataDir), current: MAIN_COMPANY });
          await bridge.call('relaunch', [], { timeoutMs: 0 });
          return new Promise<never>(() => {});
        } else if (choice === 'quit') {
          return new Promise<never>(() => {});
        }
        continue;
      }
      if (!proModule?.openDatabase) throw error;
      const choice = await bridge.call<'retry' | 'local' | 'quit'>('dbProblem', [{
        code: problem.code ?? '', host: problem.host, database: problem.database ?? '', localCopy: problem.localCopy ?? null
      }], { timeoutMs: 0 });
      if (choice === 'local' && problem.localCopy) {
        const name = proModule.useLocalCopyInstead?.(startContext());
        if (name) placeCompanyFile(name);
      } else if (choice === 'quit') {
        return new Promise<never>(() => {});
      }
    }
  }
}

/** The app's screens come from the same server as the API, so /api is same-origin (here and on the office network). */
function serveWeb(target: FastifyInstance): void {
  target.setNotFoundHandler((req, reply) => {
    const path = decodeURIComponent((req.url.split('?')[0] ?? '/'));
    if (req.method !== 'GET' || path.startsWith('/api/')) return reply.status(404).send({ error: 'not_found', details: null });
    const file = normalize(join(WEB_DIR, path === '/' ? 'index.html' : path));
    const safe = file.startsWith(WEB_DIR + sep) || file === join(WEB_DIR, 'index.html');
    let target = join(WEB_DIR, 'index.html');
    try {
      if (safe && statSync(file).isFile()) target = file;
    } catch { /* unknown path: the app's own router handles it */ }
    return reply
      .header('content-type', TYPES[extname(target)] ?? 'application/octet-stream')
      .header('cache-control', target.endsWith('index.html') ? 'no-cache' : 'public, max-age=31536000, immutable')
      .send(readFileSync(target));
  });
}

/**
 * The folders that keep this PC's trial record (activation.ts): the app's own data folder, then %LOCALAPPDATA%\Qasa ERP
 * when the main process gave it (and it is another folder).
 */
export function trialMarkerDirs(given: Pick<ServerInit, 'userDataDir' | 'localDataDir'>): string[] {
  const dirs = [given.userDataDir];
  if (given.localDataDir && normalize(given.localDataDir).toLowerCase() !== normalize(given.userDataDir).toLowerCase()) dirs.push(given.localDataDir);
  return dirs;
}

/**
 * The folders of the whole PC that keep a copy of its records (%PROGRAMDATA%\Qasa ERP), as the main process gave
 * them: never one of the user's own two folders, and only full paths.
 */
export function sharedRecordDirs(given: Pick<ServerInit, 'userDataDir' | 'localDataDir' | 'sharedDataDirs'>): string[] {
  const own = trialMarkerDirs(given).map((dir) => normalize(dir).toLowerCase());
  return (given.sharedDataDirs ?? []).filter((dir) => typeof dir === 'string' && isAbsolute(dir) && !own.includes(normalize(dir).toLowerCase()));
}

/** Closes everything (the Pro module, the server, the database). Safe to call more than once. */
export function stopServer(): Promise<void> {
  stopping ??= (async () => {
    pings?.stop();
    try { await proModule?.stop?.(); } catch { /* stopping anyway */ }
    try { await server?.close(); } catch { /* already closed */ }
    // the running time counted since the last save (the Free plan's days of use) is written before the file closes
    try { if (db) saveFreeRegistrationDays(db); } catch { /* the next start counts on from the last save */ }
    try { db?.close(); } catch { /* already closed */ }
    server = null;
    db = null;
    pings = null;
  })();
  return stopping;
}

async function startServer(bridge: Bridge, given: ServerInit): Promise<string> {
  init = given;
  secrets = makeSecretBox(given.secretsKey, given.userDataDir);
  // the invoice QR signing key is kept protected for this Windows user, like the other secrets (desktop-sec-6); when
  // Windows can't protect a key here it is kept as before, so printing QR codes keeps working
  configureVerifyKeyVault(given.secretsKey && /^[0-9a-f]{64}$/.test(given.secretsKey) ? { protect: protectSecret, reveal: revealSecret } : null);
  // the licence addon (Rust) sits next to app.asar; tell native-licence.ts where, whatever this process knows itself
  // always this file or none: a QASA_NATIVE_LICENCE set before the app started must never name what gets loaded
  const addon = join(given.resourcesPath, 'qasa_licence.node');
  if (existsSync(addon)) process.env.QASA_NATIVE_LICENCE = addon;
  else delete process.env.QASA_NATIVE_LICENCE;
  mkdirSync(dataDir(), { recursive: true });
  // a restore that could not put the company file back left it aside: back in place before anything opens (or makes)
  // one; when it still can't be moved, the server does not start rather than open an empty company in its place
  const putBack = putBackCompanyFile(dataDir());
  if (putBack) log('the company file kept aside by a failed restore is back in place:', putBack);
  db = await openCompanyDatabase(bridge);
  // paid plans need an activation for this PC (online once, then a check every few weeks); official builds (with the
  // Pro module) also check every licence in the Rust module shipped beside app.asar
  configureLicensing({ strict: true, dataDir: given.userDataDir, markerDirs: trialMarkerDirs(given).slice(1), sharedDirs: sharedRecordDirs(given), requireNative: !!proModule });
  // the licence is this PC's: a renewal or a fresh check-in made in another company counts here from the start, so this
  // company never comes up on Free (and past the company limit) only because it was not opened for weeks
  takeNewerLicence(db, given.userDataDir, companyId(), log);
  // a company past the plan's company limit (a licence ended, the free month over, or companies.json written by hand)
  // still opens, to be viewed: it refuses changes until the plan allows it again, and says so in a banner. It is never
  // swapped for another company at the start (people took that for lost records), and nothing is hidden or deleted.
  // Asked at each change: the check-in that brings the plan back lifts it without a restart (security review #10)
  // The Free plan's registration of this PC (free-registration.ts) works the same way, for the first company too: past
  // its deadline an unregistered PC's company is viewed, not changed, until the PC is registered (free, once). The
  // refusal then carries its own error, so the app says what to do and never blames the number of companies. Both
  // answers come from one reading of the plan, at each change.
  const open0 = db;
  // (while nothing is view only the answer is kept for a second: under load the plan is read once a second, not at
  // every change; a company that is view only is asked every time, so it works again at once)
  const viewOnly = rememberNo((): ViewOnlyReason => {
    try {
      return viewOnlyReason(readRegistry(given.userDataDir), companyId(), planStatus(open0));
    } catch {
      // the list or the plan can't be read just now: never a reason to refuse work
      return false;
    }
  }, 1000);
  configureViewOnly(viewOnly);
  const why = viewOnly();
  if (why === true) log('the company', companyId(), 'is past the plan\'s company limit: it opens to be viewed');
  else if (why) log('this PC is not registered for the Free plan and its time to register has passed: the company opens to be viewed');
  // the anonymous daily usage ping (Settings → Anonymous usage statistics; can be switched off)
  pings = startUsagePings(db, {
    dataDir: given.userDataDir, version: given.appVersion, os: process.platform === 'win32' ? 'windows' : process.platform,
    companies: () => readRegistry(given.userDataDir).list.length
  });
  const open = db;
  const companies = companyApi({
    db: open, userDataDir: given.userDataDir, currentId: companyId(), log,
    limit: () => planStatus(open).limits.companies,
    // (the banner of a company past the limit: the registration has its own, read from the plan)
    viewOnly: () => viewOnly() === true,
    makeCompanyFile: (file, prepare) => {
      const made = openDatabase(file);
      try { prepare(made); } finally { made.close(); }
    },
    chooseFolder: () => bridge.call<string | null>('chooseFolder', [], { timeoutMs: 0 }),
    switchTo: (id) => {
      void (async () => {
        await stopServer();
        await bridge.call('switchCompany', [id], { timeoutMs: 0 });
      })().catch((error: unknown) => log('could not open the other company:', error));
    }
  });
  server = buildApp(db, { extensions: [...(proModule?.apiExtensions ?? []), companies] });

  server.addHook('onRequest', async (req, reply) => {
    const cookies = (req.headers.cookie ?? '').split(';').map((c) => c.trim());
    if (!cookies.includes(`qasa_session=${given.sessionKey}`)) return reply.status(403).send({ error: 'forbidden', details: null });
  });
  server.addHook('onSend', async (_req, reply) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) reply.header(name, value);
  });
  serveWeb(server);

  /** Restarts the app, moving company files as the Pro module asks (moving to a database server and back). */
  const restart = async (options: RestartOptions = {}): Promise<void> => {
    await stopServer();
    if (options.setAsideCompanyFile) setAsideCompanyFile(dataDir(), options.setAsideCompanyFile, log);
    if (options.useCompanyFile) placeCompanyFile(options.useCompanyFile);
    await bridge.call('relaunch', [], { timeoutMs: 0 });
  };
  /**
   * Puts a (checked) backup in place of the company file and restarts. Nothing is deleted: the current file, with
   * its write-ahead log, is kept in the data folder as qasa-before-restore-<time>.sqlite.
   */
  const restoreDatabase = async (file: string): Promise<void> => {
    log('restoring the company file from', file);
    await stopServer();
    let failed: string | null = null;
    let keptAside: string | null = null;
    try {
      swapInCompanyFile(dataDir(), file, stampNow());
    } catch (error) {
      // no record of a restore that didn't happen, and the app still comes back
      failed = (error as NodeJS.ErrnoException).code ?? (error instanceof Error ? error.message : String(error));
      keptAside = keptAsideOf(error);
      if (keptAside) log('the restore did not happen, and the company file could not be put back; it is kept as', keptAside, 'and goes back at the next start:', error);
      else log('the restore did not happen; the company file is unchanged:', error);
      rmSync(join(companyDir(), 'restore-note.json'), { force: true });
    }
    await bridge.call('relaunch', [failed ? { restoreFailed: failed.slice(0, 200), ...(keptAside ? { keptAside } : {}) } : {}], { timeoutMs: 0 });
  };

  // the Pro module adds its routes now: a server takes no more once it listens
  const ctx: ProContext = {
    db, server, userDataDir: companyDir(), dataDir: dataDir(), appVersion: given.appVersion, serveWeb, securityHeaders: SECURITY_HEADERS, log,
    companyId: companyId(),
    documentsDir: given.documentsDir,
    ...(given.localBackupDir ? { localBackupDir: given.localBackupDir } : {}),
    get workerSource() { return workerSource(); },
    restart,
    // a person picks: no timeout
    chooseFolder: () => bridge.call<string | null>('chooseFolder', [], { timeoutMs: 0 }),
    chooseBackupFile: () => bridge.call<string | null>('chooseBackupFile', [], { timeoutMs: 0 }),
    restoreDatabase,
    protectSecret,
    revealSecret,
    resourcesPath: given.resourcesPath,
    trialMarkerDirs: trialMarkerDirs(given)
  };
  if (proModule) {
    log(`${proModule.name} ${proModule.version}`);
    try {
      proModule.register?.(ctx);
    } catch (error) {
      log('Pro module could not register:', error);
    }
  }

  await server.listen({ host: '127.0.0.1', port: await choosePort() });
  const address = server.server.address();
  if (!address || typeof address === 'string') throw new Error('The local server has no port');
  if (proModule) {
    try {
      await proModule.start?.(ctx);
    } catch (error) {
      log('Pro module did not start:', error);
    }
  }
  const url = `http://127.0.0.1:${address.port}`;
  log(`server ${given.appVersion}${given.fromStore ? ' (Microsoft Store)' : ''} on ${url}, company ${companyId()}, data in ${dataDir()}`);
  return url;
}

/**
 * Without the Pro module: a whole copy of the company file in the backup folder on this PC (the one no cloud service
 * syncs), written under a temporary name and renamed once it is all on the disk. Answers the copy's name.
 */
function plainCopy(name: string): string {
  if (!db) throw new Error('not ready');
  const folder = init?.localBackupDir ?? join(cfg().userDataDir, 'Backups');
  mkdirSync(folder, { recursive: true });
  const part = join(folder, name + '.part');
  rmSync(part, { force: true });
  db.exec(`VACUUM INTO '${part.replace(/'/g, "''")}'`);
  const fd = openSync(part, 'r+');
  try { fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(part, join(folder, name));
  return name;
}

// ——— 1.4: "Back up before closing?" (close-backup.ts in the main process asks; this process knows the books) ———

/** When the app itself last made a backup at closing for this company (kept beside its data). */
const closeAskRecord = () => join(companyDir(), 'close-ask-backup.json');
/** The copies made at closing without the Pro module: only the newest of this company stay. */
const CLOSE_COPIES_KEPT = 10;

function lastCloseAskBackup(): string | null {
  try {
    const at = (JSON.parse(readFileSync(closeAskRecord(), 'utf8')) as { at?: unknown }).at;
    return typeof at === 'string' && Number.isFinite(Date.parse(at)) ? at : null;
  } catch {
    return null;
  }
}

/** The books changed, and no backup was made since (nor today): closing asks. Any doubt answers false (closing is never held up). */
function closeAskIsNeeded(): boolean {
  if (!db) return false;
  // a sign-in, a backup and the app's own notes about the plan are no change to the books (the server's audit.ts)
  const lastChangeAt = lastBookChange(db)?.at ?? null;
  let fromPro: string | null = null;
  try { fromPro = proModule?.lastBackupAt?.() ?? null; } catch { fromPro = null; }
  const times = [lastCloseAskBackup(), typeof fromPro === 'string' ? fromPro : null].filter((v): v is string => !!v && Number.isFinite(Date.parse(v)));
  const lastBackupAt = times.length ? times.reduce((a, b) => (Date.parse(a) >= Date.parse(b) ? a : b)) : null;
  return closeAskNeeded({ lastChangeAt, lastBackupAt });
}

/** The backup "Back up and close" makes: the Pro module's normal one, else a whole copy on this PC. */
async function closeAskBackupNow(): Promise<string> {
  let name: string;
  if (proModule?.backupNow) {
    name = await proModule.backupNow();
  } else {
    const prefix = `Qasa-ERP-backup-${companyId()}-`;
    name = plainCopy(`${prefix}${stampNow()}.sqlite`);
    try {
      const folder = init?.localBackupDir ?? join(cfg().userDataDir, 'Backups');
      const old = readdirSync(folder).filter((f) => f.startsWith(prefix) && f.endsWith('.sqlite')).sort().reverse().slice(CLOSE_COPIES_KEPT);
      for (const f of old) rmSync(join(folder, f), { force: true });
    } catch (error) {
      log('older copies made at closing could not be removed:', error);
    }
  }
  try {
    writeFileSync(closeAskRecord() + '.tmp', JSON.stringify({ at: new Date().toISOString(), file: name }));
    renameSync(closeAskRecord() + '.tmp', closeAskRecord());
  } catch (error) {
    log('the backup made at closing could not be noted:', error);
  }
  return name;
}

/**
 * Start over with empty books on this PC's company (start-over.ts). The backup is the Pro module's normal one
 * (encrypted when a backup password is set); without the Pro module, a checked copy of the company file in the backup
 * folder on this PC. The old company file is kept aside, never deleted.
 */
function startOverHere(bridge: Bridge, request: unknown): Promise<unknown> {
  const stamp = stampNow();
  return startOver({
    db, dataDir: dataDir(), stamp, log,
    switcherName: readRegistry(cfg().userDataDir).list.find((c) => c.id === companyId())?.name ?? null,
    backup: async () => {
      if (proModule?.backupNow) return proModule.backupNow();
      return plainCopy(`Qasa-ERP-before-start-over-${stamp}.sqlite`);
    },
    swapAndRestart: async (fresh) => {
      await stopServer();
      let failed: string | null = null;
      let keptAside: string | null = null;
      try {
        swapInCompanyFile(dataDir(), fresh, stamp, renameSync, 'start-over');
      } catch (error) {
        failed = (error as NodeJS.ErrnoException).code ?? (error instanceof Error ? error.message : String(error));
        keptAside = keptAsideOf(error);
        log('start over: the empty company could not be put in place; the company file is', keptAside ? `kept as ${keptAside}` : 'unchanged', error);
      } finally {
        rmSync(fresh, { force: true });
        for (const s of ['-wal', '-shm']) rmSync(fresh + s, { force: true });
      }
      await bridge.call('relaunch', [failed ? { restoreFailed: failed.slice(0, 200), ...(keptAside ? { keptAside } : {}) } : {}], { timeoutMs: 0 });
    }
  }, request);
}

/** Wires a bridge to this process's own handlers: 'init' starts the server, 'stop' closes everything. */
export function serve(carrier: Carrier): Bridge {
  const bridge = new Bridge(carrier);
  bridge.handle('init', ((given: ServerInit) => startServer(bridge, given)) as never);
  bridge.handle('stop', (() => stopServer()) as never);
  // File → Reset admin password: only the main process can ask (no HTTP route takes a recovery code), see recover.ts
  bridge.handle('recoverAdmins', (() => recoverableAdmins(db)) as never);
  bridge.handle('recoverAdmin', ((request: unknown) => handleRecoverRequest(db, request)) as never);
  // Settings → Start over with empty books: only the main process can ask, for the app's own window (start-over.ts)
  bridge.handle('startOver', ((request: unknown) => startOverHere(bridge, request)) as never);
  // 1.1: the backup when the app closes (Settings → Backups, Pro): asked by the main process before it stops this one
  bridge.handle('closingBackupNeeded', (() => { try { return !!db && !!proModule?.closingBackupNeeded?.(); } catch { return false; } }) as never);
  bridge.handle('closingBackup', (async () => {
    if (!db || !proModule?.closingBackup) return { ok: false, error: 'unavailable' };
    try {
      return { ok: true, file: await proModule.closingBackup() };
    } catch (error) {
      log('the backup at closing failed:', error);
      return { ok: false, error: (error instanceof Error ? error.message : String(error)).slice(0, 200) };
    }
  }) as never);
  // 2.0.2: the other PCs at work on this company file over the office network, asked before this PC's app closes
  bridge.handle('connectedPcs', (() => { try { return db && proModule?.connectedPcs ? proModule.connectedPcs() : 0; } catch { return 0; } }) as never);
  // 1.4: "Back up before closing?": is it due, and the backup itself when the person says yes
  bridge.handle('closeAskNeeded', (() => { try { return closeAskIsNeeded(); } catch (error) { log('could not tell whether to ask for a backup at closing:', error); return false; } }) as never);
  bridge.handle('closeAskBackup', (async () => {
    if (!db) return { ok: false, error: 'unavailable' };
    try {
      return { ok: true, file: await closeAskBackupNow() };
    } catch (error) {
      log('the backup asked for at closing failed:', error);
      return { ok: false, error: (error instanceof Error ? error.message : String(error)).slice(0, 200) };
    }
  }) as never);
  return bridge;
}

// In the utilityProcess: the main process's messages come through process.parentPort.
const parentPort = (process as unknown as { parentPort?: { postMessage(m: unknown): void; on(e: 'message', l: (e: { data: unknown }) => void): void } }).parentPort;
if (parentPort) {
  process.on('uncaughtException', (error) => log('uncaught exception:', error));
  process.on('unhandledRejection', (error) => log('unhandled rejection:', error));
  serve({ postMessage: (m) => parentPort.postMessage(m), listen: (fn) => parentPort.on('message', (e) => fn(e.data)) });
}
