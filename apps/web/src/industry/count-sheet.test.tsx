import { describe, expect, it } from 'vitest';
import { csvCell } from '../components.tsx';
import { COUNT_SHEET_HEADINGS, parseCountText } from './adjustments-api.ts';

// The count sheet downloaded, filled in and brought back: a row nobody counted was read as counted, with the books'
// own quantity beside the empty cell, so goods missing from the shelf showed no difference.
const HEAD = COUNT_SHEET_HEADINGS.join(',');
const sheet = (...rows: (string | number)[][]) => [HEAD, ...rows.map((r) => r.map(csvCell).join(','))].join('\r\n');

describe('the count sheet filled in and brought back', () => {
  it('leaves out a row whose counted cell is empty, whatever the books say', () => {
    expect(parseCountText('\ufeff' + sheet(['I-0001', '6261234567890', 'Tea', 12, ''], ['I-0002', '', 'Sugar', 30, 28], ['I-0003', '', 'Rice', 5, 0]))).toEqual([
      { code: 'I-0002', countedMilli: 28_000 }, { code: 'I-0003', countedMilli: 0 }
    ]);
    expect(parseCountText(sheet(['I-0001', '', 'Tea', 12, '']))).toEqual([]);
  });

  it('is not refused for an item the books show below zero', () => {
    expect(parseCountText(sheet(['I-0001', '', 'Tea', -4, ''], ['I-0002', '', 'Sugar', -1, 3]))).toEqual([{ code: 'I-0002', countedMilli: 3_000 }]);
  });

  it('reads names with commas and quotes, and Excel’s semicolons, tabs, blank lines and Arabic digits', () => {
    expect(parseCountText(sheet(['I-0001', '', 'Tea, green 24', 12, ''], ['I-0002', '', 'Pipe 1/2" , long', 7, 6.5]))).toEqual([{ code: 'I-0002', countedMilli: 6_500 }]);
    expect(parseCountText('Code;Barcode;Name;Books;Counted\nI-0001;626;Tea;12;\nI-0002;627;Sugar;30;٢٨\n')).toEqual([{ code: 'I-0002', countedMilli: 28_000 }]);
    expect(parseCountText('\ncode\tbarcode\tname\tbooks\tcounted\nI-0001\t626\tTea\t12\t\n\nI-0002\t627\tSugar\t30\t28\n')).toEqual([{ code: 'I-0002', countedMilli: 28_000 }]);
  });

  it('names the line of a quantity it cannot read', () => {
    expect(parseCountText(sheet(['I-0001', '', 'Tea', 12, ''], ['I-0002', '', 'Sugar', 30, 'many']))).toEqual({ badRow: 3 });
    expect(parseCountText(sheet(['I-0002', '', 'Sugar', 30, -2]))).toEqual({ badRow: 2 });
  });

  it('leaves out rows copied without the headings too, when only the books are filled in', () => {
    expect(parseCountText('I-0001\t626\tTea, green\t12\t\r\nI-0002\t627\tSugar\t30\t28\r\n')).toEqual([{ code: 'I-0002', countedMilli: 28_000 }]);
  });
});

it('still reads a plain list: code, then quantity', () => {
  expect(parseCountText('code,qty\nPIPE-1, 12\n6260000000011;4\nI-0003\t٧\nI-0004 2.5\n')).toEqual([
    { code: 'PIPE-1', countedMilli: 12_000 }, { code: '6260000000011', countedMilli: 4_000 }, { code: 'I-0003', countedMilli: 7_000 }, { code: 'I-0004', countedMilli: 2_500 }
  ]);
  expect(parseCountText('PIPE-1,12\nPIPE-2')).toEqual({ badRow: 2 });
});
