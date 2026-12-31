import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { DEFAULT_PRINT_DESIGN, DEFAULT_RECEIPT_DESIGN, newPart, PRINT_PARTS, partApplies, rowsOfDesign, showOfRows, withGalleryDesign, type Lang, type PrintDesign, type PrintDoc, type PrintPart, type PrintRow } from '@qasa/core';
import { DataContext } from '../components.tsx';
import { I18nContext, makeI18n } from '../i18n.ts';
import { sampleModel, type PrintModel } from './print-model.ts';
import { PrintDocument } from './PrintDocument.tsx';
import type { PaperEditing } from './PrintRows.tsx';
import { chosenAfter, cleanText, columnNameKey, PART_GROUPS, partNameKey } from '../pages/PrintEditor.tsx';

vi.mock('../api.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api.ts')>()),
  request: () => new Promise(() => {}),
  api: { partyStatement: () => new Promise(() => {}), items: () => new Promise(() => {}) }
}));
vi.mock('./InvoiceQr.tsx', () => ({ InvoiceQr: () => <i>verify</i> }));
vi.mock('./ItemImage.tsx', () => ({ ItemImage: () => <i>picture</i>, usePictureSources: () => [], usePictureCredits: () => [] }));
vi.mock('./print-design.css', () => ({}));

const DOCS: PrintDoc[] = ['sale', 'purchase', 'return', 'quote', 'voucher', 'pos'];
const company = { ar: 'شركة', en: 'Acme Trading', ku: 'کۆمپانیا' };
const profile = { address: 'Erbil, 60 Street', phone: '0750 000 0000', taxNumber: 'TX-123', footer: 'Within 3 days', showLogo: true, logo: { mime: 'image/png' as const, data: 'AAAA', updatedAt: '' } };
const draw = (model: PrintModel, design: PrintDesign, { lang = 'en', header = profile as typeof profile | null, editing, preview = false, branding = false }: { lang?: Lang; header?: typeof profile | null; editing?: PaperEditing; preview?: boolean; branding?: boolean } = {}) => renderToStaticMarkup(
  <I18nContext.Provider value={makeI18n(lang, 'western', () => {}, () => {})}>
    <DataContext.Provider value={{ settings: { companyName: company, defaultRateX100: 150000 }, plan: { features: [] } } as never}>
      <PrintDocument model={model} design={design} profile={header} company={company} lang={lang} branding={branding} preview={preview} editing={editing} />
    </DataContext.Provider>
  </I18nContext.Provider>
);
const shop = withGalleryDesign(DEFAULT_RECEIPT_DESIGN, 'shopReceipt');
const withRows = (rows: PrintRow[], base = shop): PrintDesign => ({ ...base, rows, show: showOfRows(rows, base.show) });
const one = (...parts: PrintPart[]): PrintRow[] => parts.map((x) => ({ cols: [{ parts: [x] }] }));
const words = (html: string) => html.replace(/<style>.*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/[\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
const till = (over: Partial<PrintModel> = {}): PrintModel => ({ ...sampleModel('pos', 'en'), previousBalance: null, partyBalance: null, ...over });
const editing: PaperEditing = { selected: { row: 1, col: 0, part: 0 }, typing: false, partName: (k) => `[${k}]`, onDown() {}, onOpen() {}, onFocus() {}, onText() {}, fresh: () => false, onTyped() {} };

describe('the shop receipt', () => {
  it('prints the shop, the number, date, time and cashier, the items in a table without a currency, the total with it, the barcode and the thanks, in that order', () => {
    const said = words(draw(till(), shop));
    const order = ['Acme Trading', 'Erbil, 60 Street', '0750 000 0000', 'Sales receipt', 'INV-2026-0128', '07/11/2026 15:32', 'Cashier', 'Mer', 'Item Qty Price Total', '4 15,000 60,000', 'Before discount 150,000 IQD', 'Total 145,000 IQD', 'INV-2026-0128', 'Thank you', 'Within 3 days'];
    let from = 0;
    for (const w of order) { const i = said.indexOf(w, from); expect(i, `${w} in: ${said.slice(from)}`).toBeGreaterThanOrEqual(0); from = i + w.length; }
    expect(said).not.toContain('60,000 IQD');
  });

  it('leaves no room for what a sale does not have: no customer, no discount, no logo, no note, no debt', () => {
    const html = draw(till({ party: null, discount: 0, notes: '' }), shop, { header: null });
    for (const kind of ['party', 'subtotal', 'logo', 'notes', 'previousBalance', 'partyBalance', 'companyAddress', 'companyPhone', 'footer', 'tillDetails']) expect(html, kind).not.toContain(`qw-${kind}`);
    expect(html).not.toMatch(/<div class="qw-row[^>]*><div class="qw-col"[^>]*><\/div><\/div>/);
  });

  it('prints the till\u2019s payments, offers, the cash given and the debt once, in the order the till says them', () => {
    const model = till({
      tillRows: [{ label: 'Cash', value: '10' }, { label: 'Debt before', value: '20', debt: true }, { label: 'Debt now', value: '30', debt: true, strong: true }, { label: 'Points', value: '4' }],
      discountRows: [{ label: 'Winter offer', value: '−7' }], tender: { paid: 5_000_000, change: 759_900 } as never
    });
    const said = words(draw(model, shop));
    expect(said).toContain('Winter offer −7');
    expect(said).toMatch(/Cash 10 Debt before 20 Debt now 30 Points 4 .*5,000,000 IQD .*759,900 IQD/);
    // with the balances known, those two lines say it
    const balances = withRows([...shop.rows!, ...one({ kind: 'previousBalance', form: 'sides' }, { kind: 'partyBalance', form: 'sides' })]);
    const both = words(draw({ ...model, previousBalance: 20, partyBalance: 30 }, balances));
    expect(both).not.toContain('Debt before');
    expect(both).toContain('Previous balance 20 IQD');
    // a dollar sale's debt is said in dollars: the balances, always dinars, don't take its place
    expect(words(draw({ ...model, currency: 'USD', previousBalance: 20, partyBalance: 30 }, balances))).toContain('Debt before 20 Debt now 30');
  });

  it('says a temporary number is one and prints no barcode of it, and marks a cancelled sale also without its title', () => {
    const kept = draw(till({ temporaryNumber: true, number: 'OFF-1' }), shop);
    expect(kept).toContain('OFF-1');
    expect(kept).toContain('qw-note');
    expect(kept).not.toContain('pos-r-barcode');
    const untitled = withRows(shop.rows!.filter((r) => r.cols[0]!.parts[0]!.kind !== 'title'));
    expect(draw(till({ status: 'void' } as never), untitled)).toContain('qw-marks');
    expect(draw(till(), untitled)).not.toContain('qw-marks');
  });

  it('says the number in letters where the barcode can\u2019t and nothing else does, never leaving a receipt without one', () => {
    const bare = withRows(shop.rows!.filter((r) => r.cols[0]!.parts[0]!.kind !== 'number'));
    const kept = words(draw(till({ temporaryNumber: true, number: 'OFF-1' }), bare));
    expect(kept.match(/OFF-1/g)).toHaveLength(1);
    expect(draw(till({ temporaryNumber: true, number: 'OFF-1' }), bare)).toContain('qw-note');
    // with the number above, the place of the barcode stays empty as before
    expect(words(draw(till({ temporaryNumber: true, number: 'OFF-1' }), shop)).match(/OFF-1/g)).toHaveLength(1);
  });

  it('keeps the name of a second line when the part prints its value alone, and the design\u2019s own name of the discount', () => {
    const bare = withRows(one({ kind: 'number' }, { kind: 'total', form: 'sides' }, { kind: 'date', form: 'value' }, { kind: 'subtotal', form: 'value' }));
    expect(words(draw({ ...sampleModel('quote', 'en'), validUntil: '2026-11-21' }, bare))).toMatch(/07\/11\/2026 Valid until ?: ?21\/11\/2026/);
    const renamed = { ...bare, labels: { discount: 'Gift' } };
    const said = words(draw(till({ discountRows: [{ label: 'Winter offer', value: '−7' }, { label: 'Discount', value: '−9', manual: true }] }), renamed));
    expect(said).toMatch(/Winter offer ?: ?−7/);
    expect(said).toMatch(/Gift ?: ?−9/);
  });

  it('says a second language on the same line, for the tax number, a licence and the money given', () => {
    const both = { ...withRows(one({ kind: 'companyTax', form: 'inline' }, { kind: 'party', form: 'value' }, { kind: 'tillDetails' })), secondLang: 'ku' as const };
    const html = draw(till({ tender: { paid: 5_000_000, change: 759_900 } as never }), both);
    expect(html).toMatch(/<div class="qw-inline"><span class="qw-l">Tax no\. <span class="qd-second" dir="rtl">[^<]+<\/span><\/span>: /);
    expect(words(html)).toMatch(/Amount paid پارەی دراو .*Change باقی بۆ کڕیار/);
    // the side of a part is always said, so the second language stands under its own title
    expect(draw(till(), withRows(one({ kind: 'title' })))).toContain('text-align:left');
  });

  it('keeps the line of the free plan at the end, whatever is on the paper', () => {
    expect(draw(till(), withRows(one({ kind: 'text', text: 'a' })), { branding: true })).toMatch(/qw-made.*qasaerp\.com<\/span><\/div><\/div>$/);
  });
});

describe('a paper arranged by hand', () => {
  it('puts every word in as text, never as HTML or CSS', () => {
    const html = draw(till({ notes: '<img src=x onerror=1>' }), withRows(one(
      { kind: 'text', text: '<script>alert(1)</script>\nsecond line' }, { kind: 'total', form: 'sides', label: '<b>Sum</b>' }, { kind: 'notes', form: 'value' }, { kind: 'link', text: 'javascript:alert(1)' }
    )));
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;\nsecond line');
    expect(html).toContain('&lt;b&gt;Sum&lt;/b&gt;');
    expect(html).toContain('&lt;img src=x');
    // a link is a picture of dots to scan, not something to press, and its words are nowhere in the page
    expect(html).toContain('class="qw-link"');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('<a ');
  });

  it('stands on real sides in each language: the start is the right in Arabic and Kurdish, the left in English', () => {
    const rows = one({ kind: 'title', align: 'start' }, { kind: 'thanks', align: 'end' }, { kind: 'company', align: 'center' });
    for (const [lang, start, end] of [['ar', 'right', 'left'], ['ku', 'right', 'left'], ['en', 'left', 'right']] as const) {
      const html = draw(till(), withRows(rows), { lang });
      expect(html, lang).toMatch(new RegExp(`qw-title"[^>]*text-align:${start}`));
      expect(html, lang).toMatch(new RegExp(`qw-thanks"[^>]*text-align:${end}`));
      expect(html, lang).toMatch(/qw-company"[^>]*text-align:center/);
    }
  });

  it('prints a name and its value in the four ways, with the design\u2019s own name for it', () => {
    const say = (form: PrintPart['form'], label?: string) => words(draw(till(), withRows(one({ kind: 'number', form: form!, ...(label ? { label } : {}) }))));
    expect(say('value')).toBe('INV-2026-0128');
    expect(say('inline', 'Receipt')).toBe('Receipt : INV-2026-0128');
    expect(say('stack', 'Receipt')).toBe('Receipt INV-2026-0128');
    expect(say('sides', 'Receipt')).toBe('Receipt INV-2026-0128');
  });

  it('draws the table as the design has it: its columns in their order and names, lines, heading, stripes', () => {
    const html = draw(sampleModel('sale', 'en'), withRows(one({ kind: 'items', table: { form: 'table', columns: [{ key: 'amount', label: 'Sum' }, { key: 'name' }, { key: 'code' }], rules: 'grid', head: 'fill', stripes: true, batch: false, currency: true, centred: false } }), DEFAULT_PRINT_DESIGN));
    expect(words(html.slice(html.indexOf('<thead'), html.indexOf('</thead>')))).toBe('Sum Item Code');
    expect(html).toContain('qw-table qw-rules-grid qw-head-fill qw-stripes');
    expect(html).toContain('IQD');
    // a roll has no room for pictures or barcodes, though the design is moved to it
    const roll = draw(till(), withRows(one({ kind: 'items', table: { ...newPart('items', true).table!, columns: [{ key: 'image' }, { key: 'barcode' }, { key: 'name' }] } })));
    expect(roll).not.toContain('picture');
    expect(words(roll.slice(roll.indexOf('<thead'), roll.indexOf('</thead>')))).toBe('Item');
  });

  it('gives a logo\u2019s empty column to the rest, and keeps the place of any other', () => {
    const rows: PrintRow[] = [{ cols: [{ width: 25, parts: [{ kind: 'logo' }] }, { width: 75, parts: [{ kind: 'company' }] }] }, { cols: [{ parts: [{ kind: 'text', text: '' }] }, { parts: [{ kind: 'total' }] }] }];
    const cols = (html: string) => html.match(/class="qw-col"/g)!.length;
    expect(cols(draw(till(), withRows(rows)))).toBe(4);
    expect(cols(draw(till(), withRows(rows), { header: null }))).toBe(3);
  });

  it('draws every part on every kind of paper that has it, in three languages, and each ready design turned into parts', () => {
    for (const doc of DOCS) for (const lang of ['ar', 'en', 'ku'] as const) {
      const all = withRows(one(...PRINT_PARTS.filter((k) => partApplies(k, doc)).map((k) => newPart(k, false, 'x'))), DEFAULT_PRINT_DESIGN);
      const html = draw(sampleModel(doc, lang), all, { lang, preview: true });
      expect(html, `${doc} ${lang}`).toContain(sampleModel(doc, lang).number!);
      expect(html, `${doc} ${lang}`).not.toContain('undefined');
      for (const id of ['classic', 'modernLines', 'ledger', 'modern', 'halfPage', 'receipt80'] as const) {
        const ready = withGalleryDesign(DEFAULT_PRINT_DESIGN, id);
        const said = words(draw(sampleModel(doc, lang), withRows(rowsOfDesign(ready, doc, lang !== 'en'), ready), { lang, preview: true }));
        const before = words(draw(sampleModel(doc, lang), ready, { lang, preview: true }));
        // the amounts of the paper are the same ones
        const amounts = (s: string) => [...new Set(s.match(/\d{1,3}(,\d{3})+/g))].sort();
        expect(amounts(said), `${id} ${doc} ${lang}`).toEqual(amounts(before));
      }
    }
  });
});

describe('the paper in the editor', () => {
  it('shows a part that has nothing to print by its name, marks the chosen one, and offers each to the keyboard', () => {
    const html = draw(till({ party: null }), shop, { header: null, editing, preview: true });
    for (const name of ['[logo]', '[companyPhone]', '[party]', '[footer]']) expect(html).toContain(`<span class="qw-name">${name}</span>`);
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html).toMatch(/qw-company[^"]*qw-edit qw-chosen"/);
    expect(html.match(/role="button" tabindex="0"/g)!.length).toBe(shop.rows!.length);
    // nothing of the editor is on the printed paper
    expect(draw(till(), shop)).not.toMatch(/qw-edit|tabindex|data-part/);
  });

  it('is typed in where it stands', () => {
    const html = draw(till(), withRows([...one({ kind: 'title' }), ...one({ kind: 'text', text: 'Hello' })]), { editing: { ...editing, typing: true } });
    expect(html).toMatch(/<textarea class="qw-typing"[^>]*>Hello<\/textarea>/);
  });

  it('offers each part once, and names every part and column in three languages', () => {
    const offered = PART_GROUPS.flatMap((g) => g.parts);
    expect([...offered].sort()).toEqual([...PRINT_PARTS].sort());
    for (const lang of ['ar', 'en', 'ku'] as const) {
      const { t } = makeI18n(lang, 'western', () => {}, () => {});
      for (const doc of DOCS) {
        const names = PRINT_PARTS.filter((k) => partApplies(k, doc)).map((k) => t(partNameKey(k, doc)));
        expect(names.every((n) => n && !/^p[ed]_/.test(n)), names.join()).toBe(true);
        expect(new Set(names).size, `${lang} ${doc}: ${names.filter((n, i) => names.indexOf(n) !== i)}`).toBe(names.length);
        for (const c of ['n', 'image', 'code', 'name', 'barcode', 'unit', 'qty', 'price', 'amount'] as const) expect(t(columnNameKey(c, doc))).not.toMatch(/^p[ed]_/);
      }
    }
  });

  it('takes pasted text as words: tabs become spaces, other control characters go, and no more than fits', () => {
    expect(cleanText('a\tb\r\nc\u0007d\re', 500)).toBe('a b\ncd\ne');
    expect(cleanText('x'.repeat(600), 500)).toHaveLength(500);
  });
});

describe('the receipt under the till', () => {
  const css = readFileSync(new URL('../pos.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  it('stays on one page with the barcode under a company\u2019s own design, and is a little smaller on a 58 mm roll', () => {
    expect(css).toContain('.pos-receipt-host > .qd-paper ~ .pos-receipt { page: auto; }');
    expect(css).toContain("html[data-print-paper='receipt58'] .qd-80mm.qw-paper { font-size: calc(var(--qd-fs, 10pt) * 0.86); }");
  });
});

describe('the chosen part after Undo', () => {
  const rows = one({ kind: 'title' }, { kind: 'number' }, { kind: 'text', text: 'a' }, { kind: 'text', text: 'b' });
  const at = (row: number) => ({ row, col: 0, part: 0 });
  it('is followed to its place, kept when only its looks changed, and none when it is gone', () => {
    // moved up, and back
    expect(chosenAfter([rows[1]!, rows[0]!, rows[2]!, rows[3]!], at(0), rows)).toEqual(at(1));
    expect(chosenAfter([rows[0]!, rows[1]!, rows[3]!, rows[2]!], at(2), rows)).toEqual(at(3));
    // larger, and back
    expect(chosenAfter(one({ kind: 'title', size: 120 }, { kind: 'number' }), at(0), rows.slice(0, 2))).toEqual(at(0));
    // added, and gone: not the one that stands there now
    expect(chosenAfter([rows[0]!, ...one({ kind: 'line' }), ...rows.slice(1)], at(1), rows)).toBeNull();
    // one of two alike is gone: not the other
    const twice = one({ kind: 'line' }, { kind: 'title' }, { kind: 'line' });
    expect(chosenAfter(twice, at(2), twice.slice(0, 2))).toBeNull();
  });
});
