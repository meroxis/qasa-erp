import { describe, expect, it } from 'vitest';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ApiError } from '../api.ts';
import { DataContext, errorMessages } from '../components.tsx';
import { I18nContext, isKey, makeI18n, type Key } from '../i18n.ts';
import { BATCH_TEXT } from '../i18n/batches.ts';
import { NAV } from '../nav.ts';
import type { BatchReportRow } from '../industry/batches-api.ts';
import { BatchHoldDialog, BatchSelect, holdInPlan, isExpiredRefusal, isHeldRefusal } from '../industry/BatchFields.tsx';
import { pageGuide } from '../industry/GuideLink.tsx';
import { BatchRows, Expiry } from './Expiry.tsx';

const LANGS = ['ar', 'en', 'ku'] as const;
const all = (key: Key) => LANGS.map((l) => makeI18n(l, 'western', () => {}, () => {}).t(key));
const en = makeI18n('en', 'western', () => {}, () => {});

it('has the expiry page under Inventory, with its guide topic', () => {
  const stock = NAV.find((g) => g.group === 'gStock')!;
  expect(stock.items.find((i) => i.path === 'expiry')).toMatchObject({ key: 'ex_title', match: ['expiry'] });
  expect(pageGuide('expiry')).toBe('stock-items-warehouses-counts');
});

it('says every batch and unit error in Arabic, English and Kurdish', () => {
  const codes = [
    'expiry_required', 'expiry_invalid', 'batch_expiry_differs', 'batch_expired', 'batch_insufficient', 'batch_invalid', 'batch_no_invalid', 'batch_in_use',
    'batch_number_taken', 'unit_qty_fraction', 'unit_repeated', 'unit_is_base', 'unit_factor_invalid', 'unit_barcode_repeated', 'barcode_taken', 'unit_in_use', 'unit_factor_in_use', 'base_unit_in_use', 'batch_no_invalid_number', 'pos_method_other_branch',
    'units_too_many', 'sale_unit_invalid', 'purchase_unit_invalid'
  ];
  expect(codes.filter((c) => !isKey(`err_${c}`))).toEqual([]);
  for (const c of codes) {
    const texts = all(`err_${c}` as Key);
    expect(new Set(texts).size, c).toBe(3);
  }
  // the line and what is left are in the message
  const error = new ApiError(400, 'validation', [{ code: 'batch_expired', line: 2, available: 3000 }]);
  expect(errorMessages(error, en)).toEqual(['Line 2: only 3 is within its expiry date; the rest has expired.']);
});

it('names the open documents that hold back a unit change, in three languages', () => {
  const error = new ApiError(409, 'base_unit_in_use', { drafts: [{ type: 'invoice', id: 'a', number: null, date: '2026-11-01' }, { type: 'purchase_order', id: 'b', number: 'PO-2026-0003', date: '2026-11-02' }, { type: 'count', id: 'c', number: null, date: '2026-11-03' }] });
  expect(errorMessages(error, en)).toEqual([
    'The item is on open documents; finish or delete them before changing its base unit, or their quantities would be read in the new unit.',
    'Open documents: draft invoice 01/11/2026, purchase order PO-2026-0003, open stock count 03/11/2026'
  ]);
  for (const k of ['odoc_invoice', 'odoc_stock_doc', 'odoc_adjustment', 'odoc_purchase_order', 'odoc_quote', 'odoc_count', 'err_open_docs'] as Key[]) expect(new Set(all(k)).size, k).toBe(3);
  // a batch number fixed by hand has no line
  expect(errorMessages(new ApiError(400, 'validation', [{ code: 'batch_no_invalid', field: 'number' }]), en)).toEqual(['The batch number is longer than 40 characters.']);
});

it('asks before selling expired stock only for that refusal', () => {
  expect(isExpiredRefusal(new ApiError(400, 'validation', [{ code: 'batch_expired', line: 1 }]))).toBe(true);
  expect(isExpiredRefusal(new ApiError(400, 'validation', [{ code: 'stock_insufficient', line: 1 }]))).toBe(false);
  expect(isExpiredRefusal(new Error('x'))).toBe(false);
});

it('has the pharmacy page among the industry pages, for the pharmacy business type, in three languages', () => {
  const industry = NAV.find((g) => g.group === 'gIndustry')!;
  expect(industry.items.find((i) => i.path === 'pharmacy')).toMatchObject({ key: 'phm_title', icon: 'pill', business: 'pharmacy' });
  for (const k of ['bt_pharmacy', 'bt_pharmacyText', 'phm_title', 'f_pharmacy', 'err_plan_limit_pharmacy', 'ph_recordHelp', 'err_ph_patient_required'] as Key[]) {
    expect(new Set(all(k)).size, k).toBe(3);
  }
});

it('names every POS payment method and the dollar statement hint in three languages', () => {
  for (const k of ['pay_cash', 'pay_card', 'pay_zaincash', 'pay_qi', 'pay_account', 'pos_left', 'usd_statementHint',
    'err_payments_total_mismatch', 'err_pos_method_unavailable', 'err_reference_taken', 'err_overpayment', 'wa_scope_payments', 'cat_title'] as Key[]) {
    expect(new Set(all(k)).size, k).toBe(3);
  }
});

// 2.1: a batch on hold
describe('a batch on hold', () => {
  const row = (over: Partial<BatchReportRow>): BatchReportRow => ({
    itemId: 'i1', itemCode: 'AMX-250', itemName: { ar: 'أموكسيسيلين', en: 'Amoxicillin 250', ku: 'ئەمۆکسیسیلین' }, unit: 'bottle' as BatchReportRow['unit'],
    batchId: 'b1', batch: 'L-1', expiry: '2027-01-31', warehouseId: 'w1', warehouseCode: 'MAIN', warehouseName: { ar: 'الرئيسي', en: 'Main', ku: 'سەرەکی' },
    qtyMilli: 20_000, value: 4_000_000, daysLeft: 30, state: 'near', held: false, heldAt: null, heldBy: null, holdReason: null, ...over
  });
  const free = row({});
  const held = row({ batchId: 'b2', batch: 'L-2', held: true, heldAt: '2026-12-28T09:00:00.000Z', heldBy: 'Las', holdReason: 'Letter from the supplier' });
  const wrap = (node: ReactNode, permissions: string[], features: string[] = ['pharmacy'], lang: 'ar' | 'en' | 'ku' = 'en') => renderToStaticMarkup(
    <I18nContext.Provider value={makeI18n(lang, 'western', () => {}, () => {})}>
      <DataContext.Provider value={{ settings: {}, plan: { features }, permissions } as never}>{node}</DataContext.Provider>
    </I18nContext.Provider>
  );
  const rows = (list: BatchReportRow[], permissions: string[], mayHold: boolean) => wrap(<BatchRows rows={list} cost total={0} mayHold={mayHold} onHold={() => {}} />, permissions);

  it('is marked in the list, with since when, by whom and why, and is held and released only by those who may', () => {
    const stock = rows([free, held], ['stock'], true);
    expect(stock.match(/On hold<\/span>/g)).toHaveLength(1);
    expect(stock).toContain('(Las)');
    expect(stock).toContain('Letter from the supplier');
    // the stock team: hold the free one, no release of the other; a recall of each
    expect(stock.match(/>Hold</g)).toHaveLength(1);
    expect(stock).not.toContain('>Release<');
    expect(stock).toContain('href="#/recall/b1"');
    expect(stock).toContain('href="#/recall/b2"');
    // who approves entries, in a plan without the recall: only the release
    const approver = rows([free, held], ['entries.approve'], false);
    expect(approver).not.toContain('>Hold<');
    expect(approver.match(/>Release</g)).toHaveLength(1);
    expect(approver).not.toContain('#/recall/');
    // a cashier: no column for either
    const till = rows([free, held], ['pos'], false);
    expect(till).toContain('On hold');
    expect(till).not.toMatch(/>Hold<|>Release<|no-print/);
  });

  it('names whom a batch was bought from when the server says so, with the way to its return for who buys', () => {
    const bought = row({ supplier: { partyId: 'p1', name: 'Raz', invoiceId: 'v9', invoiceNumber: 'PI-9', date: '2026-10-01' } });
    const none = row({ batchId: 'b3', batch: 'F-1', supplier: null });
    const buyer = rows([bought, none], ['purchases'], false);
    expect(buyer).toContain('>Supplier</th>');
    expect(buyer).toContain('Raz');
    expect(buyer).toContain('href="#/invoice/v9/return"');
    expect(rows([bought], ['stock'], true)).not.toContain('/return');
    expect(rows([free], ['purchases'], false)).not.toContain('>Supplier</th>');
    // the total stays under the stock's value whatever columns follow it
    expect(rows([bought], ['admin'], true)).toMatch(/<td colSpan="6">Total<\/td><td class="amount">[^<]*<\/td><td colSpan="2"><\/td>/);
  });

  it('is said in the hold window in plain words, and for stock with no number what is held with it', () => {
    const open = (over: object, lang: 'ar' | 'en' | 'ku' = 'en') => wrap(<BatchHoldDialog batch={{ id: 'b1', number: 'L-1', expiry: '2027-01-31', held: false, itemName: free.itemName, ...over }} onClose={() => {}} onDone={() => {}} />, ['admin'], ['pharmacy'], lang);
    const hold = open({});
    expect(hold).toContain('can’t be sold or loaded into a rep’s van');
    expect(hold).toContain('maxLength="300"');
    // no reason yet: the button waits
    expect(hold).toMatch(/<button type="submit"[^>]*disabled=""/);
    expect(hold).not.toContain('no batch number');
    expect(open({ number: '' })).toContain('all stock of this item with no number and the same expiry date goes on hold, and so does what arrives later');
    const release = open({ held: true });
    expect(release).toContain('Release a batch');
    expect(release).toContain('while someone else may approve entries');
    expect(open({ number: '' }, 'ar')).toContain('بلا رقم');
    expect(open({ number: '' }, 'ku')).toContain('ژمارەی وەجبەی نییە');
  });

  it('comes with the medicines or the wholesale pages of the plan', () => {
    expect([null, { features: [] }, { features: ['offers'] }, { features: ['pharmacy'] }, { features: ['wholesale'] }].map(holdInPlan)).toEqual([false, false, false, true, true]);
    expect(wrap(<Expiry />, ['stock'])).toContain('href="#/recall"');
    expect(wrap(<Expiry warehouseId="van1" />, ['stock'], [])).not.toContain('href="#/recall"');
    expect(wrap(<Expiry />, ['pos'])).not.toContain('href="#/recall"');
  });

  it('is in the list of batches to pick, marked; a sale can’t pick it, a transfer can', () => {
    const pick = (props: { heldUsable?: boolean }) => wrap(<BatchSelect rows={[free, held]} value="" onChange={() => {}} {...props} />, ['sales']);
    expect(pick({})).toMatch(/<option value="b2">L-2 [^<]*On hold<\/option>/);
    const sale = pick({ heldUsable: false });
    expect(sale).toMatch(/<option value="b2" disabled="">L-2 [^<]*On hold<\/option>/);
    expect(sale).toMatch(/<option value="b1">/);
  });

  it('is refused in words, on a line and as a whole, in three languages', () => {
    const line = new ApiError(400, 'validation', [{ code: 'batch_held', line: 2, available: 3_000, batch: 'L-2' }]);
    expect(errorMessages(line, en)).toEqual(['Line 2: a batch of this item is on hold. 3 is available without it.']);
    expect(isHeldRefusal(line)).toBe(true);
    expect(isExpiredRefusal(line)).toBe(false);
    for (const code of ['batch_on_hold', 'batch_already_held', 'batch_not_held', 'batch_same_person']) {
      for (const l of LANGS) {
        const said = errorMessages(new ApiError(409, code, null), makeI18n(l, 'western', () => {}, () => {}));
        expect(said, code).toHaveLength(1);
        // (these come with no line and no quantity to fill in)
        expect(said[0], code).not.toMatch(/[{}]/);
      }
      expect(new Set(all(`err_${code}` as Key)).size, code).toBe(3);
    }
  });

  it('has every new text in Arabic, English and Kurdish, with the same places to fill in, and promises nothing', () => {
    const places = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    const keys = (Object.keys(BATCH_TEXT) as (keyof typeof BATCH_TEXT)[]).filter((k) => /held|hold|release|returnSupplier|_why|same_person/i.test(k));
    expect(keys.length).toBeGreaterThan(15);
    for (const k of keys) {
      const texts = BATCH_TEXT[k];
      expect(new Set(texts).size, k).toBe(3);
      for (const s of texts) expect(places(s), k).toEqual(places(texts[1]));
      expect(texts[1], k).not.toMatch(/compliant|approved|safe\b/i);
    }
  });
});
