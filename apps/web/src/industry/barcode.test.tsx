import { describe, expect, it } from 'vitest';
import { barcodeFor, barsPath, code128Values, ean13CheckDigit, encodeCode128, encodeEan13, isEan13 } from './barcode.ts';

describe('EAN-13', () => {
  it('knows a right check digit', () => {
    expect(ean13CheckDigit('400638133393')).toBe(1);
    expect(isEan13('4006381333931')).toBe(true);
    expect(isEan13('4006381333932')).toBe(false);
    expect(isEan13('400638133393')).toBe(false);
  });

  it('draws 95 modules: guards, 6 left digits, centre, 6 right digits', () => {
    const b = encodeEan13('4006381333931');
    expect(b.modules).toBe(95);
    expect(b.widths.reduce((a, c) => a + c, 0)).toBe(95);
    // start guard 101: bar 1, space 1, bar 1
    expect(b.widths.slice(0, 3)).toEqual([1, 1, 1]);
    // 30 bars in all (2 + 6×2 + 2 + 6×2 + 2... each digit has 2 bars; guards 2 + 2 + 2) and it ends on a bar
    expect(b.widths.length % 2).toBe(1);
    expect(b.widths.filter((_, i) => i % 2 === 0)).toHaveLength(30);
  });

  it('adds the check digit to 12 digits', () => {
    expect(encodeEan13('400638133393').text).toBe('4006381333931');
    expect(() => encodeEan13('4006381333932')).toThrow();
  });
});

describe('Code 128', () => {
  it('uses set B for text with the right check symbol', () => {
    // START B, "A" 33, "B" 34, "C" 35, check (104 + 33 + 68 + 105) % 103 = 1, STOP
    expect(code128Values('ABC')).toEqual([104, 33, 34, 35, 1, 106]);
  });

  it('packs an even run of digits in set C', () => {
    // START C, 12, 34, check (105 + 12 + 68) % 103 = 82, STOP
    expect(code128Values('1234')).toEqual([105, 12, 34, 82, 106]);
  });

  it('switches to C for a long number inside text', () => {
    const v = code128Values('P-12345678');
    expect(v[0]).toBe(104);
    expect(v).toContain(99);
    expect(v.at(-1)).toBe(106);
  });

  it('every symbol is 11 modules and the stop 13', () => {
    const b = encodeCode128('P-1');
    // start + 3 characters + check = 5 × 11, stop 13
    expect(b.modules).toBe(5 * 11 + 13);
  });

  /** What a scanner reads: the values' own text, after their check symbol is found right. */
  const readBack = (values: number[]): string => {
    const body = values.slice(0, -2);
    expect(values.at(-1)).toBe(106);
    expect(values.at(-2)).toBe(body.reduce((sum, v, k) => sum + v * Math.max(1, k), 0) % 103);
    let set = body[0] === 105 ? 'C' : 'B';
    let text = '';
    for (const v of body.slice(1)) {
      if (set === 'B' && v === 99) set = 'C';
      else if (set === 'C' && v === 100) set = 'B';
      else text += set === 'C' ? String(v).padStart(2, '0') : String.fromCharCode(v + 32);
    }
    return text;
  };

  it('packs the 4 or 5 digits that end a receipt’s number, so it fits a 58 mm roll (2.1)', () => {
    expect(encodeCode128('INV-2026-0042', { shortTail: true }).modules).toBe(167);
    expect(encodeCode128('INV-2026-00421', { shortTail: true }).modules).toBe(178);
    // the year inside the number stays in set B: going to C and back would cost as much as it saves
    expect(code128Values('INV-2026-0042', { shortTail: true }).filter((v) => v === 99)).toHaveLength(1);
    for (const text of ['INV-2026-0042', 'INV-2026-00421', '12345', 'A1234', '202600000042']) expect(readBack(code128Values(text, { shortTail: true })), text).toBe(text);
  });

  it('leaves labels as they were: only what asks for the short tail gets it', () => {
    // 13 characters in set B, one symbol each
    expect(encodeCode128('INV-2026-0042').modules).toBe(15 * 11 + 13);
    expect(barcodeFor('P-1234')).toEqual(encodeCode128('P-1234'));
    expect(barcodeFor('P-1234')!.modules).toBe(8 * 11 + 13);
    for (const text of ['ABC', '1234', 'P-12345678', 'P-1']) expect(code128Values(text, { shortTail: true }), text).toEqual(code128Values(text));
  });

  it('reads back as the same text, whatever stands before 1 to 8 digits', () => {
    // the same "random" texts each run
    let seed = 20261227;
    const next = (below: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * below); };
    for (let i = 0; i < 400; i++) {
      const head = Array.from({ length: next(12) }, () => String.fromCharCode(32 + next(95))).join('');
      const tail = Array.from({ length: 1 + (i % 8) }, () => String(next(10))).join('');
      for (const shortTail of [false, true]) expect(readBack(code128Values(head + tail, { shortTail }))).toBe(head + tail);
      expect(encodeCode128(head + tail, { shortTail: true }).modules).toBeLessThanOrEqual(encodeCode128(head + tail).modules);
    }
  });

  it('refuses what a scanner can’t read back', () => {
    expect(() => encodeCode128('فلتر')).toThrow();
    expect(() => encodeCode128('')).toThrow();
  });
});

describe('the label barcode', () => {
  it('prefers EAN-13 and falls back to Code 128', () => {
    expect(barcodeFor('4006381333931')?.kind).toBe('ean13');
    expect(barcodeFor('P-1')?.kind).toBe('code128');
    expect(barcodeFor('  ')).toBeNull();
    expect(barcodeFor('زيت')).toBeNull();
  });

  it('draws one rectangle per bar', () => {
    expect(barsPath([1, 2, 3], 10)).toBe('M0 0h1v10h-1ZM3 0h3v10h-3Z');
  });
});

