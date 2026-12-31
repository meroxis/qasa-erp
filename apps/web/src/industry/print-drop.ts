import type { PartTarget } from '@qasa/core';

/**
 * Where a part dragged over the paper would go: worked out from the places of the rows, columns and parts on the
 * screen, so that the editor can draw a mark there and the same answer is used when the part is let go.
 */

export interface Box { left: number; top: number; right: number; bottom: number }
export interface ColBox extends Box { parts: Box[] }
export interface RowBox extends Box { cols: ColBox[]; /** the table's own row: nothing goes beside it or into it */ table: boolean }
/** The place, and the mark that shows it: a line across between two rows or parts, or one down beside a column. */
export interface Drop { target: PartTarget; mark: Box }

/** How far outside the paper a part may be let go and still land on its edge, in pixels: beside it, and above or below it (the room the editor leaves there, where it is held while the paper scrolls). */
const REACH = 28;
const REACH_ENDS = 64;

const middle = (b: Box) => (b.top + b.bottom) / 2;

export function dropAt(rows: readonly RowBox[], paper: Box, x: number, y: number, rtl: boolean): Drop | null {
  if (x < paper.left - REACH || x > paper.right + REACH || y < paper.top - REACH_ENDS || y > paper.bottom + REACH_ENDS) return null;
  const left = rows[0]?.left ?? paper.left + 12;
  const right = rows[0]?.right ?? paper.right - 12;
  /** a row of its own before row i, marked half way between the two rows */
  const between = (i: number): Drop => {
    const above = rows[i - 1];
    const below = rows[i];
    const at = above && below ? (above.bottom + below.top) / 2 : above ? above.bottom + 3 : below ? below.top - 3 : paper.top + 16;
    return { target: { at: 'row', row: i }, mark: { left, right, top: at, bottom: at } };
  };
  const r = rows.findIndex((b) => y >= b.top && y <= b.bottom);
  if (r < 0) {
    const next = rows.findIndex((b) => b.top > y);
    return between(next < 0 ? rows.length : next);
  }
  const row = rows[r]!;
  if (row.table) return between(y < middle(row) ? r : r + 1);

  // the column under the pointer, or the nearest one
  let c = 0;
  let best = Infinity;
  row.cols.forEach((b, i) => {
    const away = x < b.left ? b.left - x : x > b.right ? x - b.right : 0;
    if (away < best) { best = away; c = i; }
  });
  const col = row.cols[c]!;
  const edge = Math.min(30, (col.right - col.left) * 0.2);
  const down = (at: number, index: number): Drop => ({ target: { at: 'beside', row: r, col: index }, mark: { left: at, right: at, top: row.top, bottom: Math.max(row.bottom, row.top + 14) } });
  // columns start on the reading side: the one before stands on the right in Arabic and Kurdish
  if (x < col.left + edge) return down(col.left - 2, rtl ? c + 1 : c);
  if (x > col.right - edge) return down(col.right + 2, rtl ? c : c + 1);

  // a part alone in its row: above it or below it is a row of its own
  if (row.cols.length === 1 && col.parts.length === 1) return between(y < middle(row) ? r : r + 1);
  if (y < row.top + 4) return between(r);
  if (y > row.bottom - 4) return between(r + 1);
  const next = col.parts.findIndex((p) => middle(p) > y);
  const k = next < 0 ? col.parts.length : next;
  const above = col.parts[k - 1];
  const below = col.parts[k];
  const at = above && below ? (above.bottom + below.top) / 2 : above ? above.bottom + 1 : below!.top - 1;
  return { target: { at: 'in', row: r, col: c, part: k }, mark: { left: col.left, right: col.right, top: at, bottom: at } };
}

const boxOf = (el: Element): Box => { const b = el.getBoundingClientRect(); return { left: b.left, top: b.top, right: b.right, bottom: b.bottom }; };

/** Reads the places of the paper's rows, columns and parts from the page (PrintRows.tsx marks them). */
export function readBoxes(host: Element): { paper: Box; rows: RowBox[] } | null {
  const paper = host.querySelector('.qw-paper');
  if (!paper) return null;
  return {
    paper: boxOf(paper),
    rows: [...paper.querySelectorAll('[data-row]')].map((r) => ({
      ...boxOf(r), table: r.classList.contains('qw-has-table'),
      cols: [...r.querySelectorAll('[data-col]')].map((c) => ({ ...boxOf(c), parts: [...c.querySelectorAll('[data-part]')].map(boxOf) }))
    }))
  };
}
