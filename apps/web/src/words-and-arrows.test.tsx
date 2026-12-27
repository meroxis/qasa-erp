import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { DataContext } from './components.tsx';
import { I18nContext, makeI18n } from './i18n.ts';
import type { EntrySummary } from './api.ts';
import { ChequeDetail } from './pages/Banking.tsx';
import { EntriesTable } from './pages/Entries.tsx';
import { CONSIGNMENT_TEXT } from './i18n/consignment.ts';
import { PHONE_TEXT } from './i18n/phone.ts';
import { RELAY_TEXT } from './i18n/relay.ts';
import { WHOLESALE_TEXT } from './i18n/wholesale.ts';

const seen = vi.hoisted(() => ({ cheque: null as unknown }));
vi.mock('./components.tsx', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./components.tsx')>()),
  useLoad: () => ({ data: seen.cheque, error: null, loading: false, reload: () => {} })
}));

const src = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const langs = ['ar', 'en', 'ku'] as const;
const i18n = Object.fromEntries(langs.map((l) => [l, makeI18n(l, 'western', () => {}, () => {})])) as Record<(typeof langs)[number], ReturnType<typeof makeI18n>>;

describe('a cheque’s amount', () => {
  it('names its currency once on the cheque’s page and paper, in dinars and in dollars', () => {
    for (const currency of ['IQD', 'USD'] as const) {
      seen.cheque = {
        id: 'c1', direction: 'received', status: 'in_hand', number: '1001', bank: 'Rafidain', currency, amount: 250000,
        issueDate: '2026-12-01', dueDate: '2026-12-31', party: { id: 'p1', name: 'Mer', phone: null }, actions: [], notes: null,
        entry: null, clearEntry: null, bounceEntry: null, bankAccount: null
      };
      for (const lang of langs) {
        const html = renderToStaticMarkup(
          <I18nContext.Provider value={i18n[lang]}><DataContext.Provider value={{ permissions: [] } as never}><ChequeDetail id="c1" /></DataContext.Provider></I18nContext.Provider>
        );
        expect(html, `${lang} ${currency}`).toContain(`<td class="num"><strong>${i18n[lang].money(250000, currency)}</strong></td>`);
      }
    }
  });

  it('names it once in the dialog of a cheque’s step', () => {
    expect(src('./pages/Banking.tsx')).not.toMatch(/i18n\.money\(([\w.]+)\.amount, \1\.currency\)\}(<\/strong>)? \{\1\.currency\}/);
  });
});

describe('an invoice in the list of vouchers', () => {
  const row = (more: Partial<EntrySummary>) => {
    const entry = {
      id: 'e1', number: 'SAL-1', type: 'sale', status: 'approved', date: '2026-12-20', description: 'Sale', currency: 'IQD', rateX100: 100, party: 'Mer', total: 170_000, baseTotal: 170_000, ...more
    } as unknown as EntrySummary;
    return renderToStaticMarkup(
      <I18nContext.Provider value={i18n.en}><DataContext.Provider value={{ permissions: [], settings: null } as never}><EntriesTable entries={[entry]} /></DataContext.Provider></I18nContext.Provider>
    );
  };

  it('shows what the invoice says, not the sum of its posting with the cost of the goods', () => {
    expect(row({ docTotal: 100_000 })).toContain('100,000');
    expect(row({ docTotal: 100_000 })).not.toContain('170,000');
    expect(row({ docTotal: 580_00, currency: 'USD', total: 900_00 })).toContain(i18n.en.money(580_00, 'USD'));
    // an invoice of nothing (a gift) is 0, not its cost
    expect(row({ docTotal: 0 })).not.toContain('170,000');
  });

  it('shows the voucher\'s own amount where there is no invoice, or an older office PC does not say', () => {
    expect(row({ type: 'receipt', docTotal: null })).toContain('170,000');
    expect(row({})).toContain('170,000');
  });
});

describe('arrows that go back', () => {
  it('point left in English and right in Arabic and Kurdish', () => {
    const css = src('./styles.css');
    // the chevron is drawn pointing right: mirrored, except in the right-to-left languages
    expect(css).toContain(".flip-back { transform: scaleX(-1); }");
    expect(css).toContain("html[dir='rtl'] .flip-back { transform: none; }");
    const back = [
      ['./pages/Banking.tsx', 'bk_backToCheques'], ['./pages/Banking.tsx', 'bk_statements'], ['./pages/Clothing.tsx', 'cw_tabModels'],
      ['./pages/DailySuppliers.tsx', 'mx_dsTitle'], ['./pages/FixedAssets.tsx', 'fa_title'], ['./pages/Restaurant.tsx', 'rs_back']
    ] as const;
    for (const [file, key] of back) expect(src(file), `${file} ${key}`).toMatch(new RegExp(`<Icon name="chevron" size=\\{\\d+\\} className="flip-back" />\\{t\\('${key}'\\)\\}`));
    // the undo arrow is drawn pointing left
    expect(src('./pos/Tiles.tsx')).toContain('<Icon name="undo" size={16} className="flip" tone="grey" />{t(\'cat_back\')}');
  });

  it('point apart on the day before and the day after', () => {
    for (const file of ['./pages/Brief.tsx', './pages/DayClose.tsx']) {
      expect(src(file), file).toContain('aria-label={t(\'br_prevDay\')}><Icon name="chevron" size={16} className="flip-back" />');
      expect(src(file), file).toContain('aria-label={t(\'br_nextDay\')}><Icon name="chevron" size={16} className="flip" />');
    }
  });
});

describe('texts that say what is true', () => {
  it('tell a rep what the phone app does today, and what stays on the page', () => {
    const [ar, en, ku] = WHOLESALE_TEXT.ws_phoneHelp;
    expect(en).toContain('send an order that arrives as a quotation');
    expect(en).toContain('The route, visits, collections, van and handovers to the office are done on this page.');
    // a receipt made on the phone is not a rep's collection and is missing from the handover: the text must not offer it
    expect(ar).toContain('والتحصيلات');
    expect(ku).toContain('کۆکراوەکان');
    expect(`${ar} ${en} ${ku}`).not.toMatch(/receipt voucher|سند قبض|سەنەدی وەرگرتن/);
    expect(`${ar} ${en} ${ku}`).not.toMatch(/released|soon|حين يصدر|قريب|دەردەچێت|بەم زووانە/);
  });

  it('name the Microsoft Store alone as the place to install the other PCs from', () => {
    for (const lang of langs) {
      expect(i18n[lang].t('netSteps'), lang).toContain('Microsoft Store');
      expect(i18n[lang].t('netSteps'), lang).not.toContain('qasaerp.com');
    }
  });
});

describe('Kurdish words', () => {
  it('call a printer چاپکەر in every text of the app\'s main list', () => {
    expect(i18n.ku.t('f_pos')).toContain('چاپکەری وەسڵ');
    expect(src('./i18n.ts')).not.toContain('پرینتەر');
  });

  it('call posting to the books پۆست on the consignment page, never ناردن (send)', () => {
    expect(CONSIGNMENT_TEXT.cg_post).toEqual(['ترحيل', 'Post', 'پۆستکردن']);
  });

  it('call the pairing code کۆدی بەستنەوە everywhere: the office network, the relay, the phones and the connect window', () => {
    const name = 'کۆدی بەستنەوە';
    expect(i18n.ku.t('netCode')).toBe(name);
    expect(PHONE_TEXT.ph_qrLabel[2]).toContain(name);
    expect(RELAY_TEXT.rl_steps[2]).toContain(name);
    const connect = src('../../desktop/src/connect.html');
    expect(connect).toContain(`code: ['رمز الاقتران', 'Pairing code', '${name}']`);
    for (const text of [connect, src('../../desktop/src/texts.ts'), src('./i18n.ts'), src('./i18n/relay.ts')]) expect(text).not.toMatch(/کۆدی (جووتبوون|پەیوەندی)/);
  });
});
