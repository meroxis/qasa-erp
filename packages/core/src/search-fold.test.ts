import { describe, expect, it } from 'vitest';
import { brandKey, normalizeForSearch, SEARCH_FOLDS, SEARCH_IGNORED_MARKS } from './index.ts';

// 2.0.2: Kurdish search reads ه, ە and ھ as one letter (and ة written for them), ي/ی/ى and ك/ک alike, and ignores the
// Arabic harakat and tatweel, on every search of the app.
describe('search fold', () => {
  it('reads the heh forms as one letter', () => {
    const want = normalizeForSearch('هەولێر');
    expect(normalizeForSearch('ھەولێر')).toBe(want);
    expect(normalizeForSearch('هههولير')).toBe(normalizeForSearch('ەەھولیر'));
    expect(normalizeForSearch('شەکر')).toBe(normalizeForSearch('شهكر'));
    expect(normalizeForSearch('مادة')).toBe(normalizeForSearch('مادە'));
    expect(normalizeForSearch('مادة')).toBe(normalizeForSearch('ماده'));
  });

  it('reads the yeh and kaf forms alike and ignores harakat and tatweel', () => {
    expect(normalizeForSearch('علي')).toBe(normalizeForSearch('علی'));
    expect(normalizeForSearch('مستشفى')).toBe(normalizeForSearch('مستشفی'));
    expect(normalizeForSearch('كتاب')).toBe(normalizeForSearch('کتاب'));
    expect(normalizeForSearch('مُحَمَّدٌ')).toBe(normalizeForSearch('محمد'));
    expect(normalizeForSearch('كـــتاب')).toBe(normalizeForSearch('کتاب'));
    expect(normalizeForSearch('Mer  Las')).toBe('mer las');
  });

  it('keeps Eastern digits as digits, read like Western ones', () => {
    // before 2.0.2 the harakat range dropped ٠–٩, so a code typed in Arabic digits found everything
    expect(normalizeForSearch('INV-١٢٣')).toBe('inv-123');
    expect(normalizeForSearch('۴۵')).toBe('45');
  });

  it('folds every letter to one that does not fold again, and ignores only marks', () => {
    for (const [from, to] of SEARCH_FOLDS) {
      expect(normalizeForSearch(from), from).toBe(to);
      expect(SEARCH_FOLDS.some(([f]) => f === to), to).toBe(false);
    }
    for (const mark of SEARCH_IGNORED_MARKS) expect(normalizeForSearch(`ب${mark}ب`), mark).toBe('بب');
  });

  it('compares brand names with the same fold', () => {
    expect(brandKey('شهد')).toBe(brandKey('شەد'));
  });
});
