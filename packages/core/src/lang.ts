export type Lang = 'ar' | 'en' | 'ku';

/** Language order used everywhere in the product: Arabic, English, Kurdish. */
export const LANGS: readonly Lang[] = ['ar', 'en', 'ku'];

export interface Names {
  ar: string;
  en: string;
  ku: string;
}

export function isLang(value: unknown): value is Lang {
  return value === 'ar' || value === 'en' || value === 'ku';
}

export function isRtl(lang: Lang): boolean {
  return lang !== 'en';
}

/** HTML lang attribute value (Kurdish Sorani is "ckb"). */
export function htmlLang(lang: Lang): string {
  return lang === 'ku' ? 'ckb' : lang;
}

/**
 * Letters search reads as one, each with the letter it is searched as: a name typed on an Arabic keyboard (ي ك ة ه)
 * matches one typed on a Kurdish keyboard (ی ک ە ھ) and vice versa, and Eastern digits match Western ones. The same
 * table folds the stored text inside SQL (search-sql.ts in the server), so both sides of a search fold alike.
 */
export const SEARCH_FOLDS: readonly (readonly [string, string])[] = [
  ['ي', 'ی'], ['ى', 'ی'], ['ێ', 'ی'],
  ['ك', 'ک'],
  ['أ', 'ا'], ['إ', 'ا'], ['آ', 'ا'], ['ٱ', 'ا'],
  // heh in all its forms, and the teh marbuta written for it at the end of a word: ه (Arabic), ھ (Kurdish heh), ە (Kurdish e)
  ['ة', 'ە'], ['ه', 'ە'], ['ھ', 'ە'], ['ۀ', 'ە'], ['ہ', 'ە'],
  ['ۆ', 'و'], ['ڕ', 'ر'], ['ڵ', 'ل'],
  ...[...'٠١٢٣٤٥٦٧٨٩'].map((d, i) => [d, String(i)] as const),
  ...[...'۰۱۲۳۴۵۶۷۸۹'].map((d, i) => [d, String(i)] as const)
];

/** Marks search ignores in SQL as in JavaScript: the harakat (fatha, damma, kasra, their tanween, shadda, sukun), superscript alef and tatweel. */
export const SEARCH_IGNORED_MARKS: readonly string[] = ['ً', 'ٌ', 'ٍ', 'َ', 'ُ', 'ِ', 'ّ', 'ْ', 'ٰ', 'ـ'];

const FOLD = new Map(SEARCH_FOLDS);
const FOLDED = new RegExp(`[${SEARCH_FOLDS.map(([from]) => from).join('')}]`, 'g');

/**
 * Normalizes Arabic/Kurdish text for searching: any case, no harakat (also the rarer Arabic marks, and tatweel), and the
 * letters of SEARCH_FOLDS as one.
 */
export function normalizeForSearch(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640\u06D6-\u06DC\u06DF-\u06E8\u06EA-\u06ED]/g, '')
    .replace(FOLDED, (c) => FOLD.get(c) ?? c)
    .replace(/\s+/g, ' ')
    .trim();
}

