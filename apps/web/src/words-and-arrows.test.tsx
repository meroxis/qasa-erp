import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { DataContext } from './components.tsx';
import { I18nContext, makeI18n } from './i18n.ts';
import { ChequeDetail } from './pages/Banking.tsx';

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
