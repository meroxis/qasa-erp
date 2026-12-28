import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BRIEF_TEXT } from '../../web/src/i18n/brief';
import { DAY_CLOSE_TEXT } from '../../web/src/i18n/day-close';
import type { Statement } from '../src/api';
import { KEYS, LANGS, ONE_EN, onePhone, translate, type Key } from '../src/i18n';
import { statementHtml } from '../src/staff/pdf';

// 1.3: what the screens say is read whole, in the right order, and where the person is looking
const root = join(__dirname, '..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');
const ui = read('src/ui.tsx');
const part = (name: string) => {
  const from = ui.indexOf(`export function ${name}`);
  expect(from, name).toBeGreaterThan(-1);
  const to = ui.indexOf('\nexport function ', from + 1);
  return ui.slice(from, to < 0 ? undefined : to);
};
const sources = ['App.tsx', ...readdirSync(join(root, 'src'), { recursive: true }).map((f) => `src/${String(f).replace(/\\/g, '/')}`).filter((f) => f.endsWith('.tsx'))];

describe('no word goes missing', () => {
  it('what is chosen by its words wraps and grows instead of being cut (two bank accounts differed in the last word only)', () => {
    for (const control of ['Chip', 'Segmented', 'Button']) expect(part(control), control).not.toMatch(/numberOfLines|\bheight: /);
    expect(part('Chip')).toContain("maxWidth: '100%'");
    expect(part('Txt')).toContain("overflow: 'visible'");
  });

  it('a title has room for a long name, in the header and in a list', () => {
    expect(part('Screen')).toMatch(/numberOfLines=\{large \? 2 : 4\} accessibilityRole="header"/);
    expect(part('ListItem')).toMatch(/numberOfLines=\{3\}>\{title\}/);
  });

  it('a phone number is not broken over two lines', () => {
    expect(onePhone(' 0750 445  1290 ')).toBe('0750\u00A0445\u00A01290');
    expect(read('src/screens/customers.tsx')).not.toMatch(/\[c\.code, c\.phone\]/);
  });

  it('nor a document\'s number in the PDF of a statement', () => {
    const s: Statement = {
      party: { id: 'c-1', code: 'C0001', name: 'Mer', phone: '', type: 'customer', active: true }, from: null, to: '2026-12-28', currency: null,
      opening: 0, totalDebit: 5_000, totalCredit: 0, closing: 5_000,
      lines: [{ entryId: 'e1', invoiceId: 'inv-1', number: 'INV-2026-0002', date: '2026-12-01', description: 'Sale INV-2026-0002 <b>', debit: 5_000, credit: 0, balance: 5_000, currency: 'IQD', amount: 5_000 }]
    };
    for (const lang of LANGS) {
      const html = statementHtml(lang, { company: 'Mer Store', profile: null, design: null }, s, { from: null, to: '2026-12-28' });
      expect(html).toContain('<td class="whole"><bdi>INV-2026-0002</bdi></td>');
      expect(html).toContain('<td>Sale <span class="whole">INV-2026-0002</span> &lt;b&gt;</td>');
      expect(html).toContain('.whole{white-space:nowrap;}');
    }
  });
});

it('a medicine keeps its whole name where stock is moved or received: its number and its bin stand under it', () => {
  const line = read('src/screens/staff/transfer.tsx').match(/export function StockLineRow[\s\S]*?\n\}/)![0];
  expect(line).toContain('<Txt v="bodyStrong">{nameIn(lang, line.item.name)}</Txt>');
  expect(line).not.toMatch(/numberOfLines|<ListItem/);
});

describe('what became of a receipt or an expense', () => {
  it('is said above the scrolling part, never at the end of the form or behind the keyboard', () => {
    const screen = part('Screen');
    const [bar, notice, keyboard] = ['<ConnectionBar />', '{notice ? ', '<KeyboardAvoidingView'].map((s) => screen.indexOf(s));
    expect(bar).toBeGreaterThan(-1);
    expect(notice).toBeGreaterThan(bar!);
    expect(keyboard).toBeGreaterThan(notice!);
    for (const file of ['src/screens/customers.tsx', 'src/screens/staff/expense.tsx']) expect(read(file), file).toContain('Keyboard.dismiss()');
  });
  it('and so is what became of anything else sent, on every screen that sends', () => {
    // a sale without its customer, or a new item that couldn't be saved, was said where the page wasn't looking
    const sending = sources.filter((f) => /= useSending(<[^>]*>)?\(/.test(read(f)));
    expect(sending.length).toBeGreaterThan(8);
    for (const file of sending) {
      const text = read(file);
      expect(text.match(/\] = useNotice\(\)/g)?.length ?? 0, file).toBe(text.match(/ notice=\{message\}/g) ? new Set(text.match(/export function \w+Screen[\s\S]*?(?=export function|$)/g)!.filter((s) => s.includes(' notice={message}'))).size : 0);
      expect(text, file).not.toMatch(/<Banner kind=\{message\.kind\}/);
      if (!file.endsWith('tables.tsx')) expect(text, file).toContain('notice={message}');
    }
    expect(read('src/screens/staff/tables.tsx')).toContain("notice={error ? { kind: 'bad', text: why(error) }");
  });
  it('and is said over the open screen when its own was left meanwhile', () => {
    const hook = part('useNotice');
    expect(hook).toMatch(/if \(shown\.current\) setNotice\(n\);\s+else if \(n\) toast\(n\.text/);
    // nobody who left is taken along to where the answer leads
    for (const [file, moves] of [['src/screens/items.tsx', "if (shown.current) nav({ type: 'replace'"], ['src/screens/owner/approvals.tsx', 'if (shown.current) back();'], ['src/screens/staff/tables.tsx', "if (shown.current) go({ name: 'tableOrder'"]] as const) expect(read(file), file).toContain(moves);
  });
  it('the short message stands above the keyboard, and long enough to be read', () => {
    const app = read('App.tsx');
    expect(app).toContain('bottom: insets.bottom + (keyboard ? keyboard + space.s :');
    expect(app).toContain('Math.min(9000, Math.max(2500, toastText.text.length * 55))');
  });
  it('and the debt is read again once the office has the receipt', () => {
    expect(read('src/screens/customers.tsx')).toContain("if (result !== 'queued') load.reload();");
  });
});

describe('a field on a screen read from the right', () => {
  it('lets the page scroll again once the keyboard is closed', () => {
    const field = part('Field');
    expect(field).toContain("Keyboard.addListener('keyboardDidHide', () => { if (open) field.current?.blur(); })");
    expect(field).toContain("pointerEvents={rtl && !typing ? 'box-only' : 'box-none'}");
  });
});

describe('an invoice on the screen adds up', () => {
  it('names the subtotal and the discount when there is one', () => {
    const text = read('src/screens/staff/invoices.tsx');
    expect(text).toMatch(/inv\.discount > 0 && <Row label=\{t\('pdfSubtotal'\)\} value=\{m\(inv\.subtotal\)\}/);
    expect(text).toMatch(/inv\.discount > 0 && <Row label=\{t\('pdfDiscount'\)\} value=\{m\(inv\.discount\)\}/);
  });
});

describe('a shape that has its colour only sometimes', () => {
  // a see-through box is left out of the native page; one that comes back is made from what changed alone, its colour,
  // and loses its round corners (the highlight of the chosen tab)
  it('is kept in the native page', () => {
    const boxes = sources.flatMap((f) => [...read(f).matchAll(/<View\b(?:[^<>]|=>)*>/g)].map((m) => ({ f, box: m[0] })))
      .filter(({ box }) => /borderRadius/.test(box) && /backgroundColor: [^,}]*\?[^,}]*'transparent'/.test(box));
    expect(boxes.length).toBeGreaterThan(0);
    for (const { f, box } of boxes) expect(/collapsable=\{false\}|borderWidth/.test(box), `${f}: ${box}`).toBe(true);
  });
});

describe('the words', () => {
  it('a Kurdish or Arabic text that begins with a Latin word begins with a right-to-left mark, else its line is laid out left to right', () => {
    for (const key of KEYS) {
      for (const lang of ['ar', 'ku'] as const) {
        const text = translate(lang, key).replace(/\{\w+\}/g, '');
        // (names and signs that are Latin throughout: FIB, $, 0750 …)
        if (!/[\u0600-\u06FF]/.test(text)) continue;
        expect(/^[^\u0600-\u06FF\u200F]*[A-Za-z]/.test(text), `${key} ${lang}: ${text}`).toBe(false);
      }
    }
    expect(translate('ku', 'pinSet')).toBe('\u200FPIN دانرا');
  });

  it('English says one of a thing as one', () => {
    expect(translate('en', 'linesN', { n: 1 })).toBe('1 line');
    expect(translate('en', 'linesN', { n: 2 })).toBe('2 lines');
    expect(translate('en', 'linesN', { n: 0 })).toBe('0 lines');
    expect(translate('en', 'linesN', { n: 21 })).toBe('21 lines');
    expect(translate('en', 'invoicesN', { n: 1 })).toBe('1 invoice');
    expect(translate('en', 'lockWait', { s: 1 })).toBe('Too many tries. Try again in 1 second.');
    expect(translate('en', 'mvConfirm', { n: 1, f: 'Main', t: 'Shop' })).toBe('Move 1 line from Main to Shop?');
    expect(translate('ar', 'linesN', { n: 1 })).toBe('1 سطر');
    expect(translate('ku', 'linesN', { n: 1 })).toBe('1 دێڕ');
    const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const [key, one] of Object.entries(ONE_EN) as [Key, string][]) {
      expect(vars(one), key).toEqual(vars(translate('en', key)));
      expect(one, key).not.toBe(translate('en', key));
      expect(one, key).not.toMatch(/\{[nsd]\} (lines|invoices|days|items|receipts|expenses|guests|seconds)\b/);
    }
  });

  it('the money at hand and the end of day are called as on the PC', () => {
    const same: [Key, readonly string[]][] = [
      ['cashTotal', BRIEF_TEXT.br_cashNow], ['dayTitle', DAY_CLOSE_TEXT.dc_title], ['dayNet', DAY_CLOSE_TEXT.dc_netSales], ['dayRegisters', DAY_CLOSE_TEXT.dc_registers],
      ['dayNoRegisters', DAY_CLOSE_TEXT.dc_noRegisters], ['dayByMethod', DAY_CLOSE_TEXT.dc_byMethod], ['dayDebtsCollected', DAY_CLOSE_TEXT.dc_debtsCollected],
      ['dayDebtsNew', DAY_CLOSE_TEXT.dc_debtsNew], ['dayLowStock', DAY_CLOSE_TEXT.dc_lowStockCount], ['dayShort', DAY_CLOSE_TEXT.dc_short], ['dayOver', DAY_CLOSE_TEXT.dc_over],
      ['dayMatches', DAY_CLOSE_TEXT.dc_balanced]
    ];
    for (const [key, pc] of same) expect(LANGS.map((l) => translate(l, key)), key).toEqual([...pc]);
  });
});
