import { readFileSync } from 'node:fs';
import { tillSource } from '../till-source.ts';
import { describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DataContext, errorMessages } from '../components.tsx';
import { I18nContext, makeI18n } from '../i18n.ts';
import { ApiError, type ControlledAtPost, type ItemView } from '../api.ts';
import { arrivesExpired, BatchInFields, BatchPick, BatchSelect, isExpiredRefusal, isHeldRefusal } from '../industry/BatchFields.tsx';
import type { BatchReportRow } from '../industry/batches-api.ts';
import { payTillSale } from '../industry/offline-till.ts';
import type { HeldKey, OutboxEntry } from '../industry/outbox.ts';
import type { ControlledLine, ControlledRegister } from '../industry/pharmacy-api.ts';
import type { SaleInput } from '../industry/pos-api.ts';
import { ControlledAsk, controlledAnswer, controlledOf, controlledQuestion, controlledReady, RxTick, withTyped } from '../industry/PharmacyPrompts.tsx';
import { may } from '../may.ts';
import { controlledSaleLines, type CartLine } from '../pos/shared.ts';
import { heldReview, OutboxRow, supervisorReview } from './Outbox.tsx';
import { ControlledLogTable, NearExpiryTable, PolicyChoice, recordableLines, RegisterTable, type ControlledValues } from './Pharmacy.tsx';
import { posSaleLine } from './pos-logic.ts';
import { adjustmentBatch } from './StockAdjustments.tsx';

vi.mock('../api.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api.ts')>()),
  request: () => new Promise(() => {})
}));

// Batches on the POS and on stock adjustments, the pharmacy's Rx tick and controlled-medicine prompt on the sale
// invoice, and goods that arrive already expired.
const en = makeI18n('en', 'western', () => {}, () => {});
const wrap = (node: ReactNode, lang: 'ar' | 'en' | 'ku' = 'en') => renderToStaticMarkup(
  <I18nContext.Provider value={makeI18n(lang, 'western', () => {}, () => {})}>
    <DataContext.Provider value={{ settings: { businessTypes: ['pharmacy'] }, plan: { features: ['pharmacy'] } } as never}>{node}</DataContext.Provider>
  </I18nContext.Provider>
);
const src = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const tracked = { id: 'i1', trackBatches: true, trackExpiry: true } as Pick<ItemView, 'id' | 'trackBatches' | 'trackExpiry'>;

describe('goods that arrive already expired', () => {
  it('are those with an expiry date before the document date; the same day is not expired', () => {
    expect(arrivesExpired('2026-11-08', '2026-11-09')).toBe(true);
    expect(arrivesExpired('2026-11-09', '2026-11-09')).toBe(false);
    expect(arrivesExpired('2027-03-31', '2026-11-09')).toBe(false);
    expect(arrivesExpired('', '2026-11-09')).toBe(false);
    expect(arrivesExpired('2026-11-08', '')).toBe(false);
    expect(arrivesExpired('2026-11-08', undefined)).toBe(false);
  });

  it('show a warning under the batch fields, in each language, and none for a good date', () => {
    const late = wrap(<BatchInFields item={tracked} batchNo="L7" expiry="2026-10-31" date="2026-11-09" onChange={() => {}} />);
    expect(late).toContain('role="status"');
    expect(late).toContain('arrive already expired');
    expect(late).toContain('2026');
    const good = wrap(<BatchInFields item={tracked} batchNo="L7" expiry="2027-10-31" date="2026-11-09" onChange={() => {}} />);
    expect(good).not.toContain('role="status"');
    for (const lang of ['ar', 'ku'] as const) {
      const html = wrap(<BatchInFields item={tracked} batchNo="" expiry="2026-10-31" date="2026-11-09" onChange={() => {}} />, lang);
      expect(html).toContain('role="status"');
      expect(html).not.toContain('ex_arrivesExpired');
    }
    // an item that tracks no batches has no fields and no warning
    expect(wrap(<BatchInFields item={{ ...tracked, trackBatches: false }} batchNo="" expiry="2026-10-31" date="2026-11-09" onChange={() => {}} />)).toBe('');
  });

  it('is checked on the purchase invoice, the opening stock document and an adjustment coming in', () => {
    expect(src('./Invoices.tsx')).toContain("expiry={r.expiry ?? ''} date={date} onChange");
    expect(src('./StockDocs.tsx')).toContain("expiry={r.expiry ?? ''} date={date} onChange");
    expect(src('./StockAdjustments.tsx')).toContain("expiry={r.expiry ?? ''} date={date} onChange");
  });
});

describe('a batch picked by hand on a POS line', () => {
  it('goes with the line, in its unit or the base unit; automatic sends none', () => {
    const item = { id: 'i1' };
    expect(posSaleLine({ item, unit: 'strip', qtyMilli: 2_000, unitPrice: 2_300, batchId: 'b1' })).toEqual({ itemId: 'i1', unit: 'strip', unitQtyMilli: 2_000, unitPrice: 2_300, batchId: 'b1' });
    expect(posSaleLine({ item, unit: null, qtyMilli: 3_000, unitPrice: 250, batchId: 'b2' })).toEqual({ itemId: 'i1', qtyMilli: 3_000, unitPrice: 250, batchId: 'b2' });
    expect(posSaleLine({ item, unit: null, qtyMilli: 3_000, unitPrice: 250, batchId: '' })).toEqual({ itemId: 'i1', qtyMilli: 3_000, unitPrice: 250 });
    expect(posSaleLine({ item, unit: null, qtyMilli: 1_000, unitPrice: 250 })).not.toHaveProperty('batchId');
  });

  it('is offered on each cart line of an item that tracks batches, from the shift’s warehouse', () => {
    const pos = tillSource();
    expect(pos).toContain("<BatchPick item={l.item} warehouseId={warehouseId} value={l.batchId ?? ''}");
    expect(pos).toContain('warehouseId={shift.warehouseId}');
    expect(pos).toContain('lines: cart.map(posSaleLine)');
    // the picker: automatic first; nothing for an item without batches
    expect(wrap(<BatchPick item={tracked} warehouseId="w1" value="" onChange={() => {}} />)).toContain('Automatic (earliest expiry)');
    expect(wrap(<BatchPick item={{ ...tracked, trackBatches: false }} warehouseId="w1" value="" onChange={() => {}} />)).toBe('');
  });
});

describe('batches on a stock adjustment line', () => {
  it('a line going out sends the batch picked (none: earliest expiry first); a line coming in its number and date', () => {
    expect(adjustmentBatch({ dir: 'out', batchId: 'b1', batchNo: 'X', expiry: '2027-01-01' })).toEqual({ batchId: 'b1' });
    expect(adjustmentBatch({ dir: 'out', batchId: '' })).toEqual({});
    expect(adjustmentBatch({ dir: 'in', batchId: 'b1', batchNo: '  L9 ', expiry: '2027-01-01' })).toEqual({ batchNo: 'L9', expiry: '2027-01-01' });
    expect(adjustmentBatch({ dir: 'in', batchNo: ' ', expiry: '' })).toEqual({});
  });

  it('shows the picker going out and the fields coming in, keeps a write-off draft pinned, and drops a pin on another warehouse', () => {
    const adj = src('./StockAdjustments.tsx');
    expect(adj).toContain("<BatchPick item={it} warehouseId={warehouseId} value={r.batchId ?? ''}");
    expect(adj).toContain('...adjustmentBatch(r)');
    expect(adj).toContain("batchId: l.batchId ?? '', batchNo: l.batchNo ?? '', expiry: l.expiry ?? ''");
    expect(adj).toContain("setRows((rs) => rs.map((r) => ({ ...r, batchId: '' })))");
  });
});

describe('a pharmacy’s sale invoice', () => {
  it('shows the Rx badge and the “prescription seen” tick, in the warning colour until ticked', () => {
    const unticked = wrap(<RxTick seen={false} onChange={() => {}} />);
    expect(unticked).toContain('>Rx<');
    expect(unticked).toContain('Prescription seen');
    expect(unticked).toContain('type="checkbox"');
    expect(unticked).toContain('var(--warn)');
    const ticked = wrap(<RxTick seen onChange={() => {}} />);
    expect(ticked).toContain('checked=""');
    expect(ticked).not.toContain('var(--warn)');
    expect(wrap(<RxTick seen={false} onChange={() => {}} />, 'ar')).toContain('رأيت الوصفة');
    expect(src('./Invoices.tsx')).toContain("{kind === 'sale' && it && rxItems.has(it.id) && <RxTick");
    expect(tillSource()).toContain('{rxItems.has(l.item.id) && <RxTick');
  });

  it('asks for the controlled medicines of the sale just posted, from the editor and from its page', () => {
    const lines = [{ invoiceId: 'a', lineNo: 1 }, { invoiceId: 'b', lineNo: 1 }, { invoiceId: 'a', lineNo: 3 }];
    expect(controlledOf(lines, 'a').map((l) => l.lineNo)).toEqual([1, 3]);
    expect(controlledOf(lines, 'c')).toEqual([]);
    const inv = src('./Invoices.tsx');
    // the editor posts and opens the sale's page, which asks; posting a draft from that page asks too
    expect(inv).toContain("if (kind === 'sale') askControlledOnOpen(saved.id);");
    expect(inv).toContain('const controlled = useControlledPrompt(id);');
    expect(inv).toContain("if (data.kind === 'sale') controlled.check(id);");
    expect(inv).toContain('{controlled.dialog}');
    expect(tillSource()).toContain('controlled.check(res.invoice.id);');
  });

  it('has the new text in Arabic, English and Kurdish', () => {
    for (const lang of ['ar', 'en', 'ku'] as const) {
      const text = makeI18n(lang, 'western', () => {}, () => {}).t('ex_arrivesExpired', { date: 'D' });
      expect(text).toContain('D');
      expect(text).not.toBe('ex_arrivesExpired');
    }
    expect(en.t('ph_rxSeen')).toBe('Prescription seen');
  });
});

// ——— 2.1: the question before a sale, the log and the register, the supplier of a batch, and a hold on the waiting list ———

const paracetamol = { ar: 'باراسيتامول', en: 'Paracetamol', ku: 'پاراسیتامۆل' };
const tramadol = { ar: 'ترامادول', en: 'Tramadol', ku: 'ترامادۆل' };
const askLines = [{ lineNo: 2, itemId: 'tram', itemName: tramadol }, { lineNo: 3, itemId: 'tram2', itemName: tramadol, rxSeen: true }];
const blank: ControlledValues = { patient: '', prescriber: '', prescriptionNo: '', rxSeen: false };

/** What the question knows, and what was read of it. */
function knowing(over: { ids?: ReadonlySet<string> | null | 'fails'; policy?: 'warn' | 'block' | null | 'fails' } = {}) {
  const read: string[] = [];
  const shown: { lines: { lineNo: number }[]; block: boolean }[] = [];
  const k = {
    read, shown,
    answer: [] as ControlledAtPost[] | null,
    known: {
      ids: async () => { read.push('ids'); if (over.ids === 'fails') throw new Error('no list'); return over.ids === undefined ? new Set(['tram', 'tram2']) : over.ids; },
      policy: async () => { read.push('policy'); if (over.policy === 'fails') throw new Error('no rule'); return over.policy === undefined ? 'warn' as const : over.policy; }
    },
    show: async (lines: { lineNo: number }[], block: boolean) => { shown.push({ lines, block }); return k.answer; }
  };
  return k;
}
const sale = (ids: string[], partyLicenceNo: string | null = null) => ({ lines: ids.map((itemId, i) => ({ lineNo: i + 1, itemId, itemName: itemId.startsWith('tram') ? tramadol : paracetamol })), partyLicenceNo });

describe('the question before a sale that has a controlled medicine', () => {
  it('shows “Later” while the company’s rule is a warning, and not when it refuses the sale', () => {
    const warn = wrap(<ControlledAsk lines={askLines} block={false} onDone={() => {}} />);
    expect(warn).toContain('Who is this controlled medicine for?');
    expect(warn).toContain('>Later<');
    expect(warn).toContain('Back to the sale');
    expect(warn).toContain('Tramadol');
    const block = wrap(<ControlledAsk lines={askLines} block onDone={() => {}} />);
    expect(block).not.toContain('>Later<');
    expect(block).toContain('Back to the sale');
    expect(block).toContain('By your company’s setting');
    // Record waits for a patient; under the refusing rule, for every line's
    expect(warn).toMatch(/<button type="submit"[^>]*disabled=""/);
    expect(controlledReady([{ patient: 'Mer' }, { patient: '' }], false)).toBe(true);
    expect(controlledReady([{ patient: 'Mer' }, { patient: ' ' }], true)).toBe(false);
    expect(controlledReady([{ patient: 'Mer' }, { patient: 'Las' }], true)).toBe(true);
    expect(controlledReady([{ patient: '' }], false)).toBe(false);
    // the tick of each line starts as the line's own "prescription seen" tick
    expect((warn.match(/type="checkbox"/g) ?? []).length).toBe(2);
    expect((warn.match(/type="checkbox" checked=""/g) ?? []).length).toBe(1);
    for (const lang of ['ar', 'ku'] as const) expect(wrap(<ControlledAsk lines={askLines} block={false} onDone={() => {}} />, lang)).not.toMatch(/ph_[a-zA-Z]+/);
  });

  it('asks about the controlled lines only, under their own line numbers, and passes the answer on', async () => {
    const k = knowing();
    k.answer = [{ lineNo: 3, patient: 'Mer' }];
    expect(await controlledQuestion(sale(['para', 'para2', 'tram']), k.known, k.show)).toEqual([{ lineNo: 3, patient: 'Mer' }]);
    expect(k.shown).toHaveLength(1);
    expect(k.shown[0]!.lines.map((l) => l.lineNo)).toEqual([3]);
    expect(k.shown[0]!.block).toBe(false);
    const strict = knowing({ policy: 'block' });
    await controlledQuestion(sale(['tram']), strict.known, strict.show);
    expect(strict.shown[0]!.block).toBe(true);
  });

  it('closing the window stops the sale; “Later” lets it go with nothing sent', async () => {
    const k = knowing();
    k.answer = null;
    expect(await controlledQuestion(sale(['tram']), k.known, k.show)).toBeNull();
    k.answer = [];
    expect(await controlledQuestion(sale(['tram']), k.known, k.show)).toEqual([]);
    // the till and the invoice screen stop on null, and only on null
    expect(tillSource()).toContain('if (records === null) { focusSearch(); return; }');
  });

  it('has what was typed ready again when the sale was refused for another reason, each for its own medicine', () => {
    const mer = { patient: 'Mer', prescriber: 'Raz', rxSeen: true };
    const las = { patient: 'Las' };
    const lines = [{ lineNo: 1, itemId: 'para', itemName: paracetamol }, { lineNo: 2, itemId: 'tram2', itemName: tramadol }, { lineNo: 3, itemId: 'tram', itemName: tramadol }, { lineNo: 4, itemId: 'tram', itemName: tramadol }];
    // (the lines have moved since: a record belongs to the medicine, not to the line's number)
    const again = withTyped(lines, [{ itemId: 'tram', record: mer }, { itemId: 'tram2', record: las }]);
    expect(again.map((l) => l.typed?.patient)).toEqual([undefined, 'Las', 'Mer', undefined]);
    expect(withTyped(lines, [])).toEqual(lines);
  });

  it('does not ask a buyer who has a licence number, and reads nothing for them', async () => {
    const k = knowing();
    expect(await controlledQuestion(sale(['tram'], 'PH-2291'), k.known, k.show)).toEqual([]);
    expect(k.read).toEqual([]);
    expect(k.shown).toEqual([]);
    // a number of spaces is no number
    await controlledQuestion(sale(['tram'], '  '), k.known, k.show);
    expect(k.shown).toHaveLength(1);
  });

  it('a sale with no controlled medicine is not asked, and does not read the company’s rule', async () => {
    const k = knowing();
    expect(await controlledQuestion(sale(['para', 'para2']), k.known, k.show)).toEqual([]);
    expect(k.read).toEqual(['ids']);
    expect(k.shown).toEqual([]);
    expect(await controlledQuestion(sale([]), k.known, k.show)).toEqual([]);
  });

  it('never holds a sale up when the list or the rule cannot be read: nothing is asked, nothing is sent', async () => {
    for (const over of [{ ids: null }, { ids: 'fails' as const }, { policy: null }, { policy: 'fails' as const }]) {
      const k = knowing(over);
      k.answer = null;
      expect(await controlledQuestion(sale(['tram']), k.known, k.show), JSON.stringify(over)).toEqual([]);
      expect(k.shown).toEqual([]);
    }
    // the hook: off for a company that is no pharmacy (no request at all), a few seconds at most for the rest
    const prompts = src('../industry/PharmacyPrompts.tsx');
    expect(prompts).toContain('if (!on) return [];');
    expect(prompts).toContain('return within(load(), ASK_WAIT_MS);');
    expect(prompts).toContain('const now = await within(api.medicineSettings(), ASK_WAIT_MS);');
  });

  it('sends what was typed and the tick, for the lines that name a patient, and nothing the server does not know', () => {
    const values: ControlledValues[] = [
      { patient: '  Mer ', prescriber: ' Raz ', prescriptionNo: ' 77 ', rxSeen: true },
      { ...blank, rxSeen: true },
      { ...blank, patient: 'Las' }
    ];
    expect(controlledAnswer([{ lineNo: 2 }, { lineNo: 3 }, { lineNo: 5 }], values)).toEqual([
      { lineNo: 2, patient: 'Mer', prescriber: 'Raz', prescriptionNo: '77', rxSeen: true },
      { lineNo: 5, patient: 'Las' }
    ]);
    expect(controlledAnswer([{ lineNo: 1 }], [blank])).toEqual([]);
  });

  it('is not put a second time after the sale by the reminder, which stays for what nobody was asked about', () => {
    const prompts = src('../industry/PharmacyPrompts.tsx');
    expect(prompts).toContain('if (records) answeredAt = Date.now();');
    expect(prompts).toMatch(/const answered = Date\.now\(\) - answeredAt < ANSWER_HOLDS_MS;\s+answeredAt = 0;\s+if \(answered\) return;/);
    expect(tillSource()).toContain('controlled.check(res.invoice.id);');
  });
});

describe('the till and the question about controlled medicines', () => {
  const item = (id: string) => ({ id, name: id === 'tram' ? tramadol : paracetamol }) as ItemView;
  const line = (id: string, over: Partial<CartLine> = {}): CartLine => ({ item: item(id), qtyMilli: 1_000, unitPrice: 500, unit: null, ...over });

  it('numbers the lines by their place in the basket as it is sent, whatever was removed or moved before', () => {
    const basket = [line('a'), line('tram', { rxSeen: true }), line('b'), line('tram', { unit: 'box' as CartLine['unit'] })];
    expect(controlledSaleLines(basket).map((l) => [l.lineNo, l.itemId])).toEqual([[1, 'a'], [2, 'tram'], [3, 'b'], [4, 'tram']]);
    expect(controlledSaleLines(basket)[1]).toEqual({ lineNo: 2, itemId: 'tram', itemName: tramadol, rxSeen: true });
    expect(controlledSaleLines(basket)[0]).not.toHaveProperty('rxSeen');
    // the first line removed, and the rest turned round: each number is still the line's place in the sale's lines
    const after = [basket[3]!, basket[2]!, basket[1]!];
    const sent = after.map(posSaleLine);
    for (const l of controlledSaleLines(after)) expect(sent[l.lineNo - 1]!.itemId).toBe(l.itemId);
    expect(controlledSaleLines(after).filter((l) => l.itemId === 'tram').map((l) => l.lineNo)).toEqual([1, 3]);
    const register = tillSource();
    expect(register).toContain('before.ask({ lines: controlledSaleLines(cart), partyLicenceNo: customers.find((p) => p.id === partyId)?.licenceNo ?? null, buyer: partyId })');
    expect(register).toContain('controlled: records,');
    expect(register).toContain('{before.dialog}');
  });

  it('asks nothing and sends no record while the till is cut off', () => {
    const register = tillSource();
    expect(register).toContain('const cutOff = !!outboxClient() && (!serverReachable() || waitingMine > 0);');
    expect(register).toContain('const records = asked ?? (cutOff ? [] : await before.ask(');
  });

  const cash: SaleInput = { currency: 'IQD', discount: 0, lines: [{ itemId: 'tram', qtyMilli: 1_000, unitPrice: 500 }] };
  const records: ControlledAtPost[] = [{ lineNo: 1, patient: 'Mer', prescriber: 'Raz', rxSeen: true }];
  function tillPay(o: { answer?: 'ok' | 'down'; keepFirst?: boolean; outbox?: boolean; sale?: SaleInput } = {}) {
    const sent: SaleInput[] = [];
    const kept: { body: SaleInput; key: string }[] = [];
    const held: { now: HeldKey | null } = { now: null };
    const done = payTillSale({
      sale: o.sale ?? cash, controlled: records,
      outbox: o.outbox === false ? null : { held: null, hold: (h) => { held.now = h; }, keepFirst: !!o.keepFirst },
      send: async (body) => { sent.push(body); if (o.answer === 'down') throw new ApiError(0, 'network', null); return { invoice: 1 }; },
      keep: async (body, key) => { kept.push({ body, key }); },
      askExpired: async () => false
    });
    return { sent, kept, held, done };
  }

  it('sends the records with a live sale, on a PC with an outbox and without one', async () => {
    const withBox = tillPay();
    expect(await withBox.done).toEqual({ kind: 'sold', result: { invoice: 1 } });
    expect(withBox.sent[0]!.controlled).toEqual(records);
    expect(withBox.kept).toEqual([]);
    const browser = tillPay({ outbox: false });
    await browser.done;
    expect(browser.sent[0]!.controlled).toEqual(records);
  });

  it('never keeps a patient’s name on the till PC: a sale kept at once, or after no answer came, is kept without the records', async () => {
    const cut = tillPay({ keepFirst: true });
    expect(await cut.done).toEqual({ kind: 'kept' });
    expect(cut.sent).toEqual([]);
    const lost = tillPay({ answer: 'down' });
    expect(await lost.done).toEqual({ kind: 'kept' });
    // the try that went to the server had them; what was written to this PC has not
    expect(lost.sent[0]!.controlled).toEqual(records);
    // records that came inside the sale itself are dropped as well
    const inside = tillPay({ keepFirst: true, sale: { ...cash, controlled: records } });
    await inside.done;
    for (const t of [cut, lost, inside]) {
      expect(t.kept).toHaveLength(1);
      expect(t.kept[0]!.body).not.toHaveProperty('controlled');
      expect(JSON.stringify(t.kept[0]!.body)).not.toContain('Mer');
      // nor is it in the text the sale's key is made from, which is kept with the basket
      expect(JSON.stringify(t.held.now)).not.toContain('Mer');
      expect(t.held.now!.of).not.toContain('controlled');
    }
    // and the same key whatever was typed: a retry is the same sale to the server
    expect(lost.kept[0]!.key).toBe(lost.held.now!.key);
    // what the page writes to the outbox drops them once more
    expect(tillSource()).toContain('const { controlled: _records, ...sale } = asSent;');
  });

  it('a held batch can’t be picked on a cart line, and a sale refused for one says so and keeps the basket', () => {
    expect(tillSource()).toContain("<BatchPick item={l.item} warehouseId={warehouseId} value={l.batchId ?? ''} heldUsable={false}");
    const held = [{ batchId: 'b1', batch: 'L-1', expiry: '2027-01-01', qtyMilli: 5_000, state: 'ok', held: true }, { batchId: 'b2', batch: 'L-2', expiry: '2027-02-01', qtyMilli: 5_000, state: 'ok', held: false }] as never;
    const sale = wrap(<BatchSelect rows={held} value="" heldUsable={false} onChange={() => {}} />);
    expect(sale).toMatch(/<option value="b1" disabled="">[^<]*On hold/);
    expect(sale).not.toMatch(/<option value="b2" disabled/);
    // a batch the line names that has none left says so, instead of looking like Automatic
    const gone = wrap(<BatchSelect rows={held} value="b9" gone onChange={() => {}} />);
    expect(gone).toMatch(/<option value="b9" disabled="" selected="">[^<]+<\/option>/);
    expect(sale).not.toContain(en.t('ex_gone'));
    expect(gone).toContain(en.t('ex_gone'));
    const refused = new ApiError(400, 'validation', [{ code: 'batch_held', line: 1, itemId: 'tram', available: 2_000 }]);
    expect(isHeldRefusal(refused)).toBe(true);
    for (const lang of ['ar', 'en', 'ku'] as const) {
      const said = errorMessages(refused, makeI18n(lang, 'western', () => {}, () => {}));
      expect(said).toHaveLength(1);
      expect(said[0]).not.toContain('err_');
    }
    expect(errorMessages(refused, en)[0]).toContain('on hold');
    // nothing to confirm (it is no expired batch): the error is shown, and only a sale that went through clears the basket
    expect(isExpiredRefusal(refused)).toBe(false);
  });
});

describe('the controlled medicines of the pharmacy page', () => {
  const logLine = (over: Partial<ControlledLine> = {}): ControlledLine => ({
    invoiceId: 'v1', invoiceNumber: 'INV-2026-0007', date: '2026-12-01', lineNo: 1, itemId: 'tram', itemCode: 'TRM', itemName: tramadol, qtyMilli: 2_000, unit: 'piece',
    batches: ['L-9'], patient: 'Mer', prescriber: 'Raz', prescriptionNo: '77', notes: null, recordedBy: 'Las', recordedAt: '2026-12-01T09:00:00.000Z', missing: false,
    rxSeen: true, partyId: null, partyName: null, partyLicence: null, ...over
  });

  it('shows the buyer with their licence number and whether the prescription was seen; missing is a line that names nobody', () => {
    const rows = [
      logLine(),
      logLine({ invoiceId: 'v2', patient: null, prescriber: null, prescriptionNo: null, recordedAt: null, recordedBy: null, missing: true, rxSeen: false }),
      logLine({ invoiceId: 'v3', patient: null, prescriber: null, prescriptionNo: null, missing: false, rxSeen: false, partyId: 'p1', partyName: 'Raz Pharmacy', partyLicence: 'PH-2291' })
    ];
    const html = wrap(<table><tbody><tr><td><ControlledLogTable rows={rows} admin={false} onEdit={() => {}} /></td></tr></tbody></table>);
    expect(html).toContain('Prescription seen');
    expect(html).toContain('Customer’s licence no.');
    expect(html).toContain('PH-2291');
    expect(html).toContain('Raz Pharmacy');
    // one line is missing (the second); the licensed buyer's line has no patient and is not
    expect((html.match(/>Missing</g) ?? []).length).toBe(1);
    expect((html.match(/>Yes</g) ?? []).length).toBe(1);
    expect((html.match(/>Record</g) ?? []).length).toBe(1);
    expect(html).not.toContain('>Correct<');
    expect(wrap(<ControlledLogTable rows={rows} admin onEdit={() => {}} />)).toContain('>Correct<');
    // a licensed buyer's line can be corrected with no patient; any other needs one
    expect(recordableLines([{ patient: '' }, { patient: '' }, { patient: 'Las' }], [true, false, false])).toEqual([0, 2]);
    expect(recordableLines([{ patient: '' }])).toEqual([]);
    const page = src('./Pharmacy.tsx');
    expect(page).toContain('rxSeen: v.rxSeen });');
    expect(page).toContain("l.partyName ?? '', l.partyLicence ?? '',");
  });

  it('gives the register of one medicine: the quantity before, each move with who and the quantity left, the quantity at the end', () => {
    const data: ControlledRegister = {
      item: { id: 'tram', code: 'TRM', name: tramadol, unit: 'piece' }, openingMilli: 4_000, closingMilli: 21_000,
      rows: [
        { date: '2026-12-01', kind: 'purchase', number: 'PUR-1', partyName: 'Raz Supplies', patient: null, partyLicence: null, inMilli: 20_000, outMilli: 0, balanceMilli: 24_000 },
        { date: '2026-12-02', kind: 'sale', number: 'INV-7', partyName: null, patient: 'Mer', partyLicence: null, inMilli: 0, outMilli: 2_000, balanceMilli: 22_000 },
        { date: '2026-12-03', kind: 'sale', number: 'INV-8', partyName: 'Las Pharmacy', patient: null, partyLicence: 'PH-2291', inMilli: 0, outMilli: 3_000, balanceMilli: 19_000 },
        { date: '2026-12-04', kind: 'sale_return', number: 'RET-1', partyName: 'Las Pharmacy', patient: null, partyLicence: null, inMilli: 2_000, outMilli: 0, balanceMilli: 21_000 }
      ]
    };
    const html = wrap(<RegisterTable data={data} from="2026-12-01" to="2026-12-31" />);
    for (const text of ['Tramadol', 'TRM', 'Quantity before the period', 'Quantity at the end of the period', 'Purchase', 'Sale', 'Sales return', 'Raz Supplies', 'Mer', 'PH-2291', 'PUR-1', 'according to the records']) {
      expect(html, text).toContain(text);
    }
    // the balance after each move, and the two ends
    for (const n of ['>4<', '>24<', '>22<', '>19<', '>21<']) expect(html, n).toContain(n);
    // quantities only: no cost and no value, here or in the page's Excel file
    expect(html).not.toMatch(/IQD|value|cost/i);
    const page = src('./Pharmacy.tsx');
    expect(page).toContain("[t('date'), t('colType'), t('number'), t('ph_party'), t('ph_toWhom'), t('movesIn'), t('movesOut'), t('balance')],");
    expect(page).toContain("pharmacyApi.register({ itemId, ...(from ? { from } : {}), ...(to ? { to } : {}) })");
    // a kind this version has no word for is shown as the server wrote it
    expect(wrap(<RegisterTable data={{ ...data, rows: [{ ...data.rows[0]!, kind: 'something_new' }] }} />)).toContain('something_new');
    for (const lang of ['ar', 'ku'] as const) expect(wrap(<RegisterTable data={data} />, lang)).not.toMatch(/ph_[a-zA-Z]+/);
  });

  it('offers the company’s rule, warn or refuse, to an admin only, with a sentence for each', () => {
    const html = wrap(<PolicyChoice policy="block" onChange={() => {}} />);
    expect(html).toContain('Ask, and allow “Later”');
    expect(html).toContain('Do not post the sale');
    expect((html.match(/type="radio"/g) ?? []).length).toBe(2);
    expect(html).toMatch(/type="radio"[^>]*checked=""[^>]*\/>.*Do not post the sale/);
    // the words say what the app does, and nothing about the law
    for (const lang of ['ar', 'en', 'ku'] as const) {
      const t = makeI18n(lang, 'western', () => {}, () => {}).t;
      for (const k of ['ph_policy_warnText', 'ph_policy_blockText', 'ph_askHelpBlock', 'ph_registerHelp'] as const) expect(t(k)).not.toMatch(/legal|\blaw\b|قانون|یاسا/i);
    }
    const page = src('./Pharmacy.tsx');
    expect(page).toContain("const mayChange = useMay()('medicineSettings');");
    expect(page).toContain('if (!mayChange) return null;');
    expect(page).toContain('mayChange ? api.medicineSettings() : Promise.resolve(null)');
    expect(may(['sales', 'stock'], 'medicineSettings')).toBe(false);
    expect(may(['admin'], 'medicineSettings')).toBe(true);
  });

  it('names who a batch near its expiry was bought from, with the way to send it back for whoever may buy', () => {
    const row = {
      itemId: 'm1', itemCode: 'MED-1', itemName: paracetamol, unit: 'piece', batchId: 'b1', batch: 'L-22', expiry: '2027-01-15', warehouseId: 'w1', warehouseCode: 'W1',
      warehouseName: { ar: 'الرئيسي', en: 'Main', ku: 'سەرەکی' }, qtyMilli: 12_000, daysLeft: 17, state: 'near', held: false, heldAt: null, heldBy: null, holdReason: null
    } as BatchReportRow;
    const supplier = { partyId: 's1', name: 'Raz Supplies', invoiceId: 'pv1', invoiceNumber: 'PUR-2026-0004', date: '2026-10-02' };
    const page = (rows: BatchReportRow[], permissions: string[]) => renderToStaticMarkup(
      <I18nContext.Provider value={en}><DataContext.Provider value={{ permissions } as never}><NearExpiryTable rows={rows} cost={false} /></DataContext.Provider></I18nContext.Provider>
    );
    // an older server, or a reader it sends no supplier to: no such column
    const plain = page([row], ['purchases']);
    expect(plain).not.toContain('Supplier');
    const buyer = page([{ ...row, supplier }, { ...row, batchId: 'b2', supplier: null }], ['purchases']);
    expect(buyer).toContain('Supplier');
    expect(buyer).toContain('Raz Supplies');
    expect(buyer).toContain('PUR-2026-0004');
    expect(buyer).toContain('invoice/pv1/return');
    expect(buyer).toContain('Return to this supplier');
    expect((buyer.match(/<th/g) ?? []).length).toBe((plain.match(/<th/g) ?? []).length + 1);
    // someone who may not buy sees who it came from, and no way to return it
    const cashier = page([{ ...row, supplier }], ['sales']);
    expect(cashier).toContain('Raz Supplies');
    expect(cashier).not.toContain('invoice/pv1/return');
  });
});

describe('a kept sale refused because its stock is a batch on hold', () => {
  const entry = (details: unknown[]): OutboxEntry => ({
    id: 'k1', seq: 1, kind: 'pos_sale', path: '/api/pos/shifts/s1/sales', books: 'b'.repeat(32), createdAt: '2026-12-11T09:30:00.000Z',
    body: { currency: 'IQD', discount: 0, lines: [{ itemId: 'tram', qtyMilli: 2000, unitPrice: 2_000 }], offline: { reference: 'OFF-C1-0007' } },
    user: { id: 'u-las', name: 'Las' }, reference: 'OFF-C1-0007', summary: { total: 4_000, currency: 'IQD', lines: 1, register: 'C1' },
    state: 'refused', attempts: 1, lastTriedAt: null, error: { status: 400, code: 'validation', details }
  });
  const heldEntry = entry([{ code: 'pos_offline_supervisor', reason: 'batch_held' }]);
  const priceEntry = entry([{ code: 'pos_offline_supervisor' }]);
  const row = (e: OutboxEntry, lang: 'ar' | 'en' | 'ku' = 'en') => wrap(
    <table><tbody><OutboxRow entry={e} items={new Map()} state={{ available: true, online: true, sending: false, entries: [e], damaged: false, nextTry: null }} who={{ id: 'u-las', name: 'Las' } as never} admin onSend={() => {}} onDiscard={() => {}} onReview={() => {}} /></tbody></table>, lang
  );

  it('is told from one that waits for a price or a discount', () => {
    expect(heldReview(heldEntry)).toBe(true);
    expect(heldReview(priceEntry)).toBe(false);
    expect(heldReview(entry([{ code: 'batch_held' }]))).toBe(false);
    expect(heldReview({ error: null })).toBe(false);
    // both are approved the same way, by a supervisor's PIN for that receipt
    expect(supervisorReview(heldEntry)).toEqual(supervisorReview(priceEntry));
  });

  it('says in the list that it is about stopped goods, not a price, in each language', () => {
    const held = row(heldEntry);
    expect(held).toContain('batch on hold (stopped goods)');
    expect(held).toContain('not about a price or a discount');
    expect(held).not.toContain('a price below the list');
    const price = row(priceEntry);
    expect(price).toContain('a price below the list');
    expect(price).not.toContain('batch on hold');
    for (const lang of ['ar', 'ku'] as const) {
      expect(row(heldEntry, lang)).not.toContain('ob_supervisorHeldHint');
      expect(row(heldEntry, lang)).not.toBe(row(priceEntry, lang));
    }
  });

  it('says so in the PIN window too, on the line above the PIN, before it is typed', () => {
    const page = src('./Outbox.tsx');
    expect(page).toContain("${heldReview(reviewing) ? ` — ${t('ob_supervisorHeld')}` : ''}`}");
    expect(en.t('ob_supervisorHeld')).toBe('goods from a batch on hold, not a price');
    // the window shows the detail beside what is approved, above the PIN field
    const pin = tillSource();
    expect(pin.indexOf("{detail ? ` — ${detail}` : ''}")).toBeGreaterThan(-1);
    expect(pin.indexOf("{detail ? ` — ${detail}` : ''}")).toBeLessThan(pin.indexOf('className="input pos-pin-input'));
  });
});

describe('the new words of 2.1 on the pharmacy screens', () => {
  it('are there in Arabic, English and Kurdish', () => {
    const keys = [
      'ph_viewLog', 'ph_viewRegister', 'ph_buyerLicence', 'ph_rxSeenCol', 'ph_rxSeenYes', 'ph_party', 'ph_toWhom', 'ph_openingQty', 'ph_closingQty', 'ph_registerPick',
      'ph_registerPickHelp', 'ph_registerHelp', 'ph_policyTitle', 'ph_policy_warn', 'ph_policy_warnText', 'ph_policy_block', 'ph_policy_blockText', 'ph_askTitle',
      'ph_askHelpWarn', 'ph_askHelpBlock', 'ph_askNeedsAll', 'ph_sameForAll', 'ph_backToSale', 'ob_supervisorHeld', 'ob_supervisorHeldHint'
    ] as const;
    for (const k of keys) {
      const texts = (['ar', 'en', 'ku'] as const).map((lang) => makeI18n(lang, 'western', () => {}, () => {}).t(k));
      expect(new Set(texts).size, k).toBe(3);
      for (const text of texts) { expect(text, k).not.toBe(k); expect(text.trim().length, k).toBeGreaterThan(1); }
    }
  });
});
