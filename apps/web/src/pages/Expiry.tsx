import { Fragment, useState } from 'react';
import { formatQty } from '@qasa/core';
import { api } from '../api.ts';
import { EmptyState, ErrorBox, Icon, downloadCsv, useData, useLoad, useMay, usePageNav, useToast } from '../components.tsx';
import { useI18n, type I18n, type Key } from '../i18n.ts';
import { go, href } from '../router.ts';
import { batchesApi, type BatchReportRow, type ExpiryState } from '../industry/batches-api.ts';
import { BatchHoldDialog, holdInPlan, type HoldTarget } from '../industry/BatchFields.tsx';
import { printDocument } from '../industry/printing.ts';
import { CompanyPrintFooter, PaperLetterhead } from '../industry/PrintDocument.tsx';
import { unitName } from './Items.tsx';

type Tab = 'near' | 'expired' | 'all';

const STATE_CHIP: Record<Exclude<ExpiryState, null>, string> = { expired: 'bad', near: 'warn', ok: 'ok' };

/** A batch's expiry with its colour: past it (red), near it (amber), or fine. */
export function ExpiryChip({ state, expiry, i18n }: { state: ExpiryState; expiry: string | null; i18n: I18n }) {
  if (!expiry || !state) return <span className="muted">—</span>;
  return <span className={`chip ${STATE_CHIP[state]}`}><span className="num">{i18n.date(expiry)}</span> · {i18n.t(`ex_state_${state}` as Key)}</span>;
}

type Held = Pick<BatchReportRow, 'held' | 'heldAt' | 'heldBy' | 'holdReason'>;

/** 2.1: a batch on hold: the word, and under it since when, by whom and why. Nothing for a batch that sells as usual. */
export function HeldNote({ batch, i18n }: { batch: Held; i18n: I18n }) {
  if (!batch.held) return null;
  return (
    <div className="small">
      <span className="chip bad">{i18n.t('ex_held')}</span>
      <div className="muted">{heldSince(batch, i18n)}{batch.holdReason && <><br />{batch.holdReason}</>}</div>
    </div>
  );
}
const heldSince = (batch: Held, i18n: I18n) => batch.heldAt && i18n.t('ex_heldSince', { d: i18n.dateTime(batch.heldAt), u: batch.heldBy ?? '—' });

/**
 * الصلاحية والوجبات — batches near their expiry date, past it, and every batch's stock, with a write-off of what has
 * expired (a draft stock adjustment pinned to those batches). 2.1: a batch is put on hold and released here, the list
 * near expiry says whom each was bought from, and each leads to its recall. Route: `expiry`, or `expiry/<warehouseId>`
 * for one warehouse (a rep's van, from the wholesale page).
 */
export function Expiry({ warehouseId: startWarehouse = '' }: { warehouseId?: string } = {}) {
  const i18n = useI18n();
  const { t } = i18n;
  const toast = useToast();
  usePageNav({ key: 'ex_title', group: 'gStock' });
  const [tab, setTab] = useState<Tab>('near');
  const [warehouseId, setWarehouseId] = useState(startWarehouse);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [holding, setHolding] = useState<HoldTarget | null>(null);
  const warehouses = useLoad(() => api.warehouses(), []);
  const report = useLoad(() => batchesApi.report({ state: tab, ...(warehouseId ? { warehouseId } : {}), ...(tab === 'near' ? { supplier: '1' as const } : {}) }), [tab, warehouseId]);
  const rows = (report.data?.rows ?? []).filter((r) => r.qtyMilli > 0);
  // 1.4: the value of the stock is not sent to someone who may not see cost: no such column
  const cost = useData().seesCost !== false;
  const may = useMay();
  const mayWriteOff = may('writeOff');
  const total = rows.reduce((s, r) => s + (r.value ?? 0), 0);
  // 2.1: stopping a batch and its recall are the stock team's, where the plan has the medicines or the wholesale pages
  const { plan } = useData();
  const mayHold = may('batchHold') && holdInPlan(plan);

  const batchText = (r: BatchReportRow) => r.batch || t('ex_noNumber');
  const named = rows.some((r) => r.supplier !== undefined);
  const exportCsv = () => downloadCsv(`expiry-${tab}.csv`, [
    [t('code'), t('item'), t('ex_batch'), t('ex_expiry'), t('ex_daysLeft'), t('warehouse'), t('qty'), ...(cost ? [t('stockValue')] : []), ...(named ? [t('supplier')] : []), t('ex_held'), t('ex_why')],
    ...rows.map((r) => [r.itemCode, i18n.name(r.itemName), batchText(r), r.expiry ?? '', r.daysLeft ?? '', r.warehouseCode, formatQty(r.qtyMilli), ...(cost ? [r.value ?? 0] : []), ...(named ? [r.supplier?.name ?? ''] : []), r.heldAt ? i18n.dateTime(r.heldAt) : '', r.holdReason ?? ''])
  ]);

  /** One draft write-off per warehouse, each line pinned to its batch; then the drafts are on the adjustments page. */
  async function writeOff() {
    if (!rows.length || !window.confirm(t('ex_writeOffHelp'))) return;
    setBusy(true);
    setError(null);
    try {
      const byWarehouse = new Map<string, { batchId: string; qtyMilli: number }[]>();
      for (const r of rows) byWarehouse.set(r.warehouseId, [...(byWarehouse.get(r.warehouseId) ?? []), { batchId: r.batchId, qtyMilli: r.qtyMilli }]);
      let last = '';
      for (const [w, list] of byWarehouse) last = (await batchesApi.writeOff({ warehouseId: w, rows: list })).id;
      toast(t('ex_writeOffMade'));
      go(byWarehouse.size === 1 ? `stock-adjustment/${last}` : 'stock-adjustments');
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <p className="muted no-print" style={{ margin: 0 }}>{t('ex_help')}</p>
      <div className="row no-print">
        <div className="tabs">
          {(['near', 'expired', 'all'] as const).map((x) => (
            <button key={x} type="button" aria-pressed={tab === x} onClick={() => setTab(x)}>{t(x === 'near' ? 'ex_near' : x === 'expired' ? 'ex_expired' : 'ex_stock')}</button>
          ))}
        </div>
        <span className="spacer" />
        {(warehouses.data?.length ?? 0) > 1 && (
          <select className="input" style={{ width: 200 }} value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} aria-label={t('warehouse')}>
            <option value="">{t('allWarehouses')}</option>
            {warehouses.data!.map((w) => <option key={w.id} value={w.id}>{i18n.name(w.name)}</option>)}
          </select>
        )}
        {mayHold && <a className="btn" href={href('recall')}><Icon name="box" size={16} />{t('rcl_title')}</a>}
        <button type="button" className="btn" onClick={exportCsv} disabled={!rows.length}><Icon name="download" size={16} />{t('exportExcel')}</button>
        <button type="button" className="btn" onClick={() => void printDocument('report')}><Icon name="printer" size={16} />{t('print')}</button>
        {tab === 'expired' && mayWriteOff && <button type="button" className="btn danger" disabled={busy || !rows.length} onClick={() => void writeOff()}><Icon name="x" size={16} />{t('ex_writeOff')}</button>}
      </div>
      <PaperLetterhead />
      <ErrorBox error={report.error ?? error} />
      <div className="card">
        {report.data && rows.length === 0 && <EmptyState compact icon="clock" title={t('ex_none')} text="" />}
        {rows.length > 0 && <div className="table-wrap"><BatchRows rows={rows} cost={cost} total={total} mayHold={mayHold} onHold={setHolding} /></div>}
      </div>
      {holding && <BatchHoldDialog batch={holding} onClose={() => setHolding(null)} onDone={() => { setHolding(null); report.reload(); }} />}
      <CompanyPrintFooter />
    </div>
  );
}

/**
 * The batches of the page. `mayHold`: this person may stop one, and this plan has the recall; releasing is for whoever
 * approves entries, in every plan. The supplier's column shows when the server sent it (near expiry, to who sees the books).
 */
export function BatchRows({ rows, cost, total, mayHold, onHold }: { rows: readonly BatchReportRow[]; cost: boolean; total: number; mayHold: boolean; onHold(batch: HoldTarget): void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const may = useMay();
  const mayRelease = may('batchRelease');
  const mayReturn = may('purchase');
  const suppliers = rows.some((r) => r.supplier !== undefined);
  const actions = mayHold || (mayRelease && rows.some((r) => r.held));
  const columns = 6 + Number(cost) + Number(suppliers) + Number(actions);
  const target = (r: BatchReportRow): HoldTarget => ({ id: r.batchId, number: r.batch, expiry: r.expiry, held: r.held, itemName: r.itemName });
  return (
    <table className="table">
      <thead>
        <tr>
          <th>{t('item')}</th><th>{t('ex_batch')}</th><th>{t('ex_expiry')}</th><th className="amount">{t('ex_daysLeft')}</th>
          <th>{t('warehouse')}</th><th className="amount">{t('qty')}</th>{cost && <th className="amount">{t('stockValue')}</th>}
          {suppliers && <th>{t('supplier')}</th>}{actions && <th className="no-print" />}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <Fragment key={`${r.batchId}|${r.warehouseId}`}>
          <tr className={r.held ? 'click has-note' : 'click'} onClick={() => go(`item/${r.itemId}`)}>
            <td><a href={href(`item/${r.itemId}`)} onClick={(e) => e.stopPropagation()}>{i18n.name(r.itemName)}</a> <span className="muted small ltr">{r.itemCode}</span></td>
            <td><span className="ltr">{r.batch || t('ex_noNumber')}</span>{r.held && <div className="small"><span className="chip bad">{t('ex_held')}</span></div>}</td>
            <td><ExpiryChip state={r.state} expiry={r.expiry} i18n={i18n} /></td>
            <td className="amount num">{r.daysLeft === null ? '—' : r.daysLeft < 0 ? t('ex_daysAgo', { n: -r.daysLeft }) : i18n.int(r.daysLeft)}</td>
            <td>{i18n.name(r.warehouseName)}</td>
            <td className="amount">{i18n.qty(r.qtyMilli)} <span className="muted small">{unitName(i18n, r.unit)}</span></td>
            {cost && <td className="amount">{i18n.money(r.value ?? 0, 'IQD')}</td>}
            {suppliers && (
              <td onClick={(e) => e.stopPropagation()}>
                {r.supplier ? (
                  <>
                    {r.supplier.name}
                    <div className="muted small"><a className="ltr" href={href(`invoice/${r.supplier.invoiceId}`)}>{r.supplier.invoiceNumber ?? '—'}</a> · {i18n.date(r.supplier.date)}</div>
                    {/* (the purchase's own return, opened at once: what goes back is chosen there) */}
                    {mayReturn && <a className="btn small no-print" href={href(`invoice/${r.supplier.invoiceId}/return`)}>{t('ex_returnSupplier')}</a>}
                  </>
                ) : <span className="muted">—</span>}
              </td>
            )}
            {actions && (
              <td className="no-print" onClick={(e) => e.stopPropagation()}>
                <div className="row" style={{ gap: 6, flexWrap: 'nowrap', justifyContent: 'flex-end' }}>
                  {!r.held && mayHold && <button type="button" className="btn small" onClick={() => onHold(target(r))}>{t('ex_hold')}</button>}
                  {r.held && mayRelease && <button type="button" className="btn small" onClick={() => onHold(target(r))}>{t('ex_release')}</button>}
                  {mayHold && <a className="btn small ghost" href={href(`recall/${r.batchId}`)}>{t('rcl_open')}</a>}
                </div>
              </td>
            )}
          </tr>
          {/* since when, by whom and why, over the whole width: in the batch's own column it was one word to a line */}
          {r.held && <tr className="row-note"><td colSpan={columns} className="muted small">{heldSince(r, i18n)}{r.holdReason && <> · <span className="bidi">{r.holdReason}</span></>}</td></tr>}
          </Fragment>
        ))}
      </tbody>
      {cost && <tfoot><tr><td colSpan={6}>{t('total')}</td><td className="amount">{i18n.money(total, 'IQD')}</td>{(suppliers || actions) && <td colSpan={Number(suppliers) + Number(actions)} />}</tr></tfoot>}
    </table>
  );
}
