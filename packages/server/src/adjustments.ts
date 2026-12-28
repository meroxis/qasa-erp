import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { costOut, isIsoDate, lineAmount, MAX_BATCH_NO, todayIso, UNIT_CODES, type EntryInput, type Names, type UnitCode } from '@qasa/core';
import type { Db } from './db.ts';
import { nextSequence, transaction } from './db.ts';
import { audit, auditWork } from './audit.ts';
import { AppError, conflict, invalid, notFound } from './errors.ts';
import { withItems } from './line-items.ts';
import { loadAccounts } from './accounts.ts';
import { assertValid, insertEntry, nextNumber, reverseEntryInternal } from './journal.ts';
import { addStockMove, stockOf } from './items.ts';
import { isPeriodLocked, readSetting, writeSetting } from './settings.ts';
import { inWarehousesSql, userBranchLists } from './branches.ts';
import type { Actor } from './auth.ts';
import type { ApiExtension, ApiRequest } from './routes.ts';
import { onceOnly } from './idempotency.ts';
import { resolveLines } from './item-units.ts';
import {
  addTaken, allocateOut, assertReversible, batchColumns, batchTracking, cancelBatchMoves, inboundBatch, lineBatchErrors, writeBatchMoves,
  type BatchError, type BatchMove
} from './batches.ts';

/**
 * Stock adjustments (every plan): goods that leave a warehouse without a sale (damaged, lost, expired, used in the
 * company, issued to a job order) or come in without a purchase (a count surplus), at cost. A line takes out (−) at the
 * warehouse's weighted average cost or adds (+) at a given unit cost (else the current average). Posting makes one
 * IQD journal entry at once, as stock documents do: what leaves is Dr the reason's loss or expense account / Cr the
 * warehouse's stock account; what comes in is Dr the warehouse / Cr the gain account. Issued to a job, the cost is
 * also counted as the job's materials (job_costs, by the entry). Cancelling reverses the entry and the stock moves.
 * The count mode turns counted quantities into such lines (reason "count").
 */

export const ADJUSTMENT_REASONS = ['damaged', 'lost', 'expired', 'count', 'internal_use', 'job', 'other'] as const;
export type AdjustmentReason = (typeof ADJUSTMENT_REASONS)[number];
export type AdjustmentStatus = 'draft' | 'posted' | 'cancelled';
export type AdjustmentAction = 'edit' | 'delete' | 'post' | 'cancel';

/** Where the value goes by default: losses and other expenses (39), commodity supplies (32), other revenue (49). */
export interface AdjustmentAccounts {
  damaged: string;
  lost: string;
  expired: string;
  internal_use: string;
  job: string;
  other: string;
  /** a count shortage */
  count: string;
  /** what comes in (a count surplus, goods found) */
  gain: string;
}

export const DEFAULT_ADJUSTMENT_ACCOUNTS: AdjustmentAccounts = {
  damaged: '39', lost: '39', expired: '39', internal_use: '32', job: '32', other: '39', count: '39', gain: '49'
};

const SETTING = 'adjustment_accounts';

/**
 * qtyMilli: + in, − out, in base units. unit + unitQtyMilli (1.1): the quantity typed in one of the item's units (with
 * its sign); unitCost is then per that unit.
 */
export interface AdjustmentLineInput {
  itemId: string;
  qtyMilli: number;
  unitCost?: number | undefined;
  unit?: UnitCode | undefined;
  unitQtyMilli?: number | undefined;
  unitFactorMilli?: number | undefined;
  /** 1.1 batches: what comes in names its batch (else the batch with no number); what goes out may be pinned to one */
  batchNo?: string | null | undefined;
  expiry?: string | null | undefined;
  batchId?: string | null | undefined;
}

/** What a request may send for a line: a base quantity, or a unit and the quantity typed in it. */
export type AdjustmentLineRequest = Omit<AdjustmentLineInput, 'qtyMilli' | 'unitFactorMilli'> & { qtyMilli?: number | undefined };

export interface AdjustmentInput {
  date: string;
  warehouseId: string;
  reason: AdjustmentReason;
  /** Overrides the reason's default account for what leaves. */
  accountCode?: string | undefined;
  jobId?: string | undefined;
  notes?: string | undefined;
  lines: AdjustmentLineInput[];
}

export interface AdjustmentLineView {
  seq: number;
  itemId: string;
  itemCode: string;
  itemName: Names;
  unit: UnitCode;
  qtyMilli: number;
  unitCost: number | null;
  /** IQD value that moved (positive in, negative out); set once posted. */
  value: number | null;
  /** On hand in the warehouse now. */
  stockMilli: number;
  /** 1.1: the unit the line was typed in (null: the base unit), its factor then and the quantity as typed */
  lineUnit: UnitCode | null;
  unitFactorMilli: number | null;
  unitQtyMilli: number | null;
  batchNo: string | null;
  expiry: string | null;
  batchId: string | null;
}

export interface AdjustmentSummary {
  id: string;
  number: string | null;
  date: string;
  status: AdjustmentStatus;
  reason: AdjustmentReason;
  warehouseId: string;
  warehouseName: Names;
  lineCount: number;
  /** IQD: what left and what came in, once posted. */
  valueOut: number;
  valueIn: number;
  job: { id: string; number: string; title: string } | null;
  notes: string;
  createdBy: string;
}

export interface AdjustmentView extends AdjustmentSummary {
  accountCode: string;
  accountName: Names | null;
  gainAccountCode: string;
  entry: { id: string; number: string | null } | null;
  reversal: { id: string; number: string | null } | null;
  createdAt: string;
  lines: AdjustmentLineView[];
  actions: AdjustmentAction[];
  /** 1.1: made by a count limited to some categories and brands: which (null: a count of every item, or no count) */
  countScope: CountScope | null;
}

interface Row {
  id: string; number: string | null; date: string; warehouse_id: string; reason: AdjustmentReason; account_code: string | null; job_id: string | null;
  status: AdjustmentStatus; entry_id: string | null; notes: string | null; created_by: string; created_at: string;
  prepared_by_id: string | null;
  w_ar: string; w_en: string; w_ku: string;
}

/**
 * Posting or cancelling makes an approved entry at once. With "separate duties" on, that is the approver's step and not
 * the preparer's: it needs the approver's permission and someone other than the one who prepared the draft.
 */
function assertMayPost(db: Db, row: Row, actor: Actor): void {
  if (readSetting(db, 'separate_duties') !== '1') return;
  if (!actor.permissions.includes('entries.approve')) throw new AppError(403, 'forbidden', { need: 'entries.approve' });
  if (actor.id && row.prepared_by_id === actor.id) throw conflict('same_person');
}

const SELECT = `SELECT a.*, w.name_ar AS w_ar, w.name_en AS w_en, w.name_ku AS w_ku
                FROM stock_adjustments a JOIN warehouses w ON w.id = a.warehouse_id`;

export function adjustmentAccounts(db: Db): AdjustmentAccounts {
  let stored: Partial<AdjustmentAccounts> = {};
  try {
    stored = JSON.parse(readSetting(db, SETTING) ?? '{}') as Partial<AdjustmentAccounts>;
  } catch {
    stored = {};
  }
  return { ...DEFAULT_ADJUSTMENT_ACCOUNTS, ...stored };
}

/**
 * What goes out is charged to an expense or loss (under 3); what comes in is a gain (under 4). Nothing else: a stock
 * user posts these entries without a checker, so they must not reach a safe, a bank, a customer or capital.
 */
function postableAccount(db: Db, code: string | undefined | null, side: 'out' | 'in' = 'out'): boolean {
  if (!code) return false;
  const a = loadAccounts(db).find((x) => x.code === code);
  return !!a && a.postable && a.code.startsWith(side === 'out' ? '3' : '4');
}

export function updateAdjustmentAccounts(db: Db, patch: Partial<AdjustmentAccounts>, actor: Actor): AdjustmentAccounts {
  const next = { ...adjustmentAccounts(db), ...patch };
  const errors = (Object.keys(next) as (keyof AdjustmentAccounts)[])
    .filter((k) => !postableAccount(db, next[k], k === 'gain' ? 'in' : 'out')).map((k) => ({ code: 'account_invalid', field: k }));
  if (errors.length) throw invalid(errors);
  transaction(db, () => {
    writeSetting(db, SETTING, JSON.stringify(next));
    audit(db, actor.name, 'update', 'adjustment_settings', null, patch);
  });
  return next;
}

const lossAccountOf = (db: Db, row: { reason: AdjustmentReason; account_code: string | null }) =>
  row.account_code ?? adjustmentAccounts(db)[row.reason];

function jobOf(db: Db, jobId: string | null): { id: string; number: string; title: string } | null {
  if (!jobId) return null;
  const j = db.prepare('SELECT id, number, title FROM jobs WHERE id = ?').get(jobId) as { id: string; number: string; title: string } | undefined;
  return j ?? null;
}

/** IQD that moved by line (from the stock moves the posting made), out negative. */
function movedValues(db: Db, id: string): Map<string, { qty: number; value: number }[]> {
  const rows = db.prepare("SELECT item_id, qty_milli, value FROM stock_moves WHERE source_type = 'adjustment' AND source_id = ? ORDER BY id")
    .all(id) as { item_id: string; qty_milli: number; value: number }[];
  const map = new Map<string, { qty: number; value: number }[]>();
  for (const r of rows) {
    const list = map.get(r.item_id) ?? [];
    list.push({ qty: Number(r.qty_milli), value: Number(r.value) });
    map.set(r.item_id, list);
  }
  return map;
}

function actionsFor(row: Row): AdjustmentAction[] {
  if (row.status === 'draft') return ['edit', 'delete', 'post'];
  if (row.status === 'posted') return ['cancel'];
  return [];
}

function loadRow(db: Db, id: string): Row {
  const row = db.prepare(`${SELECT} WHERE a.id = ?`).get(id) as Row | undefined;
  if (!row) throw notFound('adjustment');
  return row;
}

function totalsOf(db: Db, id: string): { out: number; in: number } {
  const t = db.prepare(`SELECT COALESCE(SUM(CASE WHEN value < 0 THEN -value ELSE 0 END), 0) AS out_v,
                               COALESCE(SUM(CASE WHEN value > 0 THEN value ELSE 0 END), 0) AS in_v
                        FROM stock_moves WHERE source_type = 'adjustment' AND source_id = ?`).get(id) as { out_v: number; in_v: number };
  return { out: Number(t.out_v), in: Number(t.in_v) };
}

function summaryOf(db: Db, r: Row, lineCount: number): AdjustmentSummary {
  const totals = r.status === 'draft' ? { out: 0, in: 0 } : totalsOf(db, r.id);
  return {
    id: r.id, number: r.number, date: r.date, status: r.status, reason: r.reason, warehouseId: r.warehouse_id,
    warehouseName: { ar: r.w_ar, en: r.w_en, ku: r.w_ku }, lineCount, valueOut: totals.out, valueIn: totals.in,
    job: jobOf(db, r.job_id), notes: r.notes ?? '', createdBy: r.created_by
  };
}

export function getAdjustment(db: Db, id: string): AdjustmentView {
  const r = loadRow(db, id);
  const lines = db.prepare(`SELECT l.seq, l.item_id, l.qty_milli, l.unit_cost, l.unit AS line_unit, l.unit_factor_milli, l.unit_qty_milli, l.batch_no, l.expiry, l.batch_id,
                                   i.code, i.name_ar, i.name_en, i.name_ku, i.unit
                            FROM stock_adjustment_lines l JOIN items i ON i.id = l.item_id WHERE l.adjustment_id = ? ORDER BY l.seq`)
    .all(id) as {
      seq: number; item_id: string; qty_milli: number; unit_cost: number | null; code: string; name_ar: string; name_en: string; name_ku: string; unit: UnitCode;
      line_unit: UnitCode | null; unit_factor_milli: number | null; unit_qty_milli: number | null;
      batch_no: string | null; expiry: string | null; batch_id: string | null;
    }[];
  const moved = r.status === 'draft' ? new Map<string, { qty: number; value: number }[]>() : movedValues(db, id);
  const account = lossAccountOf(db, r);
  const accounts = loadAccounts(db);
  const acc = accounts.find((a) => a.code === account);
  const entry = r.entry_id
    ? (db.prepare('SELECT id, number, reversed_by_id FROM entries WHERE id = ?').get(r.entry_id) as { id: string; number: string | null; reversed_by_id: string | null } | undefined)
    : undefined;
  const reversal = entry?.reversed_by_id
    ? (db.prepare('SELECT id, number FROM entries WHERE id = ?').get(entry.reversed_by_id) as { id: string; number: string | null } | undefined)
    : undefined;
  return {
    ...summaryOf(db, r, lines.length),
    accountCode: account, accountName: acc?.name ?? null, gainAccountCode: adjustmentAccounts(db).gain,
    entry: entry ? { id: entry.id, number: entry.number } : null,
    reversal: reversal ? { id: reversal.id, number: reversal.number } : null,
    createdAt: r.created_at,
    countScope: scopeOf((db.prepare('SELECT scope FROM stock_counts WHERE adjustment_id = ? LIMIT 1').get(id) as { scope: string | null } | undefined)?.scope ?? null),
    lines: lines.map((l) => {
      // the posting's own move for this line (an item can be on several lines: taken in order)
      const list = moved.get(l.item_id);
      const m = list?.shift();
      return {
        seq: l.seq, itemId: l.item_id, itemCode: l.code, itemName: { ar: l.name_ar, en: l.name_en, ku: l.name_ku }, unit: l.unit,
        qtyMilli: Number(l.qty_milli), unitCost: l.unit_cost === null ? null : Number(l.unit_cost), value: m ? m.value : null,
        stockMilli: stockOf(db, l.item_id, r.warehouse_id).qtyMilli,
        lineUnit: l.line_unit ?? null, unitFactorMilli: l.unit_factor_milli === null ? null : Number(l.unit_factor_milli),
        unitQtyMilli: l.unit_qty_milli === null ? null : Number(l.unit_qty_milli),
        batchNo: l.batch_no ?? null, expiry: l.expiry ?? null, batchId: l.batch_id ?? null
      };
    }),
    actions: actionsFor(r)
  };
}

/** `warehouses`: a user limited to branches gets the adjustments of theirs only. */
export function listAdjustments(db: Db, f: {
  status?: AdjustmentStatus | undefined; warehouseId?: string | undefined; reason?: AdjustmentReason | undefined; limit?: number | undefined; warehouses?: readonly string[] | null | undefined
} = {}): AdjustmentSummary[] {
  const where: string[] = [];
  const params: string[] = [];
  if (f.status) { where.push('a.status = ?'); params.push(f.status); }
  if (f.warehouseId) { where.push('a.warehouse_id = ?'); params.push(f.warehouseId); }
  if (f.reason) { where.push('a.reason = ?'); params.push(f.reason); }
  if (f.warehouses) { where.push(inWarehousesSql('a.warehouse_id', f.warehouses)); params.push(...f.warehouses); }
  const limit = Math.min(f.limit ?? 200, 1000);
  const rows = db.prepare(`${SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.date DESC, a.created_at DESC LIMIT ${limit}`)
    .all(...params) as unknown as Row[];
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const marks = ids.map(() => '?').join(',');
  const counts = new Map((db.prepare(`SELECT adjustment_id AS id, COUNT(*) AS n FROM stock_adjustment_lines WHERE adjustment_id IN (${marks}) GROUP BY adjustment_id`)
    .all(...ids) as { id: string; n: number }[]).map((x) => [x.id, Number(x.n)]));
  const totals = new Map((db.prepare(`SELECT source_id AS id, COALESCE(SUM(CASE WHEN value < 0 THEN -value ELSE 0 END), 0) AS out_v,
                                             COALESCE(SUM(CASE WHEN value > 0 THEN value ELSE 0 END), 0) AS in_v
                                      FROM stock_moves WHERE source_type = 'adjustment' AND source_id IN (${marks}) GROUP BY source_id`)
    .all(...ids) as { id: string; out_v: number; in_v: number }[]).map((x) => [x.id, { out: Number(x.out_v), in: Number(x.in_v) }]));
  const jobIds = [...new Set(rows.map((r) => r.job_id).filter((x): x is string => !!x))];
  const jobs = new Map(jobIds.length
    ? (db.prepare(`SELECT id, number, title FROM jobs WHERE id IN (${jobIds.map(() => '?').join(',')})`).all(...jobIds) as { id: string; number: string; title: string }[]).map((j) => [j.id, j])
    : []);
  return rows.map((r) => {
    const t = totals.get(r.id) ?? { out: 0, in: 0 };
    return {
      id: r.id, number: r.number, date: r.date, status: r.status, reason: r.reason, warehouseId: r.warehouse_id,
      warehouseName: { ar: r.w_ar, en: r.w_en, ku: r.w_ku }, lineCount: counts.get(r.id) ?? 0, valueOut: t.out, valueIn: t.in,
      job: r.job_id ? jobs.get(r.job_id) ?? null : null, notes: r.notes ?? '', createdBy: r.created_by
    };
  });
}

function assertInput(db: Db, input: AdjustmentInput): void {
  const errors: { code: string; line?: number; period?: string; field?: string }[] = [];
  if (!isIsoDate(input.date)) errors.push({ code: 'date_invalid' });
  else if (isPeriodLocked(db, input.date)) errors.push({ code: 'period_locked', period: input.date.slice(0, 7) });
  const wh = db.prepare('SELECT active FROM warehouses WHERE id = ?').get(input.warehouseId) as { active: number } | undefined;
  if (!wh || Number(wh.active) !== 1) errors.push({ code: 'warehouse_invalid' });
  if (!(ADJUSTMENT_REASONS as readonly string[]).includes(input.reason)) errors.push({ code: 'adj_reason_invalid' });
  if (input.accountCode !== undefined && !postableAccount(db, input.accountCode)) errors.push({ code: 'account_invalid', field: 'accountCode' });
  if (input.reason === 'job') {
    if (!input.jobId) errors.push({ code: 'adj_job_required' });
    else {
      const job = db.prepare('SELECT status FROM jobs WHERE id = ?').get(input.jobId) as { status: string } | undefined;
      if (!job || job.status === 'cancelled') errors.push({ code: 'adj_job_invalid' });
    }
  } else if (input.jobId) errors.push({ code: 'adj_job_only_for_job' });
  if (!Array.isArray(input.lines) || input.lines.length === 0) errors.push({ code: 'lines_required' });
  else {
    const find = db.prepare('SELECT track_stock, active FROM items WHERE id = ?');
    input.lines.forEach((l, i) => {
      const item = find.get(l.itemId) as { track_stock: number; active: number } | undefined;
      if (!item || Number(item.active) !== 1) errors.push({ code: 'item_invalid', line: i + 1 });
      else if (Number(item.track_stock) !== 1) errors.push({ code: 'item_not_stock', line: i + 1 });
      if (!Number.isSafeInteger(l.qtyMilli) || l.qtyMilli === 0) errors.push({ code: 'line_qty_invalid', line: i + 1 });
      else if (input.reason === 'job' && l.qtyMilli > 0) errors.push({ code: 'adj_job_outs_only', line: i + 1 });
      if (l.unitCost !== undefined && (!Number.isSafeInteger(l.unitCost) || l.unitCost < 0)) errors.push({ code: 'line_price_invalid', line: i + 1 });
      if (item) errors.push(...lineBatchErrors(db, l.itemId, l, i + 1));
    });
  }
  if (errors.length) throw invalid(errors);
}

function writeLines(db: Db, id: string, lines: AdjustmentLineInput[]): void {
  db.prepare('DELETE FROM stock_adjustment_lines WHERE adjustment_id = ?').run(id);
  const insert = db.prepare(`INSERT INTO stock_adjustment_lines (adjustment_id, seq, item_id, qty_milli, unit_cost, unit, unit_factor_milli, unit_qty_milli, batch_no, expiry, batch_id)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  lines.forEach((l, i) => insert.run(id, i + 1, l.itemId, l.qtyMilli, l.qtyMilli > 0 && l.unitCost !== undefined ? l.unitCost : null,
    l.unit ?? null, l.unit ? l.unitFactorMilli ?? null : null, l.unit ? l.unitQtyMilli ?? null : null,
    ...(l.qtyMilli > 0 ? batchColumns({ batchNo: l.batchNo, expiry: l.expiry }) : batchColumns({ batchId: l.batchId }))));
}

const withUnits = <T extends { lines: (AdjustmentLineInput | AdjustmentLineRequest)[] }>(db: Db, input: T): T =>
  (Array.isArray(input.lines) ? { ...input, lines: resolveLines(db, input.lines) } : input);

export function createAdjustment(db: Db, raw: AdjustmentInput | (Omit<AdjustmentInput, 'lines'> & { lines: AdjustmentLineRequest[] }), actor: Actor): AdjustmentView {
  const input = withUnits(db, raw) as AdjustmentInput;
  assertInput(db, input);
  const id = randomUUID();
  transaction(db, () => {
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO stock_adjustments (id, number, date, warehouse_id, reason, account_code, job_id, status, entry_id, notes, created_by, prepared_by_id, created_at, updated_at)
                VALUES (?, NULL, ?, ?, ?, ?, ?, 'draft', NULL, ?, ?, ?, ?, ?)`)
      .run(id, input.date, input.warehouseId, input.reason, input.accountCode ?? null, input.jobId ?? null, input.notes?.trim() || null, actor.name, actor.id, now, now);
    writeLines(db, id, input.lines);
    audit(db, actor.name, 'create', 'adjustment', id, { reason: input.reason, lines: input.lines.length });
  });
  return getAdjustment(db, id);
}

export function updateAdjustment(db: Db, id: string, raw: AdjustmentInput | (Omit<AdjustmentInput, 'lines'> & { lines: AdjustmentLineRequest[] }), actor: Actor): AdjustmentView {
  const row = loadRow(db, id);
  if (row.status !== 'draft') throw conflict('action_not_allowed', { status: row.status, action: 'edit' });
  const input = withUnits(db, raw) as AdjustmentInput;
  assertInput(db, input);
  transaction(db, () => {
    // the editor is responsible for the draft now (as for a voucher)
    db.prepare('UPDATE stock_adjustments SET date = ?, warehouse_id = ?, reason = ?, account_code = ?, job_id = ?, notes = ?, prepared_by_id = ?, updated_at = ? WHERE id = ?')
      .run(input.date, input.warehouseId, input.reason, input.accountCode ?? null, input.jobId ?? null, input.notes?.trim() || null, actor.id, new Date().toISOString(), id);
    writeLines(db, id, input.lines);
    audit(db, actor.name, 'update', 'adjustment', id);
  });
  return getAdjustment(db, id);
}

export function deleteAdjustment(db: Db, id: string, actor: Actor): void {
  const row = loadRow(db, id);
  if (row.status !== 'draft') throw conflict('action_not_allowed', { status: row.status, action: 'delete' });
  transaction(db, () => {
    db.prepare('DELETE FROM stock_adjustment_lines WHERE adjustment_id = ?').run(id);
    db.prepare('DELETE FROM stock_adjustments WHERE id = ?').run(id);
    audit(db, actor.name, 'delete', 'adjustment', id);
  });
}

function warehouseAccount(db: Db, warehouseId: string): string {
  return (db.prepare('SELECT account_code FROM warehouses WHERE id = ?').get(warehouseId) as { account_code: string }).account_code;
}

export type AdjustmentLang = 'ar' | 'en' | 'ku';

/** What the entry says, in the language of whoever posts it (it stays on the printed voucher). */
const REASON_WORDS: Record<AdjustmentLang, Record<AdjustmentReason, string>> = {
  ar: {
    damaged: 'بضاعة تالفة', lost: 'بضاعة مفقودة', expired: 'بضاعة منتهية الصلاحية', count: 'فروقات جرد المخزن',
    internal_use: 'مستخدمة داخل الشركة', job: 'مصروفة لأمر عمل', other: 'تسوية مخزنية'
  },
  en: {
    damaged: 'Damaged goods', lost: 'Lost goods', expired: 'Expired goods', count: 'Stock count difference',
    internal_use: 'Used in the company', job: 'Issued to a job', other: 'Stock adjustment'
  },
  ku: {
    damaged: 'کاڵای تەلەف', lost: 'کاڵای ونبوو', expired: 'کاڵای بەسەرچوو', count: 'جیاوازیی جەردی کۆگا',
    internal_use: 'بەکارهاتوو لە ناو کۆمپانیا', job: 'دەرکراو بۆ کار', other: 'ڕاستکردنەوەی کۆگا'
  }
};

export function postAdjustment(db: Db, id: string, actor: Actor, lang: AdjustmentLang = 'ar'): AdjustmentView {
  const row = loadRow(db, id);
  if (row.status !== 'draft') throw conflict('action_not_allowed', { status: row.status, action: 'post' });
  assertMayPost(db, row, actor);
  const view = getAdjustment(db, id);
  assertInput(db, {
    date: view.date, warehouseId: view.warehouseId, reason: view.reason, accountCode: row.account_code ?? undefined, jobId: row.job_id ?? undefined,
    lines: view.lines.map((l) => ({ itemId: l.itemId, qtyMilli: l.qtyMilli, unitCost: l.unitCost ?? undefined }))
  });
  const lossAccount = lossAccountOf(db, row);
  const gainAccount = adjustmentAccounts(db).gain;
  if (!postableAccount(db, lossAccount)) throw invalid([{ code: 'account_invalid', field: 'accountCode' }]);
  if (view.lines.some((l) => l.qtyMilli > 0) && !postableAccount(db, gainAccount, 'in')) throw invalid([{ code: 'account_invalid', field: 'gain' }]);

  // work through the lines in order, as the stock stands after each one
  const stock = new Map<string, { qtyMilli: number; value: number }>();
  const errors: { code: string; line: number; available?: number }[] = [];
  const moves: { itemId: string; qtyMilli: number; value: number }[] = [];
  for (const l of view.lines) {
    const s = stock.get(l.itemId) ?? stockOf(db, l.itemId, view.warehouseId);
    if (l.qtyMilli < 0) {
      const out = -l.qtyMilli;
      if (s.qtyMilli < out) errors.push({ code: 'stock_insufficient', line: l.seq, available: Math.max(0, s.qtyMilli) });
      const value = costOut(s.qtyMilli, s.value, out);
      stock.set(l.itemId, { qtyMilli: s.qtyMilli - out, value: s.value - value });
      moves.push({ itemId: l.itemId, qtyMilli: l.qtyMilli, value: -value });
    } else {
      let value: number;
      if (l.unitCost !== null) value = lineAmount(l.lineUnit && l.unitQtyMilli !== null ? l.unitQtyMilli : l.qtyMilli, l.unitCost);
      else if (s.qtyMilli > 0) value = Math.round((s.value * l.qtyMilli) / s.qtyMilli);
      else {
        errors.push({ code: 'adj_cost_required', line: l.seq });
        value = 0;
      }
      stock.set(l.itemId, { qtyMilli: s.qtyMilli + l.qtyMilli, value: s.value + value });
      moves.push({ itemId: l.itemId, qtyMilli: l.qtyMilli, value });
    }
  }
  const itemOf = (line: number) => view.lines.find((l) => l.seq === line)?.itemId;
  if (errors.length) throw invalid(withItems(db, errors, itemOf));

  // batch items: what leaves comes from the pinned batch or earliest expiry first (expired stock may be written off);
  // what comes in goes into its named batch, else the batch with no number for its expiry date (a count surplus)
  const batchMoves: BatchMove[] = [];
  const inbound: { lineNo: number; itemId: string; qtyMilli: number; batchNo: string | null; expiry: string | null }[] = [];
  const taken = new Map<string, number>();
  const batchErrors: (BatchError | { code: string; line: number })[] = [];
  // 2.1: goods used up on a job or by the company itself are used, not written off: never from a batch on hold
  const held = view.reason === 'job' || view.reason === 'internal_use' ? 'refuse' as const : undefined;
  for (const l of view.lines) {
    const tracking = batchTracking(db, l.itemId);
    if (!tracking.batches) continue;
    if (l.qtyMilli < 0) {
      const r = allocateOut(db, { itemId: l.itemId, warehouseId: view.warehouseId, qtyMilli: -l.qtyMilli, date: view.date, line: l.seq, purpose: 'other', pinned: l.batchId, held }, taken);
      if ('code' in r) { batchErrors.push(r); continue; }
      addTaken(taken, r.picks);
      for (const p of r.picks) batchMoves.push({ batchId: p.batchId, itemId: l.itemId, warehouseId: view.warehouseId, qtyMilli: -p.qtyMilli, lineNo: l.seq });
    } else {
      // a surplus of an item with expiry dates needs its date too, numbered or not (else it would never show as expired)
      if (tracking.expiry && !l.expiry) batchErrors.push({ code: 'expiry_required', line: l.seq });
      inbound.push({ lineNo: l.seq, itemId: l.itemId, qtyMilli: l.qtyMilli, batchNo: l.batchNo, expiry: l.expiry });
    }
  }
  if (batchErrors.length) throw invalid(withItems(db, batchErrors, itemOf));

  const outTotal = moves.filter((m) => m.value < 0).reduce((s, m) => s - m.value, 0);
  const inTotal = moves.filter((m) => m.value > 0).reduce((s, m) => s + m.value, 0);
  const stockAccount = warehouseAccount(db, view.warehouseId);

  transaction(db, () => {
    const number = `ADJ-${view.date.slice(0, 4)}-${String(nextSequence(db, `adjustment:${view.date.slice(0, 4)}`)).padStart(4, '0')}`;
    const now = new Date().toISOString();
    let entryId: string | null = null;
    if (outTotal > 0 || inTotal > 0) {
      const description = `${number} · ${REASON_WORDS[lang][view.reason]}${view.job ? ` · ${view.job.number}` : ''}${view.notes ? ` · ${view.notes}` : ''}`.slice(0, 300);
      const lines: EntryInput['lines'] = [];
      if (outTotal > 0) {
        lines.push({ accountCode: lossAccount, debit: outTotal, credit: 0, description });
        lines.push({ accountCode: stockAccount, debit: 0, credit: outTotal, description });
      }
      if (inTotal > 0) {
        lines.push({ accountCode: stockAccount, debit: inTotal, credit: 0, description });
        lines.push({ accountCode: gainAccount, debit: 0, credit: inTotal, description });
      }
      const entry: EntryInput = { type: 'journal', date: view.date, currency: 'IQD', rateX100: 100, description, lines };
      assertValid(db, entry);
      entryId = insertEntry(db, entry, actor.name, null);
      // like stock documents and invoices, the document posts its entry at once
      db.prepare(`UPDATE entries SET status = 'approved', number = ?, checked_by = ?, checked_at = ?, approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?`)
        .run(nextNumber(db, 'journal', view.date), actor.name, now, actor.name, now, now, entryId);
    }
    for (const m of moves) {
      addStockMove(db, { itemId: m.itemId, warehouseId: view.warehouseId, date: view.date, qtyMilli: m.qtyMilli, value: m.value, sourceType: 'adjustment', sourceId: id });
    }
    for (const l of inbound) {
      const b = inboundBatch(db, l.itemId, l, l.lineNo, view.date);
      if (b) batchMoves.push({ batchId: b.batchId, itemId: l.itemId, warehouseId: view.warehouseId, qtyMilli: l.qtyMilli, lineNo: l.lineNo });
    }
    writeBatchMoves(db, batchMoves, view.date, 'adjustment', id);
    if (view.reason === 'job' && row.job_id && entryId && outTotal > 0) {
      db.prepare(`INSERT INTO job_costs (id, job_id, category, invoice_id, entry_id, amount, description, created_by, created_at)
                  VALUES (?, ?, 'materials', NULL, ?, ?, ?, ?, ?)`)
        .run(randomUUID(), row.job_id, entryId, outTotal, `${number} · ${view.notes || REASON_WORDS[lang].job}`.slice(0, 300), actor.name, now);
    }
    db.prepare(`UPDATE stock_adjustments SET status = 'posted', number = ?, entry_id = ?, updated_at = ? WHERE id = ?`).run(number, entryId, now, id);
    audit(db, actor.name, 'post', 'adjustment', id, { number, entryId, out: outTotal, in: inTotal });
  });
  return getAdjustment(db, id);
}

/** Cancels a posted adjustment: its entry is reversed, its stock moves undone (what came in must still be there). */
export function cancelAdjustment(db: Db, id: string, actor: Actor, date?: string): AdjustmentView {
  const row = loadRow(db, id);
  if (row.status !== 'posted') throw conflict('action_not_allowed', { status: row.status, action: 'cancel' });
  assertMayPost(db, row, actor);
  // (no date: today, or the adjustment's own date when that is later: a reversal is never dated before what it reverses)
  const cancelDate = date ?? (todayIso() < row.date ? row.date : todayIso());
  if (!isIsoDate(cancelDate)) throw invalid([{ code: 'date_invalid' }]);
  if (cancelDate < row.date) throw invalid([{ code: 'date_before_document' }]);
  if (isPeriodLocked(db, cancelDate)) throw invalid([{ code: 'period_locked', period: cancelDate.slice(0, 7) }]);
  const moves = db.prepare("SELECT item_id, qty_milli, value FROM stock_moves WHERE source_type = 'adjustment' AND source_id = ? ORDER BY id")
    .all(id) as { item_id: string; qty_milli: number; value: number }[];
  // what came in leaves again: it must still be on hand
  const lineOf = new Map((db.prepare('SELECT item_id, MIN(seq) AS seq FROM stock_adjustment_lines WHERE adjustment_id = ? AND qty_milli > 0 GROUP BY item_id')
    .all(id) as { item_id: string; seq: number }[]).map((r) => [r.item_id, Number(r.seq)]));
  const remaining = new Map<string, { qtyMilli: number; value: number }>();
  const errors: { code: string; line: number; itemId: string; available?: number }[] = [];
  for (const m of moves) {
    if (Number(m.qty_milli) < 0) continue;
    const s = remaining.get(m.item_id) ?? stockOf(db, m.item_id, row.warehouse_id);
    const after = { qtyMilli: s.qtyMilli - Number(m.qty_milli), value: s.value - Number(m.value) };
    const line = lineOf.get(m.item_id) ?? 0;
    if (after.qtyMilli < 0) errors.push({ code: 'stock_insufficient', line, itemId: m.item_id, available: Math.max(0, s.qtyMilli) });
    else if (after.value < 0 || (after.qtyMilli === 0 && after.value !== 0)) errors.push({ code: 'stock_already_used', line, itemId: m.item_id });
    remaining.set(m.item_id, after);
  }
  if (errors.length) throw invalid(withItems(db, errors));
  assertReversible(db, 'adjustment', id);
  transaction(db, () => {
    const reversalId = row.entry_id ? reverseEntryInternal(db, row.entry_id, actor.name, cancelDate) : null;
    for (const m of moves) {
      addStockMove(db, { itemId: m.item_id, warehouseId: row.warehouse_id, date: cancelDate, qtyMilli: -Number(m.qty_milli), value: -Number(m.value), sourceType: 'adjustment_cancel', sourceId: id });
    }
    cancelBatchMoves(db, 'adjustment', id, cancelDate, moves.map((m) => ({ itemId: m.item_id, warehouseId: row.warehouse_id })));
    // the job no longer counts these materials
    if (row.entry_id) db.prepare('DELETE FROM job_costs WHERE entry_id = ?').run(row.entry_id);
    db.prepare("UPDATE stock_adjustments SET status = 'cancelled', updated_at = ? WHERE id = ?").run(new Date().toISOString(), id);
    audit(db, actor.name, 'cancel', 'adjustment', id, { reversalId });
  });
  return getAdjustment(db, id);
}

// ——— stock count ———

/**
 * 1.1: a count limited to some categories (their subcategories with them) and/or brands: only those items are on its
 * sheet, counted, and adjusted when it is finished; every other item is left alone. Both empty: every item.
 */
export interface CountScope { categoryIds: string[]; brandIds: string[] }
export const MAX_SCOPE_IDS = 50;

/** A count's scope as kept (JSON), or null for every item. */
function scopeOf(text: string | null): CountScope | null {
  if (!text) return null;
  try {
    const v = JSON.parse(text) as Partial<CountScope>;
    const list = (x: unknown) => (Array.isArray(x) ? x.filter((i): i is string => typeof i === 'string').slice(0, MAX_SCOPE_IDS) : []);
    const scope = { categoryIds: list(v.categoryIds), brandIds: list(v.brandIds) };
    return scope.categoryIds.length || scope.brandIds.length ? scope : null;
  } catch {
    return null;
  }
}

/** A scope given when a count starts: known categories and brands only, no repeats; null when it limits nothing. */
function checkScope(db: Db, scope: Partial<CountScope> | undefined): CountScope | null {
  const categoryIds = [...new Set(scope?.categoryIds ?? [])];
  const brandIds = [...new Set(scope?.brandIds ?? [])];
  if (categoryIds.length > MAX_SCOPE_IDS || brandIds.length > MAX_SCOPE_IDS) throw invalid([{ code: 'count_scope_invalid' }]);
  for (const c of categoryIds) if (!db.prepare('SELECT 1 FROM item_categories WHERE id = ?').get(c)) throw invalid([{ code: 'category_invalid' }]);
  for (const b of brandIds) if (!db.prepare('SELECT 1 FROM brands WHERE id = ?').get(b)) throw invalid([{ code: 'brand_invalid' }]);
  return categoryIds.length || brandIds.length ? { categoryIds, brandIds } : null;
}

/** SQL (with its parameters) for "item `i` is in the scope". */
function inScopeSql(scope: CountScope | null): [string, string[]] {
  if (!scope) return ['1 = 1', []];
  const parts: string[] = [];
  const params: string[] = [];
  if (scope.categoryIds.length) {
    const marks = scope.categoryIds.map(() => '?').join(', ');
    parts.push(`(i.category_id IN (${marks}) OR i.category_id IN (SELECT id FROM item_categories WHERE parent_id IN (${marks})))`);
    params.push(...scope.categoryIds, ...scope.categoryIds);
  }
  if (scope.brandIds.length) {
    parts.push(`i.brand_id IN (${scope.brandIds.map(() => '?').join(', ')})`);
    params.push(...scope.brandIds);
  }
  return [parts.join(' AND '), params];
}

/** units (1.1): the item's other units with their factors, so the sheet can show the stock in boxes and strips too (counts stay in base units). */
export interface CountSheetRow {
  itemId: string; code: string; barcode: string; name: Names; unit: UnitCode; stockMilli: number; units: { unit: UnitCode; factorMilli: number }[];
  /** 1.1: for a count limited to some categories and brands */
  categoryId: string | null; brandId: string | null;
}

/** The stock items with what the books say is in the warehouse, to count against. */
export function countSheet(db: Db, warehouseId: string): CountSheetRow[] {
  if (!db.prepare('SELECT 1 FROM warehouses WHERE id = ?').get(warehouseId)) throw notFound('warehouse');
  const rows = db.prepare(`SELECT i.id, i.code, i.barcode, i.name_ar, i.name_en, i.name_ku, i.unit, i.category_id, i.brand_id,
                                  COALESCE((SELECT SUM(m.qty_milli) FROM stock_moves m WHERE m.item_id = i.id AND m.warehouse_id = ?), 0) AS qty
                           FROM items i WHERE i.track_stock = 1 AND i.active = 1 ORDER BY i.code`).all(warehouseId) as
    { id: string; code: string; barcode: string | null; name_ar: string; name_en: string; name_ku: string; unit: UnitCode; category_id: string | null; brand_id: string | null; qty: number }[];
  const units = new Map<string, { unit: UnitCode; factorMilli: number }[]>();
  for (const u of db.prepare('SELECT item_id, unit, factor_milli FROM item_units ORDER BY item_id, sort, unit').all() as { item_id: string; unit: UnitCode; factor_milli: number }[]) {
    units.set(u.item_id, [...(units.get(u.item_id) ?? []), { unit: u.unit, factorMilli: Number(u.factor_milli) }]);
  }
  return rows.map((r) => ({
    itemId: r.id, code: r.code, barcode: r.barcode ?? '', name: { ar: r.name_ar, en: r.name_en, ku: r.name_ku }, unit: r.unit, stockMilli: Number(r.qty),
    units: units.get(r.id) ?? [], categoryId: r.category_id ?? null, brandId: r.brand_id ?? null
  }));
}

export interface CountInput {
  date: string;
  warehouseId: string;
  notes?: string | undefined;
  /** By item id, or by its code or barcode (a CSV from the phone app or a scanner). */
  counts: { itemId?: string | undefined; code?: string | undefined; countedMilli: number; unitCost?: number | undefined }[];
  /** Items not listed count as zero (a full count) or are left alone (a partial count, the default). */
  full?: boolean | undefined;
}

export interface CountResult {
  adjustment: AdjustmentView | null;
  /** Lines that matched no item (by their position in the list). */
  unknown: { row: number; code: string }[];
  /** How many items were counted and how many differ. */
  counted: number;
  differences: number;
}

/**
 * Counted quantities → a draft "count" adjustment with the differences (nothing is made when all agree). Refused while
 * the warehouse has an open count session (count_session_open).
 */
export function stockCount(db: Db, input: CountInput, actor: Actor): CountResult {
  if (!isIsoDate(input.date)) throw invalid([{ code: 'date_invalid' }]);
  const sheet = countSheet(db, input.warehouseId);
  // a count of this warehouse is open (saved as it is typed, with book quantities frozen as items are counted):
  // a second count measured against today's books beside it would count the same shelves twice, or make false
  // differences of what was sold meanwhile. Its quantities go into that count, on the count page, instead.
  const open = db.prepare("SELECT id FROM stock_counts WHERE warehouse_id = ? AND status = 'open'").get(input.warehouseId) as { id: string } | undefined;
  if (open) throw conflict('count_session_open', { countId: open.id });
  const byId = new Map(sheet.map((r) => [r.itemId, r]));
  const byCode = new Map<string, CountSheetRow>();
  for (const r of sheet) {
    byCode.set(r.code.trim().toUpperCase(), r);
    if (r.barcode) byCode.set(r.barcode.trim().toUpperCase(), r);
  }
  const counted = new Map<string, number>();
  // what a surplus comes in at (an item with no stock has no average cost to take): the last cost given for the item
  const costs = new Map<string, number>();
  const unknown: { row: number; code: string }[] = [];
  const errors: { code: string; row: number }[] = [];
  input.counts.forEach((c, i) => {
    if (!Number.isSafeInteger(c.countedMilli) || c.countedMilli < 0) errors.push({ code: 'line_qty_invalid', row: i + 1 });
    if (c.unitCost !== undefined && (!Number.isSafeInteger(c.unitCost) || c.unitCost < 0)) errors.push({ code: 'line_price_invalid', row: i + 1 });
    const hit = c.itemId ? byId.get(c.itemId) : c.code ? byCode.get(c.code.trim().toUpperCase()) : undefined;
    if (!hit) unknown.push({ row: i + 1, code: c.itemId ?? c.code ?? '' });
    // the same item scanned twice adds up (two shelves)
    else {
      counted.set(hit.itemId, (counted.get(hit.itemId) ?? 0) + Math.max(0, c.countedMilli));
      if (c.unitCost !== undefined) costs.set(hit.itemId, c.unitCost);
    }
  });
  if (errors.length) throw invalid(errors);
  if (input.full) for (const r of sheet) if (!counted.has(r.itemId)) counted.set(r.itemId, 0);
  const lines: AdjustmentLineInput[] = [];
  for (const [itemId, qty] of counted) {
    const diff = qty - byId.get(itemId)!.stockMilli;
    if (diff !== 0) lines.push({ itemId, qtyMilli: diff, ...(diff > 0 && costs.has(itemId) ? { unitCost: costs.get(itemId)! } : {}) });
  }
  const adjustment = lines.length
    ? createAdjustment(db, { date: input.date, warehouseId: input.warehouseId, reason: 'count', notes: input.notes, lines }, actor)
    : null;
  return { adjustment, unknown, counted: counted.size, differences: lines.length };
}

// ——— a count saved as it is typed (count sessions) ———

/**
 * A stock count takes hours, while the shop keeps selling. A count session keeps what has been counted on the server
 * (saved as it is typed, so leaving the page or a closed laptop loses nothing), and freezes each item's book quantity
 * the moment it is first counted: a sale made after an item was counted lowers the books and the shelf alike, so it
 * is no difference. Finishing makes the draft "count" adjustment from the frozen quantities. One open count per
 * warehouse.
 */

export interface CountSessionLine {
  itemId: string;
  countedMilli: number;
  /** The book quantity frozen when the item was first counted. */
  bookMilli: number;
  unitCost: number | null;
  countedAt: string;
  /**
   * 2.1: the stock changed between two shelves of it (it sold, or came in), so what was added up no longer stands
   * against the book quantity frozen at the first: it is counted again, whole, before the count is finished.
   */
  recount: boolean;
}

export interface CountSession {
  id: string;
  warehouseId: string;
  date: string;
  notes: string;
  full: boolean;
  status: 'open' | 'done' | 'discarded';
  adjustmentId: string | null;
  createdBy: string;
  updatedBy: string;
  updatedAt: string;
  lines: CountSessionLine[];
  /** 1.1: the categories and brands the count is limited to (null: every item) */
  scope: CountScope | null;
}

interface CountRow {
  id: string; warehouse_id: string; date: string; notes: string | null; count_all: number; status: CountSession['status'];
  adjustment_id: string | null; created_by: string; updated_by: string; updated_at: string; scope: string | null;
}

function loadCount(db: Db, id: string): CountRow {
  const row = db.prepare('SELECT * FROM stock_counts WHERE id = ?').get(id) as unknown as CountRow | undefined;
  if (!row) throw notFound('stock_count');
  return row;
}

export function getCountSession(db: Db, id: string): CountSession {
  const r = loadCount(db, id);
  const lines = (db.prepare('SELECT item_id, counted_milli, book_milli, unit_cost, counted_at, recount FROM stock_count_lines WHERE count_id = ? ORDER BY counted_at, item_id').all(id) as
    { item_id: string; counted_milli: number; book_milli: number; unit_cost: number | null; counted_at: string; recount: number }[])
    .map((l) => ({ itemId: l.item_id, countedMilli: Number(l.counted_milli), bookMilli: Number(l.book_milli), unitCost: l.unit_cost === null ? null : Number(l.unit_cost), countedAt: l.counted_at, recount: Number(l.recount) === 1 }));
  return {
    id: r.id, warehouseId: r.warehouse_id, date: r.date, notes: r.notes ?? '', full: Number(r.count_all) === 1, status: r.status,
    adjustmentId: r.adjustment_id, createdBy: r.created_by, updatedBy: r.updated_by, updatedAt: r.updated_at, lines, scope: scopeOf(r.scope)
  };
}

/** The open count of a warehouse, or null. */
export function openCountSession(db: Db, warehouseId: string): CountSession | null {
  const row = db.prepare("SELECT id FROM stock_counts WHERE warehouse_id = ? AND status = 'open' ORDER BY created_at DESC").get(warehouseId) as { id: string } | undefined;
  return row ? getCountSession(db, row.id) : null;
}

/**
 * Starts a count of a warehouse, or gives the one already open there (two people counting share it; it keeps its own
 * scope). 1.1: a scope limits the count to some categories (with their subcategories) and/or brands.
 */
export function startCountSession(
  db: Db, input: { warehouseId: string; date: string; notes?: string | undefined; full?: boolean | undefined; scope?: Partial<CountScope> | undefined }, actor: Actor
): CountSession {
  if (!isIsoDate(input.date)) throw invalid([{ code: 'date_invalid' }]);
  const scope = checkScope(db, input.scope);
  const wh = db.prepare('SELECT active FROM warehouses WHERE id = ?').get(input.warehouseId) as { active: number } | undefined;
  if (!wh || Number(wh.active) !== 1) throw invalid([{ code: 'warehouse_invalid' }]);
  const id = transaction(db, () => {
    const open = db.prepare("SELECT id FROM stock_counts WHERE warehouse_id = ? AND status = 'open'").get(input.warehouseId) as { id: string } | undefined;
    if (open) return open.id;
    const made = randomUUID();
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO stock_counts (id, warehouse_id, date, notes, count_all, status, adjustment_id, created_by, created_at, updated_by, updated_at, scope)
                VALUES (?, ?, ?, ?, ?, 'open', NULL, ?, ?, ?, ?, ?)`)
      .run(made, input.warehouseId, input.date, input.notes?.trim() || null, input.full ? 1 : 0, actor.name, now, actor.name, now, scope ? JSON.stringify(scope) : null);
    // the items on the count sheet now: "count all" counts only these as zero when not counted (an item made or
    // switched on again during the count was never on the sheet). Fixed for every count, as "count all" can be
    // ticked later.
    // (a scoped count: only its categories' and brands' items)
    const [inScope, scopeParams] = inScopeSql(scope);
    db.prepare(`INSERT INTO stock_count_items (count_id, item_id) SELECT ?, i.id FROM items i WHERE i.track_stock = 1 AND i.active = 1 AND ${inScope}`).run(made, ...scopeParams);
    audit(db, actor.name, 'create', 'stock_count', made, { warehouseId: input.warehouseId, ...(scope ? { scope } : {}) });
    return made;
  });
  return getCountSession(db, id);
}

function assertOpen(row: CountRow, action: string): void {
  if (row.status !== 'open') throw conflict('action_not_allowed', { status: row.status, action });
}

/** The most a count may hold of one item (a million million thousandths: the API's own limit on one line). */
const MAX_COUNTED_MILLI = 1e12;

/**
 * Saves what was counted since the last save. An item counted for the first time gets its book quantity frozen now;
 * one counted before keeps the quantity frozen then. `countedMilli: null` takes an item off the count (counted again
 * later, it is frozen again then). 2.1: `add` puts the quantity on top of what the count already has for the item
 * (one shelf of it, counted by one person, then another shelf, perhaps by someone else on another phone): added here,
 * inside the save, so two phones that send at once both count. Added after the item's stock changed since it was frozen
 * (a sale between two shelves: nobody can tell from which), the item waits to be counted again; a whole quantity for it
 * (not `add`) is that recount, and freezes the book quantity anew. `again`: such a recount sent from a phone, whole the
 * first time and added to as usual if another phone's recount came before it.
 */
export function saveCountLines(
  db: Db, id: string,
  input: {
    date?: string | undefined; notes?: string | undefined; full?: boolean | undefined;
    counts: { itemId: string; countedMilli: number | null; unitCost?: number | undefined; add?: boolean | undefined; again?: boolean | undefined }[];
  },
  actor: Actor
): CountSession {
  const row = loadCount(db, id);
  assertOpen(row, 'edit');
  if (input.date !== undefined && !isIsoDate(input.date)) throw invalid([{ code: 'date_invalid' }]);
  const errors: { code: string; row: number }[] = [];
  const item = db.prepare('SELECT track_stock, active FROM items WHERE id = ?');
  // a scoped count takes its own items only: those on its sheet when it started
  const covered = row.scope && scopeOf(row.scope) ? countCovers(db, id) : null;
  input.counts.forEach((c, i) => {
    const it = item.get(c.itemId) as { track_stock: number; active: number } | undefined;
    if (!it || Number(it.active) !== 1 || Number(it.track_stock) !== 1) errors.push({ code: 'item_invalid', row: i + 1 });
    else if (covered && !covered.has(c.itemId) && c.countedMilli !== null) errors.push({ code: 'item_outside_count', row: i + 1 });
    if (c.countedMilli !== null && (!Number.isSafeInteger(c.countedMilli) || c.countedMilli < 0)) errors.push({ code: 'line_qty_invalid', row: i + 1 });
    // (nothing to add to: taking an item off the count is a count of its own)
    else if (c.add && c.countedMilli === null) errors.push({ code: 'line_qty_invalid', row: i + 1 });
    if (c.unitCost !== undefined && (!Number.isSafeInteger(c.unitCost) || c.unitCost < 0)) errors.push({ code: 'line_price_invalid', row: i + 1 });
  });
  if (errors.length) throw invalid(errors);
  transaction(db, () => {
    // checked again inside: another PC may have finished or discarded it meanwhile
    assertOpen(loadCount(db, id), 'edit');
    const now = new Date().toISOString();
    const existing = db.prepare('SELECT counted_milli, unit_cost, book_milli, recount FROM stock_count_lines WHERE count_id = ? AND item_id = ?');
    const insert = db.prepare('INSERT INTO stock_count_lines (count_id, item_id, counted_milli, book_milli, unit_cost, counted_at) VALUES (?, ?, ?, ?, ?, ?)');
    const update = db.prepare('UPDATE stock_count_lines SET counted_milli = ?, unit_cost = ?, counted_at = ?, book_milli = ?, recount = ? WHERE count_id = ? AND item_id = ?');
    const remove = db.prepare('DELETE FROM stock_count_lines WHERE count_id = ? AND item_id = ?');
    for (const c of input.counts) {
      if (c.countedMilli === null) {
        remove.run(id, c.itemId);
        continue;
      }
      const had = existing.get(id, c.itemId) as { counted_milli: number; unit_cost: number | null; book_milli: number; recount: number } | undefined;
      const waiting = !!had && Number(had.recount) === 1;
      const add = c.add === true && !(c.again && waiting);
      const counted = add && had ? Number(had.counted_milli) + c.countedMilli : c.countedMilli;
      if (!Number.isSafeInteger(counted) || counted > MAX_COUNTED_MILLI) throw invalid([{ code: 'line_qty_invalid', row: input.counts.indexOf(c) + 1 }]);
      // (added to: the cost given before stays when this part comes with none)
      const cost = c.unitCost ?? (add && had && had.unit_cost !== null ? Number(had.unit_cost) : null);
      const inBooks = stockOf(db, c.itemId, row.warehouse_id).qtyMilli;
      if (!had) insert.run(id, c.itemId, counted, inBooks, c.unitCost ?? null, now);
      else if (add) update.run(counted, cost, now, had.book_milli, waiting || inBooks !== Number(had.book_milli) ? 1 : 0, id, c.itemId);
      else update.run(counted, cost, now, waiting ? inBooks : had.book_milli, 0, id, c.itemId);
    }
    db.prepare('UPDATE stock_counts SET date = ?, notes = ?, count_all = ?, updated_by = ?, updated_at = ? WHERE id = ?').run(
      input.date ?? row.date,
      input.notes !== undefined ? input.notes.trim() || null : row.notes,
      input.full !== undefined ? (input.full ? 1 : 0) : Number(row.count_all),
      actor.name, now, id
    );
    auditWork(db, actor.name, 'stock_count', id);
  });
  return getCountSession(db, id);
}

/** Lines of a "count" adjustment: counted − book for every item that differs (a surplus at its given cost, if any). */
function countDifferences(counted: Map<string, { qty: number; book: number; cost?: number | undefined }>): AdjustmentLineInput[] {
  const lines: AdjustmentLineInput[] = [];
  for (const [itemId, c] of counted) {
    const diff = c.qty - c.book;
    if (diff !== 0) lines.push({ itemId, qtyMilli: diff, ...(diff > 0 && c.cost !== undefined ? { unitCost: c.cost } : {}) });
  }
  return lines;
}

/**
 * The items "count all" counts as zero when not counted: those on the count sheet when the count started. A count
 * started before that list was kept has none, and covers only the items counted in it: never every item there is now,
 * which would take an item made during the count for a shortage.
 */
function countCovers(db: Db, id: string): Set<string> {
  const fixed = db.prepare('SELECT item_id FROM stock_count_items WHERE count_id = ?').all(id) as { item_id: string }[];
  if (fixed.length) return new Set(fixed.map((r) => r.item_id));
  return new Set((db.prepare('SELECT item_id FROM stock_count_lines WHERE count_id = ?').all(id) as { item_id: string }[]).map((r) => r.item_id));
}

/**
 * Finishes a count: the differences against the frozen book quantities become a draft "count" adjustment (posted as
 * any adjustment is, with its entry). With "count all", an item on the count sheet when the count started that was not
 * counted counts as zero against what the books say now; items made or switched on again during the count are left
 * alone. Nothing is made when everything agrees. 2.1: refused while an item waits to be counted again (its stock changed
 * between two of its shelves): its difference would be what was sold meanwhile, not what is missing.
 */
export function finishCountSession(db: Db, id: string, actor: Actor): CountResult & { session: CountSession } {
  const row = loadCount(db, id);
  assertOpen(row, 'finish');
  const session = getCountSession(db, id);
  if (!session.lines.length && !session.full) throw invalid([{ code: 'lines_required' }]);
  const again = session.lines.filter((l) => l.recount);
  if (again.length) {
    const code = db.prepare('SELECT code FROM items WHERE id = ?');
    throw conflict('count_again', { items: again.length, codes: again.slice(0, 10).map((l) => (code.get(l.itemId) as { code: string }).code).join(', ') });
  }
  const counted = new Map<string, { qty: number; book: number; cost?: number | undefined }>();
  for (const l of session.lines) counted.set(l.itemId, { qty: l.countedMilli, book: l.bookMilli, ...(l.unitCost !== null ? { cost: l.unitCost } : {}) });
  if (session.full) {
    const covered = countCovers(db, id);
    for (const r of countSheet(db, session.warehouseId)) if (covered.has(r.itemId) && !counted.has(r.itemId)) counted.set(r.itemId, { qty: 0, book: r.stockMilli });
  }
  const lines = countDifferences(counted);
  const adjustment = transaction(db, () => {
    assertOpen(loadCount(db, id), 'finish');
    const made = lines.length
      ? createAdjustment(db, { date: session.date, warehouseId: session.warehouseId, reason: 'count', notes: session.notes || undefined, lines }, actor)
      : null;
    const now = new Date().toISOString();
    db.prepare("UPDATE stock_counts SET status = 'done', adjustment_id = ?, updated_by = ?, updated_at = ? WHERE id = ?").run(made?.id ?? null, actor.name, now, id);
    audit(db, actor.name, 'finish', 'stock_count', id, { adjustmentId: made?.id ?? null, differences: lines.length });
    return made;
  });
  return { adjustment, unknown: [], counted: counted.size, differences: lines.length, session: getCountSession(db, id) };
}

/** Drops an open count (it is kept, marked discarded). */
export function discardCountSession(db: Db, id: string, actor: Actor): void {
  const row = loadCount(db, id);
  assertOpen(row, 'delete');
  transaction(db, () => {
    db.prepare("UPDATE stock_counts SET status = 'discarded', updated_by = ?, updated_at = ? WHERE id = ?").run(actor.name, new Date().toISOString(), id);
    audit(db, actor.name, 'discard', 'stock_count', id);
  });
}

// ——— API ———

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new AppError(400, 'validation', r.error.issues.map((i) => ({ code: 'schema', path: i.path.join('.'), message: i.message })));
  return r.data;
}

const id = z.string().min(1).max(64);
/** The most lines a stock count takes, and so the most an adjustment can have. */
const COUNT_LIMIT = 20_000;
const idParam = z.object({ id });
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const qty = z.number().int().min(-1e12).max(1e12);
const accountCode = z.string().min(1).max(12);
const adjustmentBody = z.object({
  date, warehouseId: id, reason: z.enum(ADJUSTMENT_REASONS), accountCode: accountCode.optional(), jobId: id.optional(),
  notes: z.string().max(500).optional(),
  // as many lines as a full count can make
  // 1.1: a line in one of the item's units (unitQtyMilli, signed as qtyMilli); the base quantity is worked out
  lines: z.array(z.object({
    itemId: id, qtyMilli: qty.optional(), unitCost: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    unit: z.enum(UNIT_CODES).optional(), unitQtyMilli: qty.optional(),
    // the kept number is checked against MAX_BATCH_NO on the line (lineBatchErrors), as on invoices and stock documents
    batchNo: z.string().max(MAX_BATCH_NO * 2).optional(), expiry: date.optional(), batchId: id.optional()
  })).min(1).max(COUNT_LIMIT)
});

export const adjustmentsApi: ApiExtension = {
  rules: {
    'POST /api/adjustments': 'stock',
    'PUT /api/adjustments/:id': 'stock',
    'DELETE /api/adjustments/:id': 'stock',
    'POST /api/adjustments/:id/post': 'stock',
    'POST /api/adjustments/:id/cancel': 'stock',
    'POST /api/adjustments/count': 'stock',
    'POST /api/adjustments/counts': 'stock',
    'PUT /api/adjustments/counts/:id': 'stock',
    'POST /api/adjustments/counts/:id/finish': 'stock',
    'DELETE /api/adjustments/counts/:id': 'stock'
    // PUT /api/adjustments/settings is not listed: admin only
  },
  routes(db, { actorOf }) {
    const actor = (req: ApiRequest) => actorOf(req);
    return [
      {
        method: 'GET', path: '/api/adjustments',
        handler: async (req) => {
          const f = parse(z.object({
            status: z.enum(['draft', 'posted', 'cancelled']).optional(), warehouseId: id.optional(), reason: z.enum(ADJUSTMENT_REASONS).optional(),
            limit: z.coerce.number().int().min(1).max(1000).optional()
          }), req.query);
          return listAdjustments(db, { ...f, warehouses: userBranchLists(db, actor(req))?.warehouses });
        }
      },
      { method: 'GET', path: '/api/adjustments/settings', handler: async () => ({ accounts: adjustmentAccounts(db), defaults: DEFAULT_ADJUSTMENT_ACCOUNTS }) },
      {
        method: 'PUT', path: '/api/adjustments/settings',
        handler: async (req) => {
          const body = parse(z.object({
            damaged: accountCode, lost: accountCode, expired: accountCode, internal_use: accountCode, job: accountCode, other: accountCode, count: accountCode, gain: accountCode
          }).partial(), req.body);
          return { accounts: updateAdjustmentAccounts(db, Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)) as Partial<AdjustmentAccounts>, actor(req)), defaults: DEFAULT_ADJUSTMENT_ACCOUNTS };
        }
      },
      {
        method: 'GET', path: '/api/adjustments/count-sheet',
        handler: async (req) => countSheet(db, parse(z.object({ warehouseId: id }), req.query).warehouseId)
      },
      {
        method: 'POST', path: '/api/adjustments/count',
        handler: async (req) => {
          const body = parse(z.object({
            date, warehouseId: id, notes: z.string().max(500).optional(), full: z.boolean().optional(),
            counts: z.array(z.object({
              itemId: id.optional(), code: z.string().max(64).optional(), countedMilli: z.number().int().max(1e12),
              unitCost: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional()
            })).min(1).max(COUNT_LIMIT)
          }), req.body);
          return stockCount(db, body, actor(req));
        }
      },
      // a count saved as it is typed (count sessions)
      {
        method: 'GET', path: '/api/adjustments/counts/open',
        handler: async (req) => openCountSession(db, parse(z.object({ warehouseId: id }), req.query).warehouseId)
      },
      {
        method: 'POST', path: '/api/adjustments/counts',
        handler: async (req, reply) => {
          const body = parse(z.object({
            date, warehouseId: id, notes: z.string().max(500).optional(), full: z.boolean().optional(),
            scope: z.object({ categoryIds: z.array(id).max(MAX_SCOPE_IDS).optional(), brandIds: z.array(id).max(MAX_SCOPE_IDS).optional() }).optional()
          }), req.body);
          reply.status(201).send(startCountSession(db, body, actor(req)));
          return undefined;
        }
      },
      { method: 'GET', path: '/api/adjustments/counts/:id', handler: async (req) => getCountSession(db, parse(idParam, req.params).id) },
      {
        method: 'PUT', path: '/api/adjustments/counts/:id',
        handler: async (req) => {
          const body = parse(z.object({
            date: date.optional(), notes: z.string().max(500).optional(), full: z.boolean().optional(),
            counts: z.array(z.object({
              itemId: id, countedMilli: z.number().int().min(0).max(1e12).nullable(),
              unitCost: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
              // 2.1: on top of what the count has for the item (a shelf at a time, several people)
              add: z.boolean().optional(), again: z.boolean().optional()
            })).max(COUNT_LIMIT)
          }), req.body);
          return saveCountLines(db, parse(idParam, req.params).id, body, actor(req));
        }
      },
      { method: 'POST', path: '/api/adjustments/counts/:id/finish', handler: async (req) => finishCountSession(db, parse(idParam, req.params).id, actor(req)) },
      {
        method: 'DELETE', path: '/api/adjustments/counts/:id',
        handler: async (req, reply) => {
          discardCountSession(db, parse(idParam, req.params).id, actor(req));
          reply.status(204).send();
          return undefined;
        }
      },
      { method: 'GET', path: '/api/adjustments/:id', handler: async (req) => getAdjustment(db, parse(idParam, req.params).id) },
      {
        method: 'POST', path: '/api/adjustments',
        handler: async (req, reply) => {
          const body = parse(adjustmentBody, req.body);
          const who = actor(req);
          reply.status(201).send(onceOnly(db, req, reply, who, 'POST /api/adjustments', () => { const made = createAdjustment(db, body, who); return { id: made.id, result: made }; }, (id) => getAdjustment(db, id)));
          return undefined;
        }
      },
      { method: 'PUT', path: '/api/adjustments/:id', handler: async (req) => updateAdjustment(db, parse(idParam, req.params).id, parse(adjustmentBody, req.body), actor(req)) },
      {
        method: 'DELETE', path: '/api/adjustments/:id',
        handler: async (req, reply) => {
          deleteAdjustment(db, parse(idParam, req.params).id, actor(req));
          reply.status(204).send();
          return undefined;
        }
      },
      {
        method: 'POST', path: '/api/adjustments/:id/post',
        handler: async (req, reply) => {
          const { id } = parse(idParam, req.params);
          const lang = parse(z.object({ lang: z.enum(['ar', 'en', 'ku']).optional() }), req.body ?? {}).lang;
          const who = actor(req);
          return onceOnly(db, req, reply, who, 'POST /api/adjustments/:id/post', () => { const posted = postAdjustment(db, id, who, lang); return { id: posted.id, result: posted }; }, (doc) => getAdjustment(db, doc));
        }
      },
      {
        method: 'POST', path: '/api/adjustments/:id/cancel',
        handler: async (req) => {
          const body = parse(z.object({ date: date.optional() }), req.body ?? {});
          return cancelAdjustment(db, parse(idParam, req.params).id, actor(req), body.date);
        }
      }
    ];
  }
};
