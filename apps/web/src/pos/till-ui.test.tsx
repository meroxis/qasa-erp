import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nContext, isKey, makeI18n } from '../i18n.ts';
import { DEFAULT_PREFS, padPress, readPrefs, writePrefs, TILL_PREFS_KEY } from './feedback.ts';
import * as feedback from './feedback.ts';
import { DEFAULT_SCALE, hexBytes, parseScaleText, readScaleSettings, validPattern } from './scale.ts';
import { PaymentPanel, type PaySummary } from './PaymentPanel.tsx';
import { askBeforeClear, ClearDialog, Keypad, ShortcutsHelp, TILL_KEYS } from './Dialogs.tsx';
import { protectTill, tillProtected, type SupervisorRules } from './rules-api.ts';
import { CartLines } from './Cart.tsx';
import { openNotes } from './shared.ts';
import { TILL_UI_TEXT } from '../i18n/till-ui.ts';
import { tillPart, tillSource } from '../till-source.ts';
import type { ItemView } from '../api.ts';

// 2.0: the till for supermarkets (src/pos/): quick cash, the keypad, the shortcuts, the cart's offer lines, the
// payment panel, this PC's preferences and the weighing scale.

const wrap = (node: ReactNode, lang: 'ar' | 'en' | 'ku' = 'en') => renderToStaticMarkup(
  <I18nContext.Provider value={makeI18n(lang, 'western', () => {}, () => {})}>{node}</I18nContext.Provider>
);
const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, m }; };

describe('the keypad, and no suggested cash', () => {
  it('suggests no amounts for the cash handed over any more (the owner: the till needs none)', () => {
    expect(Object.keys(feedback)).not.toContain('quickTenders');
    expect(tillPart('PaymentPanel.tsx')).not.toContain('pos-tenders');
  });

  it('types whole numbers with the keypad, without a leading zero, and takes the last digit back', () => {
    expect(padPress('', '0')).toBe('0');
    expect(padPress('0', '5')).toBe('5');
    expect(padPress('25', '00')).toBe('2500');
    expect(padPress('2500', '⌫')).toBe('250');
    expect(padPress('123456789', '1')).toBe('123456789');
    const html = wrap(<Keypad value="2500" label="Keypad" onChange={() => {}} onDone={() => {}} />);
    expect(html).toContain('2500');
    expect(html.match(/btn (?:primary )?pos-key/g)?.length).toBe(13);
  });
});

describe("this PC's till preferences", () => {
  it('keeps touch mode, the beep and the full till, and falls back to the defaults on anything else', () => {
    const s = store();
    expect(readPrefs(s)).toEqual(DEFAULT_PREFS);
    // the simple till is the usual one
    expect(DEFAULT_PREFS.full).toBe(false);
    writePrefs({ touch: true, beep: false, full: true }, s);
    expect(readPrefs(s)).toEqual({ touch: true, beep: false, full: true });
    // a choice kept by an earlier build (no layout yet) gets the simple till
    s.m.set(TILL_PREFS_KEY, '{"touch":true,"beep":false}');
    expect(readPrefs(s)).toEqual({ touch: true, beep: false, full: false });
    s.m.set(TILL_PREFS_KEY, '{"touch":"yes"}');
    expect(readPrefs(s)).toEqual(DEFAULT_PREFS);
    s.m.set(TILL_PREFS_KEY, 'not json');
    expect(readPrefs(s)).toEqual(DEFAULT_PREFS);
  });
});

describe('the weighing scale', () => {
  it('reads the last weight a scale sent, in kg or g, and nothing absurd', () => {
    expect(parseScaleText('ST,GS,  1.250kg\r\nST,GS,  1.255kg\r\n', DEFAULT_SCALE)).toBe(1.255);
    expect(parseScaleText('W 0,750', DEFAULT_SCALE)).toBe(0.75);
    expect(parseScaleText('1250', { pattern: '(\\d+)', unit: 'g' })).toBe(1.25);
    expect(parseScaleText('nothing here', { pattern: '(\\d+\\.\\d+)', unit: 'kg' })).toBeNull();
    expect(parseScaleText('5000.0', DEFAULT_SCALE)).toBeNull();
    expect(parseScaleText('1.0', { pattern: '([', unit: 'kg' })).toBeNull();
  });

  it('takes a request as hex bytes and a pattern that compiles; anything else falls back', () => {
    expect([...hexBytes('05')!]).toEqual([5]);
    expect([...hexBytes('57 0d')!]).toEqual([0x57, 0x0d]);
    expect(hexBytes('')!.length).toBe(0);
    expect(hexBytes('zz')).toBeNull();
    expect(validPattern('(\\d+)')).toBe(true);
    expect(validPattern('(')).toBe(false);
    const s = store();
    s.m.set('qasa.pos.scale', JSON.stringify({ on: true, baud: 12345, request: 'xx', pattern: '(', unit: 'g' }));
    expect(readScaleSettings(s)).toEqual({ on: true, baud: 9600, request: '', pattern: DEFAULT_SCALE.pattern, unit: 'g' });
  });
});

describe('the shortcuts', () => {
  it('lists every key the till answers, each with its words in three languages', () => {
    const till = tillSource();
    for (const k of TILL_KEYS) {
      const key = k.key.replace('Ctrl+', '');
      if (key === 'Esc') continue;
      expect(till, k.key).toMatch(new RegExp(`e\\.key === '${key}'`));
      expect(isKey(k.label)).toBe(true);
    }
    const html = wrap(<ShortcutsHelp onClose={() => {}} />, 'ku');
    expect(html).toContain('F9');
    expect(html).toContain('پارەدان');
  });

  it('keeps the old keys a trained cashier knows: F2 search, F4 clear, F6 hold, F8 discount, F9 pay, F10 print', () => {
    expect(TILL_KEYS.map((k) => k.key)).toEqual(expect.arrayContaining(['F2', 'F4', 'F6', 'F8', 'F9', 'F10']));
  });
});

const tea = { id: 'i1', code: 'TEA', name: { ar: 'شاي', en: 'Tea', ku: 'چا' }, unit: 'piece', units: [], trackStock: true, trackBatches: false } as unknown as ItemView;

describe('the cart', () => {
  it('shows an offer in green under its line, flashes the line just scanned, and lets a price be changed', () => {
    const html = wrap(
      <CartLines cart={[{ item: tea, qtyMilli: 2000, unitPrice: 1000, unit: null }]} currency="IQD" warehouseId="w" offerByLine={{ 1: 500 }} offerNames={{ 1: 'Two for 1,500' }}
        flash="i1|" rxItems={new Set()} onQty={() => {}} onUnit={() => {}} onLine={() => {}} onRemove={() => {}} onPrice={() => {}} />
    );
    expect(html).toContain('pos-line-flash');
    expect(html).toContain('Two for 1,500');
    expect(html).toMatch(/pos-line-offer[^>]*>.*500/);
    expect(html).toContain('Change price');
  });

  it('numbers its lines 1, 2, 3 in the digits chosen, as the receipt does (2.0.3)', () => {
    const sugar = { ...tea, id: 'i2', code: 'SUG', name: { ar: 'سكر', en: 'Sugar', ku: 'شەکر' } } as ItemView;
    const html = wrap(<CartLines cart={[{ item: tea, qtyMilli: 1000, unitPrice: 1000, unit: null }, { item: sugar, qtyMilli: 1000, unitPrice: 500, unit: null }]} currency="IQD" warehouseId="w"
      offerByLine={{}} offerNames={{}} flash={null} rxItems={new Set()} onQty={() => {}} onUnit={() => {}} onLine={() => {}} onRemove={() => {}} onPrice={null} />);
    expect(html).toMatch(/pos-line-n num">1<.*Tea.*pos-line-n num">2<.*Sugar/);
  });

  it('shows no unit to change on an open-price line (its amount is for what was typed), and keeps the notes within what the server takes', () => {
    const boxed = { ...tea, units: [{ unit: 'box', factorMilli: 12_000, salePrice: null }] } as unknown as ItemView;
    const line = { item: boxed, qtyMilli: 1000, unitPrice: 2000, unit: null };
    const cart = (l: typeof line & { openNo?: number }) => wrap(<CartLines cart={[l]} currency="IQD" warehouseId="w" offerByLine={{}} offerNames={{}} flash={null} rxItems={new Set()}
      onQty={() => {}} onUnit={() => {}} onLine={() => {}} onRemove={() => {}} onPrice={null} />);
    expect(cart(line)).toContain('title="Unit"');
    expect(cart({ ...line, openNo: 1 })).not.toContain('title="Unit"');
    expect(openNotes([{ ...line, openNo: 1, note: 'bag' }, line, { ...line, openNo: 2, note: 'ice' }], (l) => l.item.code)).toBe('TEA: bag · TEA: ice');
    expect(openNotes(Array.from({ length: 9 }, (_, i) => ({ ...line, openNo: i + 1, note: 'x'.repeat(120) })), () => 'Tea')).toHaveLength(500);
  });

  it('says so when empty', () => {
    expect(wrap(<CartLines cart={[]} currency="IQD" warehouseId="w" offerByLine={{}} offerNames={{}} flash={null} rxItems={new Set()}
      onQty={() => {}} onUnit={() => {}} onLine={() => {}} onRemove={() => {}} onPrice={null} />)).toContain('pos-empty');
  });
});

const sum = (over: Partial<PaySummary> = {}): PaySummary => ({
  subtotal: 7_500, offers: [{ id: 'o', name: 'Bread', discount: 250 }], offerTotal: 250, discount: 0, total: 7_250, points: 0, vouchers: [], due: 7_250,
  cashDue: 7_250, cashRounded: 7_250, ...over
});
const NOTHING_ASKED = { customer: false, discount: false, cash: false };
const panel = (over: Partial<Parameters<typeof PaymentPanel>[0]> = {}) => wrap(
  <PaymentPanel currency="IQD" rateX100={100} sum={sum()} method="cash" offered={['cash', 'account']} offline={false} needsCustomer={false} onCredit={false} onPick={() => {}}
    cardMethods={['fib']} split={{}} splitBad={false} onSplit={() => {}} handed={null} onHanded={() => {}} handedUsd={null} onHandedUsd={() => {}}
    usdRateText="1420" onUsdRate={() => {}} usdOn={false} change={null} onDiscount={() => {}} onVoucher={() => {}} onRemoveVoucher={() => {}}
    customer={<div className="pos-customer">Customer</div>} loyalty={null} debt={null} canPay onPay={() => {}} onPayPrint={() => {}} onExact={() => {}} onClear={() => {}} onHold={() => {}} cartEmpty={false} busy={false}
    keypad={null} notes={null} error={null} done={null} simple={false} show={NOTHING_ASKED} {...over} />
);

describe('the payment panel', () => {
  it('the full till shows the total big, what offers saved, the cash handed over, the wallets, a gift voucher, Hold and New sale', () => {
    const html = panel();
    expect(html).toContain('pos-total-big');
    expect(html).toContain('You saved 250');
    expect(html).toContain('pos-handed');
    expect(html).not.toContain('>Exact<');
    expect(html).not.toContain('10,000');
    expect(html).toContain('FIB');
    expect(html).toContain('Pay with a voucher');
    expect(html).toContain('id="pos-discount"');
    expect(html).toContain('pos-customer');
    expect(html).toContain('>F4<');
    expect(html).toContain('>F6<');
    expect(html).not.toContain('pos-pay-simple');
  });

  it.each(['ar', 'en', 'ku'] as const)('%s: a sale ends in one of two buttons, Sale (F9) or Sale & print (F10), on both tills', (lang) => {
    const text = (key: keyof typeof TILL_UI_TEXT) => TILL_UI_TEXT[key][lang === 'ar' ? 0 : lang === 'en' ? 1 : 2].replace(/&/g, '&amp;');
    for (const simple of [true, false]) {
      const html = wrap(<PanelFor simple={simple} />, lang);
      const actions = html.slice(html.indexOf('pos-actions'));
      expect(actions, String(simple)).toMatch(new RegExp(`pos-pay-btn"[^>]*>(?:<svg[\\s\\S]*?</svg>)?${text('tu_sale')} <span class="kbd">F9</span>`));
      expect(actions, String(simple)).toMatch(new RegExp(`pos-pay-print"[^>]*>(?:<svg[\\s\\S]*?</svg>)?${text('tu_salePrint')} <span class="kbd">F10</span>`));
      expect(actions.match(/pos-pay-btn/g), String(simple)).toHaveLength(2);
    }
  });

  it('the simple till shows the total, cash or credit and the two buttons, and nothing else until it is asked for', () => {
    const html = panel({ simple: true });
    expect(html).toContain('pos-pay-simple');
    expect(html).toContain('pos-total-big');
    expect(html).toContain('pos-methods');
    for (const gone of ['pos-handed', 'pos-cash', 'id="pos-discount"', 'pos-customer', 'Pay with a voucher', '>F6<', 'pos-pay-fixed', 'Ctrl+Enter']) expect(html, gone).not.toContain(gone);
    // the basket is cleared from a small link (and F4), not a third big button
    expect(html).toMatch(/link-btn[^>]*>Clear the basket <span class="kbd ltr">F4<\/span>/);
    expect(panel({ simple: true, cartEmpty: true })).not.toContain('Clear the basket');
  });

  it('the simple till brings each field when it is needed or asked for', () => {
    // on credit the customer is needed
    expect(panel({ simple: true, onCredit: true, method: 'account' })).toContain('pos-customer');
    // asked for from More, F3 or F8
    expect(panel({ simple: true, show: { ...NOTHING_ASKED, customer: true } })).toContain('pos-customer');
    expect(panel({ simple: true, show: { ...NOTHING_ASKED, discount: true } })).toContain('id="pos-discount"');
    expect(panel({ simple: true, show: { ...NOTHING_ASKED, cash: true } })).toContain('pos-handed');
    // a discount or cash already typed stays in sight
    expect(panel({ simple: true, sum: sum({ discount: 500 }) })).toContain('id="pos-discount"');
    expect(panel({ simple: true, handed: 10_000, change: 2_750 })).toMatch(/pos-giveback[^"]*"[^>]*>.*Change.*2,750/);
    // cash rounded to the notes in use: what to take is always said, also with the cash fields away
    const rounded = panel({ simple: true, sum: sum({ cashDue: 7_250, cashRounded: 7_500 }) });
    expect(rounded).toContain('Cash to pay');
    expect(rounded).toContain('7,500');
    expect(rounded).not.toContain('pos-handed');
  });

  it('prints straight after "Sale & print", takes F10 for it, and keeps the tools of the simple till under More', () => {
    const register = tillPart('Register.tsx');
    expect(register).toContain('onPayPrint={() => void pay(false, true)}');
    expect(register).toContain("else if (e.key === 'F10' && cartRef.current) { e.preventDefault(); void payRef.current(false, true); }");
    expect(register).toContain("else if (e.key === 'F10' && receipt) { e.preventDefault(); void printReceipt(); }");
    // the receipt is printed once it is on the page, for a sale sent and for one kept while the office is away
    expect(register).toMatch(/if \(!receipt \|\| !printNext\.current\) return;\s+printNext\.current = false;\s+const timer = window\.setTimeout\(\(\) => \{ void printReceipt\(\); \}, 60\);/);
    expect(register).toContain('printNext.current = print;');
    expect(register).toContain('if (again) await payOnce(exact, again, print);');
    const more = register.slice(register.indexOf("{dialog === 'more' && ("), register.indexOf('{showHeld && ('));
    for (const tool of ["reveal('discount')", "reveal('customer')", "reveal('cash')", "setDialog('voucherPay')", 'hold();', 'checked={prefs.full}']) expect(more, tool).toContain(tool);
    // and they go away again with the basket
    expect(register).toMatch(/const clearNow = \(\) => \{\s+setShow\(\{ customer: false, discount: false, cash: false \}\);/);
  });

  it('one press of Pay is one sale: a second press, or a key held down, does nothing until the first has ended', () => {
    const register = tillPart('Register.tsx');
    const pay = register.slice(register.indexOf('const paying = useRef(false);'), register.indexOf('const payOnce ='));
    expect(pay).toContain('if (!canPay || paying.current) return;');
    // taken before anything is waited for, and given back only once the till has drawn the end of it
    expect(pay.indexOf('paying.current = true;')).toBeLessThan(pay.indexOf('await payOnce('));
    expect(pay).toContain('useEffect(() => { paying.current = false; }, [payEnded]);');
    expect(pay.match(/paying\.current = false/g)).toHaveLength(1);
    // every way to pay goes through it
    expect(register.match(/\bpayOnce\(/g)).toHaveLength(2);
    expect(register).toContain('e.repeat');
  });

  it('the full till shows the change big, or what is short, and the rounding of the cash', () => {
    expect(panel({ handed: 10_000, change: 2_750 })).toMatch(/pos-giveback[^"]*"[^>]*>.*Change.*2,750/);
    expect(panel({ handed: 5_000, change: -2_250 })).toMatch(/pos-giveback short/);
    const rounded = panel({ sum: sum({ cashDue: 7_250, cashRounded: 7_500 }) });
    expect(rounded).toContain('Rounding');
    expect(rounded).toContain('+250');
  });

  it('asks no cash on credit and names nothing as the old "Amount paid"', () => {
    const credit = panel({ onCredit: true, method: 'account' });
    expect(credit).not.toContain('pos-tenders');
    expect(tillPart('PaymentPanel.tsx')).not.toContain("t('pos_paid')");
  });
});

function PanelFor({ simple }: { simple: boolean }) {
  return (
    <PaymentPanel currency="IQD" rateX100={100} sum={sum()} method="cash" offered={['cash', 'account']} offline={false} needsCustomer={false} onCredit={false} onPick={() => {}}
      cardMethods={[]} split={{}} splitBad={false} onSplit={() => {}} handed={null} onHanded={() => {}} handedUsd={null} onHandedUsd={() => {}}
      usdRateText="1420" onUsdRate={() => {}} usdOn={false} change={null} onDiscount={() => {}} onVoucher={null} onRemoveVoucher={() => {}}
      customer={null} loyalty={null} debt={null} canPay onPay={() => {}} onPayPrint={() => {}} onExact={() => {}} onClear={() => {}} onHold={() => {}} cartEmpty={false} busy={false}
      keypad={null} notes={null} error={null} done={null} simple={simple} show={NOTHING_ASKED} />
  );
}

describe('a sale just made on the simple till', () => {
  it('shows its number, total and change with "Print the receipt", and no WhatsApp button (that stays on the full till)', () => {
    const register = tillPart('Register.tsx');
    const slim = register.slice(register.indexOf('pos-done pos-done-slim'), register.indexOf('<div className="pos-done" role="status">'));
    expect(slim).toContain("t('tu_printAgain')");
    expect(slim).not.toContain('ReceiptWhatsApp');
    const full = register.slice(register.indexOf('<div className="pos-done" role="status">'));
    expect(full).toContain('<ReceiptWhatsApp invoice={receipt} />');
  });
});

describe('the cash drawer after a sale', () => {
  it('opens on a cash sale unless the till was told it has none, and says nothing at every sale where no receipt printer is chosen', () => {
    const register = tillPart('Register.tsx');
    expect(register).toContain("const drawerOnCash = inWindowsTill() && (till ? till.drawer === 'cash' : true);");
    expect(register).toContain('void kickDrawer().then((s) => drawerSaid(s, false));');
    expect(register).toContain("if (s === 'no_printer') { if (asked) toast(t('tl_drawer_no_printer')); }");
    // a new till opens its drawer on cash sales unless the admin chooses "No drawer"
    expect(tillPart('../industry/TillSettings.tsx')).toContain("drawer: 'cash', customerDisplay: false, active: true }");
  });
});

describe('the texts', () => {
  it('has every till text in Arabic, English and Kurdish', () => {
    for (const [key, v] of Object.entries(TILL_UI_TEXT)) {
      expect(v, key).toHaveLength(3);
      for (const text of v) expect(text.trim(), key).not.toBe('');
    }
  });
});

describe('the till reloads its own shift', () => {
  it('asks for this PC\u2019s till and keeps the shift only when it is still this one (after a gift voucher is sold, too)', () => {
    const register = tillPart('Register.tsx');
    expect(register).toContain('posApi.current(thisTill() || null).then((r) => { if (r.shift?.id === shift.id)');
    expect(register).not.toContain('posApi.current()');
    expect(register).toContain('onSold={() => { reloadShift();');
  });
});

describe('the customer screen pictures', () => {
  it('are made small in the browser before upload, as item pictures are (a 3 MB phone photo works)', () => {
    const settings = tillPart('TillRulesSettings.tsx');
    expect(settings).toContain('await preparePicture(file, { maxSide: 1280, targetBytes: 380 * 1024 })');
    expect(settings).not.toContain('await file.arrayBuffer()');
  });
});

describe('a return at the till (2.0.0)', () => {
  it('is made in a dialog on the till, sent to the till’s own return route with the supervisor’s approval when the rules ask', () => {
    const register = tillPart('Register.tsx');
    expect(register).not.toContain("location.hash = href('sales-returns')");
    // the supervisor approves this very return: the sale and the lines that come back
    expect(register).toContain("<TillReturnDialog shiftId={shift.id} needsSupervisor={rules.supervisor.refund} ask={(what) => supervisor.ask('refund', undefined, what)}");
    const dialog = tillPart('TillReturn.tsx');
    expect(dialog).toContain('await p.ask({ invoiceId: sale.id, lines: picked })');
    // sent once (send-once.ts, through posApi.giveBack): the same return again goes with the same key and approval
    expect(dialog).toContain('posApi.giveBack(p.shiftId, { invoiceId: sale.id, lines: picked, ...(approvals ? { approvals } : {}) })');
    expect(dialog).toContain('posApi.findSale(p.shiftId, toWesternDigits(q).trim())');
  });

  it('only lets back what is left of each line', async () => {
    const { returnable } = await import('./TillReturn.tsx');
    expect(returnable({ lines: [{ lineNo: 1, qtyMilli: 3_000, returnedQtyMilli: 1_000 }, { lineNo: 2, qtyMilli: 1_000, returnedQtyMilli: 1_000 }] } as never))
      .toEqual([{ lineNo: 1, leftMilli: 2_000 }, { lineNo: 2, leftMilli: 0 }]);
  });
});

describe('the next customer after a dollar sale (2.0.2)', () => {
  it('goes back to dinars whenever the basket is cleared: after a sale, a hold, a delivery or F4', () => {
    const register = tillPart('Register.tsx');
    const clearNow = register.slice(register.indexOf('const clearNow = () => {'), register.indexOf('focusSearch();\n  };', register.indexOf('const clearNow = () => {')));
    expect(clearNow).toContain("setCart([]);");
    expect(clearNow).toContain("setCurrency('IQD');");
  });

  it('a dollar basket held and brought back keeps its changed or approved prices (the till went to dinars meanwhile)', () => {
    const register = tillPart('Register.tsx');
    const resume = register.slice(register.indexOf('const resume = (id: string) => {'), register.indexOf('focusSearch();\n  };', register.indexOf('const resume = (id: string) => {')));
    // the held unit prices go back on the lines as they were
    expect(resume).toContain('unitPrice: l.unitPrice');
    // and the prices effect is told to leave them once, only when it will really run (currency or rate changed)
    expect(resume).toContain("const repriced = basket.currency !== currency || priceRateFor(basket.currency, heldRateX100, settings?.defaultRateX100) !== priceRate;");
    expect(resume).toContain('if (repriced) { resumedDiscount.current = basket.discount; resumedPrices.current = true; } else setDiscount(basket.discount);');
    const effect = register.slice(register.indexOf('if (resumedPrices.current) resumedPrices.current = false;'));
    expect(effect.slice(0, 260)).toMatch(/^if \(resumedPrices\.current\) resumedPrices\.current = false;\s+else setCart\(/);
    expect(effect.slice(0, 400)).toContain('}, [currency, priceRate]);');
  });
});

describe('F4 / Clear asks first (2.0.2)', () => {
  it('asks "Clear N items?" only for two lines or more', () => {
    expect(askBeforeClear(0)).toBe(false);
    expect(askBeforeClear(1)).toBe(false);
    expect(askBeforeClear(2)).toBe(true);
    expect(askBeforeClear(12)).toBe(true);
  });

  it('shows the question in the till\u2019s dialog, Enter on the focused Clear button, Esc or Cancel back, in three languages', () => {
    const en = wrap(<ClearDialog lines={3} onYes={() => {}} onClose={() => {}} />);
    expect(en).toContain('Clear 3 items?');
    expect(en).toMatch(/<button type="submit" class="btn danger pos-touch"[^>]*autofocus/i);
    expect(en).toContain('Cancel');
    expect(wrap(<ClearDialog lines={3} onYes={() => {}} onClose={() => {}} />, 'ar')).toContain('تفريغ 3 أصناف؟');
    expect(wrap(<ClearDialog lines={3} onYes={() => {}} onClose={() => {}} />, 'ku')).toContain('پاککردنەوەی 3 کاڵا؟');
    // Arabic: the dual for 2 and the singular from 11
    expect(wrap(<ClearDialog lines={2} onYes={() => {}} onClose={() => {}} />, 'ar')).toContain('تفريغ صنفين؟');
    expect(wrap(<ClearDialog lines={12} onYes={() => {}} onClose={() => {}} />, 'ar')).toContain('تفريغ 12 صنفاً؟');
    const register = tillPart('Register.tsx');
    expect(register).toContain("if (askBeforeClear(cart.length)) { setDialog('clear'); return; }");
    expect(register).toContain('onYes={() => { setDialog(null); void clearConfirmed(); }}');
    // the supervisor's PIN for a void is still asked, after the cashier said yes
    const confirmed = register.slice(register.indexOf('const clearConfirmed = async () => {'));
    expect(confirmed.slice(0, 300)).toContain("supervisor.ask('void'");
  });
});

describe('"Protect my till" (2.0.2)', () => {
  const off: SupervisorRules = { lineDelete: false, void: false, price: false, discountPct: 0, noSale: false, refund: false, creditOver: false };
  it('turns on the PIN for voids, refunds and deleted lines and the blind close in one go, and off again, leaving the other rules alone', () => {
    expect(tillProtected(false, off)).toBe(false);
    const on = protectTill(true, { ...off, price: true, discountPct: 10 });
    expect(on).toEqual({ blindClose: true, supervisor: { ...off, price: true, discountPct: 10, void: true, refund: true, lineDelete: true } });
    expect(tillProtected(on.blindClose, on.supervisor)).toBe(true);
    // one rule turned off by hand: the switch shows off, the others stay on
    expect(tillProtected(true, { ...on.supervisor, refund: false })).toBe(false);
    expect(protectTill(false, on.supervisor)).toEqual({ blindClose: false, supervisor: { ...off, price: true, discountPct: 10 } });
  });

  it('sits at the top of the till rules with its one-line explanation, and each rule stays adjustable', () => {
    const settings = tillPart('TillRulesSettings.tsx');
    expect(settings).toContain("checked={tillProtected(blind, sup)}");
    expect(settings).toContain("t('tu_protectHelp')");
    expect(settings.indexOf("t('tu_protect')")).toBeLessThan(settings.indexOf("t('tu_rounding')"));
    expect(settings).toContain('checked={blind} onChange={(e) => setBlind(e.target.checked)}');
  });
});

describe('a credit receipt shows the customer\u2019s debt (2.0.2)', () => {
  const settlement = { currency: 'IQD' as const, total: 30_000, returned: 0, received: 10_000, waiting: 0, open: 20_000, toCollect: 20_000, owed: 65_000 };
  it('owed now is the account\u2019s figure, owed before is that less what this sale put on the account', async () => {
    const { owedOnReceipt } = await import('./Receipt.tsx');
    expect(owedOnReceipt({ partyId: 'p1', settlement })).toEqual({ before: 45_000, now: 65_000, currency: 'IQD' });
    // a dollar sale: in dollars
    expect(owedOnReceipt({ partyId: 'p1', settlement: { ...settlement, currency: 'USD', total: 5_000, received: 0, owed: 12_000 } })).toEqual({ before: 7_000, now: 12_000, currency: 'USD' });
    // loyalty points that paid part of a dinar sale were not put on the account
    expect(owedOnReceipt({ partyId: 'p1', settlement, loyalty: { earned: 0, redeemed: 50, value: 5_000, balance: 0 } })?.before).toBe(50_000);
    // a customer who had paid ahead: never below zero
    expect(owedOnReceipt({ partyId: 'p1', settlement: { ...settlement, received: 0, owed: 10_000 } })?.before).toBe(0);
    // a cashier limited to some branches reads only part of the account: no debt figures on the customer's paper
    expect(owedOnReceipt({ partyId: 'p1', settlement: { ...settlement, partial: true } })).toBeNull();
    expect(owedOnReceipt({ partyId: 'p1', settlement: { ...settlement, partial: false } })).toEqual({ before: 45_000, now: 65_000, currency: 'IQD' });
    // a cash sale, a walk-in, a kept offline receipt or a server from before: none
    expect(owedOnReceipt({ partyId: 'p1', settlement: null })).toBeNull();
    expect(owedOnReceipt({ partyId: null, settlement })).toBeNull();
    expect(owedOnReceipt({ partyId: 'p1' })).toBeNull();
    const { owed: _o, ...older } = settlement;
    expect(owedOnReceipt({ partyId: 'p1', settlement: older })).toBeNull();
  });

  it('prints both lines on the standard receipt and under a company\u2019s own design, and sends them on WhatsApp', () => {
    const receipt = tillPart('Receipt.tsx');
    expect(receipt).toContain("{owed && <><div className=\"pos-r-sep\" /><OwedRows owed={owed} /></>}");
    expect(receipt).toContain('{!arranged && owed && <div className="pos-receipt pos-r-owed"><OwedRows owed={owed} /></div>}');
    expect(receipt).toContain("receiptMessage(m, names ? m.name(names) : '', invoice, owedOnReceipt(invoice))");
  });
});

describe('the receipt number as a barcode (2.0.2)', () => {
  it('is Code 128 of the number, made here, and none for a receipt kept offline', async () => {
    const { receiptBarcode, ReceiptBarcode } = await import('./Receipt.tsx');
    const bars = receiptBarcode({ number: 'INV-2026-0042' })!;
    expect(bars.kind).toBe('code128');
    expect(bars.text).toBe('INV-2026-0042');
    // a number of digits alone is still Code 128 (not EAN-13), so the scanner gives back the number itself
    expect(receiptBarcode({ number: '202600000042' })!.kind).toBe('code128');
    expect(receiptBarcode({ number: 'OFF-1-ABC', offlineRef: 'OFF-1-ABC' })).toBeNull();
    expect(receiptBarcode({ number: null })).toBeNull();
    const html = wrap(<ReceiptBarcode bars={bars} />);
    expect(html).toContain(`viewBox="-10 0 ${bars.modules + 20} 40"`);
    expect(html).toContain('INV-2026-0042');
    const receipt = tillPart('Receipt.tsx');
    expect(receipt).toContain('{bars && <ReceiptBarcode bars={bars} />}');
    expect(receipt).not.toMatch(/https?:\/\//);
  });

  it('is a whole number of the printer’s dots a bar on a 58 mm roll, or left out there when it would not fit (2.1)', async () => {
    const { receipt58BarcodeMm, receiptBarcode, ReceiptBarcode } = await import('./Receipt.tsx');
    expect(receiptBarcode({ number: 'INV-2026-0042' })!.modules).toBe(167);
    expect(receipt58BarcodeMm({ modules: 167 })).toBe(46.75);
    expect(receipt58BarcodeMm({ modules: 178 })).toBe(49.5);
    expect(receipt58BarcodeMm({ modules: 192 })).toBe(53);
    expect(receipt58BarcodeMm({ modules: 193 })).toBeNull();
    // each module two dots of 0.125 mm: the drawing is as many modules wide as its viewBox
    const bars = receiptBarcode({ number: 'INV-2026-00421' })!;
    const html = wrap(<ReceiptBarcode bars={bars} />);
    expect(html).toContain('style="--bar58:49.5mm"');
    expect(html).toContain(`viewBox="-10 0 ${49.5 / 0.25} 40"`);
    expect(html).not.toContain('no-bars58');
    // a number too long for the roll: the bars are there for 80 mm paper, and the number always
    const long = receiptBarcode({ number: 'BRANCH-TWO/INV-2026-0042' })!;
    const wide = wrap(<ReceiptBarcode bars={long} />);
    expect(wide).toContain('class="pos-r-center pos-r-barcode no-bars58"');
    expect(wide).not.toContain('--bar58');
    expect(wide).toContain('BRANCH-TWO/INV-2026-0042');
    const css = tillCss();
    expect(css).toContain("html[data-print-paper='receipt58'] .pos-r-barcode svg { inline-size: var(--bar58); margin-inline: calc((100% - var(--bar58)) / 2); }");
    expect(css).toContain("html[data-print-paper='receipt58'] .pos-r-barcode.no-bars58 svg { display: none; }");
    // an 80 mm receipt keeps its barcode as wide as the roll
    expect(css).toContain('\n  .pos-r-barcode svg { display: block; inline-size: 100%; block-size: 10mm; }');
  });
});

const tillCss = () => readFileSync(new URL('../pos.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('the till at 1280×720 (2.1)', () => {
  const css = tillCss();

  it('leaves the page no taller than the window: under it only what the register left', () => {
    // 32 px of page under a till that left 12: always a scrollbar, whose width took the till under its three columns
    const left = /- bottom - (\d+)\);/.exec(tillPart('Register.tsx'))?.[1];
    expect(left).toBe('12');
    expect(css).toContain(`@media screen { .content:has(.pos-v2 .pos-body[style]) { padding-block-end: ${left}px; } }`);
  });

  it('gives the payment the whole height of its column where the items go under the basket, so they never cover its buttons', () => {
    const two = '@container (max-width: 1150px) { .pos-v2 .pos-body[style] > .pos-pay-panel { grid-column: 2; grid-row: 1 / -1; } .pos-v2 .pos-body[style] > .pos-items { grid-column: 1; } }';
    const one = '@container (max-width: 760px) { .pos-v2 .pos-body[style] > :is(.pos-pay-panel, .pos-items) { grid-column: auto; grid-row: auto; } }';
    expect(css).toContain(two);
    // one column again on a narrower till: after the rule it takes back
    expect(css.indexOf(one)).toBeGreaterThan(css.indexOf(two));
    // the two rows it spans are named, and the three columns still begin at the same width
    expect(css).toContain('@container (max-width: 1150px) { .pos-v2 .pos-body[style] { grid-template-rows: minmax(0, 3fr) minmax(0, 2fr); } }');
    expect(css).toContain('@container (max-width: 1150px) { .pos-v2 .pos-body { grid-template-columns: minmax(0, 1fr) minmax(310px, 370px); }');
  });
});
