import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { DEFAULT_PRINT_DESIGN, MEDICINE_PRINT_DESIGN, PRINT_GALLERY, withGalleryDesign, type InvoiceDocKind, type Lang } from '@qasa/core';
import type { InvoiceView } from './api.ts';
import { DataContext } from './components.tsx';
import { I18nContext, makeI18n } from './i18n.ts';
import type { BonusReportRow, SupplierPriceRow } from './industry/bonus-api.ts';
import { invoiceModel } from './industry/print-model.ts';
import { PrintDocument } from './industry/PrintDocument.tsx';
import { BonusTables, bonusTotals, SupplierPricesTable } from './pages/MoreReports.tsx';
import { PartyForm } from './pages/Parties.tsx';

vi.mock('./industry/InvoiceQr.tsx', () => ({ InvoiceQr: () => null }));
vi.mock('./industry/ItemImage.tsx', async (importOriginal) => ({ ...(await importOriginal<object>()), ItemImage: () => null, usePictureSources: () => [], usePictureCredits: () => [] }));
vi.mock('./industry/print-design.css', () => ({}));

const src = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

// 2.0.0 (the product review): nothing of wholesale, delivery or consignment could be printed
it('prints the wholesale papers, the delivery slip and the consignment statement alone', () => {
  const ws = src('./pages/Wholesale.tsx');
  // (2.1: the order's paper has the customer's licence, as its window has)
  expect(ws).toMatch(/<PrintPart id=\{`ws-order-\$\{o\.id\}`\}>[\s\S]{0,260}<LicenceLine number=\{o\.partyLicenceNo\} expiry=\{o\.partyLicenceExpiry\} \/>\s+<OrderTable/);
  for (const tag of ['<PrintPart id="ws-route">', '<PrintPart id={`ws-order-${o.id}`}>', '<PrintPart id="ws-van">', '<PrintPart id={`ws-col-${c.id}`}>']) expect(ws, tag).toContain(tag);
  expect(src('./pages/Delivery.tsx')).toContain('<PrintPart id={`dl-${o.id}`}>');
  const cg = src('./pages/Consignment.tsx');
  expect(cg).toContain('<PrintPart id="cg-statement">');
  expect(cg).toContain('shareStatement(i18n, company, { name: data.supplierName');
  const part = src('./industry/PrintPart.tsx');
  expect(part).toContain("void printAlone('report', 'print-part');");
  expect(src('./styles.css')).toContain('body.print-part .print-part-host.print-part-on { display: block; }');
});

const three = (s: string) => ({ ar: s, en: s, ku: s });
const data = { accounts: [], settings: { companyName: three('Sample store'), defaultRateX100: 150_000 }, plan: { features: [] } };
const draw = (node: React.ReactNode, lang: Lang = 'en') => renderToStaticMarkup(
  <I18nContext.Provider value={makeI18n(lang, 'western', () => {}, () => {})}><DataContext.Provider value={data as never}>{node}</DataContext.Provider></I18nContext.Provider>
);

describe('a bonus and the customer\'s licence on paper (2.1)', () => {
  const line = (lineNo: number, extra: object) => ({
    lineNo, itemId: 'i1', itemCode: 'I1', itemName: three('Tea'), unit: 'piece', trackStock: true, qtyMilli: 10_000, unitPrice: 1_500, amount: 15_000, description: '',
    lineUnit: null, unitQtyMilli: null, batchNo: null, expiry: null, batchId: null, returnedQtyMilli: 0, returnedAmount: 0, ...extra
  });
  const free = { qtyMilli: 2_000, unitPrice: 0, amount: 0 };
  const invoice = (extra: object = {}, kind: InvoiceDocKind = 'sale') => ({
    id: 'i-1', kind, number: 'INV-1', date: '2026-11-07', status: 'posted', partyId: 'p', partyName: 'Raz', partyCode: 'C-1', partyPhone: '0770', partyAddress: 'Erbil', partyLicenceNo: null, partyLicenceExpiry: null,
    currency: 'IQD', rateX100: 100, subtotal: 15_000, discount: 0, total: 15_000, baseTotal: 15_000, notes: '', createdBy: 'Mer', entryId: null, payments: [],
    lines: [line(1, {}), line(2, free)], ...extra
  }) as unknown as InvoiceView;
  const paper = (v: InvoiceView, id: (typeof PRINT_GALLERY)[number]['id'], lang: Lang = 'en') => draw(
    <PrintDocument model={invoiceModel(v)} design={withGalleryDesign(DEFAULT_PRINT_DESIGN, id)} profile={null} company={data.settings.companyName} branding={false} lang={lang} />, lang);
  const count = (html: string, part: string) => html.split(part).length - 1;

  it('prints a line and its bonus as "10 + 2", once, at one amount, on every design', () => {
    for (const g of PRINT_GALLERY) {
      const html = paper(invoice(), g.id);
      // (left to right in Arabic and Kurdish too: the paid quantity is the one read first)
      expect(html, g.id).toContain('<span class="ltr qd-nb">10 + 2</span>');
      expect(count(html, 'Tea'), g.id).toBe(1);
      expect(paper(invoice(), g.id, 'ar'), g.id).toContain('<span class="ltr qd-nb">10 + 2</span>');
    }
    // in the unit it was written in
    const boxes = invoice({ lines: [line(1, { lineUnit: 'box', unitQtyMilli: 10_000, qtyMilli: 120_000 }), line(2, { ...free, lineUnit: 'box', unitQtyMilli: 2_000, qtyMilli: 24_000 })] });
    expect(invoiceModel(boxes).lines).toMatchObject([{ unit: 'box', qtyMilli: 10_000, freeQtyMilli: 2_000, amount: 15_000 }]);
  });

  it('prints the batches a line came out of, with their dates, only on a design that shows them', () => {
    const batches = [{ number: 'L-1', expiry: '2027-05-31', qtyMilli: 8_000 }];
    const v = (free2: object = {}) => invoice({ lines: [line(1, { batches }), line(2, { ...free, batches: [{ number: 'L-1', expiry: '2027-05-31', qtyMilli: 2_000 }], ...free2 })] });
    const shown = (x: InvoiceView, id: (typeof PRINT_GALLERY)[number]['id'], lang: Lang = 'en') => draw(
      <PrintDocument model={invoiceModel(x)} design={withGalleryDesign(MEDICINE_PRINT_DESIGN, id)} profile={null} company={data.settings.companyName} branding={false} lang={lang} />, lang).replace(/<[^>]+>/g, '');
    for (const g of PRINT_GALLERY) {
      // one batch for the paid and the free goods: said once, with no quantity beside it
      expect(shown(v(), g.id), g.id).toContain('Batch: L-1 · Expiry date: 31/05/2027');
      expect(shown(v(), g.id), g.id).not.toContain('(10');
      // two: each with how much of it
      const two = shown(v({ batches: [{ number: 'L-2', expiry: null, qtyMilli: 2_000 }] }), g.id);
      expect(two, g.id).toContain('Batch: L-1 · Expiry date: 31/05/2027 (8 piece)');
      expect(two, g.id).toContain('Batch: L-2 (2 piece)');
      expect(paper(v(), g.id), g.id).not.toContain('L-1');
    }
    expect(shown(v(), 'classic', 'ar')).toContain('الوجبة: L-1');
    // a batch with no number and no date says nothing
    expect(invoiceModel(invoice({ lines: [line(1, { batches: [{ number: '', expiry: null, qtyMilli: 10_000 }] })] })).lines[0]).not.toHaveProperty('batches');
  });

  it('prints a free line that is not a bonus of the line before it on a row of its own', () => {
    for (const lines of [[line(1, free), line(2, free)], [line(1, {}), line(2, { ...free, itemId: 'i2' })], [line(1, {}), line(2, { ...free, description: 'for the display' })]]) {
      const model = invoiceModel(invoice({ lines }));
      expect(model.lines).toHaveLength(2);
      expect(model.lines.some((l) => 'freeQtyMilli' in l)).toBe(false);
      expect(paper(invoice({ lines }), 'classic')).not.toContain('10 + 2');
    }
  });

  it('prints the licence number and its last day on every design when they are filled in, and nothing when not', () => {
    for (const g of PRINT_GALLERY) {
      expect(paper(invoice(), g.id), g.id).not.toContain('Licence');
      const html = paper(invoice({ partyLicenceNo: 'L-<7>', partyLicenceExpiry: '2027-06-30' }), g.id);
      expect(html, g.id).toContain('Licence no.');
      // as text, never HTML
      expect(html, g.id).toContain('<span class="ltr">L-&lt;7&gt;</span> · ends ');
      const undated = paper(invoice({ partyLicenceNo: 'L-7' }), g.id);
      expect(undated, g.id).toContain('L-7');
      expect(undated, g.id).not.toContain('ends ');
    }
    expect(paper(invoice({ partyLicenceNo: 'L-7' }), 'receipt80', 'ar')).toContain('رقم الإجازة');
  });

  it('is the customer\'s alone: a sale and its return print it, a purchase does not', () => {
    const licensed = { partyLicenceNo: 'L-7', partyLicenceExpiry: null };
    expect(invoiceModel(invoice(licensed, 'sale_return')).party).toMatchObject({ licenceNo: 'L-7' });
    expect(invoiceModel(invoice(licensed, 'purchase')).party).not.toHaveProperty('licenceNo');
    // an office server from before sends none
    expect(invoiceModel(invoice({ partyLicenceNo: undefined, partyLicenceExpiry: undefined })).party).toMatchObject({ licenceNo: null });
  });
});

it('the licence the papers print is written on a customer\'s card; a supplier\'s has none', () => {
  const card = { id: 'p', code: 'C-1', name: 'Raz', phone: '', address: '', notes: '', accountCode: '161', creditLimit: null, active: true, lang: null, balance: 0, licenceNo: 'L-7', licenceExpiry: '2027-06-30' };
  const form = (type: 'customer' | 'supplier', lang: Lang) => draw(<PartyForm type={type} party={{ ...card, type } as never} onClose={() => {}} onSaved={() => {}} />, lang);
  for (const [lang, label] of [['ar', 'رقم إجازة الزبون'], ['en', 'Customer’s licence number'], ['ku', 'ژمارەی مۆڵەتی کڕیار']] as const) {
    const html = form('customer', lang);
    expect(html, lang).toContain(label);
    expect(html, lang).toMatch(/maxLength="60"[^>]*value="L-7"/i);
    expect(html, lang).toContain('value="2027-06-30"');
    expect(form('supplier', lang), lang).not.toContain('L-7');
  }
});

describe('the reports of the bonus and of the suppliers\' prices (2.1)', () => {
  const row = (extra: Partial<BonusReportRow> = {}): BonusReportRow => ({ itemId: 'i1', itemCode: 'I1', itemName: three('Tea'), unit: 'piece', partyId: 'p1', partyName: 'Raz', qtyMilli: 12_000, returnedMilli: 2_000, netMilli: 10_000, cost: 9_000, ...extra });

  it('shows what was given and what was received in two tables, with their totals', () => {
    const html = draw(<BonusTables to="2026-11-30" data={{ from: '2026-11-01', to: '2026-11-30', given: [row(), row({ partyId: null, partyName: null, qtyMilli: 1_000, returnedMilli: 0, netMilli: 1_000, cost: 900 })], received: [] }} />);
    for (const said of ['Given to customers', 'Received from suppliers', 'No bonus was received in this period.', 'Raz', 'Walk-in customer', '9,900']) expect(html, said).toContain(said);
  });

  it('adds quantities up only when they are of one unit', () => {
    expect(bonusTotals([row(), row({ partyId: 'p2' })])).toEqual({ cost: 18_000, unit: 'piece', qtyMilli: 24_000, returnedMilli: 4_000, netMilli: 20_000 });
    expect(bonusTotals([row(), row({ itemId: 'i2', unit: 'kg', cost: undefined })])).toMatchObject({ cost: 9_000, unit: null });
    expect(bonusTotals([]).unit).toBeNull();
    const mixed = draw(<BonusTables to="2026-11-30" data={{ from: '2026-11-01', to: '2026-11-30', given: [], received: [row(), row({ itemId: 'i2', unit: 'kg' })] }} />);
    expect(mixed).not.toContain('<tfoot>');
  });

  it('shows each purchase of an item with its price in the unit it was bought in and what a unit came to', () => {
    const price: SupplierPriceRow = { invoiceId: 'v1', number: 'PUR-1', date: '2026-11-07', partyId: 's1', partyName: 'Las', currency: 'USD', rateX100: 150_000, lineUnit: 'box', paidQtyMilli: 120_000, freeQtyMilli: 24_000, unitPrice: 1_200, costIqd: 180_000, costPerUnitIqd: 1_250, returnedMilli: 0 };
    const item = { id: 'i1', code: 'I1', name: three('Tea'), unit: 'piece' as const };
    const html = draw(<SupplierPricesTable from="" to="" data={{ item, rows: [price] }} />);
    for (const said of ['PUR-1', 'Las', '$12.00', 'per box', '180,000', '1,250', 'per piece', '120', '24']) expect(html.toLowerCase(), said).toContain(said.toLowerCase());
    expect(html).not.toContain('newest');
    expect(draw(<SupplierPricesTable from="" to="" data={{ item, rows: Array.from({ length: 500 }, (_, i) => ({ ...price, invoiceId: `v${i}` })) }} />)).toContain('Only the newest invoices are shown (limit 500)');
    expect(draw(<SupplierPricesTable from="" to="" data={{ item, rows: [] }} />)).toContain('There is no posted purchase invoice for this item.');
    expect(draw(<SupplierPricesTable from="2026-01-01" to="" data={{ item, rows: [] }} />)).toContain('No posted movements in this period');
  });
});
