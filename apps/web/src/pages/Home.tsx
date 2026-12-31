import { useEffect, useState, type ReactNode } from 'react';
import { BUSINESS_FEATURE, dualLines, lowestPlanWith, todayIso, type DualLine } from '@qasa/core';
import { Amount, DualRateHint, dualLineText, dualRateTitle, OwedTotal, useAmountText, useDual } from '../Amount.tsx';
import { oweLines } from '../industry/parties-api.ts';
import { api } from '../api.ts';
import { ErrorBox, Icon, StatusChip, useData, useLoad } from '../components.tsx';
import { useI18n } from '../i18n.ts';
import { href } from '../router.ts';
import { EntriesTable } from './Entries.tsx';
import { briefApi, type DashboardView } from '../industry/brief-api.ts';
import { ChequesHomeNote } from '../industry/ChequesAhead.tsx';
import { ReorderHomeNote } from '../industry/ReorderList.tsx';
import { RenewalBanner } from '../industry/RenewalBanner.tsx';
import { TrialEndBanner } from '../industry/TrialEndBanner.tsx';
import { PreviousServerHomeNotice } from '../industry/PreviousServerNotice.tsx';
import { WebhookNotice } from '../industry/WebhookNotice.tsx';
import type { I18n, Key } from '../i18n.ts';
import { QuickVoucherButton } from '../industry/QuickVoucher.tsx';
import { mayQuickVoucher } from '../industry/quick-voucher.ts';
import { NAV, navLabel, pageOpen, pageTone, toggleFavourite, visibleItems, type NavItem, type NavViewer } from '../nav.ts';
import { may } from '../may.ts';
import { groupTone, type Tone } from '../tones.ts';
import { planShort } from '../plan-needed.ts';

export function Home({ viewer, user, favourites }: { viewer: NavViewer; user: string; favourites: string[] }) {
  const i18n = useI18n();
  const { t } = i18n;
  const { accounts, settings, plan, reloadPlan, companyBooks, seesBooks } = useData();
  // the trial balance and the final accounts are the company's books: no link for someone limited to branches
  const books = companyBooks !== false;
  // this month's invoice count feeds the "growing" note
  useEffect(() => { void reloadPlan(); }, [reloadPlan]);
  // 1.4: the journal and the accounts' balances are not sent to someone who may not read the books (a cashier): no
  // vouchers on their home page, and no cash tile made from a balance
  const journal = seesBooks !== false;
  const { data: entries, error } = useLoad(() => (journal ? api.entries() : Promise.resolve([])), [journal]);
  const month = todayIso().slice(0, 7);
  const sales = useLoad(() => api.invoices({ kind: 'sale', status: 'posted', from: `${month}-01` }), [month]);
  const salesTotal = (sales.data ?? []).reduce((s, v) => s + v.baseTotal, 0);
  // someone who closes blind is sent no sales figures: a dash and why, never zero
  const blindSales = { label: t('salesThisMonth'), value: '—', link: 'sales', icon: 'trend', tone: pageTone('invoices'), sub: t('dc_blindSales') };
  const parties = useLoad(() => api.parties(), []);
  const owed = (type: 'customer' | 'supplier') => (parties.data ?? []).filter((p) => p.type === type).reduce((sum, p) => sum + p.balance, 0);
  // the same in each currency's real money (each party's lines as on the customers' list, an advance taken off), so a
  // dollar debt is converted once, at the day's rate, and not first at its book rate
  const owedMoney = (type: 'customer' | 'supplier') => {
    const m = { IQD: 0, USD: 0 };
    for (const p of parties.data ?? []) {
      if (p.type !== type) continue;
      for (const l of oweLines(p)) m[l.currency] += l.side === 'owes' ? l.amount : -l.amount;
    }
    return m;
  };
  const cash = accounts.find((a) => a.code === '18')?.balance ?? 0;
  const count = (fn: (e: NonNullable<typeof entries>[number]) => boolean) => (entries ?? []).filter(fn).length;
  // buttons and tiles only for what this person may do or open (may.ts, nav.ts): the server refuses the rest
  const can = (action: Parameters<typeof may>[1]) => viewer.admin || may(viewer.permissions, action);
  const suppliers = pageOpen('suppliers', undefined, viewer);
  const noCompany = settings && !settings.companyName.ar && !settings.companyName.en && !settings.companyName.ku;

  // the owner's dashboard (aged balances, cash in each currency, this month's profit); the simpler tiles until it loads
  const dash = useLoad(() => briefApi.dashboard(), []);
  const d = dash.data;
  // (the dashboard's figures are as of the server's day, d.date: their ≈ at that day's rate, not the browser's today)
  const tiles = (d ? [
    d.blind ? blindSales : { label: t('salesThisMonth'), value: <Amount value={d.salesMonth} date={d.date} />, link: 'sales', icon: 'trend', tone: pageTone('invoices'), sub: trendText(i18n, d.salesMonth, d.salesLastMonth) },
    // (the safes and banks hold real dollars too: shown as they are, and the whole in the other currency)
    ...(d.cash ? [{ label: t('cashAndBanks'), value: <Amount value={d.cash.total} date={d.date} />, icon: 'wallet', tone: pageTone('bk_title'), link: 'brief' }] : []),
    ...(d.profitMonth ? [{ label: t('br_profitMonth'), value: <Amount value={d.profitMonth.profit} date={d.date} />, icon: 'chart', tone: pageTone('finalAccounts'), ...(books ? { link: 'final-accounts' } : {}), loss: d.profitMonth.profit < 0 }] : []),
    // (what is owed: the real dinars and dollars, the book-rate total with dinar only, as before)
    { label: t('receivables'), value: <OwedTotal owed={d.receivablesOwed} book={d.receivables} date={d.date} />, link: 'reports-more/aging', icon: 'contact', tone: pageTone('customers') },
    // (the ageing of what the company owes is a report of its books: without them the tile opens the suppliers list)
    ...(suppliers ? [{ label: t('payables'), value: <OwedTotal owed={d.payablesOwed} book={d.payables} date={d.date} />, link: journal ? 'reports-more/supplier-aging' : 'suppliers', icon: 'truck', tone: pageTone('suppliers') }] : [])
  ] : [
    ...(journal ? [{ label: t('cashAndBanks'), value: <Amount value={cash} />, icon: 'wallet', tone: pageTone('bk_title') }] : []),
    (sales.data ?? []).some((v) => v.blind) ? blindSales : { label: t('salesThisMonth'), value: <Amount value={salesTotal} />, link: 'sales', icon: 'trend', tone: pageTone('invoices') },
    { label: t('receivables'), value: <OwedTotal owed={owedMoney('customer')} book={owed('customer')} />, link: 'customers', icon: 'contact', tone: pageTone('customers') },
    ...(suppliers ? [{ label: t('payables'), value: <OwedTotal owed={owedMoney('supplier')} book={owed('supplier')} />, link: 'suppliers', icon: 'truck', tone: pageTone('suppliers') }] : [])
  ]) as { label: string; value: ReactNode; link?: string; icon: string; tone: Tone; sub?: string; loss?: boolean }[];
  // the Iraqi approval chain at a glance: prepared → checked → approved
  const flow = [
    { status: 'draft', label: t('waitingCheck'), value: count((e) => e.status === 'draft') },
    { status: 'checked', label: t('waitingApproval'), value: count((e) => e.status === 'checked') },
    { status: 'approved', label: t('postedThisMonth'), value: count((e) => e.status === 'approved' && e.date.startsWith(month)) }
  ] as const;

  return (
    <div className="stack">
      {noCompany && can('companyDetails') && (
        <div className="alert info">{t('setupCompany')} <a href={href('settings/company')}>{t('settings')}</a></div>
      )}
      {plan?.license?.state === 'expired' && plan.license.expires && (
        <div className="alert bad plan-banner">
          <span>{t('expiredNote', { p: t(`plan_${plan.license.plan}`), d: i18n.date(plan.license.expires) })}</span>
          <a href={href('plans')}>{t('planLicense')}</a>
        </div>
      )}
      <PreviousServerHomeNotice admin={viewer.admin} />
      <WebhookNotice admin={viewer.admin} />
      <RenewalBanner admin={viewer.admin} />
      <TrialEndBanner admin={viewer.admin} />
      {plan?.nudge && (
        <div className="alert info plan-banner">
          <strong>{t('nudgeTitle')}</strong>
          <span>{t('nudgeText', { n: plan.usage.salesThisMonth, p: planShort(lowestPlanWith('officeNetwork'), i18n) })}</span>
          <a href={href('plans')}>{t('seePlans')}</a>
        </div>
      )}
      <nav className="cmdbar no-print" aria-label={t('quickActions')}>
        {can('sale') && <a className="btn primary" href={href('new-invoice/sale')}><Icon name="invoice" size={16} />{t('newSale')}</a>}
        {can('purchase') && <a className="btn" href={href('new-invoice/purchase')}><Icon name="cart" size={16} />{t('newPurchase')}</a>}
        {(can('sale') || can('purchase')) && <span className="sep" />}
        {/* 1.4: someone who does not keep the books takes money with "Receive payment" and reads the vouchers they made */}
        {can('voucher') ? (
          <>
            <a className="btn" href={href('new/receipt')}><Icon name="plus" size={16} />{t('newReceipt')}</a>
            <a className="btn" href={href('new/payment')}><Icon name="plus" size={16} tone="amber" />{t('newPayment')}</a>
            <a className="btn" href={href('new/journal')}><Icon name="plus" size={16} tone="violet" />{t('newJournal')}</a>
          </>
        ) : (
          // (each shows only to someone who may: sales people receive, purchasing pays)
          <>
            <QuickVoucherButton kind="receipt" />
            <QuickVoucherButton kind="payment" />
            {!journal && mayQuickVoucher('receipt', viewer.permissions) && <a className="btn" href={href('entries')}><Icon name="receipt" size={16} />{t('s14_myVouchers')}</a>}
          </>
        )}
        {journal && can('voucher') && <a className="btn" href={href('expenses')}><Icon name="wallet" size={16} />{t('br_newExpense')}</a>}
        {books && <a className="btn" style={{ marginInlineStart: 'auto' }} href={href('trial-balance')}><Icon name="chart" size={16} />{t('trialBalance')}</a>}
      </nav>
      <ChequesHomeNote counts={d?.cheques} />
      <ReorderHomeNote />
      {d && (
        <a href={href('brief')} className="card pad no-print" style={{ display: 'flex', alignItems: 'center', gap: 14, textDecoration: 'none', color: 'inherit', borderInlineStart: '4px solid var(--accent, #1D5FD1)' }}>
          <span className="ico" style={{ display: 'grid', placeItems: 'center', width: 44, height: 44, borderRadius: 12, background: 'var(--accent-soft, #E8F0FD)', color: 'var(--accent, #1D5FD1)' }}><Icon name="star" size={22} /></span>
          <span style={{ flex: 1 }}>
            <strong style={{ display: 'block', fontSize: 16 }}>{t('br_title')}</strong>
            <span className="small muted">{t('br_teaser')}</span>
          </span>
          <Icon name="chevron" size={18} />
        </a>
      )}
      <div className={(d ? 'grid-3' : 'grid-4') + ' kpi-grid'} style={d ? { gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' } : undefined}>
        {tiles.map((tile) => (
          <div key={tile.label} className="card pad tile">
            <div className="label"><span className="ico" data-tone={tile.tone}><Icon name={tile.icon} size={18} tone={tile.tone} /></span>{tile.link ? <a href={href(tile.link)}>{tile.label}</a> : tile.label}</div>
            <div className="value num" style={tile.loss ? { color: 'var(--bad, #A4271A)' } : undefined}>{tile.value}</div>
            {tile.sub && <div className="small muted" style={{ marginTop: 4 }}>{tile.sub}</div>}
          </div>
        ))}
      </div>
      <DualRateHint date={d?.date} />
      <FirstSteps viewer={viewer} />
      <Launcher viewer={viewer} user={user} favourites={favourites} />
      {d && !d.blind && <SalesChart d={d} />}
      {journal && <div className="card flow">
        <div className="flow-title">
          <h2>{t('voucherFlow')}</h2>
          <span className="small muted">{t('role_preparer')} · {t('role_checker')} · {t('role_approver')}</span>
        </div>
        {flow.map((step, i) => (
          <div key={step.status} style={{ display: 'contents' }}>
            {i > 0 && <Icon name="chevron" className="flip" />}
            <a className="step" href={href(`entries/${step.status}`)}>
              <span className="step-top"><span className="value num">{i18n.int(step.value)}</span><StatusChip status={step.status} /></span>
              <span className="label">{step.label}</span>
            </a>
          </div>
        ))}
      </div>}
      <ErrorBox error={error} />
      {journal && <div className="card">
        <div className="card-head">
          <h2>{t('recentEntries')}</h2>
          <span className="spacer" />
          <a className="btn ghost small" href={href('entries')}>{t('viewAll')}</a>
        </div>
        {entries && <EntriesTable entries={entries.slice(0, 10)} />}
      </div>}
    </div>
  );
}

function trendText(i18n: I18n, now: number, before: number): string {
  if (!before) return '';
  const pct = Math.round(((now - before) / Math.abs(before)) * 100);
  return i18n.t('br_vsLastMonth', { p: i18n.ltr(`${pct >= 0 ? '+' : '-'}${i18n.int(Math.abs(pct))}%`) });
}

/**
 * Sales of the last six months as bars, with the month's profit underneath when the answer carries it (it does not for
 * someone who may not see cost and profit: then only the months' names); no chart library.
 */
function SalesChart({ d }: { d: DashboardView }) {
  const i18n = useI18n();
  const { t } = i18n;
  const max = Math.max(1, ...d.months.map((m) => m.sales));
  // Arabic and Kurdish month names come from the app's own list (a browser without Kurdish data would show "Nov")
  const monthName = (ym: string) => (i18n.lang === 'en' ? new Intl.DateTimeFormat('en-GB', { month: 'short' }).format(new Date(ym + '-15T00:00:00')) : i18n.month(ym));
  const showProfit = d.months.some((m) => m.profit !== undefined && m.profit !== null);
  // dinar and dollar: each month's sales also in dollars, at the rate of the month's last day (today's for this month)
  const dual = useDual();
  const amountText = useAmountText();
  // (this month ends on the server's day: the dashboard is as of d.date)
  const monthEnd = (ym: string) => { const end = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).toISOString().slice(0, 10); return end < d.date ? end : d.date; };
  // the bar's label as every amount shows (dualLines): dinars on top, or with "Dollar and dinar" ≈ dollars on top and the
  // dinars small under them; the sign and its place from the same helper as the tiles (dualLineText)
  const labelOf = (m: { month: string; sales: number }) => {
    if (!m.sales) return null;
    const rate = dual.show === 'iqd' ? null : dual.rate(monthEnd(m.month));
    const { first, second } = dualLines({ IQD: m.sales, USD: 0 }, dual.show, rate?.rateX100);
    const short = (l: DualLine) => compactLine(i18n, l);
    return { first: first.map((l) => dualLineText(i18n, l, short)).join(' + '), second: second && rate ? { text: dualLineText(i18n, second, short), title: dualRateTitle(i18n, rate) } : null };
  };
  return (
    <div className="card">
      <div className="card-head"><h2>{t('br_salesSixMonths')}</h2><span className="spacer" /><a className="btn ghost small" href={href('reports-more')}>{t('br_reports')}</a></div>
      <div role="img" aria-label={t('br_salesSixMonths')} style={{ display: 'grid', gridTemplateColumns: `repeat(${d.months.length}, minmax(0, 1fr))`, gap: 12, alignItems: 'end', height: 200, padding: '8px 16px 0' }}>
        {d.months.map((m, n) => {
          const label = labelOf(m);
          return (
          <div key={m.month} title={amountText(m.sales, { date: monthEnd(m.month) })} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', height: '100%', gap: 6 }}>
            <span className="small num" style={{ fontWeight: 600 }}>{label ? label.first : ''}</span>
            {label?.second && <span className="dual-second small num" title={label.second.title}>{label.second.text}</span>}
            <span style={{
              width: '100%', maxWidth: 56, height: `${Math.max(2, (m.sales / max) * 150)}px`, borderRadius: '6px 6px 2px 2px',
              background: n === d.months.length - 1 ? 'var(--accent, #1D5FD1)' : 'var(--accent-soft, #BCD0F5)'
            }} />
          </div>
          );
        })}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${d.months.length}, minmax(0, 1fr))`, gap: 12, padding: '6px 16px 16px', textAlign: 'center' }}>
        {/* (the profit under each month stays in dinars on purpose: a small figure under the axis, read against the
            dinar books; a second converted figure there would crowd the month's name) */}
        {d.months.map((m) => (
          <div key={m.month} className="small">
            <div className="muted">{monthName(m.month)}</div>
            {showProfit && <div className="num" style={{ color: (m.profit ?? 0) < 0 ? 'var(--bad, #A4271A)' : 'var(--ok, #1F7A52)' }} title={t('br_profit')}>{m.profit ? i18n.ltr(i18n.digitsOf(compact(m.profit))) : '—'}</div>}
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * 1,250,000 → 1.25M; 85,000 → 85K; 2,500 → 3K. `oneDecimalUnder10K`: 2,500 → 2.5K, for the chart's dollars, which are
 * smaller numbers than its dinars (the dinar labels keep their rounding).
 */
export function compact(v: number, oneDecimalUnder10K = false): string {
  const a = Math.abs(v);
  const s = a >= 1e9 ? `${+(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `${+(a / 1e6).toFixed(2)}M` : a >= 1e3 ? `${+(a / 1e3).toFixed(oneDecimalUnder10K && a < 1e4 ? 1 : 0)}K` : String(a);
  return (v < 0 ? '-' : '') + s;
}

/** A chart label's figure, short: dinars "1.25M", dollars (whole) "$954" or "$2.5K". */
export function compactLine(i18n: Pick<I18n, 'ltr' | 'digitsOf'>, line: DualLine): string {
  return line.currency === 'USD'
    ? i18n.ltr('$' + i18n.digitsOf(compact(Math.round(line.amount / 100), true)))
    : i18n.ltr(i18n.digitsOf(compact(line.amount)));
}

/** The home screen's big tiles, in sections, from the same list as the menu: only what this person may open and what the
 * company does; ★ pins a page to Favourites at the top of the menu. */
function Launcher({ viewer, user, favourites }: { viewer: NavViewer; user: string; favourites: string[] }) {
  const { t } = useI18n();
  const { plan } = useData();
  const brief = NAV.flatMap((g) => g.items).find((i) => i.key === 'br_title');
  const sections = NAV
    .filter((g) => g.group !== 'gOverview' && g.group !== 'gSystem')
    .map((g) => ({
      group: g.group,
      items: [...(g.group === 'gReports' && brief ? [brief] : []), ...visibleItems(g.items, viewer)].filter((i) => i.tile !== false && i.path !== undefined)
    }))
    .filter((s) => s.items.length);
  return (
    <section className="launcher no-print" aria-label={t('launchTitle')} data-tour="launcher">
      {sections.map((s) => (
        <div key={s.group} className={'launch-section g-' + s.group} data-tone={groupTone(s.group)}>
          <div className="launch-head">
            <span className="launch-bar" aria-hidden="true" />
            <h2>{t(s.group)}</h2>
            {s.group === 'gIndustry' && <span className="launch-note">{t('bizSectionNote')}</span>}
          </div>
          <div className="launch-grid">
            {s.items.map((item) => <LaunchTile key={item.key} item={item} pinned={favourites.includes(item.key)} user={user} pos={viewer.pos !== false && (viewer.admin || viewer.permissions.includes('pos'))} label={t(navLabel(item, viewer))} locked={lockOf(item, plan?.features ?? null)} />)}
          </div>
        </div>
      ))}
    </section>
  );
}

function lockOf(item: NavItem, features: readonly string[] | null): string | null {
  const feature = item.business ? BUSINESS_FEATURE[item.business] : null;
  if (!feature || !features || features.includes(feature)) return null;
  // the smallest plan that has the page (Starter has the industry packs, Business real estate)
  return lowestPlanWith(feature);
}

function LaunchTile({ item, pinned, user, pos, label, locked }: { item: NavItem; pinned: boolean; user: string; pos: boolean; label: string; locked: string | null }) {
  const { t } = useI18n();
  const tone = pageTone(item.key);
  return (
    <div className="launch-tile" data-tone={tone} data-tour={item.key === 'br_title' ? 'brief' : undefined}>
      <a href={href(item.path ?? '')}>
        <span className="launch-ico"><Icon name={item.icon} size={22} tone={tone} /></span>
        <span className="launch-label">{label}</span>
        {locked && <span className="launch-lock">{t(`plan_${locked}` as Key)}</span>}
      </a>
      <button
        type="button" className={'launch-pin' + (pinned ? ' on' : '')} aria-pressed={pinned}
        aria-label={`${t(pinned ? 'pinRemove' : 'pinAdd')}: ${label}`} title={t(pinned ? 'pinRemove' : 'pinAdd')}
        onClick={() => toggleFavourite(user, item.key, pos)}
      >
        <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4l-5.9 3.1 1.2-6.5-4.8-4.6 6.6-.9z" fill={pinned ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" /></svg>
      </button>
    </div>
  );
}

const STEPS_HIDDEN = 'qasa.firstSteps.hidden';

export interface FirstStep { key: Key; hint: Key; done: boolean; link: string; icon: string }

/**
 * The first steps this person can take themselves: each one opens a page that is theirs and ends in an action the
 * server accepts from them (may.ts). The company's details, the import and the users are an admin's; someone who sells
 * adds customers and writes the first invoice; a stock keeper adds items. Nobody is sent to a page that lands back here,
 * and each step is worded for what that person does: "bring in your data, from Excel" is the admin's import; a sales
 * person reads "add your customers", a stock keeper "add your items".
 */
export function firstStepsFor(
  permissions: readonly string[],
  facts: { named: boolean; parties: number; items: number; sales: number; users: number | null; customers?: number }
): FirstStep[] {
  const can = (action: Parameters<typeof may>[1]) => may(permissions, action);
  const steps: FirstStep[] = [];
  if (can('companyDetails')) steps.push({ key: 'fsCompany', hint: 'fsCompanyHint', done: facts.named, link: 'settings/company', icon: 'building' });
  const started = facts.parties > 0 || facts.items > 0;
  if (can('importPage')) steps.push({ key: 'fsImport', hint: 'fsImportHint', done: started, link: 'import', icon: 'upload' });
  else {
    if (can('item')) steps.push({ key: 'fsItems', hint: 'fsItemsHint', done: facts.items > 0, link: 'items', icon: 'box' });
    if (can('customer')) steps.push({ key: 'fsCustomers', hint: 'fsCustomersHint', done: (facts.customers ?? facts.parties) > 0, link: 'customers', icon: 'contact' });
  }
  if (can('sale')) steps.push({ key: 'fsInvoice', hint: 'fsInvoiceHint', done: facts.sales > 0, link: 'new-invoice/sale', icon: 'invoice' });
  if (can('users') && facts.users !== null) steps.push({ key: 'fsUsers', hint: 'fsUsersHint', done: facts.users > 1, link: 'users', icon: 'users' });
  return steps;
}

/** A new company's first steps, worked out from its own books; hidden once done (or when the person hides it). */
function FirstSteps({ viewer }: { viewer: NavViewer }) {
  const i18n = useI18n();
  const { t } = i18n;
  const { settings } = useData();
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(STEPS_HIDDEN) === '1'; } catch { return false; } });
  // yes or no for each, not every item, party and sale (2.0: megabytes at each visit in a big company)
  const facts = useLoad(() => briefApi.firstSteps(), []);
  const users = useLoad(() => (viewer.admin ? api.users() : Promise.resolve(null)), [viewer.admin]);
  if (hidden || !settings || !facts.data) return null;
  const named = !!(settings.companyName.ar || settings.companyName.en || settings.companyName.ku);
  const steps = firstStepsFor(viewer.admin ? ['admin'] : viewer.permissions, {
    named, parties: facts.data.parties, items: facts.data.items, sales: facts.data.sales, users: users.data ? users.data.length : null,
    customers: facts.data.customers
  });
  const done = steps.filter((s) => s.done).length;
  // nothing this person can do (a viewer, an accountant), or all of it done: no card
  if (done === steps.length) return null;
  const hide = () => { try { localStorage.setItem(STEPS_HIDDEN, '1'); } catch { /* not available */ } setHidden(true); };
  return (
    <section className="card pad first-steps no-print" aria-labelledby="first-steps-title">
      <div className="fs-head">
        <h2 id="first-steps-title">{t('fsTitle')}</h2>
        <span className="small muted">{t('fsProgress', { n: i18n.int(done), m: i18n.int(steps.length) })}</span>
        <span className="fs-meter" role="progressbar" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={done}><span style={{ inlineSize: `${(done / steps.length) * 100}%` }} /></span>
        <button type="button" className="btn ghost small" onClick={hide}>{t('fsHide')}</button>
      </div>
      <ol className="fs-steps">
        {steps.map((s) => (
          <li key={s.key} className={s.done ? 'done' : ''}>
            <a href={href(s.link)}>
              <span className="fs-dot" aria-hidden="true">{s.done ? <Icon name="check" size={14} /> : <Icon name={s.icon} size={15} />}</span>
              <span className="fs-text"><strong>{t(s.key)}</strong><span>{t(s.hint)}</span></span>
              <span className="visually-hidden">{s.done ? t('fsDone') : ''}</span>
            </a>
          </li>
        ))}
      </ol>
    </section>
  );
}
