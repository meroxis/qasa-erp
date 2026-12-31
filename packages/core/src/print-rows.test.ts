import { describe, expect, it } from 'vitest';
import { checkPrintDesign, DEFAULT_PRINT_DESIGN, DEFAULT_RECEIPT_DESIGN, galleryIdOf, PRINT_GALLERY, withGalleryDesign, type PrintDoc } from './print-design.ts';
import {
  changeRow, changeWidth, checkPrintRows, insertPart, mayPlace, missingEssentials, movePart, newPart, PRINT_PARTS, removePart, ROW_LIMITS, rowsOfDesign, shopReceiptRows, showOfRows, stepPart, widthsOf,
  type PrintPart, type PrintRow
} from './print-rows.ts';

const text = (t: string): PrintPart => ({ kind: 'text', text: t });
const row = (...cols: PrintPart[][]): PrintRow => ({ cols: cols.map((parts) => ({ parts })) });
/** the rows in short: "a+b | c" is a row of two columns, the first with two parts */
const map = (rows: readonly PrintRow[]) => rows.map((r) => r.cols.map((c) => c.parts.map((x) => x.text ?? x.kind).join('+')).join(' | '));
const problems = (rows: unknown) => { const r = checkPrintRows(rows); return 'problems' in r ? r.problems.map((x) => `${x.path} ${x.code}`) : []; };
const DOCS: PrintDoc[] = ['sale', 'purchase', 'return', 'quote', 'voucher', 'pos'];

describe('a paper arranged by hand', () => {
  const rows = [row([text('a')]), row([text('b'), text('c')], [text('d')]), row([text('e')])];

  it('puts a part in a row of its own, beside a column and inside one', () => {
    expect(map(insertPart(rows, text('n'), { at: 'row', row: 1 }).rows)).toEqual(['a', 'n', 'b+c | d', 'e']);
    expect(map(insertPart(rows, text('n'), { at: 'row', row: 3 }).rows)).toEqual(['a', 'b+c | d', 'e', 'n']);
    expect(map(insertPart(rows, text('n'), { at: 'beside', row: 0, col: 1 }).rows)).toEqual(['a | n', 'b+c | d', 'e']);
    const inside = insertPart(rows, text('n'), { at: 'in', row: 1, col: 0, part: 1 });
    expect(map(inside.rows)).toEqual(['a', 'b+n+c | d', 'e']);
    expect(inside.path).toEqual({ row: 1, col: 0, part: 1 });
    expect(map(rows)).toEqual(['a', 'b+c | d', 'e']);
  });

  it('moves a part to any place as the paper was before it left, and takes away a row or a column left empty', () => {
    const up = movePart(rows, { row: 2, col: 0, part: 0 }, { at: 'row', row: 0 });
    expect(map(up.rows)).toEqual(['e', 'a', 'b+c | d']);
    expect(up.path).toEqual({ row: 0, col: 0, part: 0 });
    expect(map(movePart(rows, { row: 0, col: 0, part: 0 }, { at: 'row', row: 3 }).rows)).toEqual(['b+c | d', 'e', 'a']);
    const beside = movePart(rows, { row: 0, col: 0, part: 0 }, { at: 'beside', row: 1, col: 2 });
    expect(map(beside.rows)).toEqual(['b+c | d | a', 'e']);
    expect(beside.path).toEqual({ row: 0, col: 2, part: 0 });
    expect(map(movePart(rows, { row: 1, col: 1, part: 0 }, { at: 'in', row: 1, col: 0, part: 0 }).rows)).toEqual(['a', 'd+b+c', 'e']);
    // to where it is: nothing changes
    expect(map(movePart(rows, { row: 1, col: 0, part: 0 }, { at: 'in', row: 1, col: 0, part: 1 }).rows)).toEqual(map(rows));
  });

  it('keeps every part whatever is moved where', () => {
    for (let r = 0; r < 3; r++) for (const [c, k] of r === 1 ? [[0, 0], [0, 1], [1, 0]] as const : [[0, 0]] as const) {
      const targets = [0, 1, 2, 3].map((x) => ({ at: 'row' as const, row: x }))
        .concat([0, 1, 2].flatMap((x) => [0, 1].map((y) => ({ at: 'beside' as const, row: x, col: y }))) as never, [0, 1, 2].flatMap((x) => [0, 1].map((y) => ({ at: 'in' as const, row: x, col: 0, part: y }))) as never);
      for (const target of targets) {
        const done = movePart(rows, { row: r, col: c, part: k }, target);
        expect(map(done.rows).join(' ').match(/[a-e]/g)!.sort().join(''), JSON.stringify([r, c, k, target])).toBe('abcde');
        const moved = rows[r]!.cols[c]!.parts[k]!.text;
        expect(done.rows[done.path.row]!.cols[done.path.col]!.parts[done.path.part]!.text).toBe(moved);
        expect(problems(done.rows)).toEqual([]);
      }
    }
  });

  it('steps with the arrows: past the next part, out of a column at its end, beside, and to the side in a row of its own', () => {
    expect(map(stepPart(rows, { row: 0, col: 0, part: 0 }, 'down').rows)).toEqual(['b+c | d', 'a', 'e']);
    expect(stepPart(rows, { row: 0, col: 0, part: 0 }, 'up').rows).toBe(rows);
    expect(map(stepPart(rows, { row: 1, col: 0, part: 0 }, 'down').rows)).toEqual(['a', 'c+b | d', 'e']);
    expect(map(stepPart(rows, { row: 1, col: 0, part: 0 }, 'up').rows)).toEqual(['a', 'b', 'c | d', 'e']);
    expect(map(stepPart(rows, { row: 1, col: 0, part: 0 }, 'forward').rows)).toEqual(['a', 'd | b+c', 'e']);
    expect(stepPart(rows, { row: 0, col: 0, part: 0 }, 'forward').rows[0]!.cols[0]!.parts[0]!.align).toBe('center');
  });

  it('takes a part away, and shares the width again when its column goes', () => {
    const wide: PrintRow[] = [{ cols: [{ width: 70, parts: [text('a')] }, { width: 20, parts: [text('b')] }, { width: 10, parts: [text('c')] }] }];
    expect(removePart(wide, { row: 0, col: 1, part: 0 })).toEqual([{ cols: [{ parts: [text('a')] }, { parts: [text('c')] }] }]);
    expect(widthsOf(changeWidth(wide, 0, 0, 40)[0]!)).toEqual([40, 40, 20]);
    for (const w of [5, 33, 60, 90, 400]) {
      const now = widthsOf(changeWidth(wide, 0, 1, w)[0]!);
      expect(now.reduce((a, b) => a + b, 0)).toBe(100);
      expect(Math.min(...now)).toBeGreaterThanOrEqual(5);
      expect(problems(changeWidth(wide, 0, 1, w))).toEqual([]);
    }
    expect(changeRow(wide, 0, { fill: 'soft', gap: 4 })[0]).toMatchObject({ fill: 'soft', gap: 4 });
    expect(changeRow(changeRow(wide, 0, { fill: 'soft' }), 0, { fill: undefined })[0]).not.toHaveProperty('fill');
  });

  it('gives the table a row of its own: nothing goes beside it or into it, and it goes beside nothing', () => {
    const paper = [row([newPart('items', true)]), row([text('a')])];
    expect(mayPlace(paper, 'text', { at: 'beside', row: 0, col: 0 })).toBe(false);
    expect(mayPlace(paper, 'text', { at: 'in', row: 0, col: 0, part: 0 })).toBe(false);
    expect(mayPlace(paper, 'items', { at: 'beside', row: 1, col: 0 })).toBe(false);
    expect(map(movePart(paper, { row: 0, col: 0, part: 0 }, { at: 'row', row: 2 }).rows)).toEqual(['a', 'items']);
    // a row is full at four columns, but a column may move along its own row
    const full = [row([text('a')], [text('b')], [text('c')], [text('d')]), row([text('e')])];
    expect(mayPlace(full, 'text', { at: 'beside', row: 0, col: 0 }, { row: 1, col: 0, part: 0 })).toBe(false);
    expect(map(movePart(full, { row: 0, col: 0, part: 0 }, { at: 'beside', row: 0, col: 4 }).rows)).toEqual(['b | c | d | a', 'e']);
  });
});

describe('checking the rows of a design from outside', () => {
  it('accepts what the program makes and builds it again as it was', () => {
    expect(checkPrintRows(shopReceiptRows())).toEqual({ rows: shopReceiptRows() });
    for (const kind of PRINT_PARTS) for (const roll of [true, false]) expect(problems([row([newPart(kind, roll, 'x')])]), kind).toEqual([]);
  });

  it('refuses what is not a part of a paper, and says where', () => {
    expect(problems('x')).toEqual(['rows pd_invalid']);
    expect(problems([])).toEqual(['rows pd_rows_empty']);
    expect(problems([row([{ kind: 'script' } as never])])).toEqual(['rows.0.cols.0.parts.0.kind pd_invalid']);
    expect(problems([{ ...row([text('a')]), html: '<b>' }])).toEqual(['rows.0.html pd_unknown_field']);
    expect(problems([row([{ ...text('a'), onclick: 'x' } as never])])).toEqual(['rows.0.cols.0.parts.0.onclick pd_unknown_field']);
    expect(problems([row([{ ...text('a'), color: 'red;background:url(//x)' } as never])])).toEqual(['rows.0.cols.0.parts.0.color pd_invalid']);
    expect(problems([row([{ ...text('a'), size: '100;x' } as never])])).toEqual(['rows.0.cols.0.parts.0.size pd_out_of_range']);
    for (const size of [45, 405, 101, NaN, Infinity]) expect(problems([row([{ ...text('a'), size }])])).toEqual(['rows.0.cols.0.parts.0.size pd_out_of_range']);
    expect(problems([row([text('a\u0007')])])).toEqual(['rows.0.cols.0.parts.0.text pd_text_invalid']);
    expect(problems([row([text('x'.repeat(ROW_LIMITS.text + 1))])])).toEqual(['rows.0.cols.0.parts.0.text pd_text_invalid']);
    expect(problems([row([{ kind: 'total', label: 'a\nb' }])])).toEqual(['rows.0.cols.0.parts.0.label pd_text_invalid']);
    expect(problems([{ ...row([text('a')]), gap: 61 }])).toEqual(['rows.0.gap pd_out_of_range']);
    expect(problems([{ cols: [{ width: 99, parts: [text('a')] }] }])).toEqual(['rows.0.cols.0.width pd_out_of_range']);
    // what a part cannot have would be saved and do nothing
    expect(problems([row([{ kind: 'line', line: 'thin', text: 'a' }])])).toEqual(['rows.0.cols.0.parts.0.text pd_unknown_field']);
    expect(problems([row([{ kind: 'logo', bold: true }])])).toEqual(['rows.0.cols.0.parts.0.bold pd_unknown_field']);
  });

  it('holds the table to one, alone in its row, with the item\u2019s name', () => {
    const items = newPart('items', true);
    expect(problems([row([items]), row([items])])).toEqual(['rows pd_rows_table']);
    expect(problems([row([items, text('a')])])).toEqual(['rows.0 pd_rows_table']);
    expect(problems([row([{ kind: 'items' }])])).toEqual(['rows.0.cols.0.parts.0.table pd_invalid']);
    expect(problems([row([{ ...items, table: { ...items.table!, columns: [{ key: 'qty' }] } }])])).toEqual(['rows.0.cols.0.parts.0.table.columns pd_invalid']);
    expect(problems([row([{ ...items, table: { ...items.table!, columns: [{ key: 'name' }, { key: 'name' }] } }])])).toEqual(['rows.0.cols.0.parts.0.table.columns.1.key pd_invalid']);
  });

  it('has a limit to the parts and the words, so a design stays a small file', () => {
    expect(problems(Array.from({ length: ROW_LIMITS.rows + 1 }, () => row([text('a')])))).toEqual(['rows pd_rows_too_many']);
    expect(problems(Array.from({ length: 13 }, () => row([text('x'.repeat(500))])))).toEqual(['rows pd_rows_too_many']);
    expect(problems([row(...Array.from({ length: 5 }, () => [text('a')]))])).toEqual(['rows.0.cols pd_invalid']);
  });
});

describe('a design with rows', () => {
  it('is saved with what shows worked out from its parts, whatever the file says', () => {
    const d = { ...withGalleryDesign(DEFAULT_PRINT_DESIGN, 'shopReceipt') };
    const off = Object.fromEntries(Object.keys(d.show).map((f) => [f, false]));
    const r = checkPrintDesign({ ...d, show: off });
    expect('design' in r && r.design.show).toMatchObject({ logo: true, companyPhone: true, notes: true, partyBalance: false, terms: false, signatures: false, itemCode: false });
    expect(checkPrintDesign({ ...d, rows: [] })).toEqual({ problems: [{ code: 'pd_rows_empty', path: 'rows' }] });
    // a design of before has none, and gets none
    const plain = checkPrintDesign(DEFAULT_PRINT_DESIGN);
    expect('design' in plain && 'rows' in plain.design).toBe(false);
  });

  it('is the shop receipt until something on it is moved, and gives way to a design chosen after it', () => {
    const shop = withGalleryDesign(DEFAULT_RECEIPT_DESIGN, 'shopReceipt');
    expect(galleryIdOf(shop)).toBe('shopReceipt');
    expect(galleryIdOf({ ...shop, rows: stepPart(shop.rows!, { row: 4, col: 0, part: 0 }, 'up').rows })).toBeNull();
    for (const g of PRINT_GALLERY.filter((x) => x.id !== 'shopReceipt')) {
      const next = withGalleryDesign(shop, g.id);
      expect(next.rows, g.id).toBeUndefined();
      expect(galleryIdOf(next)).toBe(g.id);
      // what that design usually shows, not only what the receipt had
      expect(next.show, g.id).toEqual((g.layout === 'receipt80' ? DEFAULT_RECEIPT_DESIGN : DEFAULT_PRINT_DESIGN).show);
    }
    // so too after a text or two of one's own on it
    const own = { ...shop, rows: insertPart(shop.rows!, { kind: 'text', text: 'hello' }, { at: 'row', row: 2 }).rows };
    expect(withGalleryDesign({ ...own, show: showOfRows(own.rows, own.show) }, 'classic').show).toEqual(DEFAULT_PRINT_DESIGN.show);
    // a warehouse's batches stay on
    const medicine = { ...DEFAULT_PRINT_DESIGN, show: { ...DEFAULT_PRINT_DESIGN.show, batch: true } };
    const roll = withGalleryDesign(medicine, 'shopReceipt');
    expect([roll.show.batch, galleryIdOf(roll), withGalleryDesign(roll, 'classic').show.batch]).toEqual([true, 'shopReceipt', true]);
  });

  it('turns every ready design, for every kind of paper and side of the logo, into rows that pass the check and show the same', () => {
    for (const g of PRINT_GALLERY.filter((x) => x.id !== 'shopReceipt')) for (const doc of DOCS) for (const rtl of [true, false]) for (const position of ['left', 'center', 'right'] as const) {
      const base = withGalleryDesign(doc === 'pos' ? DEFAULT_RECEIPT_DESIGN : DEFAULT_PRINT_DESIGN, g.id);
      const d = { ...base, logo: { ...base.logo, position }, labels: { total: 'Sum' } };
      const what = [g.id, doc, rtl, position].join(' ');
      const rows = rowsOfDesign(d, doc, rtl);
      expect(problems(rows), what).toEqual([]);
      expect(missingEssentials(rows), what).toEqual([]);
      const kinds = rows.flatMap((r) => r.cols.flatMap((c) => c.parts.map((x) => x.kind)));
      // a return at the till finds the sale by its barcode, on a roll or a page
      expect(kinds.includes('barcode'), what).toBe(doc === 'pos');
      expect(kinds.includes('companySecond'), what).toBe(false);
      const total = rows.flatMap((r) => r.cols.flatMap((c) => c.parts)).find((x) => x.kind === 'total');
      expect(total?.label, what).toBe('Sum');
      const show = showOfRows(rows, d.show);
      for (const f of ['logo', 'companyAddress', 'notes', 'terms', 'signatures', 'amountWords'] as const) expect(show[f], `${what} ${f}`).toBe(d.show[f]);
    }
  });

  it('says what an invoice should not be without', () => {
    expect(missingEssentials(shopReceiptRows())).toEqual([]);
    expect(missingEssentials([row([text('a')])])).toEqual(['number', 'date', 'items', 'total']);
    expect(missingEssentials([row([{ kind: 'barcode' }]), row([{ kind: 'date' }])])).toEqual(['items', 'total']);
  });
});
