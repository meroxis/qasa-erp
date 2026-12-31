import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { fromBaseQty, isIsoDate, lineAmount, todayIso, UNIT_CODES, type CurrencyCode, type Names, type UnitCode } from '@qasa/core';
import type { Db } from './db.ts';
import { nextSequence, transaction } from './db.ts';
import { audit } from './audit.ts';
import { AppError, conflict, invalid, notFound } from './errors.ts';
import { createInvoice } from './invoices.ts';
import { defaultWarehouseId, inWarehousesSql, userBranchLists } from './branches.ts';
import { getSettings } from './settings.ts';
import type { Actor } from './auth.ts';
import type { ApiExtension } from './routes.ts';
import { basePriceOf, resolveLines } from './item-units.ts';
import { onceOnly } from './idempotency.ts';
import { foldedLike, likeFolded } from './search-sql.ts';
import { REORDER_JOINS, REORDER_LEVEL } from './reorder.ts';

/**
 * Purchase orders (أوامر الشراء). An order is written to a supplier (draft → sent), then received into purchase
 * invoices: "receive" makes a DRAFT purchase invoice for what is still to come, which the user checks and posts.
 * What has arrived is counted only from POSTED purchase invoices linked to the order (drafts and cancelled ones don't
 * count), so the status follows by itself: sent → partial → received. Purchase returns don't reopen an order.
 */

export type PoStatus = 'draft' | 'sent' | 'partial' | 'received' | 'cancelled';
export const PO_STATUSES: readonly PoStatus[] = ['draft', 'sent', 'partial', 'received', 'cancelled'];
export type PoAction = 'edit' | 'send' | 'receive' | 'cancel' | 'reopen';

export interface PoLineInput {
  itemId: string;
  /** base units; worked out from unitQtyMilli when the line is in one of the item's units (1.1) */
  qtyMilli?: number | undefined;
  /** per the line's own unit when it has one */
  unitPrice: number;
  unit?: UnitCode | undefined;
  unitQtyMilli?: number | undefined;
}

type PoLine = { itemId: string; qtyMilli: number; unitPrice: number; unit?: UnitCode; unitFactorMilli?: number; unitQtyMilli?: number };

export interface PoInput {
  date: string;
  partyId: string;
  warehouseId?: string | null;
  currency: CurrencyCode;
  expectedDate?: string | null;
  notes?: string;
  lines: PoLineInput[];
}

export interface PoLineView {
  seq: number;
  itemId: string;
  itemCode: string;
  itemName: Names;
  unit: string;
  qtyMilli: number;
  unitPrice: number;
  amount: number;
  receivedMilli: number;
  remainingMilli: number;
  /** 1.1: the unit the line was typed in (null: the base unit), its factor then and the quantity as typed */
  lineUnit: UnitCode | null;
  unitFactorMilli: number | null;
  unitQtyMilli: number | null;
}

export interface PoReceiptView {
  invoiceId: string;
  number: string | null;
  date: string;
  status: 'draft' | 'posted' | 'cancelled';
  total: number;
}

export interface PoView {
  id: string;
  number: string;
  date: string;
  party: { id: string; code: string; name: string; phone: string | null; address: string | null };
  warehouse: { id: string; code: string; name: Names } | null;
  currency: CurrencyCode;
  expectedDate: string | null;
  status: PoStatus;
  overdue: boolean;
  notes: string;
  total: number;
  lines: PoLineView[];
  receipts: PoReceiptView[];
  createdBy: string;
  createdAt: string;
  actions: PoAction[];
}

export interface PoSummaryView {
  id: string;
  number: string;
  date: string;
  partyId: string;
  partyName: string;
  currency: CurrencyCode;
  expectedDate: string | null;
  status: PoStatus;
  overdue: boolean;
  total: number;
}

interface PoRow {
  id: string; number: string; date: string; party_id: string; warehouse_id: string | null; currency: CurrencyCode;
  expected_date: string | null; status: PoStatus; notes: string | null; created_by: string; created_at: string; updated_at: string;
}

const MAX_QTY = 1_000_000_000_000;
const MAX_PRICE = 1_000_000_000_000_000;

function loadRow(db: Db, id: string): PoRow {
  const r = db.prepare('SELECT * FROM purchase_orders WHERE id = ?').get(id) as PoRow | undefined;
  if (!r) throw notFound('purchase_order');
  return r;
}

interface PoLineRow { seq: number; item_id: string; qty_milli: number; unit_price: number; unit: UnitCode | null; unit_factor_milli: number | null; unit_qty_milli: number | null }

function loadLines(db: Db, id: string): PoLineRow[] {
  return db.prepare('SELECT seq, item_id, qty_milli, unit_price, unit, unit_factor_milli, unit_qty_milli FROM purchase_order_lines WHERE order_id = ? ORDER BY seq')
    .all(id) as unknown as PoLineRow[];
}

/** A line's amount: the price is per the line's unit, so it goes with the quantity typed in that unit. */
const poLineAmount = (l: PoLineRow) => lineAmount(l.unit && l.unit_qty_milli !== null ? Number(l.unit_qty_milli) : l.qty_milli, l.unit_price);

/**
 * Quantities that arrived, per item: lines of POSTED purchase invoices linked to the order. Goods received free beside
 * paid ones ("10 + 2") are a bonus and no part of what was ordered (2.1), except where the order itself asks for free
 * goods beside paid ones: then up to that many.
 */
function receivedByItem(db: Db, orderId: string, ordered: readonly PoLineRow[]): Map<string, number> {
  const rows = db.prepare(`
    SELECT il.invoice_id AS invoice_id, il.item_id AS item_id, CASE WHEN il.unit_price = 0 THEN 1 ELSE 0 END AS free, SUM(il.qty_milli) AS qty
    FROM purchase_order_receipts r JOIN invoices i ON i.id = r.invoice_id JOIN invoice_lines il ON il.invoice_id = i.id
    WHERE r.order_id = ? AND i.status = 'posted' AND i.kind = 'purchase' AND il.item_id IS NOT NULL
    GROUP BY il.invoice_id, il.item_id, CASE WHEN il.unit_price = 0 THEN 1 ELSE 0 END`)
    .all(orderId) as { invoice_id: string; item_id: string; free: number; qty: number }[];
  const paid = new Set(rows.filter((r) => !Number(r.free)).map((r) => `${r.invoice_id}|${r.item_id}`));
  const out = new Map<string, number>();
  const bonus = new Map<string, number>();
  for (const r of rows) {
    const into = Number(r.free) && paid.has(`${r.invoice_id}|${r.item_id}`) ? bonus : out;
    into.set(r.item_id, (into.get(r.item_id) ?? 0) + Number(r.qty));
  }
  for (const [itemId, qty] of bonus) {
    const mine = ordered.filter((l) => l.item_id === itemId);
    const asked = mine.some((l) => l.unit_price > 0) ? mine.reduce((s, l) => s + (l.unit_price > 0 ? 0 : l.qty_milli), 0) : 0;
    out.set(itemId, (out.get(itemId) ?? 0) + Math.min(qty, asked));
  }
  return out;
}

/** Spreads what arrived over the order's lines (an item may be on more than one line), first line first. */
function progress(db: Db, orderId: string): (PoLineRow & { received: number; remaining: number })[] {
  const lines = loadLines(db, orderId);
  const got = receivedByItem(db, orderId, lines);
  return lines.map((l) => {
    const left = got.get(l.item_id) ?? 0;
    const received = Math.min(left, l.qty_milli);
    got.set(l.item_id, left - received);
    return { ...l, received, remaining: l.qty_milli - received };
  });
}

function pendingDraft(db: Db, orderId: string): { id: string } | undefined {
  return db.prepare(`SELECT i.id FROM purchase_order_receipts r JOIN invoices i ON i.id = r.invoice_id WHERE r.order_id = ? AND i.status = 'draft' LIMIT 1`).get(orderId) as { id: string } | undefined;
}

function hasReceipts(db: Db, orderId: string): boolean {
  return Boolean(db.prepare(`SELECT 1 FROM purchase_order_receipts r JOIN invoices i ON i.id = r.invoice_id WHERE r.order_id = ? AND i.status <> 'cancelled' LIMIT 1`).get(orderId));
}

/** The status the receipts call for (sent / partial / received); draft and cancelled are kept as they are. */
function derivedStatus(db: Db, r: PoRow): PoStatus {
  if (r.status === 'draft' || r.status === 'cancelled') return r.status;
  const lines = progress(db, r.id);
  if (lines.length && lines.every((l) => l.remaining === 0)) return 'received';
  if (lines.some((l) => l.received > 0)) return 'partial';
  return 'sent';
}

/** Brings the stored status in line with the posted receipts (an invoice may have been posted or cancelled since). */
export function syncStatus(db: Db, id: string): PoStatus {
  const r = loadRow(db, id);
  const s = derivedStatus(db, r);
  if (s !== r.status) db.prepare('UPDATE purchase_orders SET status = ?, updated_at = ? WHERE id = ?').run(s, new Date().toISOString(), id);
  return s;
}

function mayChange(actor: Actor | undefined): boolean {
  return !actor || actor.permissions.includes('purchases') || actor.permissions.includes('admin');
}

function actionsOf(db: Db, r: PoRow, remaining: number): PoAction[] {
  const pending = Boolean(pendingDraft(db, r.id));
  const received = hasReceipts(db, r.id);
  const out: PoAction[] = [];
  if ((r.status === 'draft' || r.status === 'sent') && !received) out.push('edit');
  if (r.status === 'draft') out.push('send');
  if ((r.status === 'sent' || r.status === 'partial') && remaining > 0 && !pending) out.push('receive');
  if (r.status !== 'cancelled' && r.status !== 'received' && !pending) out.push('cancel');
  if (r.status === 'cancelled') out.push('reopen');
  return out;
}

function requireAction(db: Db, r: PoRow, action: PoAction): void {
  const remaining = progress(db, r.id).reduce((s, l) => s + l.remaining, 0);
  if (!actionsOf(db, r, remaining).includes(action)) {
    if (action !== 'edit' && action !== 'send' && action !== 'reopen' && pendingDraft(db, r.id)) throw conflict('po_receipt_pending', { invoiceId: pendingDraft(db, r.id)!.id });
    throw conflict('action_not_allowed', { status: r.status, action });
  }
}

export function getPurchaseOrder(db: Db, id: string, actor?: Actor): PoView {
  syncStatus(db, id);
  const r = loadRow(db, id);
  const p = db.prepare('SELECT id, code, name, phone, address FROM parties WHERE id = ?').get(r.party_id) as PoView['party'];
  const w = r.warehouse_id ? db.prepare('SELECT id, code, name_ar, name_en, name_ku FROM warehouses WHERE id = ?').get(r.warehouse_id) as { id: string; code: string; name_ar: string; name_en: string; name_ku: string } | undefined : undefined;
  const items = new Map<string, { code: string; name: Names; unit: string }>();
  const itemOf = (itemId: string) => {
    if (!items.has(itemId)) {
      const it = db.prepare('SELECT code, name_ar, name_en, name_ku, unit FROM items WHERE id = ?').get(itemId) as { code: string; name_ar: string; name_en: string; name_ku: string; unit: string };
      items.set(itemId, { code: it.code, name: { ar: it.name_ar, en: it.name_en, ku: it.name_ku }, unit: it.unit });
    }
    return items.get(itemId)!;
  };
  const lines: PoLineView[] = progress(db, id).map((l) => {
    const it = itemOf(l.item_id);
    return {
      seq: l.seq, itemId: l.item_id, itemCode: it.code, itemName: it.name, unit: it.unit, qtyMilli: l.qty_milli, unitPrice: l.unit_price, amount: poLineAmount(l),
      receivedMilli: l.received, remainingMilli: l.remaining,
      lineUnit: l.unit ?? null, unitFactorMilli: l.unit_factor_milli === null ? null : Number(l.unit_factor_milli), unitQtyMilli: l.unit_qty_milli === null ? null : Number(l.unit_qty_milli)
    };
  });
  const receipts = db.prepare(`
    SELECT i.id, i.number, i.date, i.status, i.total FROM purchase_order_receipts r JOIN invoices i ON i.id = r.invoice_id
    WHERE r.order_id = ? ORDER BY i.date, i.created_at`).all(id) as { id: string; number: string | null; date: string; status: PoReceiptView['status']; total: number }[];
  const remaining = lines.reduce((s, l) => s + l.remainingMilli, 0);
  return {
    id: r.id, number: r.number, date: r.date, party: p,
    warehouse: w ? { id: w.id, code: w.code, name: { ar: w.name_ar, en: w.name_en, ku: w.name_ku } } : null,
    currency: r.currency, expectedDate: r.expected_date, status: r.status, overdue: isOverdue(r), notes: r.notes ?? '',
    total: lines.reduce((s, l) => s + l.amount, 0), lines,
    receipts: receipts.map((x) => ({ invoiceId: x.id, number: x.number, date: x.date, status: x.status, total: x.total })),
    createdBy: r.created_by, createdAt: r.created_at,
    actions: mayChange(actor) ? actionsOf(db, r, remaining) : []
  };
}

function isOverdue(r: { status: PoStatus; expected_date: string | null }): boolean {
  return (r.status === 'sent' || r.status === 'partial') && Boolean(r.expected_date) && r.expected_date! < todayIso();
}

/** `warehouses`: a user limited to branches gets the orders for one of theirs, and those with no warehouse yet (no branch's). */
export function listPurchaseOrders(db: Db, f: { status?: PoStatus | 'open'; partyId?: string; q?: string; warehouses?: readonly string[] | null } = {}): PoSummaryView[] {
  const open = db.prepare("SELECT id FROM purchase_orders WHERE status IN ('sent', 'partial', 'received')").all() as { id: string }[];
  for (const o of open) syncStatus(db, o.id);
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (f.status === 'open') where.push("o.status IN ('draft', 'sent', 'partial')");
  else if (f.status) { where.push('o.status = ?'); args.push(f.status); }
  if (f.partyId) { where.push('o.party_id = ?'); args.push(f.partyId); }
  if (f.q) {
    const like = likeFolded(f.q);
    where.push(`(${foldedLike('o.number')} OR ${foldedLike('p.name')} OR ${foldedLike("COALESCE(o.notes, '')")})`);
    args.push(like, like, like);
  }
  if (f.warehouses) { where.push(`(o.warehouse_id IS NULL OR ${inWarehousesSql('o.warehouse_id', f.warehouses)})`); args.push(...f.warehouses); }
  const rows = db.prepare(`
    SELECT o.id, o.number, o.date, o.party_id, p.name AS party_name, o.currency, o.expected_date, o.status
    FROM purchase_orders o JOIN parties p ON p.id = o.party_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY o.date DESC, o.number DESC LIMIT 500`).all(...args) as { id: string; number: string; date: string; party_id: string; party_name: string; currency: CurrencyCode; expected_date: string | null; status: PoStatus }[];
  return rows.map((r) => ({
    id: r.id, number: r.number, date: r.date, partyId: r.party_id, partyName: r.party_name, currency: r.currency,
    expectedDate: r.expected_date, status: r.status, overdue: isOverdue(r),
    total: loadLines(db, r.id).reduce((s, l) => s + poLineAmount(l), 0)
  }));
}

/** `warehouses`: a user limited to branches counts only orders with no warehouse yet or for one of theirs. */
export function purchaseOrdersSummary(db: Db, warehouses: readonly string[] | null = null): { draft: number; open: number; partial: number; overdue: number } {
  const all = listPurchaseOrders(db, { status: 'open', warehouses });
  return {
    draft: all.filter((x) => x.status === 'draft').length,
    open: all.filter((x) => x.status === 'sent' || x.status === 'partial').length,
    partial: all.filter((x) => x.status === 'partial').length,
    overdue: all.filter((x) => x.overdue).length
  };
}

function check(db: Db, input: PoInput): void {
  const errors: { code: string; line?: number }[] = [];
  if (!isIsoDate(input.date)) errors.push({ code: 'date_invalid' });
  if (input.expectedDate && (!isIsoDate(input.expectedDate) || input.expectedDate < input.date)) errors.push({ code: 'po_expected_invalid' });
  const party = input.partyId ? db.prepare('SELECT type, active FROM parties WHERE id = ?').get(input.partyId) as { type: string; active: number } | undefined : undefined;
  if (!input.partyId) errors.push({ code: 'po_supplier_required' });
  else if (!party || party.type !== 'supplier' || party.active !== 1) errors.push({ code: 'party_invalid' });
  if (input.warehouseId) {
    const w = db.prepare('SELECT active FROM warehouses WHERE id = ?').get(input.warehouseId) as { active: number } | undefined;
    if (!w || w.active !== 1) errors.push({ code: 'warehouse_invalid' });
  }
  if (!input.lines.length) errors.push({ code: 'po_lines_required' });
  input.lines.forEach((l, i) => {
    const line = i + 1;
    const it = l.itemId ? db.prepare('SELECT active FROM items WHERE id = ?').get(l.itemId) as { active: number } | undefined : undefined;
    if (!it || it.active !== 1) errors.push({ code: 'line_item_invalid', line });
    if (!Number.isSafeInteger(l.qtyMilli) || l.qtyMilli! <= 0 || l.qtyMilli! > MAX_QTY) errors.push({ code: 'line_qty_invalid', line });
    if (!Number.isSafeInteger(l.unitPrice) || l.unitPrice < 0 || l.unitPrice > MAX_PRICE) errors.push({ code: 'line_price_invalid', line });
  });
  if (errors.length) throw invalid(errors);
}

function writeLines(db: Db, id: string, lines: PoLine[]): void {
  db.prepare('DELETE FROM purchase_order_lines WHERE order_id = ?').run(id);
  const ins = db.prepare('INSERT INTO purchase_order_lines (order_id, seq, item_id, qty_milli, unit_price, unit, unit_factor_milli, unit_qty_milli) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  lines.forEach((l, i) => ins.run(id, i + 1, l.itemId, l.qtyMilli, l.unitPrice, l.unit ?? null, l.unit ? l.unitFactorMilli ?? null : null, l.unit ? l.unitQtyMilli ?? null : null));
}

/** The order's lines with their base quantities, from each item's units now. */
function withUnits(db: Db, raw: PoInput): PoInput & { lines: PoLine[] } {
  const lines = Array.isArray(raw.lines) ? resolveLines(db, raw.lines.map((l) => ({ ...l, itemId: l.itemId ?? '' }))) : [];
  return { ...raw, lines } as PoInput & { lines: PoLine[] };
}

export function createPurchaseOrder(db: Db, raw: PoInput, actor: Actor): PoView {
  const input = withUnits(db, raw);
  check(db, input);
  const id = randomUUID();
  transaction(db, () => {
    const year = input.date.slice(0, 4);
    const number = `PO-${year}-${String(nextSequence(db, `po:${year}`)).padStart(4, '0')}`;
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO purchase_orders (id, number, date, party_id, warehouse_id, currency, expected_date, status, notes, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?)`).run(id, number, input.date, input.partyId, input.warehouseId || null, input.currency, input.expectedDate || null, input.notes?.trim() || null, actor.name, now, now);
    writeLines(db, id, input.lines);
    audit(db, actor.name, 'po.create', 'purchase_order', id, { number });
  });
  return getPurchaseOrder(db, id, actor);
}

export function updatePurchaseOrder(db: Db, id: string, raw: PoInput, actor: Actor): PoView {
  const r = loadRow(db, id);
  requireAction(db, r, 'edit');
  const input = withUnits(db, raw);
  check(db, input);
  transaction(db, () => {
    db.prepare('UPDATE purchase_orders SET date = ?, party_id = ?, warehouse_id = ?, currency = ?, expected_date = ?, notes = ?, updated_at = ? WHERE id = ?')
      .run(input.date, input.partyId, input.warehouseId || null, input.currency, input.expectedDate || null, input.notes?.trim() || null, new Date().toISOString(), id);
    writeLines(db, id, input.lines);
    audit(db, actor.name, 'po.update', 'purchase_order', id, { number: r.number });
  });
  return getPurchaseOrder(db, id, actor);
}

export function movePurchaseOrder(db: Db, id: string, action: 'send' | 'cancel' | 'reopen', actor: Actor, reason?: string): PoView {
  syncStatus(db, id);
  const r = loadRow(db, id);
  requireAction(db, r, action);
  transaction(db, () => {
    let next: PoStatus;
    if (action === 'send') next = 'sent';
    else if (action === 'cancel') next = 'cancelled';
    else next = hasReceipts(db, id) ? 'sent' : 'draft';
    db.prepare('UPDATE purchase_orders SET status = ?, updated_at = ? WHERE id = ?').run(next, new Date().toISOString(), id);
    audit(db, actor.name, `po.${action}`, 'purchase_order', id, { number: r.number, ...(reason ? { reason } : {}) });
  });
  syncStatus(db, id);
  return getPurchaseOrder(db, id, actor);
}

export interface ReceiveInput {
  date: string;
  warehouseId?: string | null;
  rateX100?: number;
}

type ReceiveLine = { itemId: string; unit: UnitCode; unitQtyMilli: number; unitPrice: number } | { itemId: string; qtyMilli: number; unitPrice: number };

/**
 * An invoice line for `qty` base units of an order's line, at the order's price. A line ordered in boxes is received in
 * boxes while the item's factor is still the one ordered at and the quantity comes out exact in boxes (to the thousandth
 * of a box; `whole`: in whole boxes only); otherwise in base units at the base price.
 */
function receiveLine(l: PoLineRow, qty: number, factorNow: number | null, whole = false): ReceiveLine {
  const factor = l.unit_factor_milli === null ? null : Number(l.unit_factor_milli);
  const typed = l.unit && factor && factorNow === factor ? fromBaseQty(qty, factor) : null;
  return l.unit && typed !== null && (!whole || typed % 1000 === 0)
    ? { itemId: l.item_id, unit: l.unit, unitQtyMilli: typed, unitPrice: l.unit_price }
    : { itemId: l.item_id, qtyMilli: qty, unitPrice: basePriceOf(l.unit_price, l.unit ? factor : null) };
}

/** The factor an item's unit has now (null: the unit is gone from the item). */
function factorNowOf(db: Db): (itemId: string, unit: UnitCode | null) => number | null {
  const q = db.prepare('SELECT factor_milli FROM item_units WHERE item_id = ? AND unit = ?');
  return (itemId, unit) => {
    if (!unit) return null;
    const row = q.get(itemId, unit) as { factor_milli: number } | undefined;
    return row ? Number(row.factor_milli) : null;
  };
}

/** The draft purchase invoice for `lines` of an order, linked to it (the order's supplier, currency and price). */
function draftReceipt(db: Db, r: PoRow, input: { date: string; warehouseId?: string | null | undefined; rateX100?: number | undefined }, lines: ReceiveLine[], actor: Actor,
  details: Record<string, unknown> = {}): string {
  // none on the order or the request: the first active one the user may use (a limited user's own branches only)
  const warehouseId = input.warehouseId || r.warehouse_id || defaultWarehouseId(db, actor);
  const rate = r.currency === 'USD' ? input.rateX100 ?? getSettings(db).defaultRateX100 : 100;
  let invoiceId = '';
  transaction(db, () => {
    const inv = createInvoice(db, {
      kind: 'purchase', date: input.date, partyId: r.party_id, warehouseId, currency: r.currency, rateX100: rate,
      payment: 'credit', discount: 0, notes: r.number, lines
    }, actor.name);
    invoiceId = inv.id;
    db.prepare('INSERT INTO purchase_order_receipts (order_id, invoice_id) VALUES (?, ?)').run(r.id, inv.id);
    audit(db, actor.name, 'po.receive', 'purchase_order', r.id, { number: r.number, invoiceId: inv.id, ...details });
  });
  return invoiceId;
}

/** Makes a DRAFT purchase invoice for everything still to come and links it to the order. */
export function receivePurchaseOrder(db: Db, id: string, input: ReceiveInput, actor: Actor): { order: PoView; invoiceId: string } {
  syncStatus(db, id);
  const r = loadRow(db, id);
  requireAction(db, r, 'receive');
  if (!isIsoDate(input.date)) throw invalid([{ code: 'date_invalid' }]);
  const factorNow = factorNowOf(db);
  const lines = progress(db, id).filter((l) => l.remaining > 0).map((l) => receiveLine(l, l.remaining, factorNow(l.item_id, l.unit)));
  const invoiceId = draftReceipt(db, r, input, lines, actor);
  return { order: getPurchaseOrder(db, id, actor), invoiceId };
}

/** What arrived of an order, counted or scanned when it came (a storekeeper's phone): base quantities by item. */
export interface ArrivalInput {
  /** the day the goods came (today when not said; never a day still to come) */
  date?: string | undefined;
  /** where they went, when the order names no warehouse */
  warehouseId?: string | null | undefined;
  lines: { itemId: string; qtyMilli: number }[];
}

/** The answer to an arrival: the draft invoice's id and status at the top (what a resent request is answered with). */
export interface ArrivalView { id: string; status: 'draft' | 'posted' | 'cancelled'; invoiceId: string; order: PoView }

/**
 * Records what arrived of an order (1.5): a DRAFT purchase invoice for those quantities, as "receive" makes one for
 * everything still to come, with the order's prices (never a price from whoever counted), which whoever buys checks,
 * adds batches to and posts. Each item must be on the order and no more than is still to come of it; the same item
 * twice is added up, then spread over the order's lines first line first. While a draft receipt of the order waits,
 * nothing more is recorded (po_receipt_pending), as for "receive".
 */
export function recordArrival(db: Db, id: string, input: ArrivalInput, actor: Actor): ArrivalView {
  syncStatus(db, id);
  const r = loadRow(db, id);
  requireAction(db, r, 'receive');
  const date = input.date ?? todayIso();
  if (!isIsoDate(date)) throw invalid([{ code: 'date_invalid' }]);
  if (date > todayIso()) throw invalid([{ code: 'date_future' }]);
  const wanted = new Map<string, number>();
  for (const l of input.lines) wanted.set(l.itemId, (wanted.get(l.itemId) ?? 0) + l.qtyMilli);
  const lines = progress(db, id);
  const errors: { code: string; itemId: string; remaining?: number }[] = [];
  for (const [itemId, qty] of wanted) {
    const onOrder = lines.filter((l) => l.item_id === itemId);
    if (!onOrder.length) { errors.push({ code: 'po_line_unknown', itemId }); continue; }
    const remaining = onOrder.reduce((s, l) => s + l.remaining, 0);
    if (!Number.isSafeInteger(qty) || qty <= 0 || qty > remaining) errors.push({ code: 'po_over_remaining', itemId, remaining });
  }
  if (errors.length) throw invalid(errors);
  const factorNow = factorNowOf(db);
  const left = new Map(wanted);
  const receive: ReceiveLine[] = [];
  for (const l of lines) {
    const want = left.get(l.item_id) ?? 0;
    if (want <= 0 || l.remaining <= 0) continue;
    const take = Math.min(want, l.remaining);
    left.set(l.item_id, want - take);
    receive.push(receiveLine(l, take, factorNow(l.item_id, l.unit), true));
  }
  const invoiceId = draftReceipt(db, r, { date, warehouseId: input.warehouseId }, receive, actor, { lines: receive.length, arrivals: true });
  return { id: invoiceId, status: 'draft', invoiceId, order: getPurchaseOrder(db, id, actor) };
}

/* ---------- what to order: items at or below their reorder level ---------- */

export interface ReorderLine {
  itemId: string;
  itemCode: string;
  itemName: Names;
  unit: string;
  onHandMilli: number;
  reorderMilli: number | null;
  onOrderMilli: number;
  suggestMilli: number;
  lastPrice: number | null;
}

export interface ReorderGroup {
  party: { id: string; name: string } | null;
  currency: CurrencyCode;
  lines: ReorderLine[];
}

/** `warehouses`: for a user limited to branches, the stock on hand in their branches' warehouses only. */
export function reorderSuggestions(db: Db, warehouses: readonly string[] | null = null): ReorderGroup[] {
  const inWarehouses = warehouses ? ` AND m.warehouse_id IN (${warehouses.length ? warehouses.map(() => '?').join(', ') : 'NULL'})` : '';
  const wp = warehouses ?? [];
  // the reorder level as the low stock list has it (reorder.ts): the item's own, else its category's, else the parent category's
  const items = db.prepare(`
    SELECT it.id, it.code, it.name_ar, it.name_en, it.name_ku, it.unit,
      (SELECT COALESCE(SUM(m.qty_milli), 0) FROM stock_moves m WHERE m.item_id = it.id${inWarehouses}) AS on_hand,
      (SELECT COUNT(*) FROM stock_moves m WHERE m.item_id = it.id${inWarehouses}) AS moves,
      ${REORDER_LEVEL} AS reorder
    FROM items it ${REORDER_JOINS} WHERE it.active = 1 AND it.track_stock = 1 ORDER BY it.code`).all(...wp, ...wp) as {
      id: string; code: string; name_ar: string; name_en: string; name_ku: string; unit: string; on_hand: number; moves: number; reorder: number | null;
    }[];
  // still to come on open orders
  const onOrder = new Map<string, number>();
  const open = db.prepare("SELECT id FROM purchase_orders WHERE status IN ('draft', 'sent', 'partial')").all() as { id: string }[];
  for (const o of open) for (const l of progress(db, o.id)) onOrder.set(l.item_id, (onOrder.get(l.item_id) ?? 0) + l.remaining);
  const lastBuy = db.prepare(`
    SELECT i.party_id, p.name, i.currency, il.unit_price, il.unit_factor_milli FROM invoice_lines il JOIN invoices i ON i.id = il.invoice_id JOIN parties p ON p.id = i.party_id
    WHERE il.item_id = ? AND i.kind = 'purchase' AND i.status = 'posted' AND il.unit_price > 0 ORDER BY i.date DESC, i.created_at DESC LIMIT 1`);
  const groups = new Map<string, ReorderGroup>();
  for (const it of items) {
    const onHand = Number(it.on_hand);
    const reorder = it.reorder === null || it.reorder === undefined ? null : Number(it.reorder);
    const low = reorder !== null ? onHand <= reorder : Number(it.moves) > 0 && onHand <= 0;
    if (!low) continue;
    const coming = onOrder.get(it.id) ?? 0;
    const target = reorder !== null ? Math.max(2 * reorder, reorder + 1000) : 1000;
    const suggest = target - onHand - coming;
    if (suggest <= 0) continue;
    const bought = lastBuy.get(it.id) as { party_id: string; name: string; currency: CurrencyCode; unit_price: number; unit_factor_milli: number | null } | undefined;
    // the last price per base unit (a purchase in boxes says so per box)
    const last = bought ? { ...bought, unit_price: basePriceOf(Number(bought.unit_price), bought.unit_factor_milli === null ? null : Number(bought.unit_factor_milli)) } : undefined;
    const currency: CurrencyCode = last?.currency ?? 'IQD';
    const key = `${last?.party_id ?? ''}|${currency}`;
    if (!groups.has(key)) groups.set(key, { party: last ? { id: last.party_id, name: last.name } : null, currency, lines: [] });
    groups.get(key)!.lines.push({
      itemId: it.id, itemCode: it.code, itemName: { ar: it.name_ar, en: it.name_en, ku: it.name_ku }, unit: it.unit,
      onHandMilli: onHand, reorderMilli: reorder, onOrderMilli: coming, suggestMilli: Math.ceil(suggest / 1000) * 1000, lastPrice: last?.unit_price ?? null
    });
  }
  return [...groups.values()].sort((a, b) => (a.party ? 0 : 1) - (b.party ? 0 : 1) || (a.party?.name ?? '').localeCompare(b.party?.name ?? ''));
}

/* ---------- API ---------- */

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new AppError(400, 'validation', r.error.issues.map((i) => ({ code: 'schema', path: i.path.join('.'), message: i.message })));
  return r.data;
}

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const id = z.string().min(1).max(64);
const idParam = z.object({ id });
const poBody = z.object({
  date, partyId: z.string().max(64), warehouseId: id.nullable().optional(), currency: z.enum(['IQD', 'USD']),
  expectedDate: date.or(z.literal('')).nullable().optional(), notes: z.string().max(2000).optional(),
  lines: z.array(z.object({
    itemId: z.string().max(64), qtyMilli: z.number().int().optional(), unitPrice: z.number().int(),
    unit: z.enum(UNIT_CODES).optional(), unitQtyMilli: z.number().int().positive().max(1e12).optional()
  })).max(300)
});

const arrivalBody = z.object({
  date: date.optional(),
  warehouseId: id.nullable().optional(),
  lines: z.array(z.object({ itemId: id, qtyMilli: z.number().int().positive().max(1e12) }).strict()).min(1).max(300)
}).strict();

/** Recording what arrived is for whoever buys or keeps the stock (an admin has both); posting it stays with purchases. */
function assertMayRecordArrival(actor: Actor): void {
  if (!actor.permissions.includes('purchases') && !actor.permissions.includes('stock')) throw new AppError(403, 'forbidden', { need: 'stock' });
}

export const purchasingApi: ApiExtension = {
  rules: {
    'POST /api/purchase-orders': 'purchases',
    'PUT /api/purchase-orders/:id': 'purchases',
    'POST /api/purchase-orders/:id/status': 'purchases',
    'POST /api/purchase-orders/:id/receive': 'purchases',
    // purchases or stock: checked in the handler (assertMayRecordArrival)
    'POST /api/purchase-orders/:id/arrivals': null
  },
  routes(db, { actorOf }) {
    return [
      // a user limited to branches: counted and suggested from their branches' orders and stock, as the list shows them
      { method: 'GET', path: '/api/purchase-orders/summary', handler: async (req) => purchaseOrdersSummary(db, userBranchLists(db, actorOf(req))?.warehouses ?? null) },
      { method: 'GET', path: '/api/purchase-orders/suggest', handler: async (req) => reorderSuggestions(db, userBranchLists(db, actorOf(req))?.warehouses ?? null) },
      {
        method: 'GET', path: '/api/purchase-orders',
        handler: async (req) => {
          const f = parse(z.object({ status: z.enum(['draft', 'sent', 'partial', 'received', 'cancelled', 'open']).optional(), partyId: id.optional(), q: z.string().max(100).optional() }), req.query);
          return listPurchaseOrders(db, { status: f.status, partyId: f.partyId, q: f.q?.trim() || undefined, warehouses: userBranchLists(db, actorOf(req))?.warehouses ?? null });
        }
      },
      { method: 'GET', path: '/api/purchase-orders/:id', handler: async (req) => getPurchaseOrder(db, parse(idParam, req.params).id, actorOf(req)) },
      {
        method: 'POST', path: '/api/purchase-orders',
        handler: async (req, reply) => {
          reply.status(201).send(createPurchaseOrder(db, parse(poBody, req.body) as PoInput, actorOf(req)));
          return undefined;
        }
      },
      { method: 'PUT', path: '/api/purchase-orders/:id', handler: async (req) => updatePurchaseOrder(db, parse(idParam, req.params).id, parse(poBody, req.body) as PoInput, actorOf(req)) },
      {
        method: 'POST', path: '/api/purchase-orders/:id/status',
        handler: async (req) => {
          const b = parse(z.object({ action: z.enum(['send', 'cancel', 'reopen']), reason: z.string().max(500).optional() }), req.body);
          return movePurchaseOrder(db, parse(idParam, req.params).id, b.action, actorOf(req), b.reason?.trim() || undefined);
        }
      },
      {
        method: 'POST', path: '/api/purchase-orders/:id/receive',
        handler: async (req, reply) => {
          const b = parse(z.object({ date, warehouseId: id.nullable().optional(), rateX100: z.number().int().positive().max(100_000_000).optional() }), req.body);
          reply.status(201).send(receivePurchaseOrder(db, parse(idParam, req.params).id, b, actorOf(req)));
          return undefined;
        }
      },
      {
        // 1.5: what arrived, counted or scanned when it came: a draft purchase invoice for those quantities
        method: 'POST', path: '/api/purchase-orders/:id/arrivals',
        handler: async (req, reply) => {
          const who = actorOf(req);
          assertMayRecordArrival(who);
          const orderId = parse(idParam, req.params).id;
          const b = parse(arrivalBody, req.body);
          // sent again with the same key (a lost answer, a phone's outbox): one draft, and its id again
          const made = onceOnly(db, req, reply, who, 'POST /api/purchase-orders/:id/arrivals', () => {
            const result = recordArrival(db, orderId, b, who);
            return { id: result.invoiceId, result };
          }, (invoiceId) => {
            const row = db.prepare('SELECT status FROM invoices WHERE id = ?').get(invoiceId) as { status: ArrivalView['status'] } | undefined;
            return { id: invoiceId, status: row?.status ?? 'draft', invoiceId, order: getPurchaseOrder(db, orderId, who) };
          });
          reply.status(201).send(made);
          return undefined;
        }
      }
    ];
  }
};
