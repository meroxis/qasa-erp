import { describe, expect, it } from 'vitest';
import { dropAt, type Box, type RowBox } from './print-drop.ts';

const paper: Box = { left: 0, top: 0, right: 300, bottom: 400 };
const alone = (top: number, table = false): RowBox => ({ left: 10, right: 290, top, bottom: top + 20, table, cols: [{ left: 10, right: 290, top, bottom: top + 20, parts: [{ left: 10, right: 290, top, bottom: top + 20 }] }] });
// 20: a part alone; 50: two columns, the one with two parts at the left; 120: the table
const two: RowBox = {
  left: 10, right: 290, top: 50, bottom: 100, table: false,
  cols: [
    { left: 10, right: 148, top: 50, bottom: 100, parts: [{ left: 10, right: 148, top: 50, bottom: 74 }, { left: 10, right: 148, top: 76, bottom: 100 }] },
    { left: 152, right: 290, top: 50, bottom: 74, parts: [{ left: 152, right: 290, top: 50, bottom: 74 }] }
  ]
};
const rows = [alone(20), two, { ...alone(120, true), bottom: 200 }];
const at = (x: number, y: number, rtl = false) => dropAt(rows, paper, x, y, rtl)?.target ?? null;

describe('where a dragged part would go', () => {
  it('goes above or below a part alone in its row, and between rows', () => {
    expect(at(150, 22)).toEqual({ at: 'row', row: 0 });
    expect(at(150, 38)).toEqual({ at: 'row', row: 1 });
    expect(at(150, 45)).toEqual({ at: 'row', row: 1 });
    expect(at(150, 5)).toEqual({ at: 'row', row: 0 });
    expect(at(150, 390)).toEqual({ at: 'row', row: 3 });
  });

  it('goes beside a column near its edge, on the side the language reads', () => {
    expect(at(14, 30)).toEqual({ at: 'beside', row: 0, col: 0 });
    expect(at(286, 30)).toEqual({ at: 'beside', row: 0, col: 1 });
    expect(at(14, 30, true)).toEqual({ at: 'beside', row: 0, col: 1 });
    expect(at(286, 30, true)).toEqual({ at: 'beside', row: 0, col: 0 });
  });

  it('goes into a column between its parts, and out of a row at its very top and bottom', () => {
    expect(at(80, 60)).toEqual({ at: 'in', row: 1, col: 0, part: 0 });
    expect(at(80, 75)).toEqual({ at: 'in', row: 1, col: 0, part: 1 });
    expect(at(80, 92)).toEqual({ at: 'in', row: 1, col: 0, part: 2 });
    expect(at(80, 52)).toEqual({ at: 'row', row: 1 });
    expect(at(80, 99)).toEqual({ at: 'row', row: 2 });
  });

  it('never goes into the table or beside it, and nowhere away from the paper', () => {
    expect(at(14, 130)).toEqual({ at: 'row', row: 2 });
    expect(at(150, 190)).toEqual({ at: 'row', row: 3 });
    expect(at(340, 50)).toBeNull();
    expect(at(150, 480)).toBeNull();
    // just past the edge still counts, and in the room under the paper it goes to the end
    expect(at(310, 60)).not.toBeNull();
    expect(at(150, 450)).toEqual({ at: 'row', row: 3 });
    expect(dropAt([], paper, 100, 100, true)?.target).toEqual({ at: 'row', row: 0 });
  });

  it('marks the place with a line across between rows and one down beside a column', () => {
    const across = dropAt(rows, paper, 150, 45, false)!.mark;
    expect([across.top, across.left, across.right]).toEqual([45, 10, 290]);
    const down = dropAt(rows, paper, 14, 30, false)!.mark;
    expect(down.left).toBe(down.right);
  });
});
