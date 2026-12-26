import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { parseScaleBarcode, pictureCredit, publicBarcode, toWesternDigits, type LibrarySource, type Names, type PictureOrigin, type PictureSource } from '@qasa/core';
import type { Db } from './db.ts';
import { tablesStamp } from './db-track.ts';
import { parse } from './categories.ts';
import { conflict, notFound } from './errors.ts';
import { findActiveItemIds, findByBarcode } from './items.ts';
import { fromBase64, imageMime, MAX_IMAGE_BYTES, setItemImage, toBase64, type ImageMime } from './media.ts';
import { guardedGet, lookupNow, lookupProduct, lookupSettings, lookupSleep, onServer, takeEach } from './product-lookup.ts';
import {
  commonsSearchUrl, COMMONS_API, imageSize, LIBRARY_FILE_HOSTS, LIBRARY_SIDE, OPENVERSE_API, openverseSearchUrl, readCommonsAnswer, readOpenverseAnswer, searchWords,
  type LibraryAnswer, type LibraryPicture
} from './picture-library.ts';
import type { ApiExtension } from './routes.ts';

/**
 * Items without a picture (2.0.3, every plan): the list of them, the item a scanned barcode belongs to, and the
 * pictures found for one item, by its barcode (product-lookup.ts) or by a name the person typed, in the free picture
 * libraries (picture-library.ts).
 *
 * What leaves the building for a search by name, and when:
 *  - Nothing, until an admin switches "Search for pictures by name" on (Settings; off by default, apart from the
 *    lookup by barcode, which promises to send only the number).
 *  - Then only the words in the search box, when the person presses "Search by name": letters and digits, nothing the
 *    app adds. Never the company, a user, a price, a customer or the item's other fields, and never a barcode: long
 *    numbers and the shop's own barcodes are taken out of the words here, whatever the page sent.
 *  - Only this server asks, over https, the libraries' own addresses (LIBRARY_HOSTS; a redirect anywhere else is
 *    refused), within a time and a size; the browser gets the small pictures from here and talks to nobody.
 *
 * Whose picture it is can't be written by a client: what a search found is remembered here (REMEMBERED below), each
 * picture under a random number and for the item it was looked for. The client says which one; the author, the licence
 * and the address saved with it are the ones the library gave. A number asked for another item is refused, so an answer
 * that comes late, after the next item was scanned, can never land on that one.
 *
 * Their rules (docs/product-lookup.md names the pages): one search at a time, the User-Agent names the app and a
 * contact, "too busy" and a slow answer are followed by a pause, at most two pictures are fetched at once. Openverse
 * allows a few searches a day from one internet line without an account: its answer says how many are left, and at none
 * the app stops asking.
 */

/** one request to Openverse (Commons has a time of its own: COMMONS_PATIENCE_MS) */
const SEARCH_TIMEOUT_MS = 10_000;
const PICTURE_TIMEOUT_MS = 10_000;
const MAX_SEARCH_BYTES = 768 * 1024;
/** A download is stopped here. */
const MAX_DOWNLOAD_BYTES = 1024 * 1024;
/** A library's picture is used only up to this size (an item's own photo may be a little larger: MAX_IMAGE_BYTES). */
export const LIBRARY_PICTURE_BYTES = 300 * 1024;
/** Searches by name a minute, per company and for the whole server (Commons allows many more; one is sent at a time). */
export const SEARCHES_PER_MINUTE = 10;
const SERVER_SEARCHES_PER_MINUTE = 20;
const DOWNLOADS_PER_MINUTE = 60;
const SERVER_DOWNLOADS_PER_MINUTE = 120;
const DOWNLOADS_AT_ONCE = 2;
/**
 * Commons' search is often "too busy" for the moment (on 26 December 2026: three requests in four, at times more).
 * Asked again after these waits (their rule: at least five seconds), while the window says that it still tries.
 */
export const BUSY_WAITS_MS = [5_000, 6_000, 8_000, 10_000] as const;
/** Their rule: after a request that took more than a second, the next one waits five. */
const SLOW_MS = 1_000;
export const AFTER_SLOW_MS = 5_000;
/** The longest one search may take, its turn, the waits and the asking together; and what is left of it that is still worth asking for. */
export const COMMONS_PATIENCE_MS = 60_000;
const WORTH_ASKING_MS = 5_000;
const DAY_MS = 86_400_000;
/** What was found is remembered this long, and at most this many pictures of one company (each at most 400 KB). */
const REMEMBERED_MS = 3_600_000;
const REMEMBERED = 60;
const REMEMBERED_SEARCHES = 40;

/* ---------- what is remembered, per company ---------- */

interface Picture { mime: ImageMime; bytes: Uint8Array }
interface Remembered {
  itemId: string; at: number; by: 'barcode' | 'name'; title: string | null;
  /** null: the demo's own sample picture */
  origin: PictureOrigin | null;
  /** a library's picture is fetched when it is first shown */
  file: { source: LibrarySource; address: string } | null;
  picture: Picture | null;
  fetching: Promise<Picture | null> | null;
}
interface CompanyPictures {
  found: Map<string, Remembered>;
  searches: Map<string, { at: number; pictures: LibraryPicture[] }>;
  asked: number[]; downloads: number[];
  total: { stamp: string; n: number } | null;
}
let STATE = new WeakMap<Db, CompanyPictures>();
function stateOf(db: Db): CompanyPictures {
  let s = STATE.get(db);
  if (!s) { s = { found: new Map(), searches: new Map(), asked: [], downloads: [], total: null }; STATE.set(db, s); }
  return s;
}

/** The libraries' own limits are for the internet line, whatever company asks: kept for the whole server. */
const serverAsked: number[] = [];
const serverDownloads: number[] = [];
/** Openverse is not asked before this moment: it said "later", or the day's searches are used up */
let openverseFrom = 0;
/** when this server searched Openverse, for telling when the first of the day's searches counts no more */
const openverseDay: number[] = [];
let openverseLeft: number | null = null;
let commonsTurn: Promise<unknown> = Promise.resolve();
/** Commons is not asked before this moment: it said "later", or its last answer was slow */
let commonsFrom = 0;
let downloading = 0;
const waiting: (() => void)[] = [];

/**
 * The website demo talks to nobody: it gives a sample picture of its own drawing in place of a found one
 * (apps/web/src/demo/sample-pictures.ts). Never set on a real server.
 */
export type SamplePictures = (name: string, count: number) => Promise<{ data: string }[]>;
let samples: SamplePictures | null = null;
export function setSamplePictures(draw: SamplePictures | null): void { samples = draw; }
const demo = (): SamplePictures | null => (onServer() ? null : samples);
/** The number of a barcode that may be sent, or null. (The demo sends nothing, and its made-up barcodes have no real check digit.) */
const askable = (code: string): string | null => (demo() ? (/^\d{12,14}$/.test(code) ? code : null) : publicBarcode(code));

/** Tests only: everything as the app starts. */
export function resetItemPictures(): void {
  STATE = new WeakMap();
  serverAsked.length = 0; serverDownloads.length = 0; openverseDay.length = 0;
  openverseFrom = 0; openverseLeft = null;
  commonsTurn = Promise.resolve(); commonsFrom = 0; downloading = 0; waiting.length = 0;
  samples = null;
}

/* ---------- the list, and the item a scan belongs to ---------- */

export interface PictureItem {
  id: string; code: string; name: Names;
  /** its first barcode (its own, else one of its units'), or null when it has none */
  barcode: string | null;
  /** one of its barcodes is a manufacturer's, so a picture can be looked for by it */
  publicBarcode: boolean;
}
interface ItemRow { id: string; code: string; name_ar: string; name_en: string; name_ku: string; barcode: string | null }
const NO_PICTURE = 'i.active = 1 AND i.removed_at IS NULL AND NOT EXISTS (SELECT 1 FROM item_images m WHERE m.item_id = i.id)';
const marks = (list: readonly unknown[]) => list.map(() => '?').join(', ');

/** Every barcode of these items: their own first, then their units'. */
function barcodesOf(db: Db, items: readonly { id: string; barcode: string | null }[]): Map<string, string[]> {
  const out = new Map(items.map((i) => [i.id, i.barcode ? [i.barcode] : []] as const));
  if (items.length) {
    const units = db.prepare(`SELECT item_id, barcode FROM item_units WHERE item_id IN (${marks(items)}) AND barcode IS NOT NULL AND barcode <> '' ORDER BY item_id, barcode`)
      .all(...items.map((i) => i.id)) as { item_id: string; barcode: string }[];
    for (const u of units) out.get(u.item_id)?.push(u.barcode);
  }
  return out;
}
function views(db: Db, rows: readonly ItemRow[]): PictureItem[] {
  const codes = barcodesOf(db, rows);
  return rows.map((r) => {
    const all = codes.get(r.id) ?? [];
    return { id: r.id, code: r.code, name: { ar: r.name_ar, en: r.name_en, ku: r.name_ku }, barcode: all[0] ?? null, publicBarcode: all.some((b) => askable(b) !== null) };
  });
}
const ITEM_COLUMNS = 'i.id, i.code, i.name_ar, i.name_en, i.name_ku, i.barcode';
function rowsById(db: Db, ids: readonly string[]): ItemRow[] {
  if (!ids.length) return [];
  return db.prepare(`SELECT ${ITEM_COLUMNS} FROM items i WHERE i.id IN (${marks(ids)}) ORDER BY i.code`).all(...ids) as unknown as ItemRow[];
}

/** How many items in use have no picture (remembered while no item and no picture has changed). */
export function countWithoutPicture(db: Db): number {
  const state = stateOf(db);
  const stamp = tablesStamp(db, ['items', 'item_images']);
  if (stamp !== null && state.total?.stamp === stamp) return state.total.n;
  const n = Number((db.prepare(`SELECT COUNT(*) AS n FROM items i WHERE ${NO_PICTURE}`).get() as { n: number }).n);
  state.total = stamp === null ? null : { stamp, n };
  return n;
}

export interface MissingPage {
  /** every item in use without a picture, whatever is searched for */
  total: number;
  items: PictureItem[];
  /** give this back as `after` for the next page; null: that was the last */
  next: string | null;
  /** what may be looked for: by barcode, by name, or the demo's sample pictures */
  can: { barcode: boolean; name: boolean; sample: boolean };
}
/** The items in use that have no picture, by code, a page at a time from after the item `after`; `q` searches as the Items page does. */
export function itemsWithoutPicture(db: Db, options: { q?: string | undefined; after?: string | undefined; limit?: number | undefined } = {}): MissingPage {
  const limit = options.limit ?? 50;
  const settings = lookupSettings(db);
  const sample = demo() !== null;
  const page: MissingPage = { total: countWithoutPicture(db), items: [], next: null, can: { barcode: settings.enabled || sample, name: settings.byName || sample, sample } };
  if (limit === 0) return page;
  let rows: ItemRow[];
  if (options.q?.trim()) {
    const ids = findActiveItemIds(db, options.q);
    const found: string[] = [];
    // from after the item the last page ended with, a few hundred at a time until the page is full
    for (let at = options.after ? ids.indexOf(options.after) + 1 : 0; at < ids.length && found.length <= limit; at += 400) {
      const part = ids.slice(at, at + 400);
      const has = new Set((db.prepare(`SELECT item_id FROM item_images WHERE item_id IN (${marks(part)})`).all(...part) as { item_id: string }[]).map((r) => r.item_id));
      found.push(...part.filter((id) => !has.has(id)));
    }
    rows = rowsById(db, found.slice(0, limit + 1));
  } else {
    // by code from after the last one shown, so a long list costs the same on every page
    const after = options.after ? (db.prepare('SELECT code FROM items WHERE id = ?').get(options.after) as { code: string } | undefined)?.code : undefined;
    rows = db.prepare(`SELECT ${ITEM_COLUMNS} FROM items i WHERE ${after === undefined ? '' : 'i.code > ? AND '}${NO_PICTURE} ORDER BY i.code LIMIT ${limit + 1}`)
      .all(...(after === undefined ? [] : [after])) as unknown as ItemRow[];
  }
  page.items = views(db, rows.slice(0, limit));
  if (rows.length > limit) page.next = page.items[page.items.length - 1]!.id;
  return page;
}

/** `active` false: the item is switched off, so it is neither in the list nor in the number; it may have a picture all the same. */
export interface ScannedItem { found: boolean; code: string; item?: PictureItem & { hasPicture: boolean; active: boolean } }
/**
 * The item a scanned code belongs to: one of its barcodes (its units' and a variant's too), a scale's label for the
 * item it was printed for, else its item code. Arabic and Kurdish digits are read as 0-9.
 */
export function itemForScan(db: Db, typed: string): ScannedItem {
  const code = typed.trim();
  const western = toWesternDigits(code);
  let id: string | undefined;
  for (const text of new Set([code, western, parseScaleBarcode(western)?.prefix ?? ''])) {
    if (text && !id) id = findByBarcode(db, text).item?.id;
  }
  id ??= (db.prepare('SELECT id FROM items WHERE code = ? AND removed_at IS NULL').get(western) as { id: string } | undefined)?.id;
  if (!id) return { found: false, code: western };
  const item = views(db, rowsById(db, [id]))[0]!;
  const active = Number((db.prepare('SELECT active FROM items WHERE id = ?').get(id) as { active: number }).active) === 1;
  return { found: true, code: western, item: { ...item, hasPicture: !!db.prepare('SELECT 1 FROM item_images WHERE item_id = ?').get(id), active } };
}

/* ---------- the pictures found ---------- */

export interface FoundPicture {
  /** names the picture for showing and using it; the server keeps everything else about it */
  id: string;
  by: 'barcode' | 'name';
  title: string | null;
  source: PictureSource | null; licence: string | null; author: string | null; page: string | null;
  /** the words its licence asks for, or null when it asks for none */
  credit: string | null;
}
/**
 * Why there is nothing: the setting is off, the item has no barcode or only the shop's own, nobody knows it, it is
 * known without a picture, no word to search for, too many asked this minute, the library asks to wait, its searches
 * for today are used up, or it could not be reached.
 */
export type NoPictureReason = 'off' | 'no_barcode' | 'own' | 'not_found' | 'no_picture' | 'words' | 'busy' | 'library_busy' | 'used_up' | 'unreachable';
/** `left`: how many Openverse searches the day still has, when it said so. */
export interface PictureAnswer { itemId: string; pictures: FoundPicture[]; reason?: NoPictureReason; left?: number }

function remember(db: Db, itemId: string, what: Pick<Remembered, 'by' | 'title' | 'origin' | 'file' | 'picture'>): FoundPicture {
  const found = stateOf(db).found;
  const now = lookupNow();
  for (const [id, r] of found) if (now - r.at > REMEMBERED_MS || found.size >= REMEMBERED) found.delete(id); else break;
  const id = randomUUID();
  found.set(id, { ...what, itemId, at: now, fetching: null });
  const o = what.origin;
  return { id, by: what.by, title: what.title, source: o?.source ?? null, licence: o?.licence ?? null, author: o?.author ?? null, page: o?.url ?? null, credit: o ? pictureCredit(o) : null };
}
function remembered(db: Db, id: string): Remembered {
  const r = stateOf(db).found.get(id);
  if (!r || lookupNow() - r.at > REMEMBERED_MS) throw conflict('picture_gone');
  return r;
}
function itemRow(db: Db, itemId: string): ItemRow {
  const row = rowsById(db, [itemId])[0];
  if (!row) throw notFound('item');
  return row;
}
async function sampleAnswer(db: Db, item: ItemRow, name: string, by: 'barcode' | 'name', count: number): Promise<PictureAnswer> {
  const pictures: FoundPicture[] = [];
  for (const { data } of await demo()!(name, count)) {
    const bytes = fromBase64(data);
    const mime = bytes && bytes.length <= MAX_IMAGE_BYTES ? imageMime(bytes) : null;
    if (bytes && mime) pictures.push(remember(db, item.id, { by, title: name, origin: null, file: null, picture: { mime, bytes } }));
  }
  return { itemId: item.id, pictures };
}

/**
 * The picture for an item by its barcodes: `code` first when it is one of them (the one just scanned), else its own,
 * then its units'; at most two are asked about. Only numbers a manufacturer printed are sent (product-lookup.ts).
 */
export async function lookForItem(db: Db, itemId: string, code?: string): Promise<PictureAnswer> {
  const item = itemRow(db, itemId);
  const all = barcodesOf(db, [item]).get(item.id) ?? [];
  const scanned = code ? toWesternDigits(code.trim()) : '';
  const codes = [...(all.includes(scanned) ? [scanned] : []), ...all];
  const may = [...new Set(codes.flatMap((c) => askable(c) ?? []))].slice(0, 2);
  if (demo()) return may.length ? sampleAnswer(db, item, item.name_en || item.name_ar, 'barcode', 1) : { itemId, pictures: [], reason: all.length ? 'own' : 'no_barcode' };
  if (!lookupSettings(db).enabled) return { itemId, pictures: [], reason: 'off' };
  if (!may.length) return { itemId, pictures: [], reason: all.length ? 'own' : 'no_barcode' };
  let reason: NoPictureReason = 'not_found';
  for (const barcode of may) {
    const answer = await lookupProduct(db, barcode);
    const bytes = answer.found && answer.image ? fromBase64(answer.image.data) : null;
    if (answer.found && answer.image && bytes && answer.source && answer.licence && answer.pageUrl) {
      const title = answer.names?.[0]?.text ?? null;
      return { itemId, pictures: [remember(db, itemId, {
        by: 'barcode', title, origin: { source: answer.source, licence: answer.licence, url: answer.pageUrl }, file: null, picture: { mime: answer.image.mime, bytes }
      })] };
    }
    // the reason that tells the person most: no answer at all before "it is not there"
    const now: NoPictureReason = answer.found ? 'no_picture' : answer.reason ?? 'not_found';
    if (now === 'busy' || now === 'unreachable') return { itemId, pictures: [], reason: now };
    if (reason === 'not_found') reason = now;
  }
  return { itemId, pictures: [], reason };
}

/* ---------- searching by name ---------- */

/** How long they ask to be left alone, from "Retry-After" (seconds, or a date), between `least` and a day. */
function retryAfter(headers: Headers, least: number): number {
  const text = headers.get('retry-after') ?? '';
  const ms = /^\d{1,7}$/.test(text) ? Number(text) * 1000 : Date.parse(text) - lookupNow();
  return Math.min(DAY_MS, Math.max(least, Number.isFinite(ms) ? ms : 0));
}

/** One search in Commons, whose turn it is; `since`: when the person pressed the button (another search may have been before it). */
async function askCommons(db: Db, words: string, since: number): Promise<LibraryAnswer | 'off' | null> {
  const end = since + COMMONS_PATIENCE_MS;
  for (let attempt = 0; ; attempt++) {
    const pause = commonsFrom - lookupNow();
    // it waited too long for its turn, or they ask for a longer wait than a person stands there for: said, not asked
    if (Math.max(0, pause) + WORTH_ASKING_MS > end - lookupNow()) return { kind: 'busy' };
    if (pause > 0) await lookupSleep(pause);
    // switched off while it waited: nothing more is sent
    if (!lookupSettings(db).byName) return 'off';
    const began = lookupNow();
    // their search may take most of a minute at a bad hour: what they are working on is waited for rather than asked twice
    const limit = end - began;
    const got = await guardedGet(commonsSearchUrl(words), new Set([COMMONS_API]), 'application/json', MAX_SEARCH_BYTES, limit);
    const took = lookupNow() - began;
    if (took > SLOW_MS) commonsFrom = lookupNow() + AFTER_SLOW_MS;
    // no answer in all that time is a busy library; none at once is no internet
    if (!got) return took + 100 >= limit ? { kind: 'busy' } : null;
    const answer = readCommonsAnswer(got.status, new TextDecoder().decode(got.bytes));
    if (answer.kind !== 'busy') return answer;
    commonsFrom = lookupNow() + retryAfter(got.headers, BUSY_WAITS_MS[attempt] ?? BUSY_WAITS_MS[0]);
    if (attempt === BUSY_WAITS_MS.length) return answer;
  }
}

async function askOpenverse(words: string): Promise<LibraryAnswer | null> {
  const now = lookupNow();
  while (openverseDay.length && now - openverseDay[0]! >= DAY_MS) openverseDay.shift();
  openverseDay.push(now);
  const got = await guardedGet(openverseSearchUrl(words), new Set([OPENVERSE_API]), 'application/json', MAX_SEARCH_BYTES, SEARCH_TIMEOUT_MS);
  if (!got) return null;
  const left = (name: string) => { const text = got.headers.get(`x-ratelimit-available-${name}`); return text !== null && /^\d{1,9}$/.test(text.trim()) ? Number(text) : null; };
  const counts = [left('anon_search'), left('anon_sustained')].filter((n): n is number => n !== null);
  openverseLeft = counts.length ? Math.min(...counts) : null;
  if (got.status === 429) openverseFrom = now + retryAfter(got.headers, 60_000);
  // the last one is used: not asked again until the first of the day's searches counts no more
  else if (openverseLeft === 0) openverseFrom = openverseDay[0]! + DAY_MS;
  return readOpenverseAnswer(got.status, new TextDecoder().decode(got.bytes));
}

/** Pictures for an item by the words the person typed and sent, from one library. */
export async function searchForItem(db: Db, itemId: string, typed: string, library: LibrarySource): Promise<PictureAnswer> {
  const item = itemRow(db, itemId);
  const words = searchWords(typed, (digits) => findByBarcode(db, toWesternDigits(digits)).item !== null);
  const nothing = (reason: NoPictureReason): PictureAnswer => ({ itemId, pictures: [], reason, ...(library === 'openverse' && openverseLeft !== null ? { left: openverseLeft } : {}) });
  if (!demo() && !lookupSettings(db).byName) return nothing('off');
  if (!words) return nothing('words');
  if (demo()) return sampleAnswer(db, item, typed.trim().slice(0, 80), 'name', 3);
  // Openverse asks to be left alone: for the rest of the day, or for a moment
  const later = (): PictureAnswer => nothing(library === 'openverse' && openverseFrom - lookupNow() > 300_000 ? 'used_up' : 'library_busy');
  const state = stateOf(db);
  const key = `${library}\u0000${words}`;
  let pictures: LibraryPicture[];
  // the same words asked again within the hour: the answer is still here
  const kept = state.searches.get(key);
  if (kept && lookupNow() - kept.at < REMEMBERED_MS) pictures = kept.pictures;
  else {
    if (library === 'openverse' && openverseFrom > lookupNow()) return later();
    if (!takeEach([[state.asked, SEARCHES_PER_MINUTE], [serverAsked, SERVER_SEARCHES_PER_MINUTE]])) return nothing('busy');
    let answer: LibraryAnswer | 'off' | null;
    if (library === 'openverse') answer = await askOpenverse(words);
    else {
      // one search at a time, as Commons asks
      const since = lookupNow();
      const mine = commonsTurn.then(() => askCommons(db, words, since));
      commonsTurn = mine.catch(() => {});
      answer = await mine;
    }
    if (answer === 'off') return nothing('off');
    if (!answer || answer.kind === 'unreadable') return nothing('unreachable');
    if (answer.kind === 'busy') return later();
    pictures = answer.pictures;
    state.searches.set(key, { at: lookupNow(), pictures });
    if (state.searches.size > REMEMBERED_SEARCHES) state.searches.delete(state.searches.keys().next().value as string);
  }
  if (!pictures.length) return nothing('not_found');
  return {
    itemId,
    pictures: pictures.map((p) => remember(db, itemId, {
      by: 'name', title: p.title, origin: { source: p.source, licence: p.licence, url: p.page, ...(p.author ? { author: p.author } : {}) }, file: { source: p.source, address: p.file }, picture: null
    })),
    ...(library === 'openverse' && openverseLeft !== null ? { left: openverseLeft } : {})
  };
}

/* ---------- showing and using one ---------- */

/** At most DOWNLOADS_AT_ONCE at a time for the whole server; the others wait their turn. */
async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (downloading < DOWNLOADS_AT_ONCE) downloading++;
  else await new Promise<void>((go) => { waiting.push(go); });
  try { return await work(); } finally {
    // the place is handed to the next one waiting, or given back
    const next = waiting.shift();
    if (next) next(); else downloading--;
  }
}

/** A library's small picture, when it is one: by its bytes a JPEG, PNG or WebP, at most 800 pixels a side and 300 KB. */
async function download(db: Db, file: { source: LibrarySource; address: string }): Promise<Picture | null> {
  // Openverse answers its small-picture address only to a client that takes anything (406 for "image/jpeg"); what it is, the bytes say
  const accept = file.source === 'openverse' ? '*/*' : 'image/jpeg,image/png';
  // a picture with much detail can be too heavy at this width: Commons keeps a smaller one too
  const addresses = [file.address, ...(file.source === 'commons' && file.address.includes('/500px-') ? [file.address.replace('/500px-', '/330px-')] : [])];
  for (const address of addresses) {
    if (!lookupSettings(db).byName || !takeEach([[stateOf(db).downloads, DOWNLOADS_PER_MINUTE], [serverDownloads, SERVER_DOWNLOADS_PER_MINUTE]])) return null;
    const got = await guardedGet(address, LIBRARY_FILE_HOSTS[file.source], accept, MAX_DOWNLOAD_BYTES, PICTURE_TIMEOUT_MS);
    if (!got || got.status !== 200 || !got.type.startsWith('image/')) return null;
    const mime = imageMime(got.bytes);
    const size = mime ? imageSize(got.bytes, mime) : null;
    if (!mime || !size) return null;
    if (got.bytes.length <= LIBRARY_PICTURE_BYTES && size.width <= LIBRARY_SIDE && size.height <= LIBRARY_SIDE) return { mime, bytes: got.bytes };
  }
  return null;
}

async function pictureOf(db: Db, r: Remembered): Promise<Picture> {
  if (!r.picture && r.file) {
    const file = r.file;
    r.fetching ??= inTurn(() => download(db, file)).finally(() => { r.fetching = null; });
    r.picture = await r.fetching;
  }
  if (!r.picture) throw conflict('picture_gone');
  return r.picture;
}

/** A found picture for the page to show, from this server. */
export async function foundPicture(db: Db, id: string): Promise<{ id: string; mime: ImageMime; data: string }> {
  const picture = await pictureOf(db, remembered(db, id));
  return { id, mime: picture.mime, data: toBase64(picture.bytes) };
}

/**
 * Saves a found picture for the item it was found for, with the author, licence and address the library gave. In place
 * of a picture the item already has only when the person said so (`replace`).
 */
export async function useFoundPicture(db: Db, input: { itemId: string; pictureId: string; replace?: boolean | undefined }, user: string) {
  const r = remembered(db, input.pictureId);
  if (r.itemId !== input.itemId) throw conflict('picture_other_item');
  const picture = await pictureOf(db, r);
  return setItemImage(db, r.itemId, toBase64(picture.bytes), user, r.origin, input.replace !== true);
}

/* ---------- the API ---------- */

const id = z.string().min(1).max(64);
export const itemPicturesApi: ApiExtension = {
  // all of it is for whoever may change an item's picture
  rules: {
    'GET /api/item-pictures/missing': 'stock',
    'GET /api/item-pictures/scan': 'stock',
    'GET /api/item-pictures/found/:id': 'stock',
    'POST /api/item-pictures/look': 'stock',
    'POST /api/item-pictures/search': 'stock',
    'POST /api/item-pictures/use': 'stock'
  },
  routes(db, { actorOf }) {
    return [
      {
        method: 'GET', path: '/api/item-pictures/missing',
        handler: async (req) => itemsWithoutPicture(db, parse(z.object({
          q: z.string().max(100).optional(), after: id.optional(), limit: z.coerce.number().int().min(0).max(100).optional()
        }), req.query))
      },
      { method: 'GET', path: '/api/item-pictures/scan', handler: async (req) => itemForScan(db, parse(z.object({ code: z.string().trim().min(1).max(64) }), req.query).code) },
      {
        method: 'POST', path: '/api/item-pictures/look',
        handler: async (req) => { const b = parse(z.object({ itemId: id, code: z.string().max(64).optional() }), req.body); return lookForItem(db, b.itemId, b.code); }
      },
      {
        method: 'POST', path: '/api/item-pictures/search',
        handler: async (req) => {
          const b = parse(z.object({ itemId: id, words: z.string().max(200), library: z.enum(['commons', 'openverse']) }), req.body);
          return searchForItem(db, b.itemId, b.words, b.library);
        }
      },
      { method: 'GET', path: '/api/item-pictures/found/:id', handler: async (req) => foundPicture(db, parse(z.object({ id }), req.params).id) },
      {
        method: 'POST', path: '/api/item-pictures/use',
        handler: async (req) => useFoundPicture(db, parse(z.object({ itemId: id, pictureId: id, replace: z.boolean().optional() }), req.body), actorOf(req).name)
      }
    ];
  }
};
