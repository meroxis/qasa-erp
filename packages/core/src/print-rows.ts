import type { PrintDesign, PrintDoc, PrintField, PrintLabel } from './print-design.ts';

/**
 * A paper arranged by hand (2.1): what the print designer's editor makes. The paper is a list of rows, a row has one to
 * four columns beside each other, and a column holds parts under each other. Nothing lies on top of anything: a long
 * address or twenty items push what is under them down, on every paper width and in every language (columns start on the
 * reading side, so one design reads right to left in Arabic and Kurdish and left to right in English).
 *
 * Pure data: a part names what it prints and how it looks from short lists; its own words are printed as text, never as
 * HTML. checkPrintRows is run on the server before a design is saved and in the app before a file is imported.
 */

export const PRINT_PARTS = [
  // the company
  'logo', 'company', 'companySecond', 'companyAddress', 'companyPhone', 'companyTax',
  // the paper itself
  'title', 'number', 'date', 'validUntil', 'exchangeRate', 'preparedBy', 'barcode', 'qr',
  // the customer or supplier
  'party', 'partyPhone', 'partyAddress',
  // the table: the items, on a voucher its accounts
  'items',
  // money
  'subtotal', 'total', 'amountWords', 'usdEquivalent', 'tillDetails', 'previousBalance', 'partyBalance',
  // the foot
  'notes', 'terms', 'bankDetails', 'signPrepared', 'signReceived', 'stamp', 'thanks', 'footer',
  // the shop's own
  'text', 'line', 'link'
] as const;
export type PrintPartKind = (typeof PRINT_PARTS)[number];

/** How a part with a name prints it: at the two sides, "name: value", the name above, or the value alone. */
export const PART_FORMS = ['sides', 'inline', 'stack', 'value'] as const;
export type PartForm = (typeof PART_FORMS)[number];

export const PART_ALIGNS = ['start', 'center', 'end'] as const;
export type PartAlign = (typeof PART_ALIGNS)[number];

/** Left out: black (white on a row of the design's colour). accent: the design's colour. */
export const PART_COLORS = ['grey', 'accent'] as const;
export type PartColor = (typeof PART_COLORS)[number];

export const LINE_STYLES = ['thin', 'thick', 'dashed', 'double'] as const;
export type LineStyle = (typeof LINE_STYLES)[number];

export const ROW_FILLS = ['accent', 'soft', 'box'] as const;
export type RowFill = (typeof ROW_FILLS)[number];

export const TABLE_COLUMNS = ['n', 'image', 'code', 'name', 'barcode', 'unit', 'qty', 'price', 'amount'] as const;
export type TableColumn = (typeof TABLE_COLUMNS)[number];

/** table: columns; lines: the item's name, and under it "2 × 1,500" with the amount at the other side. */
export const TABLE_FORMS = ['table', 'lines'] as const;
/** The rules between the items. */
export const TABLE_RULES = ['none', 'rows', 'dashed', 'grid'] as const;
/** The table's heading: words alone, a thick line under it, the design's colour behind it, or that colour very light. */
export const TABLE_HEADS = ['plain', 'line', 'fill', 'soft'] as const;

export interface PrintTable {
  form: (typeof TABLE_FORMS)[number];
  columns: { key: TableColumn; label?: string }[];
  rules: (typeof TABLE_RULES)[number];
  head: (typeof TABLE_HEADS)[number];
  /** every second item on a light ground */
  stripes: boolean;
  /** each item's batch and expiry date under its name */
  batch: boolean;
  /** the currency beside every amount of the table (the total names it either way) */
  currency: boolean;
  /** the numbers in the middle of their columns, not at the end */
  centred: boolean;
}

export interface PrintPart {
  kind: PrintPartKind;
  /** the words of a text; what a link's QR code opens */
  text?: string;
  /** a name of its own for the part (left out: the program's, in the paper's language) */
  label?: string;
  form?: PartForm;
  /** percent of the paper's text size (a picture or a code: percent of its usual size) */
  size?: number;
  bold?: boolean;
  align?: PartAlign;
  color?: PartColor;
  line?: LineStyle;
  table?: PrintTable;
}

export interface PrintColumn {
  /** percent of the row; left out: an equal share */
  width?: number;
  parts: PrintPart[];
}

export interface PrintRow {
  cols: PrintColumn[];
  /** empty space above the row, in millimetres (left out: the paper's usual) */
  gap?: number;
  fill?: RowFill;
}

export const ROW_LIMITS = {
  rows: 60,
  cols: 4,
  parts: 12,
  allParts: 120,
  size: [50, 400] as const,
  width: [5, 95] as const,
  gap: [0, 60] as const,
  text: 500,
  label: 40,
  /** all the words of a design together */
  allText: 6000
};

/** The parts that print a name beside their value (the name can be changed, and how it stands). */
export const LABELLED_PARTS: readonly PrintPartKind[] = [
  'companyAddress', 'companyPhone', 'companyTax', 'number', 'date', 'validUntil', 'exchangeRate', 'preparedBy', 'party', 'partyPhone',
  'partyAddress', 'subtotal', 'total', 'amountWords', 'usdEquivalent', 'previousBalance', 'partyBalance', 'notes', 'terms', 'bankDetails'
];
/** The parts with a heading that can be renamed though they have no form. */
const NAMED_PARTS: readonly PrintPartKind[] = [...LABELLED_PARTS, 'title', 'signPrepared', 'signReceived', 'stamp', 'thanks'];

export const partHasForm = (kind: PrintPartKind): boolean => LABELLED_PARTS.includes(kind);
export const partHasLabel = (kind: PrintPartKind): boolean => NAMED_PARTS.includes(kind);
export const partHasText = (kind: PrintPartKind): boolean => kind === 'text' || kind === 'link';
/** A line across and the table have no letters of their own to make bold; pictures and codes only grow and shrink. */
export const partHasLetters = (kind: PrintPartKind): boolean => !['line', 'logo', 'qr', 'barcode', 'link'].includes(kind);

/** Which parts a kind of paper can print at all: the editor offers only these. */
export function partApplies(kind: PrintPartKind, doc: PrintDoc): boolean {
  if (kind === 'qr') return doc === 'sale' || doc === 'pos';
  if (kind === 'validUntil') return doc === 'quote';
  if (kind === 'tillDetails') return doc === 'sale' || doc === 'pos';
  if (kind === 'barcode') return doc !== 'voucher';
  if (kind === 'previousBalance') return doc !== 'quote';
  if (kind === 'subtotal' || kind === 'partyPhone' || kind === 'partyAddress') return doc !== 'voucher';
  if (kind === 'exchangeRate') return doc !== 'quote';
  return true;
}

/** Which columns the table can have: a receipt roll has no room for a barcode or a picture on each line. */
export function columnApplies(key: TableColumn, doc: PrintDoc, roll: boolean): boolean {
  if (roll && (key === 'barcode' || key === 'image')) return false;
  return !(doc === 'quote' && key === 'unit');
}

/* ---------- checking ---------- */

interface Problem { code: string; path: string }
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);
const inRange = (v: unknown, [lo, hi]: readonly [number, number], step: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi && Math.abs(v / step - Math.round(v / step)) < 1e-9;
/** No control characters but the new line. */
const PRINTABLE = /^[^\u0000-\u0009\u000b-\u001f\u007f]*$/;

const PART_KEYS = ['kind', 'text', 'label', 'form', 'size', 'bold', 'align', 'color', 'line', 'table'];
const TABLE_KEYS = ['form', 'columns', 'rules', 'head', 'stripes', 'batch', 'currency', 'centred'];

/**
 * Checks the rows of a design from outside and builds them again from what is allowed, so nothing else rides along.
 * Either everything is right, or the problems are listed with where they are.
 */
export function checkPrintRows(input: unknown, path = 'rows'): { rows: PrintRow[] } | { problems: Problem[] } {
  const p: Problem[] = [];
  const bad = (at: string, code = 'pd_invalid') => { p.push({ code, path: at }); };
  const only = (o: Record<string, unknown>, keys: readonly string[], at: string) => {
    for (const k of Object.keys(o)) if (!keys.includes(k)) bad(`${at}.${k}`, 'pd_unknown_field');
  };
  if (!Array.isArray(input)) return { problems: [{ code: 'pd_invalid', path }] };
  if (input.length === 0) return { problems: [{ code: 'pd_rows_empty', path }] };
  if (input.length > ROW_LIMITS.rows) return { problems: [{ code: 'pd_rows_too_many', path }] };
  let allParts = 0;
  let allText = 0;
  let tables = 0;

  const text = (v: unknown, max: number, at: string, lines: boolean): string | undefined => {
    if (typeof v !== 'string' || v.length > max || !PRINTABLE.test(v) || (!lines && v.includes('\n'))) { bad(at, 'pd_text_invalid'); return undefined; }
    allText += v.length;
    return v;
  };

  const table = (v: unknown, at: string): PrintTable | undefined => {
    if (!isRecord(v)) { bad(at); return undefined; }
    only(v, TABLE_KEYS, at);
    if (!oneOf(TABLE_FORMS, v.form)) bad(`${at}.form`);
    if (!oneOf(TABLE_RULES, v.rules)) bad(`${at}.rules`);
    if (!oneOf(TABLE_HEADS, v.head)) bad(`${at}.head`);
    for (const k of ['stripes', 'batch', 'currency', 'centred'] as const) if (typeof v[k] !== 'boolean') bad(`${at}.${k}`);
    const columns: PrintTable['columns'] = [];
    if (!Array.isArray(v.columns) || v.columns.length === 0 || v.columns.length > TABLE_COLUMNS.length) bad(`${at}.columns`);
    else {
      v.columns.forEach((c: unknown, i) => {
        const here = `${at}.columns.${i}`;
        if (!isRecord(c)) { bad(here); return; }
        only(c, ['key', 'label'], here);
        if (!oneOf(TABLE_COLUMNS, c.key) || columns.some((x) => x.key === c.key)) { bad(`${here}.key`); return; }
        const label = c.label === undefined ? '' : text(c.label, ROW_LIMITS.label, `${here}.label`, false)?.trim();
        columns.push({ key: c.key, ...(label ? { label } : {}) });
      });
      // a paper that does not say what was sold is not an invoice
      if (!columns.some((c) => c.key === 'name')) bad(`${at}.columns`);
    }
    return {
      form: v.form as PrintTable['form'], columns, rules: v.rules as PrintTable['rules'], head: v.head as PrintTable['head'],
      stripes: v.stripes === true, batch: v.batch === true, currency: v.currency === true, centred: v.centred === true
    };
  };

  const part = (v: unknown, at: string): PrintPart | null => {
    if (!isRecord(v)) { bad(at); return null; }
    only(v, PART_KEYS, at);
    if (!oneOf(PRINT_PARTS, v.kind)) { bad(`${at}.kind`); return null; }
    const kind = v.kind;
    const out: PrintPart = { kind };
    allParts += 1;
    // each of these belongs to some parts only: on another it would be saved and do nothing
    const has = (k: string, belongs: boolean): boolean => {
      if (v[k] === undefined) return false;
      if (!belongs) bad(`${at}.${k}`, 'pd_unknown_field');
      return belongs;
    };
    if (partHasText(kind)) { const words = text(v.text, ROW_LIMITS.text, `${at}.text`, kind === 'text'); if (words !== undefined) out.text = words; }
    else has('text', false);
    if (has('label', partHasLabel(kind))) { const words = text(v.label, ROW_LIMITS.label, `${at}.label`, false)?.trim(); if (words) out.label = words; }
    if (has('form', partHasForm(kind))) { if (oneOf(PART_FORMS, v.form)) out.form = v.form; else bad(`${at}.form`); }
    if (has('size', kind !== 'line')) { if (inRange(v.size, ROW_LIMITS.size, 5)) { if (v.size !== 100) out.size = v.size; } else bad(`${at}.size`, 'pd_out_of_range'); }
    if (has('bold', partHasLetters(kind))) { if (typeof v.bold === 'boolean') { if (v.bold) out.bold = true; } else bad(`${at}.bold`); }
    if (has('align', true)) { if (oneOf(PART_ALIGNS, v.align)) out.align = v.align; else bad(`${at}.align`); }
    if (has('color', kind !== 'logo' && kind !== 'qr' && kind !== 'barcode' && kind !== 'link')) { if (oneOf(PART_COLORS, v.color)) out.color = v.color; else bad(`${at}.color`); }
    if (kind === 'line') { if (oneOf(LINE_STYLES, v.line)) out.line = v.line; else bad(`${at}.line`); }
    else has('line', false);
    if (kind === 'items') { tables += 1; const t = table(v.table, `${at}.table`); if (t) out.table = t; }
    else has('table', false);
    return out;
  };

  const rows = input.map((r: unknown, i): PrintRow | null => {
    const at = `${path}.${i}`;
    if (!isRecord(r)) { bad(at); return null; }
    only(r, ['cols', 'gap', 'fill'], at);
    if (r.gap !== undefined && !inRange(r.gap, ROW_LIMITS.gap, 0.5)) bad(`${at}.gap`, 'pd_out_of_range');
    if (r.fill !== undefined && !oneOf(ROW_FILLS, r.fill)) bad(`${at}.fill`);
    if (!Array.isArray(r.cols) || r.cols.length === 0 || r.cols.length > ROW_LIMITS.cols) { bad(`${at}.cols`); return null; }
    const cols = r.cols.map((c: unknown, j): PrintColumn | null => {
      const here = `${at}.cols.${j}`;
      if (!isRecord(c)) { bad(here); return null; }
      only(c, ['width', 'parts'], here);
      if (c.width !== undefined && !inRange(c.width, ROW_LIMITS.width, 1)) bad(`${here}.width`, 'pd_out_of_range');
      if (!Array.isArray(c.parts) || c.parts.length === 0 || c.parts.length > ROW_LIMITS.parts) { bad(`${here}.parts`); return null; }
      const parts = c.parts.map((x: unknown, k) => part(x, `${here}.parts.${k}`)).filter((x): x is PrintPart => x !== null);
      return { ...(c.width !== undefined ? { width: c.width as number } : {}), parts };
    }).filter((c): c is PrintColumn => c !== null);
    // the table takes the whole width: beside anything else it would not fit the paper
    if (cols.some((c) => c.parts.some((x) => x.kind === 'items')) && (cols.length > 1 || cols[0]!.parts.length > 1)) bad(at, 'pd_rows_table');
    return { cols, ...(r.gap !== undefined ? { gap: r.gap as number } : {}), ...(r.fill !== undefined ? { fill: r.fill as RowFill } : {}) };
  });
  if (tables > 1) bad(path, 'pd_rows_table');
  if (allParts > ROW_LIMITS.allParts || allText > ROW_LIMITS.allText) bad(path, 'pd_rows_too_many');
  if (p.length) return { problems: p };
  return { rows: rows as PrintRow[] };
}

/* ---------- what the rest of the program reads of a design ---------- */

const partsOf = (rows: readonly PrintRow[]): PrintPart[] => rows.flatMap((r) => r.cols.flatMap((c) => c.parts));

const FIELD_OF_PART: Partial<Record<PrintPartKind, PrintField>> = {
  logo: 'logo', companyAddress: 'companyAddress', companyPhone: 'companyPhone', companyTax: 'companyTax', partyPhone: 'partyPhone', partyAddress: 'partyAddress',
  subtotal: 'subtotal', amountWords: 'amountWords', usdEquivalent: 'usdEquivalent', exchangeRate: 'exchangeRate', previousBalance: 'previousBalance', partyBalance: 'partyBalance',
  notes: 'notes', terms: 'terms', bankDetails: 'bankDetails', signPrepared: 'signatures', signReceived: 'signatures', stamp: 'stamp', qr: 'qr'
};
const FIELD_OF_COLUMN: Partial<Record<TableColumn, PrintField>> = { image: 'itemImage', code: 'itemCode', barcode: 'barcode', unit: 'unit' };

/**
 * The design's switches as its rows have them: the letterhead of the reports, the phone app's PDF and what a page looks
 * up before it prints (the balances, the barcodes) read the switches, so they follow the paper arranged by hand. Page
 * numbers are the paper's, not a part's, and stay as given.
 */
export function showOfRows(rows: readonly PrintRow[], given: Record<PrintField, boolean>): Record<PrintField, boolean> {
  const show = Object.fromEntries(Object.keys(given).map((f) => [f, false])) as Record<PrintField, boolean>;
  show.pageNumbers = given.pageNumbers;
  show.discount = given.discount;
  for (const x of partsOf(rows)) {
    const field = FIELD_OF_PART[x.kind];
    if (field) show[field] = true;
    for (const c of x.table?.columns ?? []) { const f = FIELD_OF_COLUMN[c.key]; if (f) show[f] = true; }
    if (x.table?.batch) show.batch = true;
  }
  return show;
}

/** What an invoice or a receipt should not be without: the editor says so when one is gone (it still saves). */
export function missingEssentials(rows: readonly PrintRow[]): PrintPartKind[] {
  const kinds = new Set(partsOf(rows).map((x) => x.kind));
  const gone = (['number', 'date', 'items', 'total'] as const).filter((k) => !kinds.has(k));
  // the number under the barcode is the number too
  return gone.filter((k) => k !== 'number' || !kinds.has('barcode'));
}

/* ---------- moving, adding and removing ---------- */

export interface PartPath { row: number; col: number; part: number }
/**
 * Where a part goes: a row of its own before row `row` (the number of rows: at the end); a new column beside the others
 * in a row, before column `col`; or inside a column, before part `part`.
 */
export type PartTarget = { at: 'row'; row: number } | { at: 'beside'; row: number; col: number } | { at: 'in'; row: number; col: number; part: number };

export const partAt = (rows: readonly PrintRow[], p: PartPath): PrintPart | undefined => rows[p.row]?.cols[p.col]?.parts[p.part];
export const samePath = (a: PartPath | null, b: PartPath | null): boolean => !!a && !!b && a.row === b.row && a.col === b.col && a.part === b.part;
export const hasTable = (row: PrintRow | undefined): boolean => !!row?.cols.some((c) => c.parts.some((x) => x.kind === 'items'));

/** Whether a part of this kind may go there: the table only in a row of its own, and nothing beside or inside its row. */
export function mayPlace(rows: readonly PrintRow[], kind: PrintPartKind, target: PartTarget, from?: PartPath): boolean {
  if (target.at === 'row') return rows.length < ROW_LIMITS.rows || (!!from && rows[from.row]?.cols.length === 1 && rows[from.row]!.cols[0]!.parts.length === 1);
  const row = rows[target.row];
  if (!row || kind === 'items' || hasTable(row)) return false;
  if (target.at === 'beside') {
    // moving a column's only part along its own row frees that column
    const frees = from?.row === target.row && row.cols[from.col]?.parts.length === 1;
    return row.cols.length < ROW_LIMITS.cols || frees;
  }
  const inside = from?.row === target.row && from.col === target.col;
  return !!row.cols[target.col] && (row.cols[target.col]!.parts.length < ROW_LIMITS.parts || inside);
}

/** The rows without the columns and rows that have nothing left in them; a row whose columns changed shares its width again. */
function tidy(rows: PrintRow[], had: Map<PrintRow, number>): PrintRow[] {
  return rows
    .map((r) => {
      const cols = r.cols.filter((c) => c.parts.length > 0);
      const changed = cols.length !== (had.get(r) ?? cols.length);
      return { ...r, cols: changed ? cols.map(({ width: _width, ...c }) => c) : cols };
    })
    .filter((r) => r.cols.length > 0);
}

const copyRows = (rows: readonly PrintRow[]): PrintRow[] => rows.map((r) => ({ ...r, cols: r.cols.map((c) => ({ ...c, parts: [...c.parts] })) }));

function place(rows: PrintRow[], part: PrintPart, target: PartTarget, row?: Omit<PrintRow, 'cols'>): void {
  if (target.at === 'row') rows.splice(target.row, 0, { ...row, cols: [{ parts: [part] }] });
  else if (target.at === 'beside') rows[target.row]!.cols.splice(target.col, 0, { parts: [part] });
  else rows[target.row]!.cols[target.col]!.parts.splice(target.part, 0, part);
}

function pathOf(rows: readonly PrintRow[], part: PrintPart): PartPath {
  for (let r = 0; r < rows.length; r++) for (let c = 0; c < rows[r]!.cols.length; c++) {
    const i = rows[r]!.cols[c]!.parts.indexOf(part);
    if (i >= 0) return { row: r, col: c, part: i };
  }
  return { row: 0, col: 0, part: 0 };
}

export interface Placed { rows: PrintRow[]; path: PartPath }

export function insertPart(rows: readonly PrintRow[], part: PrintPart, target: PartTarget): Placed {
  if (!mayPlace(rows, part.kind, target)) return { rows: rows as PrintRow[], path: { row: 0, col: 0, part: 0 } };
  const next = copyRows(rows);
  const had = new Map(next.map((r) => [r, r.cols.length]));
  const mine = { ...part };
  place(next, mine, target);
  const done = tidy(next, had);
  return { rows: done, path: pathOf(done, mine) };
}

export function removePart(rows: readonly PrintRow[], at: PartPath): PrintRow[] {
  if (!partAt(rows, at)) return rows as PrintRow[];
  const next = copyRows(rows);
  const had = new Map(next.map((r) => [r, r.cols.length]));
  next[at.row]!.cols[at.col]!.parts.splice(at.part, 1);
  return tidy(next, had);
}

/** Moves a part; the target is meant in the rows as they are now (before the part leaves its place). */
export function movePart(rows: readonly PrintRow[], from: PartPath, target: PartTarget): Placed {
  const moving = partAt(rows, from);
  if (!moving || !mayPlace(rows, moving.kind, target, from)) return { rows: rows as PrintRow[], path: from };
  const next = copyRows(rows);
  const had = new Map(next.map((r) => [r, r.cols.length]));
  const old = next[from.row]!;
  const alone = old.cols.length === 1 && old.cols[0]!.parts.length === 1;
  // its place is held by a stand-in while it is put down, so every index still means what it meant
  const mine = { ...moving };
  const standIn: PrintPart = { kind: 'line' };
  old.cols[from.col]!.parts[from.part] = standIn;
  // a part alone in its row takes the row's space and ground with it
  place(next, mine, target, alone ? { ...(old.gap !== undefined ? { gap: old.gap } : {}), ...(old.fill ? { fill: old.fill } : {}) } : undefined);
  for (const r of next) for (const c of r.cols) { const i = c.parts.indexOf(standIn); if (i >= 0) c.parts.splice(i, 1); }
  const done = tidy(next, had);
  return { rows: done, path: pathOf(done, mine) };
}

/**
 * One step with the arrows: up and down pass the part above or below (out of its column at the column's end); back and
 * forward change places with the column beside, and in a row of its own move the part to the side.
 */
export function stepPart(rows: readonly PrintRow[], from: PartPath, step: 'up' | 'down' | 'back' | 'forward'): Placed {
  const row = rows[from.row];
  const part = partAt(rows, from);
  const stay = { rows: rows as PrintRow[], path: from };
  if (!row || !part) return stay;
  const column = row.cols[from.col]!;
  const alone = row.cols.length === 1 && column.parts.length === 1;
  if (step === 'up' || step === 'down') {
    const by = step === 'up' ? -1 : 1;
    if (alone) {
      const other = from.row + by;
      if (other < 0 || other >= rows.length) return stay;
      return movePart(rows, from, { at: 'row', row: step === 'up' ? other : other + 1 });
    }
    if (column.parts[from.part + by]) return movePart(rows, from, { at: 'in', row: from.row, col: from.col, part: step === 'up' ? from.part - 1 : from.part + 2 });
    return movePart(rows, from, { at: 'row', row: step === 'up' ? from.row : from.row + 1 });
  }
  if (row.cols.length > 1) {
    const other = from.col + (step === 'back' ? -1 : 1);
    if (!row.cols[other]) return stay;
    const next = copyRows(rows);
    const cols = next[from.row]!.cols;
    [cols[from.col], cols[other]] = [cols[other]!, cols[from.col]!];
    return { rows: next, path: { ...from, col: other } };
  }
  const now = PART_ALIGNS.indexOf(part.align ?? 'start') + (step === 'back' ? -1 : 1);
  const align = PART_ALIGNS[now];
  return align ? { rows: changePart(rows, from, { align }), path: from } : stay;
}

/** The part with some of it changed; a value of undefined takes it away. */
export function changePart(rows: readonly PrintRow[], at: PartPath, patch: { [K in keyof PrintPart]?: PrintPart[K] | undefined }): PrintRow[] {
  if (!partAt(rows, at)) return rows as PrintRow[];
  const next = copyRows(rows);
  const part = { ...partAt(next, at)!, ...patch };
  next[at.row]!.cols[at.col]!.parts[at.part] = Object.fromEntries(Object.entries(part).filter(([, v]) => v !== undefined)) as unknown as PrintPart;
  return next;
}

export function changeRow(rows: readonly PrintRow[], row: number, patch: { gap?: number | undefined; fill?: RowFill | undefined }): PrintRow[] {
  return rows.map((r, i) => (i === row ? Object.fromEntries(Object.entries({ ...r, ...patch }).filter(([, v]) => v !== undefined)) as unknown as PrintRow : r));
}

/** A column's share of its row; the other columns share the rest as they did. */
export function changeWidth(rows: readonly PrintRow[], row: number, col: number, width: number): PrintRow[] {
  const cols = rows[row]?.cols;
  if (!cols || cols.length < 2 || !cols[col]) return rows as PrintRow[];
  const others = cols.length - 1;
  const [lo] = ROW_LIMITS.width;
  const mine = Math.round(Math.min(100 - lo * others, Math.max(lo, width)));
  const now = widthsOf(rows[row]!);
  const rest = now.reduce((sum, w, i) => (i === col ? sum : sum + w), 0);
  let left = 100 - mine;
  let last = cols.length - 1;
  if (last === col) last -= 1;
  const widths = now.map((w, i) => {
    if (i === col) return mine;
    const share = i === last ? left : Math.max(lo, Math.min(left - lo * (others - 1), Math.round(((100 - mine) * w) / rest)));
    left -= share;
    return share;
  });
  return rows.map((r, i) => (i === row ? { ...r, cols: r.cols.map((c, j) => ({ ...c, width: widths[j]! })) } : r));
}

/** What percent of the row each of its columns has. */
export function widthsOf(row: PrintRow): number[] {
  const set = row.cols.reduce((sum, c) => sum + (c.width ?? 0), 0);
  const open = row.cols.filter((c) => c.width === undefined).length;
  const share = open ? Math.max(ROW_LIMITS.width[0], (100 - set) / open) : 0;
  return row.cols.map((c) => c.width ?? share);
}

/* ---------- the ready-made receipt, and a design turned into rows ---------- */

const one = (part: PrintPart, row: Omit<PrintRow, 'cols'> = {}): PrintRow => ({ ...row, cols: [{ parts: [part] }] });

export const RECEIPT_TABLE: PrintTable = {
  form: 'table', columns: [{ key: 'name' }, { key: 'qty' }, { key: 'price' }, { key: 'amount' }], rules: 'dashed', head: 'line', stripes: false, batch: false, currency: false, centred: true
};

/** A new part as the editor adds it: on a receipt roll in the middle or at the two sides, on a page as text. */
export function newPart(kind: PrintPartKind, roll: boolean, words = ''): PrintPart {
  if (kind === 'text') return { kind, text: words, align: roll ? 'center' : 'start' };
  if (kind === 'link') return { kind, text: words, align: 'center' };
  if (kind === 'line') return { kind, line: roll ? 'dashed' : 'thin' };
  if (kind === 'items') return { kind, table: roll ? structuredClone(RECEIPT_TABLE) : { ...structuredClone(RECEIPT_TABLE), columns: [{ key: 'n' }, { key: 'name' }, { key: 'unit' }, { key: 'qty' }, { key: 'price' }, { key: 'amount' }], rules: 'rows', currency: true, centred: false } };
  if (kind === 'company') return { kind, size: 135, bold: true, align: roll ? 'center' : 'start' };
  if (kind === 'companySecond') return { kind, bold: true, align: roll ? 'center' : 'end' };
  if (kind === 'title') return { kind, size: roll ? 100 : 160, bold: !roll, align: roll ? 'center' : 'start' };
  if (kind === 'total') return { kind, form: 'sides', size: roll ? 160 : 115, bold: true };
  if (kind === 'companyAddress' || kind === 'companyPhone' || kind === 'notes') return { kind, form: 'value', align: roll ? 'center' : 'start' };
  if (kind === 'terms' || kind === 'bankDetails') return { kind, form: 'stack' };
  if (kind === 'amountWords') return { kind, form: 'value', color: 'grey', align: roll ? 'center' : 'start' };
  if (partHasForm(kind)) return { kind, form: roll ? 'sides' : 'inline' };
  if (['logo', 'barcode', 'qr', 'thanks', 'footer', 'stamp'].includes(kind)) return { kind, align: 'center' };
  return { kind };
}

/**
 * The shop receipt: the shop's name large in the middle, the number, date and cashier at the two sides, the items in a
 * table (item, quantity, price, total) with a thick line under its heading and dashed ones between the items, the total
 * large, and the barcode of the number, the thanks and the footer line in the middle. The note and (batch)
 * the batches of a medicine print only when there are any. A sale on credit says the debt with the payments; the
 * balances of the account, which need more reading and more paper, are added by who wants them.
 */
export function shopReceiptRows(batch = false): PrintRow[] {
  return [
    one({ kind: 'logo', align: 'center' }),
    one({ kind: 'company', size: 190, bold: true, align: 'center' }),
    one({ kind: 'companyAddress', form: 'value', align: 'center' }, { gap: 2.5 }),
    one({ kind: 'companyPhone', form: 'value', align: 'center' }, { gap: 1.5 }),
    one({ kind: 'title', align: 'center' }, { gap: 1.5 }),
    one({ kind: 'number', form: 'sides' }, { gap: 4 }),
    one({ kind: 'date', form: 'sides' }, { gap: 1.5 }),
    one({ kind: 'preparedBy', form: 'sides' }, { gap: 1.5 }),
    one({ kind: 'party', form: 'sides' }, { gap: 1.5 }),
    one({ kind: 'line', line: 'dashed' }, { gap: 2.5 }),
    one({ kind: 'items', table: { ...structuredClone(RECEIPT_TABLE), batch } }, { gap: 2.5 }),
    one({ kind: 'subtotal', form: 'sides' }, { gap: 2.5 }),
    one({ kind: 'total', form: 'sides', size: 160, bold: true }, { gap: 2.5 }),
    one({ kind: 'line', line: 'thick' }, { gap: 2 }),
    one({ kind: 'tillDetails' }, { gap: 2 }),
    one({ kind: 'notes', form: 'value', align: 'center' }, { gap: 2 }),
    one({ kind: 'barcode', align: 'center' }, { gap: 4 }),
    one({ kind: 'thanks', align: 'center' }, { gap: 4 }),
    one({ kind: 'footer', align: 'center' }, { gap: 1.5 })
  ];
}

/**
 * A ready-made design as rows that look like it, for "Edit on the paper": the parts it shows, where it has them, with
 * its renamed headings. rtl: the language the person is working in, since the logo's side is a real left or right.
 */
export function rowsOfDesign(d: PrintDesign, doc: PrintDoc, rtl: boolean): PrintRow[] {
  const on = (f: PrintField) => d.show[f];
  const roll = d.layout === 'receipt80';
  const label = (l: PrintLabel) => (d.labels[l] ? { label: d.labels[l]! } : {});
  const some = (...parts: (PrintPart | false)[]): PrintPart[] => parts.filter((x): x is PrintPart => !!x && partApplies(x.kind, doc));
  const accent = d.layout === 'ledger' ? {} : { color: 'accent' as const };
  const rows: PrintRow[] = [];
  const add = (parts: PrintPart[], row: Omit<PrintRow, 'cols'> = {}) => { for (const x of parts) rows.push(one(x, row)); };
  const beside = (cols: (PrintColumn | null)[], row: Omit<PrintRow, 'cols'> = {}) => {
    const kept = cols.filter((c): c is PrintColumn => !!c && c.parts.length > 0);
    if (kept.length === 1) delete kept[0]!.width;
    if (kept.length) rows.push({ ...row, cols: kept });
  };

  const table: PrintTable = {
    form: roll ? 'lines' : 'table',
    columns: ([
      ['n', true], ['image', on('itemImage')], ['code', on('itemCode')], ['name', true], ['barcode', on('barcode')], ['unit', on('unit')], ['qty', true], ['price', true], ['amount', true]
    ] as [TableColumn, boolean][]).filter(([key, yes]) => yes && columnApplies(key, doc, roll)).map(([key]) => {
      const own = ({ code: 'itemCode', name: 'item', barcode: 'barcode', unit: 'unit', qty: 'qty', price: 'price', amount: 'amount' } as Partial<Record<TableColumn, PrintLabel>>)[key];
      return { key, ...(own ? label(own) : {}) };
    }),
    rules: d.layout === 'modern' ? 'none' : d.layout === 'modernLines' || d.layout === 'ledger' ? 'grid' : 'rows',
    head: d.layout === 'modern' ? 'fill' : d.layout === 'modernLines' ? 'soft' : d.layout === 'ledger' ? 'plain' : 'line',
    stripes: d.layout === 'modern',
    batch: on('batch') && doc !== 'voucher' && doc !== 'quote',
    currency: true,
    centred: false
  };
  const items: PrintPart = { kind: 'items', table };

  if (roll) {
    add(some(
      on('logo') && { kind: 'logo', align: 'center' },
      { kind: 'company', size: 135, bold: true, align: 'center', ...accent },
      on('companyAddress') && { kind: 'companyAddress', form: 'value', align: 'center' },
      on('companyPhone') && { kind: 'companyPhone', form: 'value', align: 'center' },
      on('companyTax') && { kind: 'companyTax', form: 'inline', align: 'center' },
      { kind: 'title', size: 120, bold: true, align: 'center', ...accent, ...label('title') },
      { kind: 'number', form: 'sides' }, { kind: 'date', form: 'sides' }, { kind: 'validUntil', form: 'sides' }, on('exchangeRate') && { kind: 'exchangeRate', form: 'sides' },
      { kind: 'party', form: 'stack', bold: true, align: 'center' },
      on('partyPhone') && { kind: 'partyPhone', form: 'value', align: 'center', color: 'grey' },
      on('partyAddress') && { kind: 'partyAddress', form: 'value', align: 'center', color: 'grey' }
    ), { gap: 1 });
    add([{ kind: 'line', line: 'dashed' }], { gap: 1.5 });
    add([items], { gap: 1.5 });
    add([{ kind: 'line', line: 'dashed' }], { gap: 1.5 });
  } else {
    const side = d.logo.position;
    const text: PrintPart['align'] = side === 'center' ? 'center' : side === 'left' ? 'end' : 'start';
    const band = d.layout === 'modernLines';
    const who = some(
      { kind: 'company', size: 135, bold: true, align: text!, ...(band ? {} : accent) },
      on('companyAddress') && { kind: 'companyAddress', form: 'value', align: text! },
      on('companyPhone') && { kind: 'companyPhone', form: 'value', align: text! },
      on('companyTax') && { kind: 'companyTax', form: 'inline', align: text! }
    );
    const logo: PrintColumn | null = on('logo') ? { width: 25, parts: [{ kind: 'logo', align: side === 'center' ? 'center' : (side === 'left') === rtl ? 'end' : 'start' }] } : null;
    const title: PrintPart = { kind: 'title', size: 160, bold: true, ...(band ? {} : accent), ...label('title') };
    const meta = some({ kind: 'number', form: 'sides' }, { kind: 'date', form: 'sides' }, { kind: 'validUntil', form: 'sides' }, on('exchangeRate') && { kind: 'exchangeRate', form: 'sides' });
    const party = some({ kind: 'party', form: 'stack', bold: true }, on('partyPhone') && { kind: 'partyPhone', form: 'value', color: 'grey' }, on('partyAddress') && { kind: 'partyAddress', form: 'value', color: 'grey' });
    // the logo's column first when its side is where the language starts
    const logoFirst = (side === 'left') !== rtl;
    if (band) {
      const heading: PrintColumn = { width: 35, parts: [{ ...title, align: 'end' }, { kind: 'number', form: 'value', align: 'end' }] };
      const company: PrintColumn = { parts: who.map((x) => ({ ...x, align: 'start' as const })) };
      beside(logoFirst || side === 'center' ? [logo && { ...logo, width: 20 }, company, heading] : [company, heading, logo && { ...logo, width: 20 }], { fill: 'accent', gap: 0 });
      beside([{ width: 50, parts: party }, { parts: some({ kind: 'date', form: 'stack', bold: true }) }, { parts: some({ kind: 'validUntil', form: 'stack', bold: true }) }, { parts: some(on('exchangeRate') && { kind: 'exchangeRate', form: 'stack', bold: true }) }], { gap: 3 });
    } else {
      // the ledger says the company's name again in the second language, on the other side
      const again: PrintColumn | null = d.layout === 'ledger' && d.secondLang ? { parts: [{ kind: 'companySecond', size: 135, bold: true, align: side === 'center' ? 'center' : 'end' }] } : null;
      if (side === 'center') { add([...(logo?.parts ?? []), ...who, ...(again?.parts ?? [])], { gap: 0.5 }); } else beside(logoFirst ? [logo, { parts: who }, again] : [{ parts: who }, again, logo], { gap: 0 });
      if (d.layout === 'classic') add([{ kind: 'line', line: 'thick', color: 'accent' }], { gap: 2.5 });
      if (d.layout === 'ledger') {
        add([{ kind: 'line', line: 'double' }], { gap: 2.5 });
        add([{ ...title, size: 135, align: 'center' }]);
        beside([{ width: 50, parts: meta }, { parts: some({ kind: 'party', form: 'sides', bold: true }, on('partyPhone') && { kind: 'partyPhone', form: 'sides' }, on('partyAddress') && { kind: 'partyAddress', form: 'sides' }) }], { fill: 'box' });
      } else {
        beside([{ width: 55, parts: [{ ...title, size: d.layout === 'compact' ? 125 : 160 }] }, { parts: meta }], { gap: 3 });
        beside([{ parts: party }], d.layout === 'compact' ? { gap: 2 } : { fill: 'soft', gap: 3 });
      }
    }
    add([items], { gap: d.layout === 'compact' ? 2 : 3 });
  }

  const money = some(
    on('subtotal') && { kind: 'subtotal', form: 'sides' },
    doc === 'voucher' && on('previousBalance') && { kind: 'previousBalance', form: 'sides', ...label('previousBalance') },
    !roll && d.layout !== 'ledger' && { kind: 'line', line: 'thin', color: 'accent' },
    { kind: 'total', form: 'sides', size: 115, bold: true, ...accent, ...label('total') },
    on('usdEquivalent') && { kind: 'usdEquivalent', form: 'sides', ...label('usdEquivalent') },
    { kind: 'tillDetails' },
    doc !== 'voucher' && on('previousBalance') && { kind: 'previousBalance', form: 'sides', ...label('previousBalance') },
    on('partyBalance') && { kind: 'partyBalance', form: 'sides', bold: true, ...label('partyBalance') }
  );
  const words = some(on('amountWords') && { kind: 'amountWords', form: roll ? 'value' : 'stack', color: 'grey' });
  if (roll) { add(money, { gap: 1 }); add(words, { gap: 1.5 }); }
  // the totals at the end of the page; without the words, an empty text holds the other half
  else beside([{ width: 50, parts: words.length ? words : [{ kind: 'text', text: '' }] }, { width: 50, parts: money }], d.layout === 'ledger' ? { fill: 'box', gap: 0 } : {});

  add(some(
    on('notes') && { kind: 'notes', form: 'value' },
    on('terms') && { kind: 'terms', form: 'stack', ...label('terms') },
    on('bankDetails') && { kind: 'bankDetails', form: 'stack', ...label('bankDetails') }
  ));
  const signs = some(
    on('qr') && { kind: 'qr', align: 'center' },
    on('signatures') && { kind: 'signPrepared', ...label('preparedBy') },
    on('signatures') && { kind: 'signReceived', ...label('receivedBy') },
    on('stamp') && { kind: 'stamp', align: 'center', ...label('stamp') }
  );
  if (roll) { add(signs, { gap: 2.5 }); if (doc === 'pos') add([{ kind: 'barcode', align: 'center' }], { gap: 2.5 }); }
  else {
    beside(signs.map((x) => ({ parts: [x] })), { gap: 8 });
    // a till's receipt on a page: a return finds the sale by its barcode there too
    if (doc === 'pos') add([{ kind: 'barcode', align: 'center' }], { gap: 4 });
  }
  add([{ kind: 'footer', align: 'center', size: 90, color: 'grey' }], { gap: 4 });
  return rows;
}
