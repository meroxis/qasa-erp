import { useCallback, useMemo, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import type { CurrencyCode } from '@qasa/core';
import type { InvoiceView } from '../api.ts';
import { useData } from '../components.tsx';
import { I18nContext, makeI18n, useI18n, type I18n, type Key } from '../i18n.ts';
import type { ShiftView } from '../industry/pos-api.ts';
import { PrintDocument } from '../industry/PrintDocument.tsx';
import { invoiceModel } from '../industry/print-model.ts';
import { usePrintSetup } from '../industry/print-api.ts';
import { printAlone } from '../industry/printing.ts';
import { receiptMessage, withAttachment } from '../industry/WhatsAppShare.tsx';
import { WhatsAppSendButton } from '../industry/WhatsAppSend.tsx';
import { loyaltyLines } from '../industry/Loyalty.tsx';
import { unitLabel } from '../industry/units.ts';
import { barsPath, code128Encodable, encodeCode128, type Barcode } from '../industry/barcode.ts';
import { RollFooter, RollHeader } from './RollPaper.tsx';
import { paperLangFor, usePaperLangChoice } from '../industry/paper-lang.ts';

/* ---------- the receipt (80 mm) ---------- */

export interface OwedLines { before: number; now: number; currency: CurrencyCode }

/**
 * 2.0.2: a sale on credit (all of it or a part) to a named customer: what the customer owed before this sale and owes
 * now, in the sale's own currency. "Now" is the server's figure for the customer's whole account (settlement.owed, read
 * as a dollar sale reads dollars); "before" is that less what this sale put on the account (its total less what was
 * paid with it), never below zero. Read from the sale as the till got it back, so a cash sale, a walk-in customer or a
 * receipt kept offline (no settlement yet) has none.
 */
export function owedOnReceipt(invoice: Pick<InvoiceView, 'partyId' | 'settlement' | 'loyalty'>): OwedLines | null {
  const s = invoice.settlement;
  if (!invoice.partyId || !s || typeof s.owed !== 'number') return null;
  // a cashier limited to some branches reads only their part of the account: never print that as the customer's debt
  if (s.partial) return null;
  // loyalty points (Pro, dinars) that paid part of it went on no account either
  const points = s.currency === 'IQD' && invoice.loyalty && invoice.loyalty.redeemed > 0 ? invoice.loyalty.value : 0;
  const added = Math.max(0, s.total - s.returned - s.received - points);
  return { before: Math.max(0, s.owed - added), now: s.owed, currency: s.currency };
}

/**
 * 2.0.2: the receipt's own number as a Code 128 barcode (made here, no network), so a return at the till finds the sale
 * by scanning it (TillReturn.tsx looks the number up). A receipt kept offline prints none: its temporary reference is not
 * the number the sale gets on the server.
 */
export function receiptBarcode(invoice: Pick<InvoiceView, 'number' | 'offlineRef'>): Barcode | null {
  const n = invoice.number?.trim();
  if (!n || (invoice.offlineRef && n === invoice.offlineRef) || !code128Encodable(n)) return null;
  return encodeCode128(n, { shortTail: true });
}

/** The quiet zone each side of the bars, in modules. */
const QUIET = 10;
/** A module on a 58 mm roll: two dots of a receipt printer (203 dpi, 0.125 mm a dot). */
const MODULE_58_MM = 0.25;
/** What a 58 mm roll prints across. */
const ROLL_58_MM = 48;

/**
 * 2.1: how wide the barcode prints on a 58 mm roll, its quiet zones in it, so that every bar is a whole number of dots;
 * null when the bars alone are wider than the roll prints (then only the number prints). The quiet zones are blank and may
 * pass the 48 mm.
 */
export function receipt58BarcodeMm(bars: Pick<Barcode, 'modules'>): number | null {
  return bars.modules * MODULE_58_MM > ROLL_58_MM ? null : (bars.modules + 2 * QUIET) * MODULE_58_MM;
}

/** The bars with a quiet zone of 10 modules each side, the number under it: as wide as an 80 mm roll, or in whole dots on a 58 mm one (pos.css). */
export function ReceiptBarcode({ bars }: { bars: Barcode }) {
  const mm58 = receipt58BarcodeMm(bars);
  return (
    <div className={'pos-r-center pos-r-barcode' + (mm58 === null ? ' no-bars58' : '')} style={mm58 === null ? undefined : { '--bar58': `${mm58}mm` } as CSSProperties}>
      <svg viewBox={`${-QUIET} 0 ${bars.modules + 2 * QUIET} 40`} preserveAspectRatio="none" shapeRendering="crispEdges" aria-hidden="true">
        <path d={barsPath(bars.widths, 40)} fill="#000" />
      </svg>
      <div className="num ltr small">{bars.text}</div>
    </div>
  );
}

function OwedRows({ owed }: { owed: OwedLines }) {
  const i18n = useI18n();
  return (
    <>
      <div className="pos-r-row small"><span>{i18n.t('tu_owedBefore')}</span><span className="num">{i18n.money(owed.before, owed.currency)}</span></div>
      <div className="pos-r-row"><strong>{i18n.t('tu_owedNow')}</strong><strong className="num">{i18n.money(owed.now, owed.currency)}</strong></div>
    </>
  );
}

/** The last receipt to the customer's WhatsApp, as a PDF of the 80 mm receipt (a walk-in customer: type the number). */
export function ReceiptWhatsApp({ invoice }: { invoice: InvoiceView }) {
  const { settings } = useData();
  const names = settings?.companyName;
  const message = useCallback((m: I18n) => withAttachment(m, receiptMessage(m, names ? m.name(names) : '', invoice, owedOnReceipt(invoice))), [names, invoice]);
  return <WhatsAppSendButton kind="receipt" docRef={invoice.number ?? invoice.id} phone={invoice.partyPhone} lang={invoice.partyLang} message={message} bodyClass="pos-printing" />;
}

/** The receipt alone, on the printer chosen for receipts (Settings → Printers) or through the print window. */
export function printReceipt() {
  return printAlone('receipt', 'pos-printing');
}

interface ReceiptProps { invoice: InvoiceView; shift: ShiftView; rounding?: number }

/**
 * 2.0.2: the receipt prints in the customer's saved language (or the one picked in the WhatsApp dialog while it is open),
 * else in the till's own: every text on it, the roll's header and footer too, reads the paper's language.
 */
export function Receipt(props: ReceiptProps) {
  const app = useI18n();
  const lang = paperLangFor(props.invoice.partyLang, app.lang, usePaperLangChoice());
  const paper = useMemo(() => (lang === app.lang ? app : makeI18n(lang, app.digits, app.setLang, app.setDigits)), [lang, app]);
  return <I18nContext.Provider value={paper}><ReceiptPaper {...props} /></I18nContext.Provider>;
}

function ReceiptPaper({ invoice, shift, rounding = 0 }: ReceiptProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const { settings, plan } = useData();
  const setup = usePrintSetup();
  // 1.2 (Pro): the points the sale used and earned, and the customer's balance
  const points = loyaltyLines(i18n, invoice.loyalty);
  const owed = owedOnReceipt(invoice);
  const bars = useMemo(() => receiptBarcode(invoice), [invoice]);
  // a sale from when the till still asked for the amount paid: what was paid and the change, kept by the server with
  // the sale, print again under the total on a copy of its receipt. The till no longer asks, so new sales carry none
  const handed = invoice.tender ?? null;
  const tenderRows = handed && (
    <>
      <div className="pos-r-row small"><span>{t('pos_paid')}</span><span className="num">{i18n.money(handed.paid, invoice.currency)}</span></div>
      <div className="pos-r-row small"><span>{t('pos_change')}</span><span className="num">{i18n.money(handed.change, invoice.currency)}</span></div>
    </>
  );
  // a receipt design of the company's own (Settings → Print design) replaces the standard receipt
  if (setup.designs.pos) {
    return createPortal(
      <div className="pos-receipt-host" dir={i18n.dir} lang={i18n.lang === 'ku' ? 'ckb' : i18n.lang}>
        <PrintDocument
          model={{ ...invoiceModel(invoice, { pos: true }), tender: handed }} design={setup.designs.pos} profile={setup.profile}
          company={settings?.companyName ?? { ar: '', en: '', ku: '' }} branding={!plan?.features.includes('noBranding')}
          defaultRateX100={settings?.defaultRateX100}
        />
        {owed && <div className="pos-receipt pos-r-owed"><OwedRows owed={owed} /></div>}
        {bars && <div className="pos-receipt"><ReceiptBarcode bars={bars} /></div>}
        {points.length > 0 && <div className="pos-receipt pos-r-loyalty">{points.map(([label, value]) => <div key={label} className="pos-r-row small"><span>{label}</span><span className="num">{value}</span></div>)}</div>}
      </div>,
      document.body
    );
  }
  return createPortal(
    <div className="pos-receipt-host" dir={i18n.dir} lang={i18n.lang === 'ku' ? 'ckb' : i18n.lang}>
      <div className="pos-receipt">
        <RollHeader />
        <div className="pos-r-center small">{t('pos_receipt')}</div>
        <div className="pos-r-row small"><span>{t('pos_no')}</span><span className="num ltr">{invoice.number}</span></div>
        {invoice.offlineRef && invoice.number === invoice.offlineRef && <div className="pos-r-center small pos-r-offline">{t('pos_offlineReceipt')}</div>}
        <div className="pos-r-row small"><span>{t('pos_dateTime')}</span><span className="num ltr">{i18n.date(invoice.date)} {i18n.digitsOf(new Date(invoice.postedAt ?? invoice.createdAt).toTimeString().slice(0, 5))}</span></div>
        <div className="pos-r-row small"><span>{t('pos_cashier')}</span><span>{shift.openedBy === invoice.createdBy ? shift.openedBy : invoice.createdBy}</span></div>
        {invoice.partyName && <div className="pos-r-row small"><span>{t('pos_customer')}</span><span>{invoice.partyName}</span></div>}
        <div className="pos-r-sep" />
        {invoice.lines.map((l, i) => (
          <div key={l.lineNo} className="pos-r-line">
            <div><span className="num pos-r-n">{i18n.int(i + 1)}.</span> {i18n.name(l.itemName)}</div>
            <div className="pos-r-row small">
              <span className="num">{i18n.qty(l.lineUnit && l.unitQtyMilli !== null ? l.unitQtyMilli : l.qtyMilli)}{l.lineUnit ? ` ${unitLabel(i18n, l.lineUnit)}` : ''} × {i18n.money(l.unitPrice, invoice.currency)}</span>
              <span className="num">{i18n.money(l.amount, invoice.currency)}</span>
            </div>
          </div>
        ))}
        <div className="pos-r-sep" />
        {(invoice.offers ?? []).map((o) => (
          <div key={o.offerId} className="pos-r-row"><span>{i18n.name(o.names)}</span><span className="num">−{i18n.money(o.discount, invoice.currency)}</span></div>
        ))}
        {invoice.discount - (invoice.offerDiscount ?? 0) > 0 && (
          <div className="pos-r-row"><span>{t('pos_discount')}</span><span className="num">−{i18n.money(invoice.discount - (invoice.offerDiscount ?? 0), invoice.currency)}</span></div>
        )}
        <div className="pos-r-row pos-r-total"><span>{t('pos_total')}</span><span className="num">{i18n.money(invoice.total, invoice.currency)}</span></div>
        {(invoice.payments ?? []).filter((p) => p.kind === 'pos').map((p) => (
          <div key={p.id} className="pos-r-row small"><span>{t(`pay_${p.method}` as Key)}</span><span className="num">{i18n.money(p.amount, p.currency)}</span></div>
        ))}
        {/* 2.0: the dinar rounding of the cash (no small coins): what it added or took off, and the cash paid */}
        {rounding !== 0 && <div className="pos-r-row small"><span>{t('tu_rounding')}</span><span className="num">{rounding > 0 ? '+' : '−'}{i18n.money(Math.abs(rounding), 'IQD')}</span></div>}
        {tenderRows}
        {owed && <><div className="pos-r-sep" /><OwedRows owed={owed} /></>}
        {points.length > 0 && <div className="pos-r-sep" />}
        {points.map(([label, value]) => <div key={label} className="pos-r-row small"><span>{label}</span><span className="num">{value}</span></div>)}
        <div className="pos-r-sep" />
        {bars && <ReceiptBarcode bars={bars} />}
        <div className="pos-r-center small">{t('pos_thanks')}</div>
        <RollFooter />
        {!plan?.features.includes('noBranding') && <div className="pos-r-center small">{t('madeWith')} · <span className="ltr">qasaerp.com</span></div>}
      </div>
    </div>,
    document.body
  );
}

