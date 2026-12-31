import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Names } from '@qasa/core';
import { ApiError, type ItemView } from '../api.ts';
import { useI18n } from '../i18n.ts';
import { ErrorBox, Icon, Modal, useToast } from '../components.tsx';
import { batchesApi, type BatchReportRow } from './batches-api.ts';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Goods that arrive already past their expiry date (before the document's date). Allowed (they may be bought back to
 * go back to the supplier), but the screen says so before the document is saved.
 */
export const arrivesExpired = (expiry: string | null | undefined, date: string | null | undefined): boolean =>
  !!expiry && !!date && ISO_DATE.test(expiry) && ISO_DATE.test(date) && expiry < date;

/**
 * A line coming in (purchase, opening stock, an adjustment in): its batch number and expiry date, for an item that
 * tracks batches. `date`: the document's date, to warn about goods that arrive already expired.
 */
export function BatchInFields({ item, batchNo, expiry, date, onChange }: {
  item: Pick<ItemView, 'trackBatches' | 'trackExpiry'> | undefined; batchNo: string; expiry: string; date?: string; onChange(v: { batchNo: string; expiry: string }): void;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  if (!item?.trackBatches) return null;
  return (
    <>
      <div className="row" style={{ gap: 6, marginTop: 4, flexWrap: 'nowrap' }}>
        <input className="input small ltr" style={{ width: 110 }} placeholder={t('ex_batchNo')} aria-label={t('ex_batchNo')} maxLength={40} value={batchNo} onChange={(e) => onChange({ batchNo: e.target.value, expiry })} />
        {item.trackExpiry && (
          <input className={'input small' + (!expiry ? ' invalid' : '')} type="date" aria-label={t('ex_expiry')} title={t('ex_expiry')} value={expiry} onChange={(e) => onChange({ batchNo, expiry: e.target.value })} />
        )}
      </div>
      {arrivesExpired(expiry, date) && (
        <div className="small" role="status" style={{ color: 'var(--warn)', marginTop: 3 }}>{t('ex_arrivesExpired', { date: i18n.date(expiry) })}</div>
      )}
    </>
  );
}

/**
 * A line going out (sale, POS, transfer): automatic (earliest expiry first) or one batch picked by hand.
 * `heldUsable` (2.1): whether a batch on hold may be picked: yes for a transfer or a return to the supplier (left out,
 * it may), no (`false`) on a sale, which the server refuses. Held batches are in the list either way, marked, so nobody
 * looks for stock that is there.
 */
export function BatchPick({ item, warehouseId, value, heldUsable = true, onChange }: {
  item: Pick<ItemView, 'id' | 'trackBatches'> | undefined; warehouseId: string; value: string; heldUsable?: boolean; onChange(batchId: string): void;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  // null: not read (yet)
  const [rows, setRows] = useState<BatchReportRow[] | null>(null);
  useEffect(() => {
    setRows(null);
    if (!item?.trackBatches || !warehouseId) return;
    let alive = true;
    batchesApi.ofItem(item.id, warehouseId).then((r) => { if (alive) setRows(r.filter((b) => b.qtyMilli > 0)); }, () => {});
    return () => { alive = false; };
  }, [item?.id, item?.trackBatches, warehouseId]);
  if (!item?.trackBatches) return null;
  return <BatchSelect rows={rows ?? []} value={value} gone={!!rows && !!value && !rows.some((b) => b.batchId === value)} heldUsable={heldUsable} onChange={onChange} />;
}

/** The list itself, once its batches are here. `gone`: the batch chosen has nothing left in this warehouse; it is said, so that another can be chosen. */
export function BatchSelect({ rows, value, gone = false, heldUsable = true, onChange }: {
  rows: readonly BatchReportRow[]; value: string; gone?: boolean; heldUsable?: boolean; onChange(batchId: string): void;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  return (
    <select className="input small" style={{ marginTop: 4 }} value={value} aria-label={t('ex_batch')} onChange={(e) => onChange(e.target.value)}>
      <option value="">{t('ex_auto')}</option>
      {gone && <option value={value} disabled>{t('ex_gone')}</option>}
      {rows.map((b) => (
        <option key={b.batchId} value={b.batchId} disabled={b.held && !heldUsable}>
          {(b.batch || t('ex_noNumber'))}{b.expiry ? ` · ${i18n.date(b.expiry)}` : ''} · {i18n.qty(b.qtyMilli)}{b.state === 'expired' ? ` · ${t('ex_state_expired')}` : ''}{b.held ? ` · ${t('ex_held')}` : ''}
        </option>
      ))}
    </select>
  );
}

/**
 * 2.1: whether this plan has the pages a hold belongs to (medicines, or wholesale): holding a batch and its recall come
 * with them. Releasing one never asks: a company whose plan ended is not left with stock it can't sell.
 */
export const holdInPlan = (plan: { features: readonly string[] } | null | undefined): boolean =>
  !!plan && (plan.features.includes('pharmacy') || plan.features.includes('wholesale'));

/** A batch as the hold window names it. `held`: it is on hold, so the window releases it. */
export interface HoldTarget { id: string; number: string; expiry: string | null; held: boolean; itemName: Names }

/** 2.1: puts a batch on hold, or releases it: what that does in plain words, and a reason, which the audit log keeps. */
export function BatchHoldDialog({ batch, onClose, onDone }: { batch: HoldTarget; onClose(): void; onDone(): void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function save() {
    if (busy || !reason.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await (batch.held ? batchesApi.release(batch.id, reason.trim()) : batchesApi.hold(batch.id, reason.trim()));
      toast(t(batch.held ? 'ex_releaseDone' : 'ex_holdDone'));
      onDone();
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }
  return (
    <Modal title={t(batch.held ? 'ex_releaseTitle' : 'ex_holdTitle')} onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div>
          <strong>{i18n.name(batch.itemName)}</strong>
          <div className="muted small">{t('ex_batch')}: <span className="ltr">{batch.number || t('ex_noNumber')}</span>{batch.expiry ? ` · ${t('ex_expiry')}: ${i18n.date(batch.expiry)}` : ''}</div>
        </div>
        <p className="small" style={{ margin: 0 }}>{t(batch.held ? 'ex_releaseHelp' : 'ex_holdHelp')}</p>
        {!batch.held && !batch.number && <p className="alert warn small" style={{ margin: 0 }}>{t('ex_holdNoNumber')}</p>}
        <label className="field"><span>{t('ex_holdReason')}</span><input className="input" value={reason} maxLength={300} autoFocus onChange={(e) => setReason(e.target.value)} /></label>
        <ErrorBox error={error} />
        <div className="row">
          <button type="submit" className={'btn' + (batch.held ? ' primary' : ' danger')} disabled={busy || !reason.trim()}>{batch.held && <Icon name="check" size={16} />}{t(batch.held ? 'ex_release' : 'ex_hold')}</button>
          <button type="button" className="btn" onClick={onClose}>{t('cancel')}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Whether the server refused a document with this code on one of its lines. */
const refusedWith = (error: unknown, code: string): boolean =>
  error instanceof ApiError && error.code === 'validation' && Array.isArray(error.details) && (error.details as { code?: string }[]).some((d) => d.code === code);

/** Whether an error says some stock is past its expiry date (the 'warn' policy lets the user confirm and go on). */
export const isExpiredRefusal = (error: unknown): boolean => refusedWith(error, 'batch_expired');

/** 2.1: whether an error says a line's stock is a batch on hold; nothing to confirm: it sells again once it is released. */
export const isHeldRefusal = (error: unknown): boolean => refusedWith(error, 'batch_held');

/**
 * The confirmation before selling stock past its expiry date: an in-app dialog (it follows the page's direction, as
 * the browser's own box does not). `ask(error)` resolves true only when the company allows it ('warn') and the user
 * confirmed; any other error resolves false and shows as it is.
 */
export function useExpiredConfirm(): { dialog: ReactNode; ask(error: unknown): Promise<boolean> } {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const answer = useRef<((yes: boolean) => void) | null>(null);
  const close = (yes: boolean) => {
    setOpen(false);
    answer.current?.(yes);
    answer.current = null;
  };
  async function ask(error: unknown): Promise<boolean> {
    if (!isExpiredRefusal(error)) return false;
    try {
      if ((await batchesApi.settings()).expiredSales !== 'warn') return false;
    } catch {
      return false;
    }
    return new Promise<boolean>((resolve) => {
      answer.current = resolve;
      setOpen(true);
    });
  }
  const dialog = open ? (
    <Modal title={t('ex_expired')} onClose={() => close(false)}>
      <div className="stack">
        <p style={{ margin: 0 }}>{t('ex_confirmExpired')}</p>
        <div className="row">
          <button type="button" className="btn danger" onClick={() => close(true)}><Icon name="check" size={16} />{t('ex_sellAnyway')}</button>
          <button type="button" className="btn" onClick={() => close(false)} autoFocus>{t('cancel')}</button>
        </div>
      </div>
    </Modal>
  ) : null;
  return { dialog, ask };
}
