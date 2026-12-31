import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Lang } from '@qasa/core';
import { DataContext } from './components.tsx';
import { DAY_CLOSE_TEXT } from './i18n/day-close.ts';
import { I18nContext, makeI18n, type Key } from './i18n.ts';
import type { InvoiceSummary } from './api.ts';
import type { NavViewer } from './nav.ts';
import type { BriefView, DashboardView, DayCloseView } from './industry/brief-api.ts';
import { Brief, briefText } from './pages/Brief.tsx';
import { Clothing } from './pages/Clothing.tsx';
import { DayClose } from './pages/DayClose.tsx';
import { Home } from './pages/Home.tsx';
import { MoreReports } from './pages/MoreReports.tsx';
import { InvoicesTable } from './pages/Parties.tsx';

// "Blind close": the server sends a cashier the sales figures as zeros and says so (`blind`). The pages show a dash and
// why, never the zeros: a cashier who sold all morning must not read that nothing was sold, nor send it to the owner.

/** What the server has answered, by the name of the call; anything else never answers. */
const { now, answering } = vi.hoisted(() => {
  const now = { answers: {} as Record<string, unknown> };
  const answering = () => new Proxy({}, {
    get: (_, name: string) => () => (name in now.answers ? Object.assign(Promise.resolve(now.answers[name]), { answer: now.answers[name] }) : new Promise(() => {}))
  });
  return { now, answering };
});
vi.mock('./api.ts', async (importOriginal) => ({ ...(await importOriginal<typeof import('./api.ts')>()), api: answering() }));
vi.mock('./industry/brief-api.ts', async (importOriginal) => ({ ...(await importOriginal<typeof import('./industry/brief-api.ts')>()), briefApi: answering(), dayCloseApi: answering() }));
vi.mock('./industry/clothing-api.ts', async (importOriginal) => ({ ...(await importOriginal<typeof import('./industry/clothing-api.ts')>()), clothingApi: answering() }));
vi.mock('./components.tsx', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./components.tsx')>()),
  useLoad: (load: () => Promise<unknown>) => {
    let data: unknown = null;
    try {
      const asked = load() as Promise<unknown> & { answer?: unknown };
      void Promise.resolve(asked).catch(() => {});
      if (asked && 'answer' in asked) data = asked.answer;
    } catch { /* a call that cannot be made here: not loaded */ }
    return { data, error: null, loading: data === null, reload: () => {} };
  }
}));

const LANGS: Lang[] = ['ar', 'en', 'ku'];
const i18nOf = (lang: Lang) => makeI18n(lang, 'western', () => {}, () => {});
const i18n = i18nOf('en');
const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
const t = (key: Key) => esc(i18n.t(key));
const render = (node: ReactNode, lang: Lang = 'en') => renderToStaticMarkup(
  <I18nContext.Provider value={i18nOf(lang)}>
    <DataContext.Provider value={{
      accounts: [], settings: null, plan: null, online: true, reloadAccounts: async () => {}, reloadSettings: async () => {}, reloadPlan: async () => {},
      seesBooks: false, seesCost: false, companyBooks: false, permissions: ['pos', 'sales']
    } as never}>
      {node}
    </DataContext.Provider>
  </I18nContext.Provider>
);
/** An amount of nothing, as a page prints it (not the end of 120,000 IQD). */
const ZERO = /(?<![\d,])0 IQD/;
const names = (en: string) => ({ ar: en, en, ku: en });
const raz: NavViewer = { admin: false, permissions: ['pos', 'sales'], businessTypes: [], noBooks: true };

beforeEach(() => { now.answers = {}; });

it('has both notes in the three languages, each its own words', () => {
  for (const key of ['dc_blindNote', 'dc_blindSales'] as const) {
    expect(new Set(DAY_CLOSE_TEXT[key]).size).toBe(3);
    for (const lang of LANGS) expect(i18nOf(lang).t(key)).toBe(DAY_CLOSE_TEXT[key][LANGS.indexOf(lang)]);
  }
});

describe('the home page of a cashier who closes blind', () => {
  const months = [{ month: '2026-11', sales: 0 }, { month: '2026-12', sales: 0 }];
  const dashboard = (extra: Partial<DashboardView> = {}): DashboardView => ({ date: '2026-12-28', salesMonth: 0, salesLastMonth: 0, receivables: 310_000, payables: 0, months, ...extra });
  const home = () => render(<Home viewer={raz} user="Raz" favourites={[]} />);

  it('shows a dash and why in place of the month\'s sales, and no empty chart', () => {
    now.answers = { dashboard: dashboard({ blind: true }), invoices: [], parties: [] };
    const page = home();
    expect(page).toContain(t('salesThisMonth'));
    expect(page).toContain(t('dc_blindSales'));
    expect(page).toContain('310,000');
    expect(page).not.toMatch(ZERO);
    expect(page).not.toContain(t('br_salesSixMonths'));
    // a month without sales, for anyone else, is a zero and a chart as before
    now.answers = { dashboard: dashboard(), invoices: [], parties: [] };
    const plain = home();
    expect(plain).toMatch(ZERO);
    expect(plain).toContain(t('br_salesSixMonths'));
    expect(plain).not.toContain(t('dc_blindSales'));
  });

  it('says the same before the dashboard has loaded, from the list of invoices', () => {
    now.answers = { invoices: [{ id: 'v1', kind: 'sale', baseTotal: 0, total: 0, blind: true }], parties: [] };
    expect(home()).toContain(t('dc_blindSales'));
    now.answers = { invoices: [{ id: 'v1', kind: 'sale', baseTotal: 70_000, total: 70_000 }], parties: [] };
    expect(home()).toContain('70,000');
  });
});

describe('the Daily Brief of a cashier who closes blind', () => {
  const brief = (extra: Partial<BriefView> = {}): BriefView => ({
    date: '2026-12-28', company: names('Mer Store'), sales: { today: 0, invoices: 0, sameDayLastWeek: 0, month: 0 },
    topItems: [], lateCustomers: [], receivables: 310_000, installments: { overdue: [], dueTomorrow: [], overdueTotal: { IQD: 0, USD: 0 } },
    lowStock: [], approvals: { waitingCheck: 0, waitingApproval: 0 }, ownerPhone: '', ...extra
  });

  it('shows dashes for the sales and says why, and keeps what customers owe', () => {
    now.answers = { brief: brief({ blind: true }) };
    const page = render(<Brief />);
    // under today's sales, and in place of "all clear" under the best sellers
    expect(page.split(t('dc_blindSales')).length - 1).toBe(2);
    expect(page).toContain('310,000');
    expect(page).not.toMatch(ZERO);
    expect(page).not.toContain(t('br_invoicesCount').replace('{n}', '0'));
    now.answers = { brief: brief() };
    expect(render(<Brief />)).toMatch(ZERO);
  });

  it('never tells the owner on WhatsApp that nothing was sold', () => {
    for (const lang of LANGS) {
      const m = i18nOf(lang);
      const text = briefText(m, brief({ blind: true }));
      expect(text).toContain(`${m.t('br_salesToday')}: — (${m.t('dc_blindSales')})`);
      expect(text).toContain(`${m.t('br_salesMonth')}: —`);
      expect(text).not.toContain(`: ${m.money(0, 'IQD')}`);
    }
    expect(briefText(i18n, brief())).toContain(`${i18n.t('br_salesToday')}: ${i18n.money(0, 'IQD')}`);
  });
});

describe('the list of invoices of someone who closes blind', () => {
  const invoice = (extra: object) => ({
    id: 'i1', kind: 'sale', status: 'posted', number: 'INV-1', date: '2026-12-28', partyId: 'p', partyCode: 'C1', partyName: 'Las', warehouseId: 'w', currency: 'IQD', rateX100: 100,
    payment: 'credit', cashAccountCode: null, notes: '', returnOf: null, createdBy: 'Raz', createdAt: '', subtotal: 0, discount: 0, total: 0, baseTotal: 0, ...extra
  } as unknown as InvoiceSummary);

  it('has a dash for each total and one note, not a list of zeros', () => {
    const page = render(<InvoicesTable invoices={[invoice({ blind: true }), invoice({ id: 'i2', number: 'INV-2', blind: true })]} />);
    expect(page).not.toMatch(ZERO);
    expect(page.split('<td class="amount">—</td>').length - 1).toBe(2);
    expect(page.split(t('dc_blindSales')).length - 1).toBe(1);
    const plain = render(<InvoicesTable invoices={[invoice({ total: 70_000 }), invoice({ id: 'i2', total: 0 })]} />);
    expect(plain).toContain('70,000');
    expect(plain).toMatch(ZERO);
    expect(plain).not.toContain(t('dc_blindSales'));
  });
});

describe('the end-of-day close of a cashier who closes blind', () => {
  const register = (extra: object): DayCloseView['registers'][number] => ({
    shiftId: 's1', number: 'POS-2026-0009', register: 'Counter 1', openedBy: 'Raz', status: 'open', openedAt: '2026-12-28T05:00:00Z', closedAt: null,
    sales: { IQD: 0, USD: 0 }, count: 1, expected: { IQD: 0, USD: 0 }, counted: null, difference: null, ...extra
  });
  const day = (registers: DayCloseView['registers'], net = 0): DayCloseView => ({
    date: '2026-12-28', company: names('Mer Store'), sales: { gross: net, invoices: net ? 2 : 0, returns: 0, returnsCount: 0, net }, methods: [], refunds: [], registers, drawers: null,
    debts: { collected: 12_000, collectedRows: [{ partyId: 'p', code: 'C1', name: 'Las', amount: 12_000 }], added: 0, addedRows: [] }, lowStock: { count: 0, top: [] }, topItems: [], ownerPhone: ''
  });
  const closed = { shiftId: 's0', number: 'POS-2026-0008', status: 'closed', sales: { IQD: 60_000, USD: 0 }, expected: { IQD: 85_000, USD: 0 }, counted: { IQD: 85_000, USD: 0 }, difference: { IQD: 0, USD: 0 } };

  it('shows the open register without its figures, and says so once', () => {
    for (const lang of LANGS) {
      now.answers = { get: day([register({ blind: true })]) };
      const page = render(<DayClose />, lang);
      expect(page.split(esc(i18nOf(lang).t('dc_blindNote'))).length - 1).toBe(1);
      expect(page).not.toMatch(new RegExp(`(?<![\\d,])${i18nOf(lang).money(0, 'IQD')}`));
      expect(page).toContain('12,000');
    }
  });

  it('keeps the figures of the shift they closed before', () => {
    now.answers = { get: day([register(closed), register({ blind: true })], 60_000) };
    const page = render(<DayClose />);
    expect(page).toContain('60,000');
    expect(page).toContain('85,000');
    expect(page).toContain(t('dc_blindNote'));
  });

  it('is as before for an open register whose figures were sent', () => {
    now.answers = { get: day([register({ expected: { IQD: 25_000, USD: 0 } })]) };
    const page = render(<DayClose />);
    expect(page).toContain('25,000');
    expect(page).toMatch(ZERO);
    expect(page).not.toContain(t('dc_blindNote'));
  });
});

describe('the sales reports of someone who closes blind', () => {
  it('say the amounts are hidden, not that there is no data', () => {
    const period = { from: '2026-12-01', to: '2026-12-28', rows: [] };
    const figures = { qtyMilli: 0, sales: 0 };
    for (const [tab, name, answer] of [
      ['sales-items', 'salesByItem', period], ['sales-categories', 'salesByGroup', { ...period, by: 'category', total: figures }], ['sales-customers', 'salesByCustomer', period]
    ] as const) {
      now.answers = { [name]: { ...answer, blind: true } };
      const page = render(<MoreReports tab={tab as never} />);
      expect(page, tab).toContain(t('dc_blindSales'));
      expect(page, tab).not.toContain(t('noData'));
      now.answers = { [name]: answer };
      expect(render(<MoreReports tab={tab as never} />), tab).toContain(t('noData'));
    }
  });

  it('and so does the clothing report by model, size and colour', () => {
    const report = { from: '2026-12-01', to: '2026-12-28', models: [], sizes: [], colors: [] };
    now.answers = { report: { ...report, blind: true } };
    const page = render(<Clothing tab="reports" canEdit={false} />);
    expect(page).toContain(t('dc_blindSales'));
    expect(page).not.toContain(t('cw_bestSizes'));
    now.answers = { report };
    expect(render(<Clothing tab="reports" canEdit={false} />)).toContain(t('cw_bestSizes'));
  });
});
