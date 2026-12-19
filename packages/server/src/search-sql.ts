import { normalizeForSearch, SEARCH_FOLDS, SEARCH_IGNORED_MARKS } from '@qasa/core';

/**
 * Text search inside SQL that reads letters as the app's other searches do (normalizeForSearch in @qasa/core): ه, ە and ھ
 * as one, ي/ی/ى and ك/ک alike, Eastern digits as Western ones, without harakat or tatweel. The stored column is folded
 * with nested REPLACE() (the same words in SQLite, MySQL and MariaDB) and the typed text with normalizeForSearch, then
 * compared with LIKE. The letters come from the fixed tables in @qasa/core, never from what was typed: the typed text
 * is always a bound parameter.
 */

const literal = (text: string): string => {
  // the tables hold single letters and marks only; a quote or backslash would end or bend the literal
  if (!text || /['\\]/.test(text)) throw new Error('search fold: not a letter');
  return `'${text}'`;
};

/**
 * What normalizeForSearch gets from NFKC, done here on the stored text: a letter written with a separate hamza or madda
 * mark is joined into the one letter first (so it folds as that letter), a mark left over is dropped, and a no-break
 * space is a space.
 */
const COMPOSE: readonly (readonly [string, string])[] = [
  ['\u0627\u0653', 'آ'], ['\u0627\u0654', 'أ'], ['\u0627\u0655', 'إ'], ['\u0648\u0654', 'ؤ'], ['\u064A\u0654', 'ئ'], ['\u06D5\u0654', 'ۀ'],
  ['\u0653', ''], ['\u0654', ''], ['\u0655', ''], ['\u00A0', ' ']
];

const STEPS: readonly (readonly [string, string])[] = [...COMPOSE, ...SEARCH_IGNORED_MARKS.map((m) => [m, ''] as const), ...SEARCH_FOLDS];

/** `expr` (a column or an SQL expression of the query's own) in lower case and folded for search. */
export function foldedSql(expr: string): string {
  return STEPS.reduce((sql, [from, to]) => `REPLACE(${sql}, ${literal(from)}, ${to ? literal(to) : "''"})`, `LOWER(${expr})`);
}

/** `<folded expr> LIKE ? ESCAPE '!'`: one placeholder, bound to likeFolded(typed). */
export function foldedLike(expr: string): string {
  return `${foldedSql(expr)} LIKE ? ESCAPE '!'`;
}

/**
 * The typed text as a LIKE pattern for foldedLike: folded, with %, _ and ! taken as themselves. The spaces between words
 * stay as typed (a no-break space as a space): the stored column's runs of spaces are not joined either, so a name saved
 * with two spaces is still found by typing it so.
 */
export function likeFolded(typed: string): string {
  const folded = typed.trim().split(/(\s+)/).map((part, i) => (i % 2 ? part.replace(/\u00A0/g, ' ') : normalizeForSearch(part))).join('');
  return `%${folded.replace(/[!%_]/g, (c) => `!${c}`)}%`;
}
