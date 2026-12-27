import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { LoyaltyUse, loyaltyLines } from '../industry/Loyalty.tsx';
import { categoriesApi, inCategory } from '../industry/categories-api.ts';
import { CategoryOptions } from '../industry/CatalogPickers.tsx';
import {
  amountInWords, bonusQtyText, fromBaseQty, invoiceTotals, isExpired, isFreeLine, pairBonus, remainingShare, rateFromX100, roundHalfUp, toBase, toBaseQty, todayIso, toWesternDigits,
  type CurrencyCode, type InvoiceDocKind, type InvoiceInput, type InvoiceKind, type InvoiceStatus, type PaymentMode
} from '@qasa/core';
import { api, ApiError, pendingRequests, type ControlledAtPost, type InvoiceView, type ItemView, type LicencePolicy } from '../api.ts';
import {
  AccountCombo, AmountInput, EmptyState, ErrorBox, Icon, InvoiceStatusChip, Modal, QtyInput, SplitButton, useData, useLandHome, useLoad, useMay, usePageNav, useToast,
  type PageNav, type PickOption, type SplitChoice
} from '../components.tsx';
import { isKey, useI18n, type Key } from '../i18n.ts';
import { go, href } from '../router.ts';
import { InvoicesTable } from './Parties.tsx';
import { averageCost, qtyText, unitName } from './Items.tsx';
import { InvoiceQr } from '../industry/InvoiceQr.tsx';
import { pricesApi } from '../industry/prices-api.ts';
import { offersApi } from '../industry/offers-api.ts';
import { DesignedPrint } from '../industry/PrintDocument.tsx';
import { invoiceModel, lineBatches } from '../industry/print-model.ts';
import { useRatePrefill } from '../industry/fx-prefill.ts';
import { InvoiceWhatsApp, sendOnWhatsAppOnOpen } from '../industry/WhatsAppShare.tsx';
import { reverseDefaultDate } from '../industry/ReverseModal.tsx';
import { afterPaint, printDocument, whenQuiet, type PrintResult } from '../industry/printing.ts';
import { PartyPicker } from '../industry/PartyPicker.tsx';
import { focusLineQty, ItemPicker, withAdded } from '../industry/QuickItemForm.tsx';
import { mayPostInvoice, printedOk, rememberChoice, rememberedChoice, runSaveFlow, saveChoices, type SaveChoice } from '../industry/save-flow.ts';
import { creditPartyNote, partyAskedAfter } from './pos-logic.ts';
import { baseQty, factorOf, holdsText, salePriceFor, unitChoices, unitLabel, type LineUnit } from '../industry/units.ts';
import { BatchInFields, BatchPick, useExpiredConfirm } from '../industry/BatchFields.tsx';
import { askControlledOnOpen, RxTick, useControlledBefore, useControlledPrompt, usePharmacyOn, useRxItems } from '../industry/PharmacyPrompts.tsx';
import { invoiceRows } from '../industry/bonus-api.ts';
import { QuickVoucherButton } from '../industry/QuickVoucher.tsx';
import { invoiceOpen } from '../industry/quick-voucher.ts';
import { DocAmount } from '../Amount.tsx';
import { ClothingGridButton, linesIn } from '../industry/ClothingTools.tsx';
import { sendReturn } from '../industry/returns-api.ts';
import { useRefundPin } from '../pos/Supervisor.tsx';

const STATUSES: (InvoiceStatus | '')[] = ['', 'draft', 'posted', 'cancelled'];

const isReturnKind = (kind: InvoiceDocKind) => kind === 'sale_return' || kind === 'purchase_return';

/** فواتير المبيعات / فواتير الشراء / المردودات */
export function Invoices({ kind }: { kind: InvoiceDocKind }) {
  const { t } = useI18n();
  const [status, setStatus] = useState<InvoiceStatus | ''>('');
  const [q, setQ] = useState('');
  const { data, error } = useLoad(() => api.invoices({ kind, status, q: q.trim() }), [kind, status, q]);
  // a new invoice only for someone who may make one of this kind (may.ts): sales, or purchases
  const mayMake = useMay()(kind === 'sale' || kind === 'sale_return' ? 'sale' : 'purchase');
  return (
    <div className="stack">
      <div className="row">
        {isReturnKind(kind) ? <span className="muted">{t('returnsHelp')}</span> : (
          <>
            {mayMake && <a className="btn primary" href={href(`new-invoice/${kind}`)}><Icon name="plus" size={16} />{kind === 'sale' ? t('newSale') : t('newPurchase')}</a>}
            <a className="btn" href={href(kind === 'sale' ? 'customers' : 'suppliers')}>{kind === 'sale' ? t('customers') : t('suppliers')}</a>
          </>
        )}
        <span className="spacer" />
        <input className="input" style={{ width: 240 }} type="search" placeholder={t('search')} aria-label={t('search')} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="row">
        <div className="track">
          {STATUSES.filter((s) => !isReturnKind(kind) || s !== 'draft').map((s) => <button key={s || 'all'} type="button" aria-pressed={status === s} onClick={() => setStatus(s)}>{s ? t(s) : t('all')}</button>)}
        </div>
      </div>
      <ErrorBox error={error} />
      <div className="card">{data && (data.length > 0 ? <InvoicesTable invoices={data} /> : q.trim() || status
        ? <EmptyState compact icon="search" title={t('es_search')} text={t('es_searchText')} />
        : isReturnKind(kind) ? <EmptyState icon="undo" title={t('ux_noReturnsTitle')} text={t('ux_noReturnsYet')} />
        : <EmptyState icon="invoice" title={t('es_invoices')} text={t('es_invoicesText')} action={isReturnKind(kind) || !mayMake ? undefined : { label: kind === 'sale' ? t('newSale') : t('newPurchase'), icon: 'plus', href: href(`new-invoice/${kind}`) }} />)}</div>
    </div>
  );
}

/* ---------- editor ---------- */

/** qtyMilli: as typed in the line's unit (null: the item's base unit); unitPrice: per that unit. */
interface Row {
  key: number; itemId: string; qtyMilli: number | null; unitPrice: number | null; description: string; unit: LineUnit;
  /** 2.1: goods given or received free with it ("10 + 2"), in the same unit; saved as a line of its own at price 0 */
  freeMilli?: number | null;
  /** batches: what a purchase line brings in; the batch a sale line is pinned to ('' automatic) */
  batchNo?: string; expiry?: string; batchId?: string;
  /** a pharmacy's sale line of a prescription-only medicine: the "prescription seen" tick (a reminder; 2.1: a controlled one's record starts with it) */
  rxSeen?: boolean;
}

let rowKey = 1;
const emptyRow = (): Row => ({ key: rowKey++, itemId: '', qtyMilli: 1000, unitPrice: null, description: '', unit: null });

type InvoiceLine = InvoiceView['lines'][number];
/** A line's quantity as it was typed: in the line's unit, else in the item's own. */
const typedQty = (l: InvoiceLine): number => (l.lineUnit && l.unitQtyMilli !== null ? l.unitQtyMilli : l.qtyMilli);
const hasFree = (r: Row): boolean => (r.freeMilli ?? 0) > 0;

/**
 * A saved invoice's lines as the editor's rows. A free line goes back into the bonus box of the paid line before it only
 * when saving writes the same two lines again: one with another batch, or a note of its own, stays a row of its own.
 */
function rowsOfLines(lines: readonly InvoiceLine[]): Row[] {
  const row = (l: InvoiceLine, freeMilli: number | null = null): Row => ({
    key: rowKey++, itemId: l.itemId, qtyMilli: typedQty(l), unitPrice: l.unitPrice, freeMilli,
    description: l.description, unit: l.lineUnit, batchNo: l.batchNo ?? '', expiry: l.expiry ?? '', batchId: l.batchId ?? ''
  });
  const batchOf = (l: InvoiceLine) => [l.batchNo ?? '', l.expiry ?? '', l.batchId ?? ''].join('\n');
  return invoiceRows(lines).flatMap(({ paid, free }) => {
    if (!paid || !free) return [row((paid ?? free)!)];
    return batchOf(paid) === batchOf(free) ? [row(paid, typedQty(free))] : [row(paid), row(free)];
  });
}

/**
 * The server names a line by its place in the invoice, the page by the row it shows (a row with a bonus is two lines):
 * a refusal's line numbers as the page has them. `rowOfLine`: the row (1 on) of each line, in the lines' order.
 */
function atRows(error: unknown, rowOfLine: readonly number[]): unknown {
  if (!(error instanceof ApiError) || !Array.isArray(error.details)) return error;
  return new ApiError(error.status, error.code, (error.details as { line?: unknown }[]).map((d) => {
    const row = typeof d?.line === 'number' ? rowOfLine[d.line - 1] : undefined;
    return row ? { ...d, line: row } : d;
  }));
}

// a sale whose question about its controlled medicines was closed: not posted, and no error either
const NOT_POSTED = new Error('not posted');

/**
 * 2.1: asks who a sale's controlled medicines go to, before it is posted, from the lines of the sale as saved: their
 * numbers are the ones the server keeps the answers under. A paid line and its bonus are asked about once, and both get
 * the answer. `rxSeen`: the lines whose "prescription seen" box was ticked in the editor. Null: do not post.
 */
async function askControlled(v: Pick<InvoiceView, 'lines' | 'partyId' | 'partyLicenceNo'>, ask: ReturnType<typeof useControlledBefore>['ask'], rxSeen: ReadonlySet<number> = new Set()): Promise<ControlledAtPost[] | null> {
  // (the pairs the server makes: core/bonus.ts, whatever is written on the free line)
  const rows = pairBonus(v.lines.map((l) => ({ lineNo: l.lineNo, itemId: l.itemId, itemName: l.itemName, unitPrice: l.unitPrice, qtyMilli: l.qtyMilli, unit: l.lineUnit })));
  const answers = await ask({
    lines: rows.map((r) => (r.paid ?? r.free)!).map((l) => ({ lineNo: l.lineNo, itemId: l.itemId, itemName: l.itemName, ...(rxSeen.has(l.lineNo) ? { rxSeen: true } : {}) })),
    partyLicenceNo: v.partyLicenceNo ?? null, buyer: v.partyId
  });
  if (!answers) return null;
  return [...answers, ...rows.flatMap(({ paid, free }) => {
    const same = paid && free ? answers.find((a) => a.lineNo === paid.lineNo) : undefined;
    return same && !answers.some((a) => a.lineNo === free!.lineNo) ? [{ ...same, lineNo: free!.lineNo }] : [];
  })];
}

/** What the company's rule finds wrong with a customer's licence on a day (it counts through its last day), as their card has it. */
export function licenceNote(policy: LicencePolicy, card: { licenceNo?: string | null | undefined; licenceExpiry?: string | null | undefined }, date: string): 'missing' | 'ended' | null {
  // (an office server from before 2.1 sends no licence at all: nothing is known, so nothing is said)
  if (policy === 'off' || card.licenceNo === undefined) return null;
  return !card.licenceNo?.trim() ? 'missing' : isExpired(card.licenceExpiry || null, date) ? 'ended' : null;
}

/** Under the customer of a sale: their licence number is missing or its date has passed, when the company looks at licences at all. */
export function LicenceChip({ licenceNo, licenceExpiry, date }: { licenceNo: string | null | undefined; licenceExpiry: string | null | undefined; date: string }) {
  const i18n = useI18n();
  const { t } = i18n;
  // (an older office server has no such setting: no rule, no chip)
  const policy = useLoad(() => api.medicineSettings(), []).data?.licencePolicy ?? 'off';
  const note = licenceNote(policy, { licenceNo, licenceExpiry }, date);
  if (!note) return null;
  return (
    <div role="status">
      <span className={'chip ' + (policy === 'block' ? 'bad' : 'warn')}>{note === 'missing' ? t('bns_licenceMissing') : t('bns_licenceEnded', { d: i18n.date(licenceExpiry!) })}</span>
      {policy === 'block' && <div className="muted small" style={{ marginTop: 3 }}>{t('bns_licenceBlock')}</div>}
    </div>
  );
}

function parseRate(text: string): number | null {
  const s = toWesternDigits(text).replace(/[,٬\s]/g, '').replace('٫', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const value = Math.round(Number(s) * 100);
  return value > 0 ? value : null;
}

/** A price in one currency shown in another, at the invoice rate. */
function convert(amount: number, from: CurrencyCode, to: CurrencyCode, rateX100: number): number {
  if (from === to) return amount;
  return from === 'USD' ? toBase(amount, 'USD', rateX100) : roundHalfUp((amount * 10000) / rateX100);
}

/** The invoice saved last, kept on the page after "… and next": named in a bar, and still printable. */
interface SavedPaper { view: InvoiceView; printed: PrintResult | null; held?: boolean }

// "… and next" from a draft opened for editing goes to the new-invoice page: that page shows what was saved last
// (read when it opens, forgotten once it has opened)
let handover: SavedPaper | null = null;

/** How each way of saving reads on the button, with the line that says what it does. */
const SAVE_LABEL: Record<SaveChoice, { label: Key; hint: Key; icon: string }> = {
  print_next: { label: 'sv_print_next', hint: 'sv_hint_print_next', icon: 'printer' },
  print: { label: 'sv_print', hint: 'sv_hint_print', icon: 'printer' },
  next: { label: 'sv_next', hint: 'sv_hint_next', icon: 'invoice' },
  whatsapp: { label: 'sv_whatsapp', hint: 'sv_hint_whatsapp', icon: 'phone' },
  post: { label: 'actPost', hint: 'sv_hint_post', icon: 'check' },
  draft: { label: 'saveDraft', hint: 'sv_hint_draft', icon: 'doc' }
};

export function InvoiceEditor({ kind: initialKind, id, partyId: initialParty }: { kind?: InvoiceKind; id?: string; partyId?: string }) {
  const i18n = useI18n();
  const { t } = i18n;
  const toast = useToast();
  const { settings, reloadAccounts, permissions, userKey } = useData();
  const [kind, setKind] = useState<InvoiceKind>(initialKind ?? 'sale');
  const [savedId, setSavedId] = useState<string | undefined>(id);
  const [ready, setReady] = useState(!id);
  const [loadError, setLoadError] = useState<unknown>(null);
  usePageNav(id && ready ? INVOICE_NAV[kind] : null);
  const [date, setDate] = useState(todayIso());
  const [partyId, setPartyId] = useState(initialParty ?? '');
  const [warehouseId, setWarehouseId] = useState('');
  const [currency, setCurrency] = useState<CurrencyCode>('IQD');
  const [rateText, setRateText] = useState('');
  // a new invoice in dollars takes the rate board's rate for its date
  const ratePrefill = useRatePrefill({ active: !id, currency, date, setRateText });
  const [payment, setPayment] = useState<PaymentMode>(initialParty || initialKind === 'purchase' ? 'credit' : 'cash');
  const [cashAccount, setCashAccount] = useState('');
  const [discount, setDiscount] = useState<number | null>(null);
  const [notes, setNotes] = useState('');
  const [rows, setRows] = useState<Row[]>(() => [emptyRow()]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // whether the "credit needs a customer / supplier" note may show yet (never on a paper just opened)
  const [partyAsked, setPartyAsked] = useState(false);
  // whether the party box was used (typed in or clicked into), as against the focus merely passing through it
  const partyTouched = useRef(false);
  const expired = useExpiredConfirm();
  const rxItems = useRxItems(usePharmacyOn() && kind === 'sale');
  // the invoice saved last (after "… and next"), and the one being printed: its paper is in the print-only area
  const [paper, setPaper] = useState<SavedPaper | null>(() => (id ? null : handover));
  // a sale posted from a draft opened for editing, handed over to this page by "… and next" (the edit page is gone)
  const [handedSale] = useState<string | undefined>(() => (paper?.view.kind === 'sale' && paper.view.status === 'posted' ? paper.view.id : undefined));
  // a sale posted with "… and next" stays on this page: its controlled medicines are asked for here, as are those of
  // the sale handed over
  const controlled = useControlledPrompt(handedSale);
  // 2.1: the same, asked before the sale is posted; what is still missing after it is asked for as before
  const before = useControlledBefore();
  const [printing, setPrinting] = useState(false);
  // the way of saving picked in this visit; before that, the one this person used last
  const [way, setWay] = useState<SaveChoice | null>(null);
  // one save at a time, also when F9 is pressed twice before the page has drawn "saving"
  const running = useRef(false);
  const printingLast = useRef(false);
  const partyBox = useRef<HTMLInputElement | null>(null);
  // a fresh invoice opened by "… and next": the cursor starts in the customer box
  const focusParty = useRef(!id && !!paper);

  const partyType = kind === 'sale' ? 'customer' : 'supplier';
  const parties = useLoad(() => api.parties({ type: partyType, active: 'true' }), [partyType]);
  const warehouses = useLoad(() => api.warehouses(), []);
  const items = useLoad(() => api.items({ active: 'true', ...(warehouseId ? { warehouseId } : {}) }), [warehouseId]);
  const categories = useLoad(() => categoriesApi.list({ active: 'true' }), []);
  const [lineCategory, setLineCategory] = useState('');

  useEffect(() => {
    if (id) return;
    if (!rateText && settings) setRateText(String(rateFromX100(settings.defaultRateX100)));
    if (!cashAccount && settings) setCashAccount(settings.postingAccounts.cash);
  }, [id, settings, rateText, cashAccount]);

  useEffect(() => {
    if (!warehouseId && warehouses.data?.[0]) setWarehouseId(warehouses.data.find((w) => w.active)?.id ?? warehouses.data[0].id);
  }, [warehouses.data, warehouseId]);

  useEffect(() => {
    if (!id) return;
    api.invoice(id).then((v: InvoiceView) => {
      if (!v.actions.includes('edit') || isReturnKind(v.kind)) { go(`invoice/${v.id}`); return; }
      setKind(v.kind as InvoiceKind);
      setDate(v.date);
      setPartyId(v.partyId ?? '');
      setWarehouseId(v.warehouseId);
      setCurrency(v.currency);
      setRateText(String(rateFromX100(v.currency === 'USD' ? v.rateX100 : settings?.defaultRateX100 ?? 142000)));
      setPayment(v.payment);
      setCashAccount(v.cashAccountCode ?? settings?.postingAccounts.cash ?? '');
      // what was typed: the offers' part is worked out again (1.7)
      setDiscount((v.discount - (v.offerDiscount ?? 0)) || null);
      setNotes(v.notes);
      setRows(rowsOfLines(v.lines));
      setReady(true);
    }, setLoadError);
    // settings only fills blanks; loading once is enough
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const rateX100 = currency === 'USD' ? parseRate(rateText) : 100;
  // The IQD document rate is 100; USD catalog prices still need the company's exchange rate.
  const priceRateX100 = currency === 'USD' ? rateX100 : settings?.defaultRateX100;
  // items added from the item box (1.4.2), until the list is loaded again
  const [addedItems, setAddedItems] = useState<ItemView[]>([]);
  const allItems = useMemo(() => withAdded(items.data, addedItems), [items.data, addedItems]);
  const itemById = useMemo(() => new Map(allItems.map((it) => [it.id, it])), [allItems]);
  const lines = rows.filter((r) => r.itemId || r.unitPrice);
  // the lines as the invoice has them: a row's bonus is a line of its own right after it, the same goods at price 0
  // (from, or into, the same batch); the note stays on the paid line. And the page's row each of them comes from
  const bookLines = lines.flatMap((r) => (hasFree(r) ? [r, { ...r, qtyMilli: r.freeMilli!, unitPrice: 0, description: '' }] : [r]));
  const rowOfLine = bookLines.map((l) => rows.findIndex((r) => r.key === l.key) + 1);
  const totals = invoiceTotals(lines.map((r) => ({ qtyMilli: r.qtyMilli ?? 0, unitPrice: r.unitPrice ?? 0 })), discount ?? 0);
  // 1.7: the offers a sale gets, as the server works them out (shown before saving; worked out again when saved); a
  // row's bonus goes along at nothing, as the server will have it, so the total shown here is the one it saves
  const [offerPreview, setOfferPreview] = useState(0);
  const offerLines = kind === 'sale' && warehouseId ? bookLines.filter((r) => r.itemId && (r.qtyMilli ?? 0) > 0).map((r) => ({
    itemId: r.itemId, qtyMilli: baseQty(itemById.get(r.itemId), r.unit, r.qtyMilli ?? 0) ?? 0,
    amount: invoiceTotals([{ qtyMilli: r.qtyMilli ?? 0, unitPrice: r.unitPrice ?? 0 }], 0).subtotal
  })) : [];
  const offerKey = JSON.stringify([date, warehouseId, currency, rateX100, offerLines]);
  useEffect(() => {
    if (!offerLines.length || offerLines.some((l) => l.qtyMilli <= 0)) { setOfferPreview(0); return; }
    let live = true;
    const timer = window.setTimeout(() => {
      offersApi.preview({ date, warehouseId, currency, ...(currency === 'USD' && rateX100 ? { rateX100 } : {}), lines: offerLines })
        .then((r) => { if (live) setOfferPreview(r.total); }, () => { if (live) setOfferPreview(0); });
    }, 300);
    return () => { live = false; window.clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offerKey]);
  const dueTotal = Math.max(0, totals.total - offerPreview);

  const partyOptions: PickOption[] = (parties.data ?? []).map((p) => ({ id: p.id, code: p.code, label: p.name, search: p.phone, hint: p.balance ? i18n.money(p.balance, 'IQD') : '' }));
  // a category picked above the lines narrows the item list to it and its subcategories (lines already picked stay)
  const picked = new Set(rows.map((r) => r.itemId).filter(Boolean));
  const itemOptions: PickOption[] = allItems
    .filter((it) => kind === 'sale' || it.trackStock)
    .filter((it) => picked.has(it.id) || inCategory(categories.data ?? [], it.categoryId, lineCategory))
    .map((it) => ({
      id: it.id, code: it.code, label: i18n.name(it.name), search: `${it.name.ar} ${it.name.en} ${it.name.ku} ${it.barcode}`,
      hint: it.trackStock ? `${qtyText(i18n, it.qtyMilli)} ${unitName(i18n, it.unit)}` : unitName(i18n, it.unit)
    }));

  const update = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const remove = (key: number) => setRows((rs) => (rs.length > 1 ? rs.filter((r) => r.key !== key) : [emptyRow()]));

  // Sale prices the program filled in (not typed by the user), by line: the customer's price list
  // (wholesale or retail) replaces them, and they follow a change of customer or currency.
  const autoPrices = useRef(new Map<number, number | null>());
  /** A unit's own price in this invoice's currency, or null when it has none (base price × factor then). */
  const ownUnitPrice = (it: ItemView | undefined, unit: LineUnit): number | null => {
    const own = unit ? it?.units.find((u) => u.unit === unit)?.salePrice ?? null : null;
    return own !== null && it && priceRateX100 ? convert(own, it.saleCurrency, currency, priceRateX100) : null;
  };
  function askPrice(key: number, itemId: string, expected: number | null, given?: ItemView) {
    if (kind !== 'sale') return;
    autoPrices.current.set(key, expected);
    // a price in the other currency is converted at this invoice's own rate, not the company's default rate
    const it = given ?? itemById.get(itemId);
    const own = it?.saleCurrency;
    pricesApi.priceFor(itemId, partyId || null, currency, own && own !== currency ? priceRateX100 : null).then((q) => {
      setRows((rs) => rs.map((r) => {
        if (r.key !== key || r.itemId !== itemId || autoPrices.current.get(key) !== r.unitPrice) return r;
        // a customer's price list is per base unit: another unit is the list price × its factor
        const price = salePriceFor(it, r.unit, q.price, { own: ownUnitPrice(it, r.unit), fromList: q.source !== 'retail' });
        autoPrices.current.set(key, price);
        return { ...r, unitPrice: price };
      }));
    }).catch(() => { /* the catalog price stays */ });
  }
  useEffect(() => {
    if (kind !== 'sale') return;
    for (const r of rows) if (r.itemId && autoPrices.current.has(r.key) && autoPrices.current.get(r.key) === r.unitPrice) askPrice(r.key, r.itemId, r.unitPrice);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [partyId, currency]);

  /** The price to fill in for one of `unit` of an item: its sale price (sales) or its average cost (purchases). */
  function catalogPrice(it: ItemView | undefined, unit: LineUnit): number | null {
    if (!it || !priceRateX100) return null;
    if (kind === 'sale') return salePriceFor(it, unit, convert(it.salePrice, it.saleCurrency, currency, priceRateX100), { own: ownUnitPrice(it, unit) });
    if (it.qtyMilli <= 0 || it.value === undefined) return null;
    return roundHalfUp((convert(averageCost(it.qtyMilli, it.value), 'IQD', currency, priceRateX100) * factorOf(it, unit)) / 1000);
  }

  /**
   * `given`: an item just added from the item box, which the page's list may not have yet; `weighed`: the weight a
   * scale's label scanned for it puts on the line (thousandths of its base unit)
   */
  function pickItem(key: number, itemId: string, given?: ItemView, weighed?: number | null) {
    const it: ItemView | undefined = given ?? itemById.get(itemId);
    // a new line starts in the item's sale (or purchase) unit; a scale's weight is in its base unit
    const unit: LineUnit = typeof weighed === 'number' ? null : (kind === 'sale' ? it?.saleUnit : it?.purchaseUnit) ?? null;
    const price = catalogPrice(it, unit);
    const filled = price ?? rows.find((r) => r.key === key)?.unitPrice ?? null;
    setRows((rs) => {
      // (another item: the batch chosen and the prescription seen were for the one before it; a batch number typed on a
      // purchase stays where the box for it stays)
      const next = rs.map((r) => (r.key === key ? {
        ...r, itemId, unitPrice: filled, unit, ...(typeof weighed === 'number' ? { qtyMilli: weighed } : {}),
        ...(r.itemId !== itemId ? { batchId: '', rxSeen: false, ...(it?.trackBatches ? {} : { batchNo: '', expiry: '' }) } : {})
      } : r));
      return next[next.length - 1]?.itemId ? [...next, emptyRow()] : next;
    });
    askPrice(key, itemId, filled, it);
  }

  /** Another unit for a line: the price follows (the quantity stays as typed). */
  function pickUnit(key: number, unit: LineUnit) {
    const row = rows.find((r) => r.key === key);
    if (!row) return;
    const it = itemById.get(row.itemId);
    const price = catalogPrice(it, unit);
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, unit, unitPrice: price ?? r.unitPrice } : r)));
    askPrice(key, row.itemId, price ?? row.unitPrice);
  }

  function input(): InvoiceInput | null {
    if (!rateX100) {
      setError(new ApiError(400, 'validation', [{ code: 'rate_invalid' }]));
      return null;
    }
    // credit goes on someone's account: without a customer (or supplier) there is none (the server refuses it too).
    // One message says so, worded for this screen: the note under Cash / Credit (run() has asked for it), with the
    // party box in view and ready to type in; no second, general one beside the Save button
    if (payment === 'credit' && !partyId) {
      setError(null);
      partyBox.current?.focus();
      return null;
    }
    return {
      kind, date, warehouseId, currency, rateX100, payment, discount: discount ?? 0, notes,
      ...(partyId ? { partyId } : {}),
      ...(payment === 'cash' ? { cashAccountCode: cashAccount } : {}),
      // a line in another unit sends the unit and the quantity typed in it: the server works the base quantity out
      lines: bookLines.map((r) => ({
        itemId: r.itemId, qtyMilli: (r.unit ? baseQty(itemById.get(r.itemId), r.unit, r.qtyMilli ?? 0) : r.qtyMilli) ?? 0, unitPrice: r.unitPrice ?? 0,
        ...(r.unit ? { unit: r.unit, unitQtyMilli: r.qtyMilli ?? 0 } : {}),
        ...(kind === 'purchase' && r.batchNo?.trim() ? { batchNo: r.batchNo.trim() } : {}),
        ...(kind === 'purchase' && r.expiry ? { expiry: r.expiry } : {}),
        ...(kind === 'sale' && r.batchId ? { batchId: r.batchId } : {}),
        ...(r.description.trim() ? { description: r.description.trim() } : {})
      }))
    };
  }

  const customer = (parties.data ?? []).find((p) => p.id === partyId);
  const partyNote = creditPartyNote(kind, payment, partyId, partyAsked);
  const canPost = mayPostInvoice(permissions, kind);
  const offered = saveChoices(kind, canPost);
  const who = userKey ?? '';
  const current: SaveChoice = way && offered.includes(way) ? way : rememberedChoice(who, kind, offered);
  const choices: SplitChoice[] = offered.map((c) => ({
    key: c, label: t(SAVE_LABEL[c].label), icon: SAVE_LABEL[c].icon,
    hint: t(c === 'next' && !canPost ? 'sv_hint_next_draft' : SAVE_LABEL[c].hint)
  }));

  /**
   * Sends the paper on the page to the printer once what it shows has arrived: its print design, its barcode and QR
   * code and the customer's balance are asked of the server when the paper is put on the page.
   */
  async function printWhenReady(): Promise<PrintResult> {
    await afterPaint();
    await whenQuiet(pendingRequests);
    await afterPaint(60);
    return printDocument('invoice');
  }

  /** Puts the posted invoice on paper: first on the page (print-only), then, once its design and QR code are there, to the printer. */
  async function printPaper(view: InvoiceView): Promise<PrintResult> {
    setPrinting(true);
    setPaper({ view, printed: null });
    return printWhenReady();
  }

  /** A fresh empty invoice on this same page, the cursor in the customer box; the warehouse, currency and date stay. */
  function startNext(last: SavedPaper) {
    if (id) {
      // a draft opened for editing: the next one is a new invoice, on the new-invoice page
      handover = last;
      go(`new-invoice/${kind}`);
      return;
    }
    setPaper(last);
    setSavedId(undefined);
    setPartyId('');
    setPartyAsked((asked) => partyAskedAfter(asked, 'new'));
    partyTouched.current = false;
    setPayment(kind === 'purchase' ? 'credit' : 'cash');
    setDiscount(null);
    setNotes('');
    setRows([emptyRow()]);
    autoPrices.current.clear();
    // the stock and the balances just changed
    items.reload();
    parties.reload();
    if (typeof window !== 'undefined') window.setTimeout(() => partyBox.current?.focus(), 0);
  }

  /**
   * One way of saving (industry/save-flow.ts): the invoice is posted exactly as before (the same question, the same
   * checks, the same refusals), then printed, then the next one opens. A refusal leaves the invoice open with the reason.
   */
  async function run(chosen: SaveChoice) {
    // (F9 works before a draft opened for editing has arrived: nothing is on the page to save yet)
    if (!ready || busy || running.current || !offered.includes(chosen)) return;
    setPartyAsked((asked) => partyAskedAfter(asked, 'save'));
    const body = input();
    if (!body) return;
    running.current = true;
    // the way used last is the main button's from now on, for this person on this PC
    setWay(chosen);
    rememberChoice(who, kind, chosen);
    setBusy(true);
    setError(null);
    try {
      const done = await runSaveFlow<InvoiceView>(chosen, canPost, {
        confirmPost: () => window.confirm(t('postConfirm')),
        saveDraft: () => (savedId ? api.updateInvoice(savedId, body) : api.createInvoice(body)),
        onDraft: (saved) => setSavedId(saved.id),
        post: async (saved) => {
          // controlled medicines: who they go to is asked first; with the question closed the sale stays a draft
          const seen = new Set(bookLines.flatMap((l, i) => (l.rxSeen ? [i + 1] : [])));
          const records = kind === 'sale' ? await askControlled(saved, before.ask, seen) : [];
          if (!records) throw NOT_POSTED;
          const sent = records.length ? { controlled: records } : {};
          try {
            return await api.postInvoice(saved.id, sent);
          } catch (e) {
            // stock past its expiry date: the company may allow it after the user confirms (written to the audit log)
            if (!(await expired.ask(e))) throw e;
            return api.postInvoice(saved.id, { ...sent, allowExpired: true });
          }
        },
        afterPost: () => reloadAccounts(),
        print: printPaper
      });
      if (done.status === 'cancelled') return;
      const saved = done.invoice;
      if (done.status === 'draft') {
        toast(done.held ? t('sv_onlyDraft') : t('saved'));
        if (done.next) startNext({ view: saved, printed: null, held: done.held });
        else go(`invoice/${saved.id}`);
        return;
      }
      const unprinted = done.printed !== null && !printedOk(done.printed);
      // a paper that did not print never undoes the posting: the person is told, and can print it again
      toast(unprinted ? t('sv_notPrinted', { n: saved.number ?? '' }) : t('a_post'));
      if (done.next) {
        // controlled medicines sold: the patient and the prescription are asked for on the page that stays. A new
        // invoice stays on this page; a draft opened for editing goes on to the new-invoice page, which asks
        if (kind === 'sale') {
          if (id) askControlledOnOpen(saved.id);
          else controlled.check(saved.id);
        }
        startNext({ view: saved, printed: done.printed });
        return;
      }
      // controlled medicines sold: their page asks for the patient and the prescription
      if (kind === 'sale') askControlledOnOpen(saved.id);
      if (done.whatsapp) sendOnWhatsAppOnOpen(saved.id);
      go(`invoice/${saved.id}`);
    } catch (e) {
      if (e === NOT_POSTED) toast(t('bns_notPosted'));
      else {
        // the invoice stays open: what was typed about the patient is not typed again
        before.refused();
        setError(atRows(e, rowOfLine));
      }
    } finally {
      running.current = false;
      setBusy(false);
      setPrinting(false);
    }
  }

  // F9 presses the main button, wherever the cursor is (not while a dialog is open)
  const runMain = useRef<() => void>(() => {});
  runMain.current = () => { void run(current); };
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'F9' || e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
      e.preventDefault();
      if (!document.querySelector('.backdrop')) runMain.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    handover = null;
  }, []);
  useEffect(() => {
    if (focusParty.current && ready) { focusParty.current = false; partyBox.current?.focus(); }
  }, [ready]);

  if (loadError) return <ErrorBox error={loadError} />;
  if (!ready) return null;

  const lastUnprinted = !!paper && paper.printed !== null && !printedOk(paper.printed);
  // the paper of the invoice saved last came on the page a moment ago ("save and next", or this page just opened with
  // it): Print waits for it like the save's own print does, and one press prints once
  const printLast = async () => {
    if (printingLast.current) return;
    printingLast.current = true;
    try {
      const printed = await printWhenReady();
      setPaper((p) => (p ? { ...p, printed } : p));
    } finally {
      printingLast.current = false;
    }
  };

  return (
    // with a saved invoice's paper on the page, printing prints that paper and nothing of the form
    <div className={'stack' + (paper ? ' no-print-content' : '')} style={{ maxWidth: 1180 }}>
      {expired.dialog}
      {before.dialog}
      {controlled.dialog}
      {/* printed with the company's print design, like the invoice's own page */}
      {paper && <DesignedPrint model={invoiceModel(paper.view)} customerLang={paper.view.partyLang} balanceOf={paper.view.partyId && paper.view.status === 'posted' ? { partyId: paper.view.partyId, date: paper.view.date } : null} />}
      {paper && !busy && (
        <div className={'alert saved-strip ' + (lastUnprinted ? 'warn' : 'ok')} role="status">
          <span>
            {paper.view.status === 'posted'
              ? t(lastUnprinted ? 'sv_notPrinted' : 'sv_lastPosted', { n: paper.view.number ?? '' })
              : paper.held ? t('sv_onlyDraft') : t('sv_lastDraft')}
            <span className="muted"> · {paper.view.partyName ?? (paper.view.kind === 'sale' ? t('walkIn') : '')} · {i18n.money(paper.view.total, paper.view.currency)}</span>
          </span>
          <span className="spacer" />
          <a className="btn small" href={href(`invoice/${paper.view.id}`)}>{t('sv_open')}</a>
          <button type="button" className="btn small" onClick={printLast}><Icon name="printer" size={15} />{t('print')}</button>
          <button type="button" className="btn icon subtle small" aria-label={t('sv_hide')} title={t('sv_hide')} onClick={() => setPaper(null)}><Icon name="x" size={15} tone="grey" /></button>
        </div>
      )}
      <div className="card pad stack">
        <h2 style={{ fontSize: 18 }}>{savedId ? `${t('editTitle')} — ${t(kind)}` : t(kind)}</h2>
        <div className="grid-3">
          {/* the credit note waits until the box was used and left (typed in or clicked into), not for the focus passing through */}
          <div className="field" onInput={() => { partyTouched.current = true; }} onMouseDown={() => { partyTouched.current = true; }}
            onBlur={() => setPartyAsked((asked) => partyAskedAfter(asked, 'leave', partyTouched.current))}>
            <span>{kind === 'sale' ? t('customer') : t('supplier')}</span>
            <PartyPicker type={partyType} value={partyId} options={partyOptions} inputRef={partyBox}
              onChange={(v) => { setPartyId(v); if (!v) setPayment('cash'); }} onCreated={() => parties.reload()}
              placeholder={kind === 'sale' ? t('chooseCustomer') : t('chooseSupplier')} {...(kind === 'sale' && payment !== 'credit' ? { emptyLabel: t('walkIn') } : {})} />
            {kind === 'sale' && customer && <LicenceChip licenceNo={customer.licenceNo} licenceExpiry={customer.licenceExpiry} date={date} />}
          </div>
          <label className="field"><span>{t('date')}</span><input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
          <label className="field">
            <span>{t('warehouse')}</span>
            <select className="input" value={warehouseId} onChange={(e) => {
              setWarehouseId(e.target.value);
              // a batch chosen for a line is one of the other warehouse's: the lines go back to "Automatic"
              setRows((rs) => rs.map((r) => (r.batchId ? { ...r, batchId: '' } : r)));
            }}>
              {(warehouses.data ?? []).filter((w) => w.active || w.id === warehouseId).map((w) => <option key={w.id} value={w.id}>{i18n.name(w.name)}</option>)}
            </select>
          </label>
          {/* 1.4: one of two: cash (paid now) or credit (on the customer's account). Money by bank transfer or a wallet,
              and installments, are taken afterwards with a receipt voucher or on the Installments page */}
          <div className="field">
            <span>{t('paymentMode')}</span>
            <div className="track" role="group" aria-label={t('paymentMode')} style={{ alignSelf: 'flex-start' }}>
              <button type="button" aria-pressed={payment === 'cash'} onClick={() => setPayment('cash')}>{t('payCash')}</button>
              <button type="button" aria-pressed={payment === 'credit'} onClick={() => { setPayment('credit'); setPartyAsked((asked) => partyAskedAfter(asked, 'credit')); }}>{t('payCredit')}</button>
            </div>
            <div className="muted small">{payment === 'cash' ? t('s14_payCashHint') : kind === 'sale' ? t('s14_payCreditHint') : t('s14_payCreditHintSupplier')}</div>
            {partyNote && <div className="small" role="alert" style={{ color: 'var(--bad)' }}>{t(partyNote)}</div>}
          </div>
          {payment === 'cash' ? (
            <div className="field">
              <span>{kind === 'sale' ? t('s14_safe') : t('cashAccount')}</span>
              {/* a sale's cash goes into a safe (not a bank account, 183): the one in use and the company's own safe always show */}
              <AccountCombo value={cashAccount} onChange={setCashAccount} ariaLabel={kind === 'sale' ? t('s14_safe') : t('cashAccount')}
                filter={(a) => a.code.startsWith('18') && (kind !== 'sale' || !a.code.startsWith('183') || a.code === cashAccount || a.code === settings?.postingAccounts.cash)} />
            </div>
          ) : <div />}
          <div className="field">
            <span>{t('currency')}</span>
            <div className="row" style={{ flexWrap: 'nowrap' }}>
              <div className="track">
                {(['IQD', 'USD'] as const).map((c) => <button key={c} type="button" aria-pressed={currency === c} onClick={() => setCurrency(c)}>{c === 'IQD' ? t('iqdName') : t('usdName')}</button>)}
              </div>
              {currency === 'USD' && (
                <input className={'input amount' + (rateX100 ? '' : ' invalid')} style={{ width: 120 }} inputMode="decimal" aria-label={t('rate')} title={t('perUsd')} value={rateText} onChange={(e) => { ratePrefill.typed(); setRateText(e.target.value); }} />
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="row" style={{ padding: '14px 16px 8px' }}>
          <h2 style={{ margin: 0 }}>{t('invoiceLines')}</h2>
          <span className="spacer" />
          {(categories.data?.length ?? 0) > 0 && (
            <select className="input" style={{ width: 220 }} value={lineCategory} onChange={(e) => setLineCategory(e.target.value)} aria-label={t('cat_filterItems')}>
              <option value="">{t('cat_all')}</option>
              <option value="none">{t('cat_none')}</option>
              <CategoryOptions list={categories.data!} />
            </select>
          )}
        </div>
        <table className="table">
          <thead>
            <tr>
              <th style={{ width: 36 }}>#</th>
              <th style={{ width: '36%' }}>{t('item')}</th>
              <th className="amount" style={{ width: 186 }}>{t('qty')} <span className="muted">{t('bns_plus')}</span></th>
              <th className="amount" style={{ width: 170 }}>{t('unitPrice')}</th>
              <th className="amount">{t('amount')}</th>
              <th>{t('lineNote')}</th>
              <th style={{ width: 44 }} />
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const it = itemById.get(r.itemId);
              const short = kind === 'sale' && it?.trackStock && (baseQty(it, r.unit, (r.qtyMilli ?? 0) + (r.freeMilli ?? 0)) ?? 0) > it.qtyMilli;
              const choices = unitChoices(it);
              return (
                <tr key={r.key} data-line={r.key}>
                  <td className="muted num">{i18n.int(i + 1)}</td>
                  <td>
                    <ItemPicker value={r.itemId} options={itemOptions} onChange={(v) => pickItem(r.key, v)} placeholder={t('chooseItem')} ariaLabel={t('item')} sale={kind === 'sale'}
                      stockOnly={kind !== 'sale'} warehouseId={kind === 'sale' ? warehouseId || undefined : undefined}
                      onCreated={(made, weighed) => { setAddedItems((a) => [...a.filter((x) => x.id !== made.id), made]); pickItem(r.key, made.id, made, weighed); focusLineQty(r.key, t('qty')); }} />
                    {short && <div className="small" style={{ color: 'var(--bad)', marginTop: 3 }}>{t('available')}: {qtyText(i18n, it.qtyMilli)}</div>}
                    {kind === 'purchase'
                      ? <BatchInFields item={it} batchNo={r.batchNo ?? ''} expiry={r.expiry ?? ''} date={date} onChange={(v) => update(r.key, v)} />
                      : <BatchPick item={it} warehouseId={warehouseId} value={r.batchId ?? ''} heldUsable={false} onChange={(batchId) => update(r.key, { batchId })} />}
                    {kind === 'sale' && it && rxItems.has(it.id) && <RxTick seen={!!r.rxSeen} onChange={(rxSeen) => update(r.key, { rxSeen })} />}
                  </td>
                  <td>
                    <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                      <div style={{ flex: 1, minWidth: 0 }}><QtyInput value={r.qtyMilli} onChange={(v) => update(r.key, { qtyMilli: v })} ariaLabel={t('qty')} /></div>
                      <span className="muted" aria-hidden="true">+</span>
                      <div style={{ width: 62, flexShrink: 0 }} title={t(kind === 'sale' ? 'bns_freeSale' : 'bns_freePurchase')}>
                        <QtyInput value={r.freeMilli ?? null} onChange={(v) => update(r.key, { freeMilli: v })} ariaLabel={t('bns_freeQty')} />
                      </div>
                    </div>
                    {it && choices.length > 1 ? (
                      <select className="input small" style={{ marginTop: 2 }} value={r.unit ?? ''} aria-label={t('unit')} onChange={(e) => pickUnit(r.key, (e.target.value || null) as LineUnit)}>
                        {choices.map((c) => <option key={c.code} value={c.unit ?? ''}>{unitLabel(i18n, c.code)}{c.unit ? ` (${holdsText(i18n, it, c.factorMilli)})` : ''}</option>)}
                      </select>
                    ) : it && <div className="muted small" style={{ textAlign: 'end', marginTop: 2 }}>{unitName(i18n, it.unit)}</div>}
                  </td>
                  <td><AmountInput value={r.unitPrice} currency={currency} onChange={(v) => update(r.key, { unitPrice: v })} ariaLabel={t('unitPrice')} /></td>
                  <td className="amount">{r.itemId ? i18n.money(invoiceTotals([{ qtyMilli: r.qtyMilli ?? 0, unitPrice: r.unitPrice ?? 0 }], 0).subtotal, currency) : ''}</td>
                  <td><input className="input" value={r.description} onChange={(e) => update(r.key, { description: e.target.value })} aria-label={t('lineNote')} /></td>
                  <td><button type="button" className="btn icon danger" onClick={() => remove(r.key)} aria-label={t('removeLine')} title={t('removeLine')}><Icon name="x" size={16} /></button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="row" style={{ padding: '10px 16px 14px', alignItems: 'flex-start' }}>
          <button type="button" className="btn small" onClick={() => setRows((rs) => [...rs, emptyRow()])}><Icon name="plus" size={15} />{t('addLine')}</button>
          {/* a clothing shop: a model's quantities by size and colour, as lines (prices in another currency are left to fill) */}
          <ClothingGridButton kind={kind} onLines={(lines) => setRows((rs) => [
            ...rs.filter((r) => r.itemId),
            ...linesIn(lines, currency, (l, price) => ({ ...emptyRow(), itemId: l.itemId, qtyMilli: l.qtyMilli, unitPrice: price })),
            emptyRow()
          ])} />
          <span className="spacer" />
          <div className="totals">
            <span className="muted">{t('subtotal')}</span><strong className="num">{i18n.money(totals.subtotal, currency)}</strong>
            {offerPreview > 0 && <><span className="muted" title={t('of_previewNote')}>{t('of_offersTotal')}</span><span className="num">− {i18n.money(offerPreview, currency)}</span></>}
            <span className="muted">{t(offerPreview > 0 ? 'of_typedDiscount' : 'discount')}</span><div style={{ width: 170 }}><AmountInput value={discount} currency={currency} onChange={setDiscount} ariaLabel={t('discount')} /></div>
            {/* (a dinar invoice also shows ≈ its dollars when the company sees both; a dollar one has its own rate below) */}
            <span>{t('totalDue')}</span><strong className="num" style={{ fontSize: 18 }}><DocAmount value={dueTotal} currency={currency} date={date} /></strong>
            {currency === 'USD' && rateX100 && <><span className="muted small">{t('iqdEquivalent')}</span><span className="num small">{i18n.money(toBase(dueTotal, 'USD', rateX100), 'IQD')}</span></>}
          </div>
        </div>
      </div>

      {dueTotal > 0 && (
        <div className="card pad">
          <div className="muted small">{t('inWords')}</div>
          <div className="words">{i18n.digitsOf(amountInWords(dueTotal, currency, i18n.lang))}</div>
        </div>
      )}

      <label className="field"><span>{t('notes')}</span><input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} /></label>

      <ErrorBox error={error} />
      <div className="row editor-actions">
        <SplitButton choices={choices} current={current} onRun={(key) => run(key as SaveChoice)} disabled={busy}
          busyLabel={printing ? t('sv_printing') : t('saving')} menuLabel={t('sv_more')} shortcut="F9" note={t('sv_remembered')} />
        <button type="button" className="btn" onClick={() => history.back()}>{t('cancel')}</button>
        {!canPost && <span className="muted small">{t('sv_onlyDraft')}</span>}
        {/* 2.1: the total again, in the bar that lies over it until a long invoice is scrolled to its end */}
        <span className="editor-total"><span className="muted">{t('totalDue')}</span><strong className="num"><DocAmount value={dueTotal} currency={currency} date={date} inline /></strong></span>
      </div>
    </div>
  );
}

/* ---------- view & print ---------- */

const INVOICE_NAV: Record<InvoiceDocKind, PageNav> = {
  sale: { key: 'invoices', group: 'gSales' },
  purchase: { key: 'purchaseInvoices', group: 'gPurchases' },
  sale_return: { key: 'salesReturns', group: 'gSales' },
  purchase_return: { key: 'purchaseReturns', group: 'gPurchases' }
};

/**
 * A credit invoice: what was received for it (paid, on a purchase), what waits for approval and what is still open.
 * "Received for it" is only money known to be for this invoice. Money received without naming an invoice (every
 * receipt from before 1.4, one from the customers list, a cheque) is on the account only, and the books do not say
 * which invoice it paid: then the page says "up to" and what the party owes in all, or that the party owes nothing,
 * never a bare "still open".
 */
function SettlementLines({ settlement: s, saleSide }: { settlement: NonNullable<InvoiceView['settlement']>; saleSide: boolean }) {
  const i18n = useI18n();
  const { t } = i18n;
  // what the invoice itself still lacks, whatever the party owes
  const lacks = Math.max(0, s.total - s.returned) - s.received;
  const unsure = s.unsure === true && s.open > 0;
  return (
    <>
      {s.received > 0 && <><span className="muted small">{t(saleSide ? 's14_invReceived' : 's14_invPaid')}</span><span className="num small">{i18n.money(s.received, s.currency)}</span></>}
      {s.waiting > 0 && <><span className="muted small">{t('s14_invWaiting')}</span><span className="num small">{i18n.money(s.waiting, s.currency)}</span></>}
      {s.open > 0
        ? <><span className="small" style={{ fontWeight: 700 }}>{t(unsure ? 's14_invOpenUpTo' : 's14_invOpen')}</span><strong className="num small">{i18n.money(s.open, s.currency)}</strong></>
        : <><span className="muted small">{t('s14_invOpen')}</span><span className="small muted">{t(lacks > 0 ? (saleSide ? 's14_invNoDebt' : 's14_invNoDebtSupplier') : 's14_invNothingOpen')}</span></>}
      {(unsure || s.received > 0) && (
        // (one cell across both columns, the last of the totals: plain text, not a number)
        <div className="muted small no-print" style={{ gridColumn: '1 / -1', justifySelf: 'stretch', textAlign: 'start', fontFamily: 'inherit', maxInlineSize: 360 }}>
          {unsure && <div role="note">{t(saleSide ? 's14_invUnsure' : 's14_invUnsureSupplier', { owed: i18n.money(s.owed ?? s.open, s.currency) })}</div>}
          <div>{t('s14_invAging')}</div>
        </div>
      )}
    </>
  );
}

/** `openReturn` (2.1): the address asked for the return window at once (invoice/<id>/return). */
export function InvoiceDetail({ id, openReturn = false }: { id: string; openReturn?: boolean }) {
  const i18n = useI18n();
  const { t } = i18n;
  const toast = useToast();
  const { settings, plan, reloadAccounts, seesBooks } = useData();
  const { data, error, reload } = useLoad(() => api.invoice(id), [id]);
  const refused = useLandHome(error);
  usePageNav(data ? { ...INVOICE_NAV[data.kind], title: INVOICE_NAV[data.kind].key } : null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);
  const [cancelling, setCancelling] = useState(false);
  const [returning, setReturning] = useState(openReturn);
  const [cancelDate, setCancelDate] = useState(todayIso());
  // 1.2 (Pro): loyalty points the customer uses when this draft sale is posted
  const [points, setPoints] = useState({ points: 0, value: 0 });
  const expired = useExpiredConfirm();
  // a pharmacy's sale with controlled medicines: the patient and the prescription, asked once it is posted
  const controlled = useControlledPrompt(id);
  // 2.1: asked before it is posted; what is still missing after it is asked for as before
  const before = useControlledBefore();
  // a refund out of a till's safe may need a supervisor: their PIN is typed here (pos/Supervisor.tsx)
  const refundPin = useRefundPin();

  if (refused) return null;
  if (error) return <ErrorBox error={error} />;
  if (!data) return null;
  const v = data;
  /** Posting a draft: stock past its expiry date asks first, when the company allows it at all. */
  const postIt = async (records: ControlledAtPost[]) => {
    const sent = { ...(points.points ? { loyaltyPoints: points.points } : {}), ...(records.length ? { controlled: records } : {}) };
    try {
      await api.postInvoice(id, sent);
    } catch (e) {
      // (refused: what was typed about the patient is in the next question)
      before.refused();
      if (!(await expired.ask(e))) throw e;
      await api.postInvoice(id, { allowExpired: true, ...sent });
    }
    before.forget();
    setPoints({ points: 0, value: 0 });
    if (data.kind === 'sale') controlled.check(id);
  };
  const company = settings ? i18n.name(settings.companyName) : '';
  const totalCost = v.lines.reduce((s, l) => s + (l.cost ?? 0), 0);
  // 1.4: a purchase invoice reaches someone who may not read the books without its money: no price columns, no totals
  const priced = v.total !== undefined;
  const isRet = isReturnKind(v.kind);
  const saleSide = v.kind === 'sale' || v.kind === 'sale_return';
  // 2.1: a paid line and the free one after it are one row ("10 + 2")
  const rows = invoiceRows(v.lines);
  const rowOfLine = rows.flatMap((r, i) => Array<number>(r.paid && r.free ? 2 : 1).fill(i + 1));

  /** The Post button: who the controlled medicines go to is asked first; with that question closed nothing is posted. */
  async function startPost() {
    let records: ControlledAtPost[] | null = [];
    if (v.kind === 'sale') {
      setBusy(true);
      try {
        records = await askControlled(v, before.ask);
      } catch (e) {
        setActionError(e);
        records = null;
      } finally {
        setBusy(false);
      }
    }
    const answered = records;
    if (answered) await act(() => postIt(answered), t('a_post'));
  }

  async function act(fn: () => Promise<unknown>, message: string) {
    setBusy(true);
    setActionError(null);
    try {
      await fn();
      await reloadAccounts();
      toast(message);
      setCancelling(false);
      reload();
    } catch (e) {
      setActionError(atRows(e, rowOfLine));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!window.confirm(t('confirmDelete'))) return;
    setBusy(true);
    try {
      await api.deleteInvoice(id);
      toast(t('a_delete'));
      go(saleSide ? 'sales' : 'purchases');
    } catch (e) {
      setActionError(e);
      setBusy(false);
    }
  }

  return (
    <div className="stack" style={{ maxWidth: 980 }}>
      <div className="row no-print">
        <button type="button" className="btn" onClick={() => history.back()}>{t('back')}</button>
        <span className="spacer" />
        {v.actions.includes('edit') && <a className="btn" href={href(`edit-invoice/${v.id}`)}>{t('actEdit')}</a>}
        {v.actions.includes('delete') && <button type="button" className="btn danger" disabled={busy} onClick={remove}>{t('actDelete')}</button>}
        {v.actions.includes('post') && (
          <button type="button" className="btn primary" disabled={busy} onClick={() => { if (window.confirm(t('postConfirm'))) void startPost(); }}>
            <Icon name="check" size={16} />{t('actPost')}
          </button>
        )}
        {v.actions.includes('return') && <button type="button" className="btn" disabled={busy} onClick={() => setReturning(true)}><Icon name="undo" size={16} />{t('actReturnItems')}</button>}
        {v.actions.includes('cancel') && <button type="button" className="btn danger" disabled={busy} onClick={() => { setCancelDate(reverseDefaultDate(v.date)); setCancelling(true); }}><Icon name="undo" size={16} />{t('actCancelInvoice')}</button>}
        {/* 1.4: money for a credit invoice is taken (or paid, for a purchase) with a voucher on the party's account */}
        {priced && v.status === 'posted' && v.payment === 'credit' && v.partyId && (v.kind === 'sale' || v.kind === 'purchase') && !v.installmentContract && (
          <QuickVoucherButton kind={v.kind === 'sale' ? 'receipt' : 'payment'} onDone={reload}
            preset={{ partyId: v.partyId, invoice: { id: v.id, number: v.number, ...invoiceOpen(v), currency: v.currency, rateX100: v.rateX100 } }} />
        )}
        {/* without its money (a purchase, for someone who may not read the books) there is no paper to send or print */}
        {priced && <InvoiceWhatsApp company={company} invoice={v} />}
        {priced && <button type="button" className="btn" onClick={() => void printDocument('invoice')}><Icon name="printer" size={16} />{t('print')}</button>}
        {/* a gold shop's slip: weight, karat, the price a gram and the making charge of each piece */}
        {v.kind === 'sale' && v.status === 'posted' && settings?.businessTypes?.includes('goldShop') && plan?.features.includes('goldShop') && <a className="btn" href={href(`gold-slip/${v.id}`)}><Icon name="gem" size={16} />{t('gd_slip')}</a>}
      </div>
      <ErrorBox error={cancelling ? null : actionError} />
      {v.kind === 'sale' && v.actions.includes('post') && v.partyId && (
        <div className="no-print">
          <LoyaltyUse partyId={v.partyId} total={v.total} currency={v.currency} value={points.points} onChange={(n, value) => setPoints({ points: n, value })} />
        </div>
      )}
      {v.status === 'posted' && <div className="alert info no-print">{t('invoicePostedNote')}</div>}
      {v.installmentContract && (
        <div className="alert warn no-print">
          {(() => {
            // the contract number in the sentence is the link to it
            const [before, after] = t('invoiceUnderContract', { n: '\u0000' }).split('\u0000');
            return <>{before}<a className="ltr" href={href(`installment/${v.installmentContract.id}`)}>{v.installmentContract.number}</a>{after}</>;
          })()}
        </div>
      )}
      {v.status === 'posted' && !isRet && v.returns.some((r) => r.status === 'posted') && <div className="alert warn no-print">{t('hasReturnsNote')}</div>}

      {/* printed with the company's print design (Settings → Print design); the screen keeps this view */}
      {priced && <DesignedPrint model={invoiceModel(v)} customerLang={v.partyLang} balanceOf={v.partyId && v.status === 'posted' ? { partyId: v.partyId, date: v.date } : null} />}
      <div className="paper invoice no-print">
        <div className="paper-head">
          <div style={{ flex: 1 }}>
            <div className="company-line">{company}</div>
            <div className="paper-title">{t(v.kind)}</div>
            <div style={{ marginTop: 4 }} className="no-print"><InvoiceStatusChip status={v.status} /></div>
            {v.status === 'cancelled' && <div className="print-only" style={{ color: 'var(--bad)', fontWeight: 700 }}>{t('cancelled')}</div>}
          </div>
          <div className="paper-meta">
            <span className="muted">{t('number')}</span><strong className="ltr">{v.number ?? t('draft')}</strong>
            <span className="muted">{t('date')}</span><strong className="num">{i18n.date(v.date)}</strong>
            {isRet && v.returnOf && <><span className="muted">{t('returnFrom')}</span><strong><a className="ltr" href={href(`invoice/${v.returnOf}`)}>{v.returnOfNumber}</a></strong></>}
            <span className="muted">{t('paymentMode')}</span><strong>{isRet ? (v.payment === 'cash' ? t('refundCash') : t('refundCredit')) : v.payment === 'cash' ? t('payCash') : t('payCredit')}</strong>
            {v.currency === 'USD' && <><span className="muted">{t('exchangeRate')}</span><strong className="num">{i18n.digitsOf(String(rateFromX100(v.rateX100)))}</strong></>}
          </div>
        </div>

        <div className="grid-2" style={{ marginBottom: 14 }}>
          <div>
            <div className="muted small">{v.kind === 'sale' ? t('billTo') : saleSide ? t('customer') : t('supplier')}</div>
            <div style={{ fontWeight: 700, fontSize: 16 }}>{v.partyName ?? t('walkIn')}</div>
            {v.partyPhone && <div className="small"><span className="ltr">{i18n.digitsOf(v.partyPhone)}</span></div>}
            {v.partyAddress && <div className="small">{v.partyAddress}</div>}
            {saleSide && v.partyLicenceNo && (
              <div className="small">{t('bns_licencePaper')}: <span className="ltr">{v.partyLicenceNo}</span>{v.partyLicenceExpiry && <span className="muted"> · {t('bns_licenceEnds', { d: i18n.date(v.partyLicenceExpiry) })}</span>}</div>
            )}
            {v.kind === 'sale' && v.partyId && v.actions.includes('post') && <LicenceChip licenceNo={v.partyLicenceNo} licenceExpiry={v.partyLicenceExpiry} date={v.date} />}
          </div>
          <div>
            <div className="muted small">{t('warehouse')}</div>
            <div>{i18n.name(v.warehouseName)}</div>
            {v.cashAccountName && <><div className="muted small" style={{ marginTop: 4 }}>{t('cashAccount')}</div><div>{i18n.name(v.cashAccountName)}</div></>}
          </div>
        </div>

        <table className="table">
          <thead>
            <tr>
              <th style={{ width: 36 }}>#</th><th style={{ width: 90 }}>{t('code')}</th><th>{t('item')}</th>
              <th className="amount">{t('qty')}</th>{priced && <><th className="amount">{t('unitPrice')}</th><th className="amount">{t('amount')}</th></>}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ paid, free }, i) => {
              const l = (paid ?? free)!;
              const both = paid && free ? [paid, free] : [l];
              const qtys = (of: (x: InvoiceLine) => number) => (both[1]
                ? <span className="ltr">{bonusQtyText(qtyText(i18n, of(l)), qtyText(i18n, of(both[1])))}</span> : qtyText(i18n, of(l)));
              // (the free goods may have come out of another batch, and one line out of several: then how much of each)
              const batches = lineBatches(both);
              const returned = both.reduce((sum, x) => sum + x.returnedQtyMilli, 0);
              return (
                <tr key={l.lineNo}>
                  <td className="num">{i18n.int(i + 1)}</td>
                  <td><span className="ltr">{l.itemCode}</span></td>
                  <td>{i18n.name(l.itemName)}{l.description && <div className="muted small">{l.description}</div>}
                    {batches.map((b, n) => (
                      <div key={n} className="muted small">
                        {/* (each part stays whole: a narrow page breaks the line between them, not inside a date) */}
                        {b.number && <span style={{ whiteSpace: 'nowrap' }}>{t('ex_batch')}: <span className="ltr">{b.number}</span></span>}{b.number && b.expiry && ' · '}
                        {b.expiry && <span style={{ whiteSpace: 'nowrap' }}>{t('ex_expiry')}: <span className="ltr">{i18n.date(b.expiry)}</span></span>}
                        {batches.length > 1 && <> <span style={{ whiteSpace: 'nowrap' }}>({qtyText(i18n, b.qtyMilli)} {unitName(i18n, l.unit)})</span></>}
                      </div>
                    ))}</td>
                  <td className="amount">
                    {l.lineUnit && l.unitQtyMilli !== null
                      ? <>{qtys(typedQty)} <span className="muted small">{unitName(i18n, l.lineUnit)}</span><div className="muted small">{qtys((x) => x.qtyMilli)} {unitName(i18n, l.unit)}</div></>
                      : <>{qtys((x) => x.qtyMilli)} <span className="muted small">{unitName(i18n, l.unit)}</span></>}
                    {returned > 0 && <div className="small no-print" style={{ color: 'var(--warn)' }}>{t('returnedQty')}: {qtyText(i18n, returned)}</div>}
                  </td>
                  {priced && <><td className="amount">{i18n.money(l.unitPrice, v.currency)}</td>
                  <td className="amount">{i18n.money(l.amount, v.currency)}</td></>}
                </tr>
              );
            })}
          </tbody>
        </table>

        <div className="row" style={{ alignItems: 'flex-start', marginTop: 12 }}>
          <div style={{ flex: 1, minWidth: 240 }}>
            {priced && <><div className="muted small">{t('inWords')}</div>
            <div className="words">{i18n.digitsOf(amountInWords(v.total, v.currency, i18n.lang))}</div></>}
            {v.notes && <p className="small" style={{ marginBottom: 0 }}><span className="muted">{t('notes')}: </span>{v.notes}</p>}
          </div>
          {priced && <div className="totals">
            <span className="muted">{t('subtotal')}</span><span className="num">{i18n.money(v.subtotal, v.currency)}</span>
            {(v.offers ?? []).map((o) => <Fragment key={o.offerId}><span className="muted">{i18n.name(o.names)}</span><span className="num">− {i18n.money(o.discount, v.currency)}</span></Fragment>)}
            {v.discount - (v.offerDiscount ?? 0) > 0 && <><span className="muted">{t(v.offerDiscount ? 'of_typedDiscount' : 'discount')}</span><span className="num">− {i18n.money(v.discount - (v.offerDiscount ?? 0), v.currency)}</span></>}
            <span style={{ fontWeight: 700 }}>{t('totalDue')}</span><strong className="num" style={{ fontSize: 18 }}><DocAmount value={v.total} currency={v.currency} date={v.date} /></strong>
            {v.currency === 'USD' && <><span className="muted small">{t('iqdEquivalent')}</span><span className="num small">{i18n.money(v.baseTotal, 'IQD')}</span></>}
            {loyaltyLines(i18n, v.loyalty).map(([label, value]) => <Fragment key={label}><span className="muted small">{label}</span><span className="num small">{value}</span></Fragment>)}
            {/* a till's cash sale: the cash handed over and the change, as its receipt printed them */}
            {v.tender && <>
              <span className="muted small">{t('pos_paid')}</span><span className="num small">{i18n.money(v.tender.paid, v.currency)}</span>
              <span className="muted small">{t('pos_change')}</span><span className="num small">{i18n.money(v.tender.change, v.currency)}</span>
            </>}
            {/* a credit invoice: what was received for it (paid, on a purchase), what waits for approval, what is still open */}
            {v.settlement && <SettlementLines settlement={v.settlement} saleSide={saleSide} />}
          </div>}
        </div>

        <div className="sigs" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
          <div className="sig done"><div className="muted small">{t('preparedBy')}</div><div className="who">{v.createdBy}</div></div>
          <div className="sig"><div className="muted small">{saleSide ? t('customer') : t('supplier')}</div><div className="who">&nbsp;</div></div>
        </div>
        {/* a posted sale: a code the customer scans to check the invoice (qasaerp.com/v/) */}
        {v.kind === 'sale' && v.status === 'posted' && <div style={{ marginTop: 12 }}><InvoiceQr invoiceId={v.id} /></div>}
        {/* Required on Free by the license (NOTICE, additional term 1); Pro and Business remove it. */}
        {!plan?.features.includes('noBranding') && <div className="made-with">{t('madeWith')} · <span className="ltr">qasaerp.com</span></div>}
      </div>

      {/* 1.4: the entries are the journal's: no link for someone who does not keep the books (the server refuses them) */}
      {(v.entryId || v.cancelEntryId) && seesBooks !== false && (
        <div className="card pad no-print row">
          {v.entryId && <span>{t('postingEntry')}: <a href={href(`entry/${v.entryId}`)} className="ltr">{v.entryNumber}</a></span>}
          {v.cancelEntryId && <span>· {t('cancelEntry')}: <a href={href(`entry/${v.cancelEntryId}`)} className="ltr">{v.cancelEntryNumber}</a></span>}
          {v.kind === 'sale' && v.status === 'posted' && totalCost > 0 && (
            <span className="muted">· {t('costOfGoods')}: {i18n.money(totalCost, 'IQD')}</span>
          )}
        </div>
      )}

      {(v.payments?.length ?? 0) > 0 && (
        <div className="card">
          <div style={{ padding: '14px 16px 6px' }}><h2>{t('pay_payments')}</h2></div>
          <table className="table">
            <thead><tr><th>{t('paymentMode')}</th><th>{t('pay_reference')}</th><th>{t('cashAccount')}</th><th className="amount">{t('amount')}</th><th>{t('vouchers')}</th></tr></thead>
            <tbody>
              {v.payments!.map((p) => (
                <tr key={p.id}>
                  <td>{isKey(`pay_${p.method}`) ? t(`pay_${p.method}` as Key) : p.method}{p.kind === 'online' && <span className="chip" style={{ marginInlineStart: 6 }}>{t('pay_online')}</span>}</td>
                  <td className="ltr">{p.reference ?? ''}</td>
                  <td className="ltr">{p.accountCode}</td>
                  <td className="amount">{i18n.money(p.amount, p.currency)}</td>
                  <td>{p.entryId && p.entryId !== v.entryId ? (seesBooks !== false ? <a href={href(`entry/${p.entryId}`)} className="ltr num">{p.entryNumber ?? t('draft')}</a> : <span className="ltr num">{p.entryNumber ?? t('draft')}</span>) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {v.returns.length > 0 && (
        <div className="card no-print">
          <div style={{ padding: '14px 16px 6px' }}><h2>{t('returnsOfInvoice')}</h2></div>
          <table className="table">
            <tbody>
              {v.returns.map((r) => (
                <tr key={r.id} className="click" onClick={() => go(`invoice/${r.id}`)}>
                  <td><a className="ltr num" href={href(`invoice/${r.id}`)} onClick={(e) => e.stopPropagation()}>{r.number}</a></td>
                  <td className="num">{i18n.date(r.date)}</td>
                  {priced && <td className="amount">{i18n.money(r.total, v.currency)}</td>}
                  <td><InvoiceStatusChip status={r.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {expired.dialog}
      {before.dialog}
      {controlled.dialog}
      {returning && v.actions.includes('return') && <ReturnModal invoice={v} onClose={() => setReturning(false)} />}
      {refundPin.dialog}

      {cancelling && (
        <Modal title={t('cancelTitle')} onClose={() => setCancelling(false)}>
          <div className="stack">
            <p style={{ margin: 0 }}>{t('cancelHelp')}</p>
            <label className="field"><span>{t('cancelDate')}</span><input className="input" type="date" min={v.date} value={cancelDate} onChange={(e) => setCancelDate(e.target.value)} /></label>
            <ErrorBox error={actionError} />
            <div className="row">
              <button type="button" className="btn danger" disabled={busy || !cancelDate} onClick={() => act(() => refundPin.run(id, undefined, () => api.cancelInvoice(id, cancelDate)), t('a_cancel'))}>{t('confirm')}</button>
              <button type="button" className="btn" onClick={() => setCancelling(false)}>{t('cancel')}</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

/**
 * The base quantity of a return line from what was typed: in the line's unit (a box) or, when `inBase`, in the item's
 * base unit, so a single tablet of a line sold in boxes of 30 can go back (1/30 of a box has no exact thousandths).
 */
export function returnQtyBase(l: Pick<InvoiceView['lines'][number], 'lineUnit' | 'unitFactorMilli'>, typed: number, inBase: boolean): number | null {
  return l.lineUnit && l.unitFactorMilli && !inBase ? toBaseQty(typed, l.unitFactorMilli) : typed;
}

/** Takes goods back from a posted invoice (مردودات): pick the quantities, how the money goes back, and post. */
function ReturnModal({ invoice: v, onClose }: { invoice: InvoiceView; onClose(): void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const toast = useToast();
  const { settings, reloadAccounts } = useData();
  const today = todayIso();
  const [date, setDate] = useState(today < v.date ? v.date : today);
  const [payment, setPayment] = useState<PaymentMode>(v.partyId ? 'credit' : 'cash');
  const [cashAccount, setCashAccount] = useState(v.cashAccountCode ?? settings?.postingAccounts.cash ?? '');
  const [notes, setNotes] = useState('');
  const [qty, setQty] = useState<Record<number, number | null>>({});
  // lines sold in another unit: typed in the base unit instead (single tablets of a box)
  const [inBase, setInBase] = useState<Record<number, boolean>>({});
  // 2.1: a line that took more than one batch: which one the goods are of (none: the server's order)
  const [batchOf, setBatchOf] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const refundPin = useRefundPin();
  // a line sold in boxes is returned in boxes: the quantity typed is in the line's unit, at the factor kept with the line
  const unitOf = (l: InvoiceView['lines'][number]) => (l.lineUnit && l.unitFactorMilli ? { unit: l.lineUnit, factor: l.unitFactorMilli } : null);
  const baseFor = (l: InvoiceView['lines'][number], typed: number) => returnQtyBase(l, typed, !!inBase[l.lineNo]);
  const shown = (l: InvoiceView['lines'][number], base: number) => {
    const u = unitOf(l);
    const inUnit = u ? fromBaseQty(base, u.factor) : null;
    return u && inUnit !== null ? `${qtyText(i18n, inUnit)} ${unitName(i18n, u.unit)}` : `${qtyText(i18n, base)} ${unitName(i18n, l.unit)}`;
  };
  const lines = v.lines.map((l) => ({ ...l, left: l.qtyMilli - l.returnedQtyMilli })).filter((l) => l.left > 0);
  const baseOf = (l: InvoiceView['lines'][number]) => (qty[l.lineNo] ? baseFor(l, qty[l.lineNo]!) : null);
  const chosen = lines.filter((l) => (baseOf(l) ?? 0) > 0);
  const gross = chosen.reduce((sum, l) => sum + remainingShare(l.amount, l.returnedAmount, baseOf(l)!, l.returnedQtyMilli, l.qtyMilli), 0);

  async function submit() {
    if (chosen.length === 0) { setError(new ApiError(400, 'validation', [{ code: 'lines_required' }])); return; }
    if (!window.confirm(t('returnConfirm'))) return;
    setBusy(true);
    setError(null);
    try {
      const back = chosen.map((l) => ({ lineNo: l.lineNo, qtyMilli: baseOf(l)!, ...(batchOf[l.lineNo] ? { batchId: batchOf[l.lineNo]! } : {}) }));
      // a supervisor's PIN is asked for here when the server wants one (cash back out of a till's safe)
      const ret = await refundPin.run(v.id, back, () => sendReturn(v.id, {
        date, payment, lines: back,
        ...(payment === 'cash' ? { cashAccountCode: cashAccount } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {})
      }));
      await reloadAccounts();
      toast(t('a_post'));
      go(`invoice/${ret.id}`);
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }

  return (
    <Modal title={t('returnTitle', { n: v.number ?? '' })} onClose={onClose}>
      <div className="stack return-modal">
      {refundPin.dialog}
        <table className="table">
          <thead>
            <tr><th>{t('item')}</th><th className="amount">{t('qty')}</th><th className="amount">{t('canReturn')}</th><th className="amount" style={{ width: 130 }}>{t('returnQty')}</th></tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.lineNo}>
                {/* (the lines as the books have them: a bonus is returned on its own line) */}
                <td>{i18n.name(l.itemName)}<div className="muted small">{i18n.money(l.unitPrice, v.currency)}</div>{isFreeLine(l) && <div className="muted small">{t('bns_freeLine')}</div>}
                  {v.kind === 'sale' && (l.batches?.length ?? 0) > 1 && (
                    <select className="input small" style={{ marginTop: 4 }} aria-label={t('ex_batch')} value={batchOf[l.lineNo] ?? ''} onChange={(e) => setBatchOf((b) => ({ ...b, [l.lineNo]: e.target.value }))}>
                      <option value="">{t('ex_backAuto')}</option>
                      {l.batches!.filter((b) => b.id && b.qtyMilli > (b.backMilli ?? 0)).map((b) => (
                        <option key={b.id} value={b.id!}>{[b.number || t('ex_noNumber'), b.expiry && i18n.date(b.expiry), `${qtyText(i18n, b.qtyMilli - (b.backMilli ?? 0))} ${unitName(i18n, l.unit)}`, b.held && t('ex_held')].filter(Boolean).join(' · ')}</option>
                      ))}
                    </select>
                  )}
                </td>
                <td className="amount">{shown(l, l.qtyMilli)}</td>
                <td className="amount">{shown(l, l.left)}</td>
                <td>
                  <QtyInput value={qty[l.lineNo] ?? null} onChange={(value) => setQty((q) => ({ ...q, [l.lineNo]: value }))} ariaLabel={t('returnQty')} />
                  {unitOf(l) && (
                    <div style={{ textAlign: 'end' }}>
                      <button type="button" className="chip" title={t('unit')} aria-label={`${t('unit')}: ${unitName(i18n, inBase[l.lineNo] ? l.unit : unitOf(l)!.unit)}`}
                        onClick={() => { setInBase((b) => ({ ...b, [l.lineNo]: !b[l.lineNo] })); setQty((q) => ({ ...q, [l.lineNo]: null })); }}>
                        {unitName(i18n, inBase[l.lineNo] ? l.unit : unitOf(l)!.unit)}
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="grid-2">
          <label className="field"><span>{t('date')}</span><input className="input" type="date" value={date} min={v.date} onChange={(e) => setDate(e.target.value)} /></label>
          <div className="field">
            <span>{t('paymentMode')}</span>
            <div className="track" style={{ alignSelf: 'flex-start' }}>
              {v.partyId && <button type="button" aria-pressed={payment === 'credit'} onClick={() => setPayment('credit')}>{t('refundCredit')}</button>}
              <button type="button" aria-pressed={payment === 'cash'} onClick={() => setPayment('cash')}>{t('refundCash')}</button>
            </div>
          </div>
          {payment === 'cash' && (
            <div className="field"><span>{t('cashAccount')}</span><AccountCombo value={cashAccount} onChange={setCashAccount} filter={(a) => a.code.startsWith('18')} ariaLabel={t('cashAccount')} /></div>
          )}
          <label className="field"><span>{t('notes')}</span><input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
        </div>
        {gross > 0 && (
          <div className="muted">
            {t('subtotal')}: <strong className="num">{i18n.money(gross, v.currency)}</strong>
            {v.discount > 0 && <> · {t('discount')}</>}
          </div>
        )}
        <ErrorBox error={error} />
        <div className="row">
          <button type="button" className="btn primary" disabled={busy} onClick={() => void submit()}><Icon name="undo" size={16} />{t('returnPost')}</button>
          <button type="button" className="btn" onClick={onClose}>{t('cancel')}</button>
        </div>
      </div>
    </Modal>
  );
}
