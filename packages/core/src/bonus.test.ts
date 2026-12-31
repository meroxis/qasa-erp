import { describe, expect, it } from 'vitest';
import { bonusQtyText, isFreeLine, pairBonus, type BonusLine } from './index.ts';

const line = (itemId: string, qty: number, unitPrice: number, unit?: string | null): BonusLine =>
  ({ itemId, qtyMilli: qty * 1000, unitPrice, ...(unit === undefined ? {} : { unit, unitQtyMilli: qty * 1000 }) });

describe('free quantities: "10 + 2" (2.1)', () => {
  it('knows a free line by its price alone', () => {
    expect(isFreeLine({ unitPrice: 0 })).toBe(true);
    expect(isFreeLine({ unitPrice: 1 })).toBe(false);
  });

  it('puts a free line with the paid line right before it', () => {
    const lines = [line('para', 10, 9_000, 'box'), line('para', 2, 0, 'box'), line('amox', 5, 4_000)];
    expect(pairBonus(lines)).toEqual([
      { paid: lines[0], free: lines[1], index: 0 },
      { paid: lines[2], free: null, index: 2 }
    ]);
  });

  it('takes no unit, an empty one and null for the same thing: the base unit', () => {
    const lines = [line('para', 10, 9_000), line('para', 2, 0, null)];
    expect(pairBonus(lines)).toEqual([{ paid: lines[0], free: lines[1], index: 0 }]);
  });

  it('never pairs across another item, another unit or a line between', () => {
    const otherItem = [line('para', 10, 9_000), line('amox', 2, 0)];
    expect(pairBonus(otherItem)).toEqual([{ paid: otherItem[0], free: null, index: 0 }, { paid: null, free: otherItem[1], index: 1 }]);
    const otherUnit = [line('para', 10, 9_000, 'carton'), line('para', 2, 0, 'box')];
    expect(pairBonus(otherUnit)).toEqual([{ paid: otherUnit[0], free: null, index: 0 }, { paid: null, free: otherUnit[1], index: 1 }]);
    const gap = [line('para', 10, 9_000), line('amox', 5, 4_000), line('para', 2, 0)];
    expect(pairBonus(gap).map((r) => [r.paid?.itemId ?? null, r.free?.itemId ?? null, r.index])).toEqual([['para', null, 0], ['amox', null, 1], [null, 'para', 2]]);
  });

  it('leaves a free line with nothing before it on its own', () => {
    const lines = [line('para', 2, 0), line('para', 10, 9_000)];
    expect(pairBonus(lines)).toEqual([{ paid: null, free: lines[0], index: 0 }, { paid: lines[1], free: null, index: 1 }]);
  });

  it('gives a paid line one free line only: a second one stands alone', () => {
    const lines = [line('para', 10, 9_000), line('para', 2, 0), line('para', 1, 0)];
    expect(pairBonus(lines)).toEqual([{ paid: lines[0], free: lines[1], index: 0 }, { paid: null, free: lines[2], index: 2 }]);
  });

  it('loses no line and changes none of them', () => {
    const lines = [line('a', 1, 0), line('a', 1, 5), line('a', 1, 0), line('b', 1, 0), line('b', 2, 7), line('b', 3, 7), line('b', 1, 0)];
    const before = structuredClone(lines);
    expect(pairBonus(lines).flatMap((r) => [r.paid, r.free]).filter((l) => l !== null)).toEqual(lines);
    expect(lines).toEqual(before);
    expect(pairBonus([])).toEqual([]);
  });

  it('writes both quantities as given', () => {
    expect(bonusQtyText('10', '2')).toBe('10 + 2');
    expect(bonusQtyText('١٠', '٢')).toBe('١٠ + ٢');
  });
});
