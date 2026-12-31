import { useMemo, type CSSProperties, type ReactNode } from 'react';
import {
  columnApplies, formatAmount, widthsOf,
  type CurrencyCode, type Lang, type Names, type PartPath, type PrintDesign, type PrintPart, type PrintPartKind, type PrintRow, type PrintTable, type TableColumn
} from '@qasa/core';
import type { I18n, Key } from '../i18n.ts';
import { isKey } from '../i18n.ts';
import { unitName } from '../pages/Items.tsx';
import { ReceiptBarcode } from '../pos/ReceiptBarcode.tsx';
import { code128Encodable, encodeCode128 } from './barcode.ts';
import { ItemImage } from './ItemImage.tsx';
import { InvoiceQr } from './InvoiceQr.tsx';
import { encodeQr, qrSvgPath } from './qr.ts';
import { balanceLabelKey, type PrintItemLine, type PrintModel } from './print-model.ts';
import type { PrintProfileView } from './print-api.ts';

/**
 * Draws a paper arranged by hand (core's print-rows.ts): its rows from top to bottom, each part as text, a line, a code
 * or the table. On paper a part with nothing to say (no discount, no customer, no logo) takes no room; in the editor
 * its name stands there, faint, so it can be found and moved. Every word of the design is put in as text.
 */

/** What PrintDocument worked out already and both ways of drawing use. */
export interface PaperBits {
  L: I18n;
  second: I18n | null;
  model: PrintModel;
  design: PrintDesign;
  profile: PrintProfileView | null;
  company: Names;
  logo: string | null;
  /** "Cancelled" and "Draft", printed beside the title, or at the top of a paper whose title was taken off */
  marks: ReactNode;
  marked: boolean;
  licence: ReactNode;
  rate: string | null;
  words: string;
  usd: { currency: CurrencyCode; amount: number } | null;
  itemName(n: Names | string): string;
  lineQty(l: PrintItemLine): ReactNode;
  batchesOf(l: PrintItemLine): ReactNode;
  barcodeCell(code: string): ReactNode;
  /** where the items' pictures come from (their licences ask for it), under the table */
  credits: ReactNode;
  sampleQr: ReactNode;
  preview: boolean;
}

/** The editor's hold on the paper: which part is chosen, and what to do when one is pressed or typed in. */
export interface PaperEditing {
  selected: PartPath | null;
  typing: boolean;
  /** a part's name in the editor's own language (shown where the part has nothing to print) */
  partName(kind: PrintPartKind): string;
  onDown(e: React.PointerEvent, path: PartPath): void;
  onOpen(path: PartPath): void;
  onFocus(path: PartPath): void;
  onText(text: string): void;
  /** the words a new text comes with: they are chosen, so the first letter typed takes their place */
  fresh(text: string): boolean;
  /** the typing ended; byKey: with Escape, so the keys go on working on the part */
  onTyped(byKey?: boolean): void;
}

const LABEL_KEY: Partial<Record<PrintPartKind, Key>> = {
  companyAddress: 'pd_h_address', companyPhone: 'pd_h_phone', companyTax: 'pp_taxShort', number: 'pd_h_number', date: 'pd_h_date', validUntil: 'pd_h_validUntil',
  exchangeRate: 'pd_h_rate', preparedBy: 'pd_h_preparedBy', partyPhone: 'pd_h_phone', partyAddress: 'pd_h_address', total: 'pd_h_total', amountWords: 'pd_h_words',
  usdEquivalent: 'pd_h_usd', previousBalance: 'pd_h_previousBalance', notes: 'pd_f_notes', terms: 'pd_h_terms', bankDetails: 'pd_h_bank',
  signPrepared: 'pd_h_preparedBy', signReceived: 'pd_h_receivedBy', stamp: 'pd_h_stamp', thanks: 'pos_thanks'
};
/** The till's receipt says some of them its own way, as the standard receipt does. */
const TILL_KEY: Partial<Record<PrintPartKind, Key>> = { number: 'pos_no', date: 'pos_dateTime', preparedBy: 'pos_cashier', total: 'pos_total' };

/** The program's name for a part, in the paper's words: what prints until the part is given a name of its own. */
export function partLabelKey(kind: PrintPartKind, model: Pick<PrintModel, 'doc' | 'partyRole' | 'titleKey'>): Key | null {
  if (kind === 'title') return isKey(model.titleKey) ? model.titleKey : 'pd_h_title';
  if (kind === 'party') return model.doc === 'pos' ? 'pos_customer' : model.partyRole === 'customer' ? 'pd_h_customer' : model.partyRole === 'supplier' ? 'pd_h_supplier' : 'pd_h_party';
  if (kind === 'partyBalance') return balanceLabelKey(model.doc);
  // (the till's total is said with the same word as a page's subtotal)
  if (kind === 'subtotal') return model.doc === 'pos' ? 'pe_beforeDiscount' : 'pd_h_subtotal';
  return (model.doc === 'pos' ? TILL_KEY[kind] : undefined) ?? LABEL_KEY[kind] ?? null;
}

const COLUMN_KEY: Record<TableColumn, Key | null> = {
  n: null, image: null, code: 'pd_h_code', name: 'pd_h_item', barcode: 'pd_h_barcode', unit: 'pd_h_unit', qty: 'pd_h_qty', price: 'pd_h_price', amount: 'pd_h_amount'
};
export function columnLabelKey(key: TableColumn, doc: PrintModel['doc']): Key | null {
  return doc === 'pos' && key === 'amount' ? 'pos_total' : COLUMN_KEY[key];
}

const NUMBERS: readonly TableColumn[] = ['qty', 'price', 'amount'];
const rtlOf = (lang: Lang) => lang !== 'en';
/** Said as a real side: a text of the shop's own turns its own way (dir="auto"), its place on the paper stays the design's. */
const sideOf = (align: PrintPart['align'], rtl: boolean): 'left' | 'center' | 'right' => (align === 'center' ? 'center' : (align === 'end') === rtl ? 'left' : 'right');

export function PrintRows({ bits, rows, editing }: { bits: PaperBits; rows: readonly PrintRow[]; editing?: PaperEditing | undefined }) {
  const { L, model, marked, marks } = bits;
  const roll = bits.design.paper === '80mm';
  const kinds = new Set(rows.flatMap((r) => r.cols.flatMap((c) => c.parts.map((x) => x.kind))));

  return (
    <>
      {/* a cancelled paper or a draft says so also when its title was taken off */}
      {marked && !kinds.has('title') && <div className="qw-marks">{marks}</div>}
      {rows.map((row, r) => {
        const cols = row.cols.map((c, ci) => c.parts.map((part, pi) => ({ part, path: { row: r, col: ci, part: pi }, body: partBody(part, bits, kinds, roll) })));
        if (!editing && !cols.some((c) => c.some((x) => x.body !== null))) return null;
        const widths = row.cols.length > 1 ? widthsOf(row) : null;
        const has = (...k: PrintPartKind[]) => cols.some((c) => c.some((x) => k.includes(x.part.kind)));
        const table = has('items');
        return (
          <div
            key={r} data-row={editing ? r : undefined}
            className={`qw-row${row.fill ? ` qw-fill-${row.fill}` : ''}${table ? ' qw-has-table' : ''}${has('logo') ? ' qw-middle' : has('signPrepared', 'signReceived', 'stamp') ? ' qw-bottom' : ''}`}
            style={row.gap !== undefined ? { marginBlockStart: `${row.gap}mm` } : undefined}
          >
            {/* a logo's column gives its place to the rest while there is no logo; any other keeps it, empty */}
            {cols.map((parts, ci) => (!editing && parts.every((x) => x.part.kind === 'logo' && x.body === null) ? null : (
              <div key={ci} data-col={editing ? ci : undefined} className="qw-col" style={widths ? { flex: `${widths[ci]} 1 0` } : undefined}>
                {parts.map(({ part, path, body }) => (
                  editing ? <EditedPart key={path.part} part={part} path={path} body={body} editing={editing} rtl={rtlOf(L.lang)} />
                    : body !== null && <div key={path.part} className={partClass(part)} style={partStyle(part, rtlOf(L.lang))}>{body}</div>
                ))}
              </div>
            )))}
          </div>
        );
      })}
      {/* what a quotation adds to a design made for invoices, when the design has no place for it */}
      {model.validUntil && !kinds.has('validUntil') && !kinds.has('date') && <div className="qw-row"><div className="qw-col"><div className="qw-part">{L.t('pd_h_validUntil')}: <span className="num">{L.date(model.validUntil)}</span></div></div></div>}
    </>
  );
}

function partClass(part: PrintPart): string {
  return `qw-part qw-${part.kind}${part.bold ? ' qw-bold' : ''}${part.color ? ` qw-c-${part.color}` : ''}`;
}

function partStyle(part: PrintPart, rtl: boolean): CSSProperties | undefined {
  const size = part.size && part.size !== 100 ? part.size / 100 : 1;
  // (a picture or a code grows by --qw-size: its millimetres, not its letters)
  return { ...(size !== 1 ? { '--qw-size': String(size) } : {}), textAlign: sideOf(part.align, rtl) } as CSSProperties;
}

function EditedPart({ part, path, body, editing, rtl }: { part: PrintPart; path: PartPath; body: ReactNode; editing: PaperEditing; rtl: boolean }) {
  const s = editing.selected;
  const chosen = !!s && s.row === path.row && s.col === path.col && s.part === path.part;
  const typing = chosen && editing.typing && part.kind === 'text';
  const name = editing.partName(part.kind);
  return (
    <div
      className={`${partClass(part)} qw-edit${chosen ? ' qw-chosen' : ''}${body === null ? ' qw-nothing' : ''}`} style={partStyle(part, rtl)}
      data-part={path.part} role="button" tabIndex={0} aria-label={name} aria-pressed={chosen} title={chosen ? undefined : name}
      onPointerDown={(e) => { if (!typing) editing.onDown(e, path); }} onDoubleClick={() => editing.onOpen(path)} onFocus={() => editing.onFocus(path)}
    >
      {typing
        ? <textarea className="qw-typing" dir="auto" autoFocus value={part.text ?? ''} rows={Math.max(1, (part.text ?? '').split('\n').length)} style={{ textAlign: 'inherit' }}
          onFocus={(e) => { if (editing.fresh(part.text ?? '')) e.target.select(); else e.target.setSelectionRange(e.target.value.length, e.target.value.length); }} onChange={(e) => editing.onText(e.target.value)} onBlur={() => editing.onTyped()} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') editing.onTyped(true); }} />
        : body ?? <span className="qw-name">{name}</span>}
    </div>
  );
}

/** What a part prints on this paper, or null when it has nothing to say. */
function partBody(part: PrintPart, bits: PaperBits, kinds: ReadonlySet<PrintPartKind>, roll: boolean): ReactNode {
  const { L, second, model, profile, design } = bits;
  const kind = part.kind;
  const key = partLabelKey(kind, model);
  const words = (own: string | undefined, k: Key | null): ReactNode => (
    <>{own || (k ? L.t(k) : '')}{second && k && <>{' '}<span className="qd-second" dir={second.dir}>{second.t(k)}</span></>}</>
  );
  const label = words(part.label, key);
  const money = (amount: number, currency: CurrencyCode = model.currency) => L.money(amount, currency);
  /** a name and its value, the way the part has them */
  const pair = (value: ReactNode, cls = '', name: ReactNode = label, k?: string, form = part.form ?? 'sides'): ReactNode => {
    // (the number's own direction stays inside: the value's place is the paper's)
    const v = <span className="qw-v">{cls ? <span className={cls}>{value}</span> : value}</span>;
    switch (form) {
      case 'value': return <div key={k}>{v}</div>;
      case 'inline': return <div key={k} className="qw-inline"><span className="qw-l">{name}</span>: {v}</div>;
      case 'stack': return <div key={k} className="qw-stack"><div className="qw-l">{name}</div>{v}</div>;
      default: return <div key={k} className="qw-sides"><span className="qw-l">{name}</span>{v}</div>;
    }
  };

  /** for a second line under the part's own: a value alone would not say what it is */
  const named = part.form === 'value' ? 'inline' : part.form ?? 'sides';
  const temporary = model.temporaryNumber && <div className="qw-note">{L.t('pos_offlineReceipt')}</div>;

  switch (kind) {
    case 'logo': return bits.logo ? <img className="qw-logo-img" src={bits.logo} alt="" /> : null;
    case 'company': return L.name(bits.company) || null;
    case 'companySecond': return second && second.name(bits.company) ? <span dir={second.dir} lang={second.lang === 'ku' ? 'ckb' : second.lang}>{second.name(bits.company)}</span> : null;
    case 'companyAddress': return profile?.address ? pair(profile.address) : null;
    case 'companyPhone': return profile?.phone ? pair(L.digitsOf(profile.phone), 'ltr') : null;
    case 'companyTax': return profile?.taxNumber ? pair(L.digitsOf(profile.taxNumber), 'ltr') : null;
    case 'title': return <>{label}{bits.marks}</>;
    case 'number': return (
      <>
        {pair(model.number ?? L.t('draft'), 'ltr')}
        {temporary}
      </>
    );
    case 'date': {
      const day = model.time ? <span className="ltr">{L.date(model.date)} {L.time(model.time)}</span> : L.date(model.date);
      // a quotation printed with a design made for invoices still says until when it is valid
      return <>{pair(day, 'num')}{model.validUntil && !kinds.has('validUntil') && pair(L.date(model.validUntil), 'num', words(undefined, 'pd_h_validUntil'), undefined, named)}</>;
    }
    case 'validUntil': return model.validUntil ? pair(L.date(model.validUntil), 'num') : null;
    case 'exchangeRate': return bits.rate ? pair(bits.rate, 'num') : null;
    case 'preparedBy': return model.preparedBy ? pair(model.preparedBy) : null;
    case 'barcode': {
      if (!model.number || model.temporaryNumber || model.status === 'draft' || !code128Encodable(model.number)) {
        // no bars for this number: where it stands nowhere else on the paper, it is said in letters
        return kinds.has('number') ? null : <><span className="ltr">{model.number ?? L.t('draft')}</span>{temporary}</>;
      }
      return <div className={roll ? 'qw-bars qw-bars-roll' : 'qw-bars'}><ReceiptBarcode bars={encodeCode128(model.number, { shortTail: true })} /></div>;
    }
    case 'qr': {
      if (!model.verifyInvoiceId) return null;
      const size = Math.round((roll ? 84 : 96) * ((part.size ?? 100) / 100));
      return <div className="qw-code">{bits.preview || model.verifyInvoiceId === 'sample' ? bits.sampleQr : <InvoiceQr invoiceId={model.verifyInvoiceId} size={size} />}</div>;
    }
    case 'party': {
      if (!model.party) return null;
      return (
        <>
          {pair(<>{model.party.name}{model.party.code && <span className="qw-soft"> · <span className="ltr qd-nb">{model.party.code}</span></span>}</>)}
          {/* the customer's licence as their card has it, on every design when it is filled in */}
          {bits.licence && <div className="qw-soft qw-inline"><span className="qw-l">{words(undefined, 'bns_licencePaper')}</span>: {bits.licence}</div>}
        </>
      );
    }
    case 'partyPhone': return model.party?.phone ? pair(L.digitsOf(model.party.phone), 'ltr') : null;
    case 'partyAddress': return model.party?.address ? pair(model.party.address) : null;
    case 'items': {
      const pictured = !roll && part.table?.columns.some((c) => c.key === 'image');
      return part.table ? <><Table table={part.table} bits={bits} roll={roll} words={words} />{pictured && bits.credits}</> : null;
    }
    case 'subtotal': {
      if (model.lines.length === 0 || model.discount <= 0) return null;
      const less = model.discountRows?.length ? model.discountRows : null;
      return (
        <>
          {pair(money(model.subtotal), 'num')}
          {less ? less.map((x, i) => pair(x.value, 'num', x.manual ? words(design.labels.discount, 'pd_h_discount') : x.label, `d${i}`, named))
            : pair(money(model.discount), 'num', words(design.labels.discount, 'pd_h_discount'), undefined, named)}
        </>
      );
    }
    case 'total': return pair(money(model.total), 'num qd-nb');
    case 'amountWords': return bits.words ? pair(bits.words) : null;
    case 'usdEquivalent': return bits.usd ? pair(money(bits.usd.amount, bits.usd.currency), 'num') : null;
    case 'tillDetails': {
      // the customer's debt before and now is said once: by the balances, when the paper has both and they are known. In
      // dinars only: a dollar sale's debt is in dollars there, and the balances are always the account's dinars
      const said = model.currency === 'IQD' && kinds.has('previousBalance') && kinds.has('partyBalance') && model.previousBalance !== null && model.partyBalance !== null;
      const list: { label: ReactNode; value: string; strong?: boolean }[] = [
        ...(model.tillRows ?? []).filter((x) => !(x.debt && said)),
        ...(model.tender ? [{ label: words(undefined, 'pos_paid'), value: money(model.tender.paid) }, { label: words(undefined, 'pos_change'), value: money(model.tender.change) }] : [])
      ];
      return list.length ? list.map((x, i) => <div key={i} className={`qw-sides${x.strong ? ' qw-bold' : ''}`}><span className="qw-l">{x.label}</span><span className="qw-v num">{x.value}</span></div>) : null;
    }
    case 'previousBalance': return model.previousBalance !== null ? pair(money(model.previousBalance, 'IQD'), 'num') : null;
    case 'partyBalance': return model.partyBalance !== null ? pair(money(model.partyBalance, 'IQD'), 'num') : null;
    case 'notes': return model.notes ? pair(<span className="qw-lines">{model.notes}</span>) : null;
    case 'terms': return model.terms || design.terms ? pair(<span className="qw-lines">{model.terms || design.terms}</span>) : null;
    case 'bankDetails': return design.bankDetails ? pair(<span className="qw-lines">{design.bankDetails}</span>) : null;
    case 'signPrepared': return <div className="qw-sign"><div className="qw-l">{label}</div><div className="qw-sign-name">{model.preparedBy}</div></div>;
    case 'signReceived': return <div className="qw-sign"><div className="qw-l">{label}</div><div className="qw-sign-name">&nbsp;</div></div>;
    case 'stamp': return <div className="qw-stamp-box"><span>{label}</span></div>;
    case 'thanks': return label;
    case 'footer': return profile?.footer ? <span className="qw-lines" dir="auto">{profile.footer}</span> : null;
    case 'text': return part.text?.trim() ? <div className="qw-lines" dir="auto" style={{ textAlign: 'inherit' }}>{part.text}</div> : null;
    case 'link': return part.text?.trim() ? <LinkQr text={part.text.trim()} /> : null;
    case 'line': return <div className={`qw-rule qw-rule-${part.line ?? 'thin'}`} />;
    default: return null;
  }
}

function LinkQr({ text }: { text: string }) {
  const qr = useMemo(() => { try { return qrSvgPath(encodeQr(text, 'M'), 2); } catch { return null; } }, [text]);
  return qr && <svg className="qw-link" viewBox={`0 0 ${qr.size} ${qr.size}`} shapeRendering="crispEdges" aria-hidden="true"><path d={qr.path} fill="#000" /></svg>;
}

function Table({ table, bits, roll, words }: { table: PrintTable; bits: PaperBits; roll: boolean; words(own: string | undefined, k: Key | null): ReactNode }) {
  const { L, model, itemName, lineQty, batchesOf } = bits;
  const amount = (n: number) => (table.currency ? L.money(n, model.currency) : typeof n === 'number' ? L.ltr(formatAmount(n, model.currency, L.digits === 'eastern' && L.lang !== 'en' ? 'eastern' : 'western')) : '');
  const cls = `qw-table qw-rules-${table.rules} qw-head-${table.head}${table.stripes ? ' qw-stripes' : ''}${table.centred ? ' qw-centred' : ''}`;

  // a voucher has no items: its table is the accounts it moves
  if (model.accountLines.length > 0) {
    return (
      <table className={cls}>
        <thead><tr><th>{words(undefined, 'pd_h_accountCode')}</th><th className="qw-t-name">{words(undefined, 'pd_h_account')}</th><th className="qw-t-num">{words(undefined, 'pd_h_debit')}</th><th className="qw-t-num">{words(undefined, 'pd_h_credit')}</th></tr></thead>
        <tbody>
          {model.accountLines.map((l, i) => (
            <tr key={i}>
              <td><span className="ltr">{l.accountCode}</span></td>
              <td className="qw-t-name">{L.name(l.accountName)}{l.description && <div className="qw-soft">{l.description}</div>}</td>
              <td className="qw-t-num num">{l.debit ? L.money(l.debit, model.currency) : ''}</td>
              <td className="qw-t-num num">{l.credit ? L.money(l.credit, model.currency) : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  if (model.lines.length === 0) return null;
  const columns = table.columns.filter((c) => columnApplies(c.key, model.doc, roll));

  if (table.form === 'lines') {
    const has = (k: TableColumn) => columns.some((c) => c.key === k);
    return (
      <div className={`qw-list qw-rules-${table.rules}`}>
        {model.lines.map((l, i) => (
          <div className="qw-item" key={i}>
            <div>{has('n') && <span className="num">{L.int(i + 1)}. </span>}{itemName(l.name)}{has('code') && l.code && <span className="qw-soft"> · <span className="ltr qd-nb">{l.code}</span></span>}</div>
            {l.description && <div className="qw-soft">{l.description}</div>}
            {table.batch && batchesOf(l)}
            <div className="qw-sides num">
              <span>{has('qty') && lineQty(l)}{has('qty') && has('unit') && l.unit ? ` ${unitName(L, l.unit)}` : ''}{has('qty') && has('price') && ' × '}{has('price') && amount(l.unitPrice)}</span>
              {has('amount') && <strong>{amount(l.amount)}</strong>}
            </div>
          </div>
        ))}
      </div>
    );
  }

  const cell = (key: TableColumn, l: PrintItemLine, i: number): ReactNode => {
    switch (key) {
      case 'n': return L.int(i + 1);
      case 'image': return l.itemId ? <ItemImage itemId={l.itemId} name={itemName(l.name)} size={28} /> : null;
      case 'code': return <span className="ltr">{l.code ?? ''}</span>;
      case 'name': return <>{itemName(l.name)}{l.description && <div className="qw-soft">{l.description}</div>}{table.batch && batchesOf(l)}</>;
      case 'barcode': return l.barcode ? bits.barcodeCell(l.barcode) : null;
      case 'unit': return l.unit ? unitName(L, l.unit) : '';
      case 'qty': return lineQty(l);
      case 'price': return amount(l.unitPrice);
      case 'amount': return amount(l.amount);
    }
  };
  const columnClass = (key: TableColumn) => `qw-t-${key}${NUMBERS.includes(key) ? ' qw-t-num' : ''}`;
  return (
    <table className={cls}>
      <thead><tr>{columns.map((c) => <th key={c.key} className={columnClass(c.key)}>{c.key === 'n' ? c.label || '#' : words(c.label, columnLabelKey(c.key, model.doc))}</th>)}</tr></thead>
      <tbody>
        {model.lines.map((l, i) => (
          <tr key={i}>{columns.map((c) => <td key={c.key} className={`${columnClass(c.key)}${NUMBERS.includes(c.key) || c.key === 'n' ? ' num' : ''}`}>{cell(c.key, l, i)}</td>)}</tr>
        ))}
      </tbody>
    </table>
  );
}
