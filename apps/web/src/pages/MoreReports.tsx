import { useEffect, useState, type ReactNode } from 'react';
import { MoreRows, useRowsShown } from '../industry/LongList.tsx';
import { formatAmount, todayIso, type UnitCode } from '@qasa/core';
import { api } from '../api.ts';
import { briefApi, type AgingRowView, type GroupSalesView } from '../industry/brief-api.ts';
import { bonusApi, SUPPLIER_PRICES_MAX, type BonusReport, type BonusReportRow, type SupplierPriceRow, type SupplierPrices } from '../industry/bonus-api.ts';
import { ErrorBox, Icon, SearchCombo, downloadCsv, useData, useLoad, usePageNav, type PickOption } from '../components.tsx';
import { useI18n, type I18n, type Key } from '../i18n.ts';
import { go, href } from '../router.ts';
import { PeriodPicker } from './Reports.tsx';
import { unitName } from './Items.tsx';
import { Amount, DualNote, DualRateHint, OwedTotal } from '../Amount.tsx';

/**
 * Management reports: sales by item and by customer, profit by item, who owes us and whom we owe (aged), and what
 * the stock is worth in each warehouse. From posted invoices and approved entries only, in dinars.
 */

import { reportTabsFor, type ReportTab } from './tabs.ts';
import { printDocument } from '../industry/printing.ts';
import { CompanyPrintFooter, PaperLetterhead } from '../industry/PrintDocument.tsx';
import { SlowStock } from './SlowStock.tsx';
export { isReportTab, REPORT_TABS, type ReportTab } from './tabs.ts';
const TAB_LABEL: Record<ReportTab, Key> = {
  'sales-items': 'br_rSalesItems', 'sales-categories': 'rp_byCategory', 'sales-brands': 'rp_byBrand', 'sales-customers': 'br_rSalesCustomers', profit: 'br_rProfit',
  'profit-categories': 'smr_tabProfitCategories', 'profit-brands': 'smr_tabProfitBrands', 'slow-stock': 'smr_tabSlow',
  aging: 'br_rAging', 'supplier-aging': 'br_rSupplierAging', 'stock-value': 'br_rStockValue',
  bonus: 'bns_tab', 'supplier-prices': 'bns_tabSupplierPrices'
};


const monthStart = () => todayIso().slice(0, 8) + '01';
const qty = (i18n: I18n, milli: number) => i18n.qty(milli);

export function MoreReports({ tab: asked = 'sales-items' }: { tab?: ReportTab }) {
  const i18n = useI18n();
  const { t } = i18n;
  usePageNav({ key: 'br_reports', group: 'gReports' });
  // 1.4: cost and profit are not sent to someone who may not read the books (a cashier): no profit report, no stock
  // valuation, no ageing of what the company owes its suppliers (the server refuses it), and the sales reports
  // without their cost, profit and margin columns
  const books = useData().seesBooks !== false;
  const tabs = reportTabsFor(books);
  const tab: ReportTab = tabs.includes(asked) ? asked : 'sales-items';
  // a typed address of a report that is not this person's: the address is replaced too, so it never names a closed
  // report (and Back does not return to it)
  const closed = !tabs.includes(asked);
  useEffect(() => { if (closed) window.location.replace(href('reports-more/sales-items')); }, [closed]);
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(todayIso());
  const dated = tab === 'aging' || tab === 'supplier-aging' || tab === 'stock-value' || tab === 'slow-stock';
  // 2.1: an item's prices are looked at over all dates unless two are chosen: that report has dates of its own
  const ownDates = tab === 'supplier-prices';

  return (
    <div className="stack">
      <div className="tabs no-print" style={{ flexWrap: 'wrap' }}>
        {tabs.map((k) => (
          <button key={k} type="button" aria-pressed={k === tab} onClick={() => go(`reports-more/${k}`)}>{t(TAB_LABEL[k])}</button>
        ))}
      </div>
      {!ownDates && (
        <div className="row no-print" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}>
          {dated
            ? <label className="field"><span>{t('br_asOf')}</span><input className="input" type="date" value={to} max={todayIso()} onChange={(e) => setTo(e.target.value)} /></label>
            : <PeriodPicker from={from} to={to} onFrom={setFrom} onTo={setTo} />}
          <span className="spacer" />
        </div>
      )}
      <PaperLetterhead />
      <div className="print-only"><h2>{t(TAB_LABEL[tab])}</h2>{!ownDates && <div className="small">{dated ? i18n.date(to) : `${i18n.date(from)} — ${i18n.date(to)}`}</div>}</div>
      <DualRateHint />
      {tab === 'sales-items' && <SalesByItem from={from} to={to} profit={false} />}
      {tab === 'profit' && <SalesByItem from={from} to={to} profit />}
      {tab === 'sales-categories' && <SalesByGroup by="category" from={from} to={to} />}
      {tab === 'sales-brands' && <SalesByGroup by="brand" from={from} to={to} />}
      {tab === 'profit-categories' && <SalesByGroup by="category" from={from} to={to} profitFirst />}
      {tab === 'profit-brands' && <SalesByGroup by="brand" from={from} to={to} profitFirst />}
      {tab === 'slow-stock' && <SlowStock date={to} />}
      {tab === 'sales-customers' && <SalesByCustomer from={from} to={to} />}
      {tab === 'aging' && <Aging type="customer" date={to} />}
      {tab === 'supplier-aging' && <Aging type="supplier" date={to} />}
      {tab === 'stock-value' && <StockValue date={to} />}
      {tab === 'bonus' && <Bonus from={from} to={to} />}
      {tab === 'supplier-prices' && <SupplierPricesOf />}
      <p className="small muted">{t('br_onlyPosted')}</p>
      <DualNote />
      <CompanyPrintFooter />
    </div>
  );
}

function Toolbar({ onCsv, disabled }: { onCsv(): void; disabled: boolean }) {
  const { t } = useI18n();
  return (
    <div className="row no-print" style={{ justifyContent: 'flex-end', gap: 8 }}>
      <button type="button" className="btn" onClick={onCsv} disabled={disabled}><Icon name="download" size={16} />{t('exportExcel')}</button>
      <button type="button" className="btn" onClick={() => void printDocument('report')} disabled={disabled}><Icon name="printer" size={16} />{t('print')}</button>
    </div>
  );
}

function Card({ children }: { children: ReactNode }) {
  return <div className="card"><div className="table-wrap">{children}</div></div>;
}

/** `blind`: a sales report of someone who closes blind (the server leaves its rows out), which is not one without sales. */
function Empty({ blind }: { blind?: boolean | undefined } = {}) {
  const { t } = useI18n();
  return <p className="muted" style={{ padding: 16, margin: 0 }}>{t(blind ? 'dc_blindSales' : 'noData')}</p>;
}

/**
 * Sales, cost and profit by category (each subcategory indented under its category, the category's row its total) or
 * by brand, with items that have none last. An item counts where it is now, so older invoices are in too.
 */
/** profitFirst (1.7, the profit tabs): sorted by profit, margin or sales (each category's subcategories in the same order). */
type GroupSort = 'profit' | 'margin' | 'sales';
export function sortGroups(rows: readonly GroupSalesView[], by: GroupSort): GroupSalesView[] {
  const key = (r: GroupSalesView) => by === 'sales' ? r.total.sales : by === 'profit' ? r.total.profit ?? 0 : r.total.sales ? (r.total.profit ?? 0) / r.total.sales : -Infinity;
  // items without a category (or brand) stay last, as in the sales tabs
  const order = (list: readonly GroupSalesView[]) => [...list].sort((a, b) => (a.id === null ? 1 : 0) - (b.id === null ? 1 : 0) || key(b) - key(a));
  return order(rows).map((r) => ({ ...r, children: order(r.children) }));
}

function SalesByGroup({ by, from, to, profitFirst = false }: { by: 'category' | 'brand'; from: string; to: string; profitFirst?: boolean }) {
  const i18n = useI18n();
  const { t } = i18n;
  const books = useData().seesBooks !== false;
  const [sort, setSort] = useState<GroupSort>('profit');
  const loaded = useLoad(() => briefApi.salesByGroup(by, { from, to }), [by, from, to]);
  const { error } = loaded;
  const data = loaded.data && profitFirst ? { ...loaded.data, rows: sortGroups(loaded.data.rows, sort) } : loaded.data;
  const none = by === 'category' ? t('rp_uncategorised') : t('rp_noBrand');
  const label = (r: GroupSalesView) => (r.name ? i18n.name(r.name) : none);
  const margin = (p: number, s: number) => (s ? `${i18n.int(Math.round((p / s) * 100))}%` : '—');
  // each category's row (its total), then its own items when it also has subcategories, then each subcategory
  type Line = { key: string; name: string; sub: boolean; strong: boolean; f: { qtyMilli: number; sales: number; cost?: number; profit?: number } };
  const lines: Line[] = (data?.rows ?? []).flatMap((r) => [
    { key: r.id ?? 'none', name: label(r), sub: false, strong: r.children.length > 0, f: r.total },
    ...(r.children.length && r.sales !== 0 ? [{ key: `${r.id}-own`, name: t('rp_direct'), sub: true, strong: false, f: r }] : []),
    ...r.children.map((c) => ({ key: c.id ?? '', name: label(c), sub: true, strong: false, f: c.total }))
  ]);
  const csv = () => downloadCsv(`sales-by-${by}_${from}_${to}.csv`, [
    [by === 'category' ? t('cat_category') : t('bnd_brand'), t('br_qty'), t('br_sales'), ...(books ? [t('br_cost'), t('br_profit'), t('br_margin')] : [])],
    ...lines.map((l) => [l.sub ? `  ${l.name}` : l.name, l.f.qtyMilli / 1000, formatAmount(l.f.sales, 'IQD'),
      ...(books ? [formatAmount(l.f.cost ?? 0, 'IQD'), formatAmount(l.f.profit ?? 0, 'IQD'), margin(l.f.profit ?? 0, l.f.sales)] : [])])
  ]);
  const total = data?.total;
  return (
    <>
      {profitFirst && (
        <div className="row no-print" style={{ gap: 8, alignItems: 'center' }}>
          <span className="muted">{t('smr_sortBy')}</span>
          <div className="tabs" role="group" aria-label={t('smr_sortBy')}>
            {(['profit', 'margin', 'sales'] as const).map((k) => <button key={k} type="button" aria-pressed={sort === k} onClick={() => setSort(k)}>{t(`smr_sort_${k}`)}</button>)}
          </div>
        </div>
      )}
      <Toolbar onCsv={csv} disabled={!lines.length} />
      <ErrorBox error={error} />
      {data && (lines.length === 0 ? <Card><Empty blind={data.blind} /></Card> : (
        <Card>
          <table className="table">
            <thead><tr>
              <th>{by === 'category' ? t('cat_category') : t('bnd_brand')}</th><th className="amount">{t('br_qty')}</th><th className="amount">{t('br_sales')}</th>
              {books && <><th className="amount">{t('br_cost')}</th><th className="amount">{t('br_profit')}</th><th className="amount">{t('br_margin')}</th></>}
            </tr></thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.key}>
                  <td style={l.sub ? { paddingInlineStart: 32 } : undefined}>{l.strong ? <strong>{l.name}</strong> : <bdi>{l.name}</bdi>}</td>
                  <td className="amount">{qty(i18n, l.f.qtyMilli)}</td>
                  <td className="amount">{i18n.money(l.f.sales, 'IQD')}</td>
                  {books && <>
                    <td className="amount">{i18n.money(l.f.cost ?? 0, 'IQD')}</td>
                    <td className="amount" style={{ color: (l.f.profit ?? 0) < 0 ? 'var(--bad, #A4271A)' : undefined }}>{i18n.money(l.f.profit ?? 0, 'IQD')}</td>
                    <td className="amount">{margin(l.f.profit ?? 0, l.f.sales)}</td>
                  </>}
                </tr>
              ))}
            </tbody>
            {total && <tfoot><tr>
              <th>{t('totals')}</th><th className="amount">{qty(i18n, total.qtyMilli)}</th><th className="amount"><Amount value={total.sales} date={to} /></th>
              {books && <><th className="amount"><Amount value={total.cost ?? 0} date={to} /></th><th className="amount"><Amount value={total.profit ?? 0} date={to} /></th><th className="amount">{margin(total.profit ?? 0, total.sales)}</th></>}
            </tr></tfoot>}
          </table>
        </Card>
      ))}
    </>
  );
}

function SalesByItem({ from, to, profit: asked }: { from: string; to: string; profit: boolean }) {
  const i18n = useI18n();
  const { t } = i18n;
  // the profit columns only for someone the server sends cost and profit to
  const books = useData().seesBooks !== false;
  const profit = asked && books;
  const { data, error } = useLoad(() => briefApi.salesByItem({ from, to }), [from, to]);
  const rows = profit ? [...(data?.rows ?? [])].sort((a, b) => (b.profit ?? 0) - (a.profit ?? 0)) : data?.rows ?? [];
  // every item sold is here (the totals, the print and the Excel file take them all), drawn a few hundred at a time
  const list = useRowsShown(rows, { reset: data });
  const total = rows.reduce((s, r) => ({ sales: s.sales + r.sales, cost: s.cost + (r.cost ?? 0), profit: s.profit + (r.profit ?? 0) }), { sales: 0, cost: 0, profit: 0 });
  const margin = (p: number, s: number) => (s ? `${i18n.int(Math.round((p / s) * 100))}%` : '—');
  const csv = () => downloadCsv(`${profit ? 'profit' : 'sales'}-by-item_${from}_${to}.csv`, [
    [t('code'), t('br_item'), t('br_qty'), t('br_sales'), ...(profit ? [t('br_cost'), t('br_profit'), t('br_margin')] : [])],
    ...rows.map((r) => [r.code, i18n.name(r.name), r.qtyMilli / 1000, formatAmount(r.sales, 'IQD'), ...(profit ? [formatAmount(r.cost ?? 0, 'IQD'), formatAmount(r.profit ?? 0, 'IQD'), margin(r.profit ?? 0, r.sales)] : [])])
  ]);
  return (
    <>
      <Toolbar onCsv={csv} disabled={!rows.length} />
      <ErrorBox error={error} />
      {data && (rows.length === 0 ? <Card><Empty blind={data.blind} /></Card> : (
        <Card>
          <table className="table">
            <thead><tr>
              <th>{t('code')}</th><th>{t('br_item')}</th><th className="amount">{t('br_qty')}</th><th className="amount">{t('br_sales')}</th>
              {profit && <><th className="amount">{t('br_cost')}</th><th className="amount">{t('br_profit')}</th><th className="amount">{t('br_margin')}</th></>}
            </tr></thead>
            <tbody>
              {list.shown.map((r) => (
                <tr key={r.itemId} className="click" onClick={() => go(`item/${r.itemId}`)}>
                  <td><span className="tree-code">{i18n.digitsOf(r.code)}</span></td>
                  <td>{i18n.name(r.name)}</td>
                  <td className="amount">{qty(i18n, r.qtyMilli)}</td>
                  <td className="amount">{i18n.money(r.sales, 'IQD')}</td>
                  {profit && <>
                    <td className="amount">{i18n.money(r.cost ?? 0, 'IQD')}</td>
                    <td className="amount" style={{ color: (r.profit ?? 0) < 0 ? 'var(--bad, #A4271A)' : undefined }}>{i18n.money(r.profit ?? 0, 'IQD')}</td>
                    <td className="amount">{margin(r.profit ?? 0, r.sales)}</td>
                  </>}
                </tr>
              ))}
              <MoreRows hidden={list.hidden} columns={profit ? 7 : 4} onMore={list.more} onAll={list.all} />
            </tbody>
            <tfoot><tr>
              <th colSpan={3}>{t('totals')}</th><th className="amount"><Amount value={total.sales} date={to} /></th>
              {profit && <><th className="amount"><Amount value={total.cost} date={to} /></th><th className="amount"><Amount value={total.profit} date={to} /></th><th className="amount">{margin(total.profit, total.sales)}</th></>}
            </tr></tfoot>
          </table>
        </Card>
      ))}
    </>
  );
}

function SalesByCustomer({ from, to }: { from: string; to: string }) {
  const i18n = useI18n();
  const { t } = i18n;
  const { data, error } = useLoad(() => briefApi.salesByCustomer({ from, to }), [from, to]);
  const rows = data?.rows ?? [];
  const total = rows.reduce((s, r) => s + r.sales, 0);
  const csv = () => downloadCsv(`sales-by-customer_${from}_${to}.csv`, [
    [t('code'), t('br_customer'), t('br_invoices'), t('br_sales'), t('br_share')],
    ...rows.map((r) => [r.code, r.name || t('br_cashSales'), r.invoices, formatAmount(r.sales, 'IQD'), total ? `${Math.round((r.sales / total) * 100)}%` : ''])
  ]);
  return (
    <>
      <Toolbar onCsv={csv} disabled={!rows.length} />
      <ErrorBox error={error} />
      {data && (rows.length === 0 ? <Card><Empty blind={data.blind} /></Card> : (
        <Card>
          <table className="table">
            <thead><tr><th>{t('br_customer')}</th><th className="amount">{t('br_invoices')}</th><th className="amount">{t('br_sales')}</th><th style={{ width: '30%' }}>{t('br_share')}</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.partyId ?? 'cash'} className={r.partyId ? 'click' : undefined} onClick={() => r.partyId && go(`party/${r.partyId}`)}>
                  <td>{r.name || <span className="muted">{t('br_cashSales')}</span>} {r.code && <span className="small muted">{i18n.digitsOf(r.code)}</span>}</td>
                  <td className="amount">{i18n.int(r.invoices)}</td>
                  <td className="amount">{i18n.money(r.sales, 'IQD')}</td>
                  <td><Bar value={r.sales} max={rows[0]?.sales ?? 1} label={total ? `${i18n.int(Math.round((r.sales / total) * 100))}%` : ''} /></td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr><th colSpan={2}>{t('totals')}</th><th className="amount"><Amount value={total} date={to} /></th><th /></tr></tfoot>
          </table>
        </Card>
      ))}
    </>
  );
}

function Bar({ value, max, label }: { value: number; max: number; label: string }) {
  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <span style={{ flex: 1, height: 8, borderRadius: 4, background: 'var(--accent-soft, #DCE6FA)', overflow: 'hidden' }}>
        <span style={{ display: 'block', height: '100%', width: `${Math.max(0, Math.min(100, (value / (max || 1)) * 100))}%`, background: 'var(--accent, #1D5FD1)' }} />
      </span>
      <span className="small num" style={{ minWidth: 36 }}>{label}</span>
    </span>
  );
}

const BUCKETS: Key[] = ['br_b0', 'br_b1', 'br_b2', 'br_b3'];

function Aging({ type, date }: { type: 'customer' | 'supplier'; date: string }) {
  const i18n = useI18n();
  const { t } = i18n;
  const { data, error } = useLoad(() => briefApi.aging(type, date), [type, date]);
  const rows: AgingRowView[] = data?.rows ?? [];
  // the rate of the day the server aged the balances to
  const asOf = data?.date ?? date;
  const sum = (n: number) => rows.reduce((s, r) => s + r.buckets[n]!, 0);
  const total = rows.reduce((s, r) => s + r.balance, 0);
  // the same in each currency's real money (a server that does not send it: the book total alone, see OwedTotal)
  const owed = rows.every((r) => r.owed) ? rows.reduce((m, r) => ({ IQD: m.IQD + r.owed!.IQD, USD: m.USD + r.owed!.USD }), { IQD: 0, USD: 0 }) : undefined;
  const csv = () => downloadCsv(`${type}-aging_${date}.csv`, [
    [t('code'), t(type === 'customer' ? 'br_customer' : 'br_supplier'), t('br_phone'), ...BUCKETS.map((b) => t(b)), t('br_balance'), t('br_oldest')],
    ...rows.map((r) => [r.code, r.name, r.phone, ...r.buckets.map((b) => formatAmount(b, 'IQD')), formatAmount(r.balance, 'IQD'), r.oldestDays])
  ]);
  return (
    <>
      <Toolbar onCsv={csv} disabled={!rows.length} />
      <ErrorBox error={error} />
      {data && (rows.length === 0 ? <Card><Empty /></Card> : (
        <Card>
          <table className="table">
            <thead><tr>
              <th>{t(type === 'customer' ? 'br_customer' : 'br_supplier')}</th>
              {BUCKETS.map((b) => <th key={b} className="amount">{t(b)}</th>)}
              <th className="amount">{t('br_balance')}</th><th className="amount">{t('br_oldest')}</th>
            </tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.partyId} className="click" onClick={() => go(`party/${r.partyId}`)}>
                  <td>{r.name} <span className="small muted">{i18n.digitsOf(r.code)}</span></td>
                  {r.buckets.map((b, n) => (
                    <td key={n} className="amount" style={n === 3 && b > 0 ? { color: 'var(--bad, #A4271A)', fontWeight: 600 } : undefined}>{b ? i18n.money(b, 'IQD') : '—'}</td>
                  ))}
                  {/* (each row from its real dinars and dollars, then the ≈ whole, as the totals row; the book-rate figure with dinar only) */}
                  <td className="amount"><strong><OwedTotal owed={r.owed} book={r.balance} date={asOf} /></strong></td>
                  <td className="amount">{t('br_days', { n: i18n.int(r.oldestDays) })}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr>
              <th>{t('totals')}</th>
              {[0, 1, 2, 3].map((n) => <th key={n} className="amount">{i18n.money(sum(n), 'IQD')}</th>)}
              <th className="amount"><OwedTotal owed={owed} book={total} date={asOf} /></th><th />
            </tr></tfoot>
          </table>
          {/* (an invoice says what was received for it; this report ages the party's whole debt, oldest first) */}
          <p className="muted small" style={{ margin: '8px 16px 12px' }}>{t('br_agingRule')}</p>
        </Card>
      ))}
    </>
  );
}

function StockValue({ date }: { date: string }) {
  const i18n = useI18n();
  const { t } = i18n;
  const { data, error } = useLoad(() => briefApi.stockValue(date), [date]);
  const [open, setOpen] = useState<string | null>(null);
  // the most valuable first, a few hundred at a time (a big shop has tens of thousands: LongList.tsx)
  const opened = useRowsShown(open ? (data?.items ?? []).filter((r) => r.warehouseId === open) : [], { reset: `${date}|${open}` });
  const total = (data?.warehouses ?? []).reduce((s, w) => s + w.value, 0);
  const csv = () => data && downloadCsv(`stock-value_${date}.csv`, [
    [t('br_warehouse'), t('code'), t('br_item'), t('br_qty'), t('br_value')],
    ...data.items.map((r) => {
      const w = data.warehouses.find((x) => x.warehouseId === r.warehouseId);
      return [w ? i18n.name(w.warehouseName) : '', r.code, i18n.name(r.name), r.qtyMilli / 1000, formatAmount(r.value, 'IQD')];
    })
  ]);
  return (
    <>
      <Toolbar onCsv={csv} disabled={!data?.items.length} />
      <ErrorBox error={error} />
      {data && (
        <Card>
          <table className="table">
            <thead><tr><th>{t('br_warehouse')}</th><th className="amount">{t('br_items')}</th><th className="amount">{t('br_value')}</th><th style={{ width: '30%' }}>{t('br_share')}</th></tr></thead>
            <tbody>
              {data.warehouses.map((w) => (
                <tr key={w.warehouseId} className="click" onClick={() => setOpen(open === w.warehouseId ? null : w.warehouseId)} aria-expanded={open === w.warehouseId}>
                  <td>{i18n.name(w.warehouseName)} <span className="small muted">{i18n.digitsOf(w.warehouseCode)}</span></td>
                  <td className="amount">{i18n.int(w.items)}</td>
                  <td className="amount">{i18n.money(w.value, 'IQD')}</td>
                  <td><Bar value={w.value} max={Math.max(1, ...data.warehouses.map((x) => x.value))} label={total ? `${i18n.int(Math.round((w.value / total) * 100))}%` : ''} /></td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr><th colSpan={2}>{t('totals')}</th><th className="amount"><Amount value={total} date={date} /></th><th /></tr></tfoot>
          </table>
          {open && (
            <table className="table">
              <thead><tr><th>{t('code')}</th><th>{t('br_item')}</th><th className="amount">{t('br_qty')}</th><th className="amount">{t('br_value')}</th></tr></thead>
              <tbody>
                {opened.shown.map((r) => (
                  <tr key={r.itemId} className="click" onClick={() => go(`item/${r.itemId}`)}>
                    <td><span className="tree-code">{i18n.digitsOf(r.code)}</span></td><td>{i18n.name(r.name)}</td>
                    <td className="amount">{qty(i18n, r.qtyMilli)}</td><td className="amount">{i18n.money(r.value, 'IQD')}</td>
                  </tr>
                ))}
                <MoreRows hidden={opened.hidden} columns={4} onMore={opened.more} onAll={opened.all} />
              </tbody>
            </table>
          )}
        </Card>
      )}
    </>
  );
}

type Bonuses = readonly BonusReportRow[];
/** The totals under a bonus table: the cost, and the quantities when every row is counted in one unit (pieces and boxes are not added up). */
export function bonusTotals(rows: Bonuses): { cost: number; unit: UnitCode | null; qtyMilli: number; returnedMilli: number; netMilli: number } {
  const units = new Set(rows.map((r) => r.unit));
  const sum = (of: (r: BonusReportRow) => number) => rows.reduce((s, r) => s + of(r), 0);
  return { cost: sum((r) => r.cost ?? 0), unit: units.size === 1 ? rows[0]!.unit : null, qtyMilli: sum((r) => r.qtyMilli), returnedMilli: sum((r) => r.returnedMilli), netMilli: sum((r) => r.netMilli) };
}

/** 2.1: goods given and received free ("10 + 2"), item by item and customer by customer (or supplier by supplier). */
function Bonus({ from, to }: { from: string; to: string }) {
  const i18n = useI18n();
  const { t } = i18n;
  const { data, error } = useLoad(() => bonusApi.report({ from, to }), [from, to]);
  const table = (title: string, party: string, rows: Bonuses, given: boolean): (string | number)[][] => [
    [title],
    [t('code'), t('br_item'), party, t('unit'), t('bns_free'), t('returnedQty'), t('bns_net'), ...(given ? [t('br_cost')] : [])],
    ...rows.map((r) => [r.itemCode, i18n.name(r.itemName), r.partyName ?? t('walkIn'), unitName(i18n, r.unit), r.qtyMilli / 1000, r.returnedMilli / 1000, r.netMilli / 1000, ...(given ? [formatAmount(r.cost ?? 0, 'IQD')] : [])])
  ];
  const csv = () => data && downloadCsv(`bonus_${from}_${to}.csv`, [
    ...table(t('bns_given'), t('br_customer'), data.given, true), [], ...table(t('bns_received'), t('br_supplier'), data.received, false)
  ]);
  return (
    <>
      <Toolbar onCsv={csv} disabled={!data || !(data.given.length + data.received.length)} />
      <p className="muted small" style={{ margin: 0 }}>{t('bns_help')}</p>
      <ErrorBox error={error} />
      {data && <BonusTables data={data} to={to} />}
    </>
  );
}

export function BonusTables({ data, to }: { data: BonusReport; to: string }) {
  const { t } = useI18n();
  return (
    <>
      <BonusTable title={t('bns_given')} party={t('br_customer')} none={t('bns_noneGiven')} rows={data.given} given to={to} />
      <BonusTable title={t('bns_received')} party={t('br_supplier')} none={t('bns_noneReceived')} rows={data.received} to={to} />
    </>
  );
}

function BonusTable({ title, party, none, rows, given = false, to }: { title: string; party: string; none: string; rows: Bonuses; given?: boolean; to: string }) {
  const i18n = useI18n();
  const { t } = i18n;
  // a few hundred at a time; the totals and the printed page take every row (LongList.tsx)
  const list = useRowsShown(rows, { reset: rows });
  const total = bonusTotals(rows);
  return (
    <section className="stack" style={{ gap: 8 }}>
      <h2 style={{ margin: 0 }}>{title}</h2>
      <Card>
        {rows.length === 0 ? <p className="muted" style={{ padding: 16, margin: 0 }}>{none}</p> : (
          <table className="table">
            <thead><tr>
              <th>{t('code')}</th><th>{t('br_item')}</th><th>{party}</th>
              <th className="amount">{t('bns_free')}</th><th className="amount">{t('returnedQty')}</th><th className="amount">{t('bns_net')}</th>
              {given && <th className="amount">{t('br_cost')}</th>}
            </tr></thead>
            <tbody>
              {list.shown.map((r) => (
                <tr key={`${r.itemId}|${r.partyId ?? ''}`} className="click" onClick={() => go(`item/${r.itemId}`)}>
                  <td><span className="tree-code">{i18n.digitsOf(r.itemCode)}</span></td>
                  <td>{i18n.name(r.itemName)}</td>
                  <td>{r.partyName ?? <span className="muted">{t('walkIn')}</span>}</td>
                  <td className="amount">{qty(i18n, r.qtyMilli)} <span className="muted small">{unitName(i18n, r.unit)}</span></td>
                  <td className="amount">{r.returnedMilli ? qty(i18n, r.returnedMilli) : '—'}</td>
                  <td className="amount">{qty(i18n, r.netMilli)}</td>
                  {given && <td className="amount">{i18n.money(r.cost ?? 0, 'IQD')}</td>}
                </tr>
              ))}
              <MoreRows hidden={list.hidden} columns={given ? 7 : 6} onMore={list.more} onAll={list.all} />
            </tbody>
            {(given || total.unit) && <tfoot><tr>
              <th colSpan={3}>{t('totals')}</th>
              <th className="amount">{total.unit && <>{qty(i18n, total.qtyMilli)} <span className="muted small">{unitName(i18n, total.unit)}</span></>}</th>
              <th className="amount">{total.unit && total.returnedMilli > 0 && qty(i18n, total.returnedMilli)}</th>
              <th className="amount">{total.unit && qty(i18n, total.netMilli)}</th>
              {given && <th className="amount"><Amount value={total.cost} date={to} /></th>}
            </tr></tfoot>}
          </table>
        )}
      </Card>
    </section>
  );
}

/** 2.1: what one item came to on each purchase, after discount and bonus, from every supplier it was bought from. */
function SupplierPricesOf() {
  const i18n = useI18n();
  const { t } = i18n;
  const [itemId, setItemId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const items = useLoad(() => api.items({}), []);
  // (only goods are bought into the stock)
  const options: PickOption[] = (items.data ?? []).filter((it) => it.trackStock).map((it) => ({
    id: it.id, code: it.code, label: i18n.name(it.name), search: `${it.name.ar} ${it.name.en} ${it.name.ku} ${it.barcode}`
  }));
  const { data, error } = useLoad(() => (itemId ? bonusApi.supplierPrices(itemId, { ...(from ? { from } : {}), ...(to ? { to } : {}) }) : Promise.resolve(null)), [itemId, from, to]);
  const rows = data?.rows ?? [];
  const priceUnit = (r: SupplierPriceRow) => unitName(i18n, r.lineUnit ?? data!.item.unit);
  const csv = () => data && downloadCsv(`supplier-prices_${data.item.code}.csv`, [
    [data.item.code, i18n.name(data.item.name)],
    [t('date'), t('number'), t('br_supplier'), t('unit'), t('bns_paid'), t('bns_free'), t('returnedQty'), t('bns_price'), t('currency'), t('bns_priceUnit'), t('bns_costIqd'), `${t('bns_costPerUnit')} (${unitName(i18n, data.item.unit)})`],
    ...rows.map((r) => [r.date, r.number, r.partyName, unitName(i18n, data.item.unit), r.paidQtyMilli / 1000, r.freeQtyMilli / 1000, r.returnedMilli / 1000,
      formatAmount(r.unitPrice, r.currency), r.currency, priceUnit(r), formatAmount(r.costIqd, 'IQD'), formatAmount(r.costPerUnitIqd, 'IQD')])
  ]);
  return (
    <>
      <div className="row no-print" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <div className="field" style={{ minWidth: 280 }}><span>{t('br_item')}</span><SearchCombo value={itemId} options={options} onChange={setItemId} placeholder={t('chooseItem')} ariaLabel={t('br_item')} /></div>
        <label className="field"><span>{t('from')}</span><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="field"><span>{t('to')}</span><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <span className="muted small" style={{ paddingBottom: 8 }}>{t('bns_allDates')}</span>
      </div>
      <Toolbar onCsv={csv} disabled={!rows.length} />
      <p className="muted small no-print" style={{ margin: 0 }}>{t('bns_pricesHelp')}</p>
      <ErrorBox error={items.error ?? error} />
      {data && <SupplierPricesTable data={data} from={from} to={to} />}
    </>
  );
}

export function SupplierPricesTable({ data, from, to }: { data: SupplierPrices; from: string; to: string }) {
  const i18n = useI18n();
  const { t } = i18n;
  const { item, rows } = data;
  const list = useRowsShown(rows, { reset: rows });
  const unit = unitName(i18n, item.unit);
  return (
    <section className="stack" style={{ gap: 8 }}>
      <h2 style={{ margin: 0 }}>{i18n.name(item.name)} <span className="muted small ltr">{i18n.digitsOf(item.code)}</span></h2>
      {(from || to) && <div className="small print-only">{t('from')}: {from ? i18n.date(from) : '—'} · {t('to')}: {to ? i18n.date(to) : '—'}</div>}
      <Card>
        {rows.length === 0 ? <p className="muted" style={{ padding: 16, margin: 0 }}>{t(from || to ? 'noData' : 'bns_noPrices')}</p> : (
          <table className="table">
            <thead><tr>
              <th>{t('date')}</th><th>{t('number')}</th><th>{t('br_supplier')}</th>
              <th className="amount">{t('bns_paid')}</th><th className="amount">{t('bns_free')}</th>
              <th className="amount">{t('bns_price')}</th><th className="amount">{t('bns_costIqd')}</th><th className="amount">{t('bns_costPerUnit')}</th>
            </tr></thead>
            <tbody>
              {list.shown.map((r) => (
                <tr key={r.invoiceId} className="click" onClick={() => go(`invoice/${r.invoiceId}`)}>
                  <td className="num">{i18n.date(r.date)}</td>
                  <td><span className="ltr">{r.number}</span></td>
                  <td>{r.partyName}</td>
                  <td className="amount">
                    {qty(i18n, r.paidQtyMilli)} <span className="muted small">{unit}</span>
                    {r.returnedMilli > 0 && <div className="muted small">{t('returnedQty')}: {qty(i18n, r.returnedMilli)}</div>}
                  </td>
                  <td className="amount">{r.freeQtyMilli ? qty(i18n, r.freeQtyMilli) : '—'}</td>
                  <td className="amount">{i18n.money(r.unitPrice, r.currency)}<div className="muted small">{t('bns_per', { u: unitName(i18n, r.lineUnit ?? item.unit) })}</div></td>
                  <td className="amount">{i18n.money(r.costIqd, 'IQD')}</td>
                  <td className="amount"><strong>{i18n.money(r.costPerUnitIqd, 'IQD')}</strong><div className="muted small">{t('bns_per', { u: unit })}</div></td>
                </tr>
              ))}
              <MoreRows hidden={list.hidden} columns={8} onMore={list.more} onAll={list.all} />
            </tbody>
          </table>
        )}
      </Card>
      {rows.length >= SUPPLIER_PRICES_MAX && <p className="muted small" style={{ margin: 0 }}>{t('bns_newest', { max: i18n.int(SUPPLIER_PRICES_MAX) })}</p>}
    </section>
  );
}
