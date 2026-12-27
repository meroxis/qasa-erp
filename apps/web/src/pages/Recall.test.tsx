import { describe, expect, it } from 'vitest';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DataContext } from '../components.tsx';
import { I18nContext, makeI18n } from '../i18n.ts';
import { RECALL_TEXT } from '../i18n/recall.ts';
import type { RecallCustomer, RecallView } from '../industry/batches-api.ts';
import { FoundBatches, Recall, RecallReport, ReturnNote } from './Recall.tsx';

// Batch recall (2.1): what the page shows of one batch, and what it says it does not know.
type Lang = 'ar' | 'en' | 'ku';
const LANGS: Lang[] = ['ar', 'en', 'ku'];
const wrap = (node: ReactNode, o: { lang?: Lang; permissions?: string[]; features?: string[]; seesBooks?: boolean } = {}) => renderToStaticMarkup(
  <I18nContext.Provider value={makeI18n(o.lang ?? 'en', 'western', () => {}, () => {})}>
    <DataContext.Provider value={{ settings: { companyName: { ar: 'مذخر', en: 'Mer Medicines', ku: 'کۆگا' } }, plan: { features: o.features ?? ['wholesale'] }, permissions: o.permissions ?? ['admin'], seesBooks: o.seesBooks ?? true } as never}>{node}</DataContext.Provider>
  </I18nContext.Provider>
);

const mer: RecallCustomer = {
  partyId: 'p1', partyName: 'Mer', phone: '07700000001', soldMilli: 25_000, returnedMilli: 11_000, netMilli: 14_000,
  invoices: [
    { invoiceId: 's1', number: 'SI-1', date: '2026-10-05', warehouseId: 'w1', soldMilli: 20_000, returnedMilli: 6_000, netMilli: 14_000, afterHold: false },
    { invoiceId: 's2', number: 'SI-2', date: '2026-10-06', warehouseId: 'w1', soldMilli: 5_000, returnedMilli: 5_000, netMilli: 0, afterHold: false }
  ]
};
const nobody: RecallCustomer = {
  partyId: null, partyName: null, phone: null, soldMilli: 3_000, returnedMilli: 0, netMilli: 3_000,
  invoices: [{ invoiceId: 's3', number: 'SI-3', date: '2026-10-07', warehouseId: 'w1', soldMilli: 3_000, returnedMilli: 0, netMilli: 3_000, afterHold: true }]
};
const view: RecallView = {
  batch: {
    id: 'b1', itemId: 'i1', itemCode: 'AMX-250', itemName: { ar: 'أموكسيسيلين', en: 'Amoxicillin 250', ku: 'ئەمۆکسیسیلین' }, unit: 'bottle' as RecallView['batch']['unit'], number: 'L-1', expiry: '2027-06-30',
    held: true, heldAt: '2026-12-28T09:00:00.000Z', heldBy: 'Las', holdReason: 'Letter from the supplier', trackedSince: '2026-10-01T09:00:00.000Z'
  },
  partial: true,
  totals: { inMilli: 100_000, soldMilli: 28_000, customerReturnsMilli: 11_000, toSupplierMilli: 4_000, writtenOffMilli: 2_000, otherMilli: 0, onHandMilli: 77_000 },
  holdings: [
    { warehouseId: 'w1', warehouseCode: 'MAIN', warehouseName: { ar: 'الرئيسي', en: 'Main', ku: 'سەرەکی' }, qtyMilli: 70_000, van: null, branchId: 'br', branchName: 'Erbil branch' },
    { warehouseId: 'w2', warehouseCode: 'VAN1', warehouseName: { ar: 'سيارة 1', en: 'Van 1', ku: 'ئۆتۆمبێل 1' }, qtyMilli: 7_000, van: { repId: 'r1', repName: 'Raz' }, branchId: null, branchName: null }
  ],
  received: [
    { invoiceId: 'v1', consignmentDocId: null, number: 'PI-1', date: '2026-10-01', partyId: 'p9', partyName: 'Raz', qtyMilli: 90_000, returnedMilli: 4_000 },
    { invoiceId: null, consignmentDocId: 'c1', number: 'CG-1', date: '2026-10-02', partyId: 'p9', partyName: 'Raz', qtyMilli: 10_000, returnedMilli: 0 }
  ],
  customers: [mer, nobody],
  other: [{ sourceType: 'adjustment', sourceId: 'a1', number: 'ADJ-1', date: '2026-10-11', warehouseId: 'w1', qtyMilli: -2_000, reason: 'damaged' }],
  gaps: { walkInInvoices: 1, walkInMilli: 3_000, noNumber: true, salesBeforeTracking: true, soldWhileHeldMilli: 3_000 }
};
const report = (o: Parameters<typeof wrap>[1] = {}, over: Partial<RecallView> = {}) => wrap(<RecallReport view={{ ...view, ...over }} onNote={() => {}} />, o);

describe('the recall of a batch', () => {
  it('says it is according to the records, on the screen, on the list and on each note, in three languages', () => {
    for (const lang of LANGS) {
      const said = RECALL_TEXT.rcl_records[LANGS.indexOf(lang)]!;
      const html = report({ lang });
      expect(html, lang).toContain(said);
      // (not hidden from paper)
      expect(html.slice(html.lastIndexOf('<', html.indexOf(said)), html.indexOf(said))).not.toContain('no-print');
      expect(wrap(<ReturnNote view={view} customer={mer} />, { lang }), lang).toContain(said);
    }
    expect(RECALL_TEXT.rcl_records[1]).toContain('According to the records');
  });

  it('names where the rest is, who bought it with each invoice, and the suppliers', () => {
    const html = report();
    expect(html).toContain('L-1');
    expect(html).toContain('On hold');
    expect(html).toContain('Letter from the supplier');
    expect(html).toContain('Raz’s van');
    expect(html).toContain('Erbil branch');
    expect(html).toContain('href="#/party/p1"');
    for (const id of ['s1', 's2', 's3', 'v1']) expect(html, id).toContain(`href="#/invoice/${id}"`);
    // what is still with a customer comes back by its own invoice's return; nothing is left on the second one
    expect(html).toContain('href="#/invoice/s1/return"');
    expect(html).not.toContain('href="#/invoice/s2/return"');
    expect(html).toContain('href="#/invoice/v1/return"');
    expect(html).toContain('Consignment received');
    expect(html).toContain('Damaged');
    expect(html).toContain('href="#/stock-adjustment/a1"');
    // a paper for those with a name and something left: not for sales with no customer
    expect(html.match(/>Print return note</g)).toHaveLength(1);
    expect(html).toContain('Sales with no customer named');
    expect(html).toContain('After the hold');
  });

  it('says in words what the records can’t say, and nothing of it when there is nothing to say', () => {
    const html = report();
    for (const s of ['Sales with no customer named: 1, with 3 ', 'no batch number, so it may hold goods of more than one batch', 'sold before its batches were tracked', 'Sold after it was put on hold: 3 ', 'your own branch’s warehouses only']) expect(html, s).toContain(s);
    const clean = report({}, { partial: false, gaps: { walkInInvoices: 0, walkInMilli: 0, noNumber: false, salesBeforeTracking: false, soldWhileHeldMilli: 0 } });
    expect(clean).not.toContain('What the records can’t say');
    const empty = report({}, { holdings: [], customers: [], received: [], other: [] });
    for (const s of ['None of it is left in the warehouses.', 'None of it was sold.', 'No purchase of this batch is recorded.']) expect(empty, s).toContain(s);
    expect(empty).not.toContain('Other moves</h3>');
  });

  it('offers only what this person may do or open', () => {
    const stock = report({ permissions: ['stock'] });
    expect(stock).not.toContain('/return"');
    expect(stock).toContain('Print return note');
    const noBooks = report({ permissions: ['stock'], seesBooks: false });
    expect(noBooks).not.toContain('href="#/invoice/v1"');
    expect(noBooks).not.toContain('#/stock-adjustment/');
    expect(noBooks).toContain('PI-1');
    expect(noBooks).toContain('href="#/invoice/s1"');
  });

  it('prints a note for one customer: the batch, what they still have, room for what is handed over, two signatures', () => {
    const html = wrap(<ReturnNote view={view} customer={mer} />);
    for (const s of ['Batch return note', 'Mer Medicines', '>Mer<', 'L-1', 'AMX-250', 'SI-1', 'Handed over', 'Customer’s signature', 'Receiver’s signature']) expect(html, s).toContain(s);
    // the invoice that was returned in full is not asked for again, and no other customer is on this one's paper
    expect(html).not.toContain('SI-2');
    expect(html).not.toContain('SI-3');
    expect(html).not.toContain('Las');
    expect(html).not.toContain('Letter from the supplier');
  });
});

describe('the page before a batch is chosen', () => {
  it('asks for one, with a search', () => {
    const html = wrap(<Recall />);
    expect(html).toContain('type="search"');
    expect(html).toContain('Choose the batch');
    const found = wrap(<FoundBatches title="Batches found" rows={[{ batchId: 'b1', itemId: 'i1', itemCode: 'AMX-250', itemName: view.batch.itemName, unit: view.batch.unit, number: 'L-1', expiry: '2027-06-30', held: true, onHandMilli: 0 }]} />);
    expect(found).toContain('href="#/recall/b1"');
    expect(found).toContain('On hold');
  });

  it('says how to get it where the plan has neither the medicines nor the wholesale pages', () => {
    const html = wrap(<Recall batchId="b1" />, { features: ['offers'] });
    expect(html).toContain('locked-feature');
    expect(html).toContain('href="#/plans"');
    expect(wrap(<Recall />, { features: ['pharmacy'] })).not.toContain('locked-feature');
  });
});

it('has every text in Arabic, English and Kurdish, with the same places to fill in, and gives no advice and no promise', () => {
  const places = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  for (const [key, texts] of Object.entries(RECALL_TEXT)) {
    expect(new Set(texts).size, key).toBe(3);
    for (const s of texts) expect(places(s), key).toEqual(places(texts[1]));
    expect(texts[1], key).not.toMatch(/compliant|approved|\bsafe\b|dangerous|\bmust\b|should/i);
  }
});
