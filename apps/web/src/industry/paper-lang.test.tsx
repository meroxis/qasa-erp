import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import type { InvoiceView } from '../api.ts';
import type { ShiftView } from './pos-api.ts';

// 2.0.2: an invoice or till receipt prints in the customer's saved language (the language of their WhatsApp messages),
// whoever is at the PC; with no customer, or a customer with none, in the screen's language as before; while the
// WhatsApp dialog is open, in the language picked there, so the PDF reads like the message.
vi.mock('react-dom', () => ({ createPortal: (node: ReactNode) => node }));
vi.stubGlobal('document', { body: {} });
vi.mock('../pos/RollPaper.tsx', () => ({ RollHeader: () => null, RollFooter: () => null }));
vi.mock('./print-api.ts', () => ({ usePrintSetup: () => ({ designs: {}, profile: null }), logoUrl: () => null }));

const { I18nContext, makeI18n } = await import('../i18n.ts');
const { DataContext } = await import('../components.tsx');
const { Receipt } = await import('../pos/Receipt.tsx');
const { choosePaperLang, paperLangFor } = await import('./paper-lang.ts');
const { DesignedPrint } = await import('./PrintDocument.tsx');
const { sampleModel } = await import('./print-model.ts');

afterEach(() => choosePaperLang(null));

const sale = (partyLang: InvoiceView['partyLang']): InvoiceView => ({
  id: 'i1', number: 'INV-2026-0007', date: '2026-12-18', postedAt: '2026-12-18T09:30:00Z', createdAt: '2026-12-18T09:30:00Z', createdBy: 'Mer',
  partyId: partyLang === undefined ? null : 'p1', partyName: partyLang === undefined ? null : 'Las', partyLang, currency: 'IQD', total: 5_000, discount: 0,
  lines: [], payments: [], offers: []
}) as unknown as InvoiceView;
const shift = { openedBy: 'Mer' } as unknown as ShiftView;

const printed = (invoice: InvoiceView, screen: 'ar' | 'en' | 'ku' = 'en') => renderToStaticMarkup(
  <I18nContext.Provider value={makeI18n(screen, 'western', () => {}, () => {})}>
    <DataContext.Provider value={{ settings: null, plan: null } as never}>
      <Receipt invoice={invoice} shift={shift} />
    </DataContext.Provider>
  </I18nContext.Provider>
);

describe("the paper's language", () => {
  it('is the one picked, else the customer’s, else the screen’s', () => {
    expect(paperLangFor('ku', 'en')).toBe('ku');
    expect(paperLangFor(null, 'ar')).toBe('ar');
    expect(paperLangFor(undefined, 'ku')).toBe('ku');
    expect(paperLangFor('ku', 'en', 'ar')).toBe('ar');
    // anything that is not a language is left out
    expect(paperLangFor('fr' as never, 'en')).toBe('en');
  });

  it('numbers the items of a receipt 1, 2, 3 (2.0.3)', () => {
    const line = (lineNo: number, en: string) => ({ lineNo, itemName: { ar: en, en, ku: en }, qtyMilli: 1000, unitQtyMilli: null, lineUnit: null, unitPrice: 500, amount: 500 });
    // (by their place on the paper, whatever numbers the lines carry)
    const html = printed({ ...sale(undefined), lines: [line(1, 'Milk'), line(3, 'Sugar')] } as unknown as InvoiceView, 'en');
    expect(html).toMatch(/pos-r-n">1\.<\/span> Milk.*pos-r-n">2\.<\/span> Sugar/);
  });

  it('prints a till receipt in the customer’s language whoever is at the till', () => {
    const ku = printed(sale('ku'), 'en');
    expect(ku).toContain('وەسڵی فرۆشتن');
    expect(ku).toContain('سوپاس بۆ سەردانتان');
    expect(ku).toContain('dir="rtl"');
    expect(ku).not.toContain('Sales receipt');
    const ar = printed(sale('ar'), 'ku');
    expect(ar).toContain('وصل بيع');
    // a customer with no language, and a walk-in sale: the screen's language
    expect(printed(sale(null), 'en')).toContain('Sales receipt');
    expect(printed(sale(undefined), 'ku')).toContain('وەسڵی فرۆشتن');
  });

  it('follows the language picked in the WhatsApp dialog while it is open, and goes back after', () => {
    choosePaperLang('en');
    expect(printed(sale('ku'), 'ar')).toContain('Sales receipt');
    choosePaperLang(null);
    expect(printed(sale('ku'), 'ar')).toContain('وەسڵی فرۆشتن');
  });

  it('prints an invoice paper in the customer’s language whoever is at the PC, and in the one picked in the WhatsApp dialog', () => {
    const invoicePaper = (customerLang: 'ar' | 'en' | 'ku' | null, screen: 'ar' | 'en' | 'ku' = 'en') => renderToStaticMarkup(
      <I18nContext.Provider value={makeI18n(screen, 'western', () => {}, () => {})}>
        <DataContext.Provider value={{ settings: null, plan: null } as never}>
          <DesignedPrint model={sampleModel('sale', 'en')} customerLang={customerLang} />
        </DataContext.Provider>
      </I18nContext.Provider>
    );
    const ku = invoicePaper('ku', 'en');
    expect(ku).toContain('پسوولەی فرۆشتن');
    expect(ku).toContain('dir="rtl"');
    expect(ku).not.toContain('Sales invoice');
    expect(invoicePaper('ar', 'ku')).toContain('فاتورة مبيعات');
    // no customer language: the screen's
    const en = invoicePaper(null, 'en');
    expect(en).toContain('Sales invoice');
    expect(en).not.toContain('dir="rtl"');
    // the WhatsApp dialog's choice wins while it is open
    choosePaperLang('en');
    expect(invoicePaper('ku', 'ar')).toContain('Sales invoice');
  });

  it('is given to the invoice papers and set by the WhatsApp dialog', () => {
    const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
    const invoices = source('../pages/Invoices.tsx');
    expect(invoices).toContain('<DesignedPrint model={invoiceModel(paper.view)} customerLang={paper.view.partyLang}');
    expect(invoices).toContain('<DesignedPrint model={invoiceModel(v)} customerLang={v.partyLang}');
    expect(source('./PrintDocument.tsx')).toContain('const lang = paperLangFor(customerLang, app.lang, usePaperLangChoice());');
    expect(source('./WhatsAppSend.tsx')).toContain('choosePaperLang(lang);');
  });
});
