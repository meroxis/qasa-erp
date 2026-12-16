import { readdirSync, readFileSync } from 'node:fs';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { DataContext } from './components.tsx';
import { I18nContext, makeI18n } from './i18n.ts';
import { setPrintSetup, type PrintProfileView } from './industry/print-api.ts';
import { CompanyLine, CompanyPrintHeader } from './industry/PrintDocument.tsx';
import { Paper } from './industry/PrintPart.tsx';
import type { ShiftReport } from './industry/pos-api.ts';
import { VoucherCard } from './pos/Dialogs.tsx';
import { RollFooter, RollHeader } from './pos/RollPaper.tsx';
import { ShiftPaper } from './pos/ShiftReport.tsx';

// 2.0.1: the print header (logo, address, phone, tax number) and the footer line of Print design are on every paper

vi.mock('./industry/print-design.css', () => ({}));

const i18n = makeI18n('en', 'western', () => {}, () => {});
const data = { settings: { companyName: { ar: 'متجر', en: 'Mer Store', ku: 'فرۆشگا' }, defaultRateX100: 150000 }, plan: { features: [] } };
const html = (node: ReactNode) => renderToStaticMarkup(
  <I18nContext.Provider value={i18n}><DataContext.Provider value={data as never}>{node}</DataContext.Provider></I18nContext.Provider>
);
const count = (s: string, what: string) => s.split(what).length - 1;

const full: PrintProfileView = {
  address: 'Salim Street 12', phone: '0750 123 4567', taxNumber: 'TX-77', footer: 'No returns after 3 days', showLogo: true,
  logo: { mime: 'image/png', data: 'AAAA', updatedAt: '2026-12-01' }
};
const unset: PrintProfileView = { address: '', phone: '', taxNumber: '', footer: '', showLogo: true, logo: null };
const voucher = { id: 'v', code: 'GV-1234', amount: 25_000, balance: 25_000, currency: 'IQD' as const, expiresOn: null, status: 'active' as const, createdBy: 'Raz', createdAt: '2026-12-01', usable: true };
const shift = {
  id: 's1', number: 'POS-1', register: 'Counter 1', cashAccountCode: '1811', warehouseId: 'w', status: 'closed', openedBy: 'Raz', openedAt: '2026-11-22T05:00:00.000Z', openingCash: 0,
  closedBy: 'Raz', closedAt: '2026-11-22T15:00:00.000Z', sales: { IQD: 0, USD: 0 }, count: 0, refunds: { IQD: 0, USD: 0 }, methods: {}, expected: { IQD: 0, USD: 0 }, counted: null,
  difference: null, notes: '', actions: [], invoices: [], items: []
} as unknown as ShiftReport;

afterEach(() => setPrintSetup({ profile: null, designs: {} }));

const papers: [string, ReactNode][] = [
  ['the shared A4 paper', <Paper title="Delivery slip">x</Paper>],
  ['the X/Z report', <ShiftPaper r={shift} />],
  ['the gift voucher', <VoucherCard voucher={voucher} printed />],
  ['a receipt roll', <><RollHeader /><RollFooter /></>]
];

describe('the print header on every paper', () => {
  it.each(papers)('%s carries the logo, address, phone, tax number and footer, and the name prints once', (_name, node) => {
    setPrintSetup({ profile: full });
    const out = html(node);
    for (const part of [full.address, full.phone, full.taxNumber, full.footer, 'data:image/png;base64,AAAA']) expect(out, part).toContain(part);
    // the paper's own company line stays on the screen only
    expect(count(out.replace(/<(div|p|span)[^>]*class="[^"]*no-print[^"]*"[^>]*>[^<]*<\/\1>/g, ''), 'Mer Store')).toBe(1);
  });

  it.each(papers)('%s prints as before when no header is set', (_name, node) => {
    setPrintSetup({ profile: unset });
    const out = html(node);
    expect(count(out, 'Mer Store')).toBe(1);
    expect(out).not.toContain('qd-letterhead');
    expect(out).not.toContain('no-print');
    expect(out).not.toContain('qd-letterfoot');
  });

  it('never sets a page size of its own: the paper keeps its page', () => {
    setPrintSetup({ profile: full, designs: {} });
    expect(html(<CompanyPrintHeader />)).not.toContain('@page');
    expect(html(<CompanyPrintHeader />)).not.toMatch(/qd-(80mm|a4|a5)/i);
  });

  it('drops a print-only company line when the header prints it', () => {
    setPrintSetup({ profile: full });
    expect(html(<CompanyLine printOnly />)).toBe('');
    setPrintSetup({ profile: unset });
    expect(html(<CompanyLine printOnly />)).toContain('print-only');
  });

  it('is on every page with a Print button (labels, the price tags of the shelf, stay without one)', () => {
    const without: string[] = [];
    for (const dir of ['./pages/', './industry/', './pos/']) {
      for (const f of readdirSync(new URL(dir, import.meta.url))) {
        if (!f.endsWith('.tsx') || f.endsWith('.test.tsx')) continue;
        const src = readFileSync(new URL(dir + f, import.meta.url), 'utf8');
        const buttons = count(src, 'printDocument(') + count(src, "printAlone('receipt'");
        if (!buttons) continue;
        const headers = count(src, '<PaperLetterhead />') + count(src, '<CompanyPrintHeader') + count(src, '<DesignedPrint') + count(src, '<PrintDocument') + count(src, '<RollHeader />');
        if (!headers) without.push(f);
        // a company line of its own would print the name a second time (a designed paper's screen view never prints)
        if (!src.includes('<DesignedPrint')) expect(src, f).not.toMatch(/company-line">\{company\}/);
      }
    }
    // the slow-stock report stands inside MoreReports, which prints the header; the WhatsApp PDF is the page it stands on
    expect(without.sort()).toEqual(['Labels.tsx', 'SlowStock.tsx', 'WhatsAppSend.tsx']);
    const payroll = readFileSync(new URL('./pages/Payroll.tsx', import.meta.url), 'utf8');
    expect(count(payroll, '<PaperLetterhead />')).toBe(2);
    expect(count(payroll, '<CompanyPrintFooter />')).toBe(2);
  });
});
