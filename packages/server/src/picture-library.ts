import type { LibrarySource } from '@qasa/core';
import { allowedUrl, plainText } from './product-lookup.ts';
import type { ImageMime } from './media.ts';

/**
 * Reading what the free picture libraries answer (2.0.3): Wikimedia Commons and Openverse, searched by a name the
 * person typed. Only reading here, no network: the asking, its limits and what is remembered are in item-pictures.ts,
 * the rules of both libraries and where they are written in docs/product-lookup.md.
 *
 * A picture is offered only when the library's own machine-readable fields say, all of them alike, that its licence is
 * one of these: CC0, the public domain, or CC BY of any version. Anything else (ShareAlike, NonCommercial,
 * NoDerivatives, GFDL, "fair use", an unknown or missing licence, fields that contradict each other) is left
 * out without a word: this is a list of what may be used, never a list of what may not.
 *
 * On Commons the fields alone are not enough: for a photo of an old or a protected thing they may speak of the thing
 * ("Public domain", a bottle of the year 900) while the photo has a licence of its own (CC BY-SA 4.0). So the licence
 * templates the file's page uses are read as well (COMMONS_TEMPLATES), and must bear the fields out.
 */

export const COMMONS_API = 'commons.wikimedia.org';
export const OPENVERSE_API = 'api.openverse.org';
/** Where the pictures themselves come from. Openverse's come through Openverse's own small-picture address, never from the site it points at. */
export const LIBRARY_FILE_HOSTS: Record<LibrarySource, ReadonlySet<string>> = {
  commons: new Set(['thumb.wikimedia.org', 'upload.wikimedia.org']),
  openverse: new Set([OPENVERSE_API])
};
/** Every address the search by name may talk to, nothing else. */
export const LIBRARY_HOSTS: ReadonlySet<string> = new Set([COMMONS_API, OPENVERSE_API, ...LIBRARY_FILE_HOSTS.commons]);

/** One picture a library offers: its small file, its licence, who made it (null: nobody to name) and its page. */
export interface LibraryPicture { source: LibrarySource; title: string | null; file: string; licence: string; author: string | null; page: string }
/** `busy`: the library says "later"; `unreadable`: no answer of theirs. */
export type LibraryAnswer = { kind: 'pictures'; pictures: LibraryPicture[] } | { kind: 'busy' } | { kind: 'unreadable' };

/** How many pictures of a search are offered: a few good ones to choose from, not a gallery. */
export const PICTURES_OFFERED = 6;
/** The width asked of Commons: one of the sizes it keeps ready (it makes no new one for the app). */
const COMMONS_WIDTH = 500;
/** What a picture may measure on a side, and its shape: a bottle is tall, but a strip or a banner is no picture of a product. */
export const LIBRARY_SIDE = 800;
const MIN_SIDE = 200;
const MAX_LONG = 3;
/** A longer "author" is a page of text, not a name: a credit cut short would be a wrong credit, so the picture is left out. */
const MAX_AUTHOR = 150;

/* ---------- the words ---------- */

/** Digits in a row that are a barcode, a phone or an account number rather than a size: never sent, not even written onto a word. */
const LONG_NUMBER = /\p{Nd}{7,}/gu;

/**
 * The words as they are sent: letters and digits only, in lower case, at most 80 characters. Everything the libraries
 * read as a command ("filetype:", "-word", quotes, AND) loses its meaning that way. A long number is taken out, also
 * out of the word it stands at ("tea2000000000015": a barcode scanned into the words), and so is a shorter one that
 * `ofTheShop` knows (a barcode of the shop's own). Null when no letter is left: a number alone is never searched for.
 */
export function searchWords(typed: string, ofTheShop: (digits: string) => boolean = () => false): string | null {
  // (the zero-width non-joiner stays: Kurdish and Persian words are written with it)
  const words = typed.normalize('NFKC').replace(LONG_NUMBER, ' ').replace(/\p{Nd}{4,}/gu, (digits) => (ofTheShop(digits) ? ' ' : digits))
    .replace(/[^\p{L}\p{M}\p{N}\u200c]+/gu, ' ').trim().toLowerCase();
  const text = [...words].slice(0, 80).join('').trim();
  return /\p{L}{2}|\p{Script=Han}/u.test(text) ? text : null;
}

/* ---------- text and licences ---------- */

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
/**
 * Somebody's HTML (Commons writes the author as a link, sometimes a whole table) as one line of plain text. The tags
 * go first and the escaped characters are read once, after them; what then still looks like a tag loses its brackets,
 * so nothing in the result is markup, whoever shows it.
 */
export function htmlToText(value: unknown, max = MAX_AUTHOR + 1): string | null {
  if (typeof value !== 'string') return null;
  const text = value.slice(0, 4000)
    .replace(/<(script|style)\b[^>]*>[\s\S]*?(<\/\1\s*>|$)/gi, ' ')
    // Commons hides machine-readable copies of the same words ("Unknown author" twice)
    .replace(/<(\w+)\b[^>]*\bstyle\s*=\s*"[^"]*display\s*:\s*none[^"]*"[^>]*>[\s\S]*?(<\/\1\s*>|$)/gi, ' ')
    .replace(/<!--[\s\S]*?(-->|$)/g, ' ')
    .replace(/<[^>]*(>|$)/g, (tag) => (/^<\/?(a|b|i|em|strong|span|bdi|small|u|sup|sub)\b/i.test(tag) ? '' : ' '))
    .replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(\w{2,6}));/gi, (whole, dec: string | undefined, hex: string | undefined, name: string | undefined) => {
      if (name) return ENTITIES[name.toLowerCase()] ?? whole;
      const code = dec ? Number(dec) : Number.parseInt(hex!, 16);
      return code > 31 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : ' ';
    })
    .replace(/[<>]/g, ' ');
  return plainText(text, max);
}

/** The author to name, from the fields that may say it (the first usable one). Null: nobody, or no name but a page of text. */
function authorOf(fields: readonly (string | null)[]): string | null {
  for (const text of fields) {
    if (!text || [...text].length > MAX_AUTHOR || !/[\p{L}\p{N}]/u.test(text)) continue;
    if (/^(unknown|anonymous|n\/?a$|see\b|own work)/i.test(text)) continue;
    return text;
  }
  return null;
}

/** "https://creativecommons.org/licenses/by/3.0/de/deed.en" → "3.0 de"; null for anything but CC BY's own page. */
function ccByPage(address: unknown): string | null {
  const m = typeof address === 'string' ? /^(?:https?:)?\/\/creativecommons\.org\/licenses\/by\/(\d\.\d)(?:\/([a-z]{2,3}))?(?:\/(?:deed(?:\.[a-z-]{2,10})?)?)?$/i.exec(address) : null;
  return m && CC_BY_VERSIONS.has(m[1]!) ? `${m[1]}${m[2] ? ` ${m[2].toLowerCase()}` : ''}` : null;
}
const CC_BY_VERSIONS: ReadonlySet<string> = new Set(['1.0', '2.0', '2.1', '2.5', '3.0', '4.0']);

type Meta = Record<string, { value?: unknown } | undefined>;
const metaText = (meta: Meta, name: string): string => { const v = meta[name]?.value; return typeof v === 'string' ? v.trim() : typeof v === 'number' || typeof v === 'boolean' ? String(v) : ''; };

/** The template on the page of every CC BY file, and the one on every CC0 file, whatever the version or the country. */
const BY_TEMPLATE = 'Cc-by-layout';
const CC0_TEMPLATE = 'Cc-zero';
/**
 * "Public domain" is taken only from these: whoever made the photo gave it away, or made it as an officer of the United
 * States. The many others (PD-old, PD-US-expired, PD-textlogo…) may speak of the old thing in the photo, and the photo
 * is somebody's all the same.
 */
const GIVEN_AWAY = ['PD-self', 'PD-user', 'PD-author', 'PD-USGov', 'PD-USGov-USDA', 'PD-USGov-USDA-ARS', 'PD-USGov-FDA', 'PD-USGov-HHS-CDC'] as const;
/**
 * A licence that may not be used, or a page with two of them, one for the thing and one for its photo. Which of the two
 * the fields name can't be known, so such a file is left out whatever they say.
 */
const NOT_ALONE = [
  'Cc-by-sa-layout', 'GFDL', 'GFDL-self', 'GFDL-user', 'GFDL-1.2', 'FAL', 'Attribution only license',
  'Art Photo', 'Licensed-PD', 'Licensed-PD-Art', 'Licensed-PD-Art-two', 'Licensed-FOP'
] as const;
/** The templates asked about with every search (Commons names only the ones of these a page uses; it takes up to 50). */
export const COMMONS_TEMPLATES: readonly string[] = [BY_TEMPLATE, CC0_TEMPLATE, ...GIVEN_AWAY, ...NOT_ALONE];

/** Whether the templates of the file's page bear out the licence its fields name. No templates in the answer: no. */
function borneOut(licence: string, templates: ReadonlySet<string>): boolean {
  if (NOT_ALONE.some((t) => templates.has(t))) return false;
  if (licence.startsWith('CC BY')) return templates.has(BY_TEMPLATE);
  if (templates.has(BY_TEMPLATE)) return false;
  return licence === 'CC0 1.0' ? templates.has(CC0_TEMPLATE) : GIVEN_AWAY.some((t) => templates.has(t));
}

/** The licence of a Commons file, when every field that speaks of it and the templates of its page name the same allowed one; else null. */
export function commonsLicence(meta: Meta, templates: ReadonlySet<string>): string | null {
  const licence = licenceOfFields(meta);
  return licence && borneOut(licence, templates) ? licence : null;
}
function licenceOfFields(meta: Meta): string | null {
  const licence = metaText(meta, 'License').toLowerCase();
  const name = metaText(meta, 'LicenseShortName');
  const page = metaText(meta, 'LicenseUrl');
  const copyrighted = metaText(meta, 'Copyrighted').toLowerCase();
  // "fair use" and other works that are not free
  if (!/^(|false|0)$/i.test(metaText(meta, 'NonFree'))) return null;
  // rights beside the licence: a trade mark is what a product's picture shows anyway; a person's own rights, insignia and the like are not for a shop
  if (metaText(meta, 'Restrictions').split('|').some((r) => r.trim() !== '' && r.trim().toLowerCase() !== 'trademarked')) return null;
  const by = /^cc-by-(\d\.\d)(?:-([a-z]{2,3}))?$/.exec(licence);
  if (by) {
    const version = `${by[1]}${by[2] ? ` ${by[2]}` : ''}`;
    return ccByPage(page) === version && name.toLowerCase() === `cc by ${version}` ? `CC BY ${version}` : null;
  }
  if (licence === 'cc0' || licence === 'cc-zero') {
    return /^CC0(?: 1\.0)?$/i.test(name) && /^(?:https?:)?\/\/creativecommons\.org\/publicdomain\/zero\/1\.0(?:\/(?:deed(?:\.[a-z-]{2,10})?)?)?$/i.test(page) ? 'CC0 1.0' : null;
  }
  if (/^(pd|pdm|cc-pd)(?:$|[-_ ])/.test(licence)) {
    // no address, or the public domain mark's own: any other is a licence, so somebody has rights
    const mark = page === '' || /^(?:https?:)?\/\/creativecommons\.org\/publicdomain\/mark\/1\.0(?:\/(?:deed(?:\.[a-z-]{2,10})?)?)?$/i.test(page);
    return mark && /^(public domain|pdm|public domain mark)$/i.test(name) && copyrighted === 'false' ? 'Public domain' : null;
  }
  return null;
}

/* ---------- Wikimedia Commons ---------- */

const COMMONS_FIELDS = 'License|LicenseShortName|LicenseUrl|Artist|Attribution|Copyrighted|NonFree|Restrictions';

/** One request for the files a search finds, with their small picture, their licence fields and templates. `words`: from searchWords. */
export function commonsSearchUrl(words: string): string {
  const query = new URLSearchParams({
    action: 'query', format: 'json', formatversion: '2',
    generator: 'search', gsrsearch: `${words} filetype:bitmap haslicense:attribution|unrestricted`, gsrnamespace: '6', gsrlimit: '20',
    prop: 'imageinfo|templates', iiprop: 'url|size|mime|extmetadata',
    // the height keeps the longer side of a tall picture within LIBRARY_SIDE: Commons rounds the width up to one it keeps (250, 330 or 500)
    iiurlwidth: String(COMMONS_WIDTH), iiurlheight: '528',
    iiextmetadatafilter: COMMONS_FIELDS, iiextmetadatalanguage: 'en',
    // (500: more than 20 files can have of these, so the list is never cut)
    tltemplates: COMMONS_TEMPLATES.map((t) => `Template:${t}`).join('|'), tllimit: '500'
  });
  return `https://${COMMONS_API}/w/api.php?${query.toString()}`;
}

const record = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);
function json(body: string): Record<string, unknown> | null {
  try { return record(JSON.parse(body)); } catch { return null; }
}
const shaped = (width: unknown, height: unknown): boolean =>
  typeof width === 'number' && typeof height === 'number' && Math.min(width, height) >= MIN_SIDE && Math.max(width, height) / Math.min(width, height) <= MAX_LONG;
/** An address of the library's own as it is asked and kept: without what it added to count its visitors. Null for any other. */
function own(address: unknown, hosts: ReadonlySet<string>, path: RegExp): string | null {
  const url = typeof address === 'string' && address.length <= 2000 ? allowedUrl(address, hosts) : null;
  return url && path.test(url.pathname) ? `${url.origin}${url.pathname}` : null;
}

/** What Commons answered: the files that may be used, in the search's own order. */
export function readCommonsAnswer(status: number, body: string): LibraryAnswer {
  const answer = json(body);
  if (!answer) return { kind: status === 429 || status === 503 ? 'busy' : 'unreadable' };
  // it says "too busy" with an ordinary answer (HTTP 200)
  const error = record(answer.error);
  if (error) return { kind: /too-busy|ratelimited|maxlag|readonly/.test(String(error.code)) ? 'busy' : 'unreadable' };
  if (status !== 200) return { kind: status === 429 || status === 503 ? 'busy' : 'unreadable' };
  // an answer they cut short (their search gives up after a while, or a list went on another page) does not say it is
  // complete: a licence it left out must not be missed, nor "nothing" believed
  if (answer.batchcomplete !== true) return { kind: 'busy' };
  // nothing found: an answer without "query"
  const pages = record(answer.query)?.pages;
  if (answer.query === undefined) return { kind: 'pictures', pictures: [] };
  if (!Array.isArray(pages)) return { kind: 'unreadable' };
  const pictures: LibraryPicture[] = [];
  for (const page of pages.map(record).sort((a, b) => Number(a?.index ?? 0) - Number(b?.index ?? 0))) {
    const info = Array.isArray(page?.imageinfo) ? record(page.imageinfo[0]) : null;
    const meta = record(info?.extmetadata) as Meta | null;
    if (!info || !meta || !shaped(info.width, info.height) || !/^image\/(jpeg|png|webp)$/.test(String(info.mime))) continue;
    const templates = new Set((Array.isArray(page?.templates) ? page.templates : []).map((t) => String(record(t)?.title ?? '').replace(/^Template:/, '')));
    const licence = commonsLicence(meta, templates);
    const file = own(info.thumburl, LIBRARY_FILE_HOSTS.commons, /^\/wikipedia\/commons\//);
    const address = own(info.descriptionurl, new Set([COMMONS_API]), /^\/wiki\/File:/);
    if (!licence || !file || !address) continue;
    const author = authorOf([htmlToText(meta.Attribution?.value), htmlToText(meta.Artist?.value)]);
    // CC BY without anybody to name can't be credited as its licence asks
    if (!author && licence.startsWith('CC BY')) continue;
    pictures.push({ source: 'commons', title: htmlToText(String(page?.title ?? '').replace(/^File:/, '').replace(/\.\w{2,5}$/, '').replace(/_/g, ' '), 80), file, licence, author, page: address });
    if (pictures.length === PICTURES_OFFERED) break;
  }
  return { kind: 'pictures', pictures };
}

/* ---------- Openverse ---------- */

/** One request for pictures of the allowed licences, without the ones marked as not for everybody. */
export function openverseSearchUrl(words: string): string {
  return `https://${OPENVERSE_API}/v1/images/?${new URLSearchParams({ q: words, license: 'cc0,pdm,by', page_size: '20', mature: 'false' }).toString()}`;
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** The licence of an Openverse result from its three fields (the word, the version and the address), all alike; else null. */
export function openverseLicence(r: Record<string, unknown>): string | null {
  const version = String(r.license_version ?? '');
  const page = r.license_url;
  if (r.license === 'by') { const found = ccByPage(page); return found && found.split(' ')[0] === version ? `CC BY ${found}` : null; }
  const domain = (kind: string) => version === '1.0' && typeof page === 'string' && new RegExp(`^https?://creativecommons\\.org/publicdomain/${kind}/1\\.0/?$`).test(page);
  if (r.license === 'cc0') return domain('zero') ? 'CC0 1.0' : null;
  if (r.license === 'pdm') return domain('mark') ? 'Public domain' : null;
  return null;
}

/** What Openverse answered: the pictures that may be used, checked again here although only such ones were asked for. */
export function readOpenverseAnswer(status: number, body: string): LibraryAnswer {
  if (status === 429 || status === 503) return { kind: 'busy' };
  const answer = json(body);
  if (status !== 200 || !answer || !Array.isArray(answer.results)) return { kind: 'unreadable' };
  const pictures: LibraryPicture[] = [];
  for (const r of answer.results.map(record)) {
    if (!r || typeof r.id !== 'string' || !UUID.test(r.id)) continue;
    // marked by a person or by their own check as not for everybody (or the mark is missing): left out
    if (r.mature !== false || (Array.isArray(r.unstable__sensitivity) && r.unstable__sensitivity.length > 0)) continue;
    // its small picture is 600 wide: taller than this would pass LIBRARY_SIDE
    if (!shaped(r.width, r.height) || Number(r.height) / Number(r.width) > LIBRARY_SIDE / 600) continue;
    const licence = openverseLicence(r);
    let page: URL | null = null;
    try { page = new URL(String(r.foreign_landing_url)); } catch { /* no page to name */ }
    // Commons is asked by itself, with the licence as it is today
    if (!licence || !page || page.protocol !== 'https:' || page.username || page.password || page.href.length > 1500 || /(^|\.)wikimedia\.org$/.test(page.hostname)) continue;
    page.hash = '';
    const author = authorOf([htmlToText(r.creator)]);
    if (!author && licence.startsWith('CC BY')) continue;
    pictures.push({ source: 'openverse', title: htmlToText(r.title, 80), file: `https://${OPENVERSE_API}/v1/images/${r.id}/thumb/`, licence, author, page: page.href });
    if (pictures.length === PICTURES_OFFERED) break;
  }
  return { kind: 'pictures', pictures };
}

/* ---------- the picture itself ---------- */

/** Width and height as the bytes themselves say (JPEG, PNG or WebP), or null when they don't. */
export function imageSize(b: Uint8Array, mime: ImageMime): { width: number; height: number } | null {
  const at16 = (i: number) => (b[i]! << 8) | b[i + 1]!;
  const size = (width: number, height: number) => (width > 0 && height > 0 ? { width, height } : null);
  if (mime === 'image/png') {
    if (b.length < 24 || String.fromCharCode(...b.subarray(12, 16)) !== 'IHDR') return null;
    return size(at16(16) * 65536 + at16(18), at16(20) * 65536 + at16(22));
  }
  if (mime === 'image/webp') {
    if (b.length < 30) return null;
    const kind = String.fromCharCode(...b.subarray(12, 16));
    if (kind === 'VP8X') return size(1 + (b[24]! | (b[25]! << 8) | (b[26]! << 16)), 1 + (b[27]! | (b[28]! << 8) | (b[29]! << 16)));
    if (kind === 'VP8L') return b[20] === 0x2f ? size(1 + (b[21]! | ((b[22]! & 0x3f) << 8)), 1 + ((b[22]! >> 6) | (b[23]! << 2) | ((b[24]! & 0x0f) << 10))) : null;
    if (kind === 'VP8 ') return b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a ? size((b[26]! | (b[27]! << 8)) & 0x3fff, (b[28]! | (b[29]! << 8)) & 0x3fff) : null;
    return null;
  }
  // JPEG: from one marker to the next until the frame that names the size
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1]!;
    if (marker === 0xff) { i++; continue; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { i += 2; continue; }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return size(at16(i + 7), at16(i + 5));
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = at16(i + 2);
    if (length < 2) return null;
    i += 2 + length;
  }
  return null;
}
