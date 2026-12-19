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

const STEPS: readonly (readonly [string, string])[] = [...SEARCH_IGNORED_MARKS.map((m) => [m, ''] as const), ...SEARCH_FOLDS];

/** `expr` (a column or an SQL expression of the query's own) in lower case and folded for search. */
export function foldedSql(expr: string): string {
  return STEPS.reduce((sql, [from, to]) => `REPLACE(${sql}, ${literal(from)}, ${to ? literal(to) : "''"})`, `LOWER(${expr})`);
}

/** `<folded expr> LIKE ? ESCAPE '!'`: one placeholder, bound to likeFolded(typed). */
export function foldedLike(expr: string): string {
  return `${foldedSql(expr)} LIKE ? ESCAPE '!'`;
}

/** The typed text as a LIKE pattern for foldedLike: folded, with %, _ and ! taken as themselves. */
export function likeFolded(typed: string): string {
  return `%${normalizeForSearch(typed).replace(/[!%_]/g, (c) => `!${c}`)}%`;
}
