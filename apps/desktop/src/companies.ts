/**
 * Several companies on one PC. Each company is a folder with the same layout the app always had:
 *   the first company   %APPDATA%\Qasa ERP\                  (data\qasa.sqlite, backup.json, network\ …)
 *   the others          %APPDATA%\Qasa ERP\companies\<id>\   (the same, inside)
 * companies.json (in %APPDATA%\Qasa ERP) lists them and says which one opens. A folder is always worked out from the
 * company's id, which must look like `c` + 8 hex digits — never from a name or a path the window sent — so nothing
 * outside the app's own folder can be opened or written.
 *
 * What belongs to this PC rather than to a company stays in %APPDATA%\Qasa ERP for all of them: the licence
 * activation and the trial record (one seat, one free month, whatever the company), the logs and the secrets key.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The first company: the folder the app always used. */
export const MAIN_COMPANY = 'main';
const COMPANY_ID = /^c[0-9a-f]{8}$/;
const REGISTRY = 'companies.json';
const NAME_MAX = 80;

export interface CompanyEntry {
  id: string;
  /** The label on the switcher (the company's own printed name stays in its Settings). */
  name: string;
  createdAt: string;
}

export interface Registry {
  current: string;
  list: CompanyEntry[];
}

export const isCompanyId = (id: unknown): id is string => id === MAIN_COMPANY || (typeof id === 'string' && COMPANY_ID.test(id));

/** The folder of a company. Throws for anything that isn't a company id. */
export function companyDirOf(userDataDir: string, id: string): string {
  if (id === MAIN_COMPANY) return userDataDir;
  if (!isCompanyId(id)) throw new Error('not a company id');
  return join(userDataDir, 'companies', id);
}

/** A name for the switcher: trimmed, no control characters, 1 to 80 characters. Null when nothing is left. */
export function cleanName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const name = value.replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!name) return null;
  return [...name].slice(0, NAME_MAX).join('');
}

/** A new id from random bytes (crypto in the app, fixed in tests). */
export function newCompanyId(random: Uint8Array): string {
  if (random.length < 4) throw new Error('four random bytes needed');
  return 'c' + Buffer.from(random.subarray(0, 4)).toString('hex');
}

const emptyRegistry = (defaultName: string, now: string): Registry => ({ current: MAIN_COMPANY, list: [{ id: MAIN_COMPANY, name: defaultName, createdAt: now }] });

/**
 * What a companies.json says, checked: unknown or repeated ids are dropped, the first company is always there, and
 * a `current` that isn't listed falls back to it.
 */
export function parseRegistry(raw: unknown, defaultName: string, now: string): Registry {
  const out = emptyRegistry(defaultName, now);
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as { current?: unknown; list?: unknown };
  const seen = new Set<string>();
  const list: CompanyEntry[] = [];
  for (const e of Array.isArray(r.list) ? r.list : []) {
    const entry = e as { id?: unknown; name?: unknown; createdAt?: unknown };
    if (!isCompanyId(entry.id) || seen.has(entry.id)) continue;
    seen.add(entry.id);
    list.push({ id: entry.id, name: cleanName(entry.name) ?? defaultName, createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : now });
  }
  if (!seen.has(MAIN_COMPANY)) list.unshift(out.list[0]!);
  return { current: isCompanyId(r.current) && seen.has(r.current) ? r.current : MAIN_COMPANY, list };
}

export function readRegistry(userDataDir: string, defaultName = 'Qasa ERP', now = new Date().toISOString()): Registry {
  try {
    return parseRegistry(JSON.parse(readFileSync(join(userDataDir, REGISTRY), 'utf8')), defaultName, now);
  } catch {
    return emptyRegistry(defaultName, now);
  }
}

/** Written to a temporary file first, so a power cut never leaves half a list. */
export function writeRegistry(userDataDir: string, registry: Registry): void {
  mkdirSync(userDataDir, { recursive: true });
  const file = join(userDataDir, REGISTRY);
  writeFileSync(file + '.tmp', JSON.stringify(registry, null, 2));
  renameSync(file + '.tmp', file);
}

export class CompanyError extends Error {
  constructor(readonly code: 'company_name_invalid' | 'company_not_found' | 'company_limit' | 'company_exists' | 'company_is_current') {
    super(code);
  }
}

const find = (registry: Registry, id: string) => registry.list.find((c) => c.id === id) ?? null;

/** Adds a company to the list (the folder and its file are made separately). */
/**
 * The companies the plan lets work in full now: the first `limit` in the list (the first company always among them),
 * every one with no limit. A company past the limit (a licence ended, the free month over, or companies.json written by
 * hand) still opens, to be viewed and not changed: nothing is deleted or hidden, and it works in full again once the
 * plan allows it (security review #10: the limit counts when a company is open, not only when one is added).
 */
export function openableCompanies(registry: Registry, limit: number | null): Set<string> {
  const list = [...registry.list].sort((a, b) => (a.id === MAIN_COMPANY ? -1 : b.id === MAIN_COMPANY ? 1 : 0));
  return new Set((limit === null ? list : list.slice(0, Math.max(1, limit))).map((c) => c.id));
}

/** Whether the company `id` is past the plan's limit: it opens to be viewed, and the server refuses changes. */
export function viewOnlyCompany(registry: Registry, id: string, limit: number | null): boolean {
  return id !== MAIN_COMPANY && !openableCompanies(registry, limit).has(id);
}

/**
 * Why the company `id` opens to be viewed now, if it does: `true` past the plan's company limit, or the Free plan's
 * registration of this PC being due (free-registration.ts in the server; the first company too), which the server
 * answers with an error of its own. The company limit is named first: registering the PC would not lift it.
 */
export function viewOnlyReason(
  registry: Registry, id: string, plan: { limits: { companies: number | null }; freeRegistration?: { viewOnly: boolean } | undefined }
): boolean | 'free_registration_required' {
  if (viewOnlyCompany(registry, id, plan.limits.companies)) return true;
  return plan.freeRegistration?.viewOnly === true ? 'free_registration_required' : false;
}

/**
 * The view-only question is asked at every change (each sale of each till, every PC of the office and every phone),
 * and answering it reads the plan: the licence, the trial's records on the disk, the registration. While the answer is
 * "no" it is kept for `ms`, so a busy office asks once in that time instead of at every request. A "yes" is never
 * kept: the moment the plan is back or the PC is registered, the next change goes through.
 */
export function rememberNo<T extends boolean | string>(check: () => T, ms: number, now: () => number = Date.now): () => T {
  let noUntil = Number.NEGATIVE_INFINITY;
  let no: T | undefined;
  return () => {
    const at = now();
    // (a clock set back never stretches the time a "no" is kept)
    if (no !== undefined && at < noUntil && at >= noUntil - ms) return no;
    const answer = check();
    if (answer) no = undefined;
    else {
      no = answer;
      noUntil = at + ms;
    }
    return answer;
  };
}

export function addCompany(registry: Registry, input: { id: string; name: unknown; now: string; limit: number | null }): Registry {
  const name = cleanName(input.name);
  if (!name) throw new CompanyError('company_name_invalid');
  if (!isCompanyId(input.id) || input.id === MAIN_COMPANY) throw new Error('not a new company id');
  if (find(registry, input.id)) throw new CompanyError('company_exists');
  if (input.limit !== null && registry.list.length >= input.limit) throw new CompanyError('company_limit');
  return { ...registry, list: [...registry.list, { id: input.id, name, createdAt: input.now }] };
}

export function renameCompany(registry: Registry, id: string, value: unknown): Registry {
  const name = cleanName(value);
  if (!name) throw new CompanyError('company_name_invalid');
  if (!find(registry, id)) throw new CompanyError('company_not_found');
  return { ...registry, list: registry.list.map((c) => (c.id === id ? { ...c, name } : c)) };
}

/** The company that opens next. */
export function chooseCompany(registry: Registry, id: string): Registry {
  if (!find(registry, id)) throw new CompanyError('company_not_found');
  return { ...registry, current: id };
}

/** A backup file's name from the company's name: letters of any language, digits, - and _; never a path. Restore takes .sqlite files. */
export function backupFileName(name: string, stamp: string): string {
  const safe = [...name.normalize('NFC')].filter((ch) => /[\p{L}\p{N}_-]/u.test(ch) || ch === ' ').join('').trim().replace(/\s+/g, '-').slice(0, 40);
  return `${safe || 'company'}-${stamp.replace(/[^0-9-]/g, '')}.sqlite`;
}

/** Does the company's folder already hold a company file (SQLite)? */
export const hasCompanyFile = (dir: string): boolean => existsSync(join(dir, 'data', 'qasa.sqlite'));

export type DamagedChoice = 'retry' | 'aside' | 'first' | 'quit';

/**
 * The buttons when a company file can't be opened at the start, and which one Enter presses. Enter is always Try
 * again: a file only locked for a moment (antivirus, a OneDrive sync, a second copy of the app) must never be set aside
 * with one keypress. Escape quits. A file that is fine but could not be updated, because no copy of it could be kept
 * first (`update_copy`: a full disk), is never offered to be set aside for a backup: it needs room, then Try again.
 * Nor is one a version of the update could not be applied to (`update`): its books are fine as they were.
 */
export function damagedFileChoices(main: boolean, cause: 'damaged' | 'update_copy' | 'update' = 'damaged'): { choices: DamagedChoice[]; defaultId: number; cancelId: number } {
  const choices: DamagedChoice[] = ['retry', ...(cause === 'damaged' ? ['aside' as const] : []), ...(main ? [] : ['first' as const]), 'quit'];
  return { choices, defaultId: choices.indexOf('retry'), cancelId: choices.length - 1 };
}
