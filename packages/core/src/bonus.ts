/**
 * Free quantities ("10 + 2", بونص) on sales, purchases and wholesale orders (2.1). A free quantity is a line of its own
 * at price 0, written right after the line it goes with: the books, the stock and the invoice's total need no rule of
 * their own for it, and a purchase's free goods bring the item's average cost down by themselves. These helpers put the
 * two lines together again where people read them: on the screens, the prints and the bonus report.
 */

/** What is needed of a line to tell a free one and the line it goes with (an invoice's and an order's lines have it). */
export interface BonusLine {
  itemId: string;
  unitPrice: number;
  /** in the item's base unit, thousandths */
  qtyMilli: number;
  /** the unit the line was written in (none: the base unit) */
  unit?: string | null | undefined;
  /** the quantity in that unit, thousandths */
  unitQtyMilli?: number | null | undefined;
}

/** A line given away: its price is 0. */
export const isFreeLine = (l: Pick<BonusLine, 'unitPrice'>): boolean => l.unitPrice === 0;

/** A row of a document as people read it; `index` is where its first line stands in the document's own lines (0 on). */
export interface BonusRow<T> { paid: T | null; free: T | null; index: number }

/**
 * The lines of a document in rows, in their order. A free line directly after a paid line of the same item in the same
 * unit is that line's bonus, one for each paid line; any other free line is a row of its own (`paid`: null), as when
 * goods are given with another item, or on their own.
 */
export function pairBonus<T extends BonusLine>(lines: readonly T[]): BonusRow<T>[] {
  const rows: BonusRow<T>[] = [];
  lines.forEach((line, index) => {
    const last = rows.at(-1);
    if (!isFreeLine(line)) rows.push({ paid: line, free: null, index });
    else if (last?.paid && !last.free && last.paid.itemId === line.itemId && (last.paid.unit || null) === (line.unit || null)) last.free = line;
    else rows.push({ paid: null, free: line, index });
  });
  return rows;
}

/** "10 + 2": the paid and the free quantity of one row, each already written as the reader's numbers are. */
export const bonusQtyText = (paid: string, free: string): string => `${paid} + ${free}`;
