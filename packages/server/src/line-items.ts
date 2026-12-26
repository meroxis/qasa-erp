import type { Names } from '@qasa/core';
import type { Db } from './db.ts';

/**
 * 2.0.3: a refusal about a line of a document names the item on it, not the line's number alone: a sale made while the
 * till was cut off is refused later, on a list where its lines are no longer on the screen. `itemOf` gives the item of a
 * line; an error that names its item itself (itemId) needs none. An item that is gone leaves the error as it was.
 */
export function withItems<T extends { code: string; line?: number; itemId?: string }>(
  db: Db, errors: readonly T[], itemOf: (line: number) => string | null | undefined = () => null
): (T & { itemId?: string; item?: Names })[] {
  if (!errors.length) return [];
  const find = db.prepare('SELECT name_ar, name_en, name_ku FROM items WHERE id = ?');
  return errors.map((e) => {
    const itemId = e.itemId ?? (e.line === undefined ? null : itemOf(e.line));
    const row = itemId ? (find.get(itemId) as { name_ar: string; name_en: string; name_ku: string } | undefined) : undefined;
    return row && itemId ? { ...e, itemId, item: { ar: row.name_ar, en: row.name_en, ku: row.name_ku } } : e;
  });
}
