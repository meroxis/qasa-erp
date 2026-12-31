import { z } from 'zod';
import { normalizeBatchNo, type Names, type UnitCode } from '@qasa/core';
import type { Db } from './db.ts';
import { AppError, notFound } from './errors.ts';
import { userBranchLists } from './branches.ts';
import { batchHold, requireBatchHold, type BatchHoldView } from './batches.ts';
import { foldedLike, likeFolded } from './search-sql.ts';
import type { Actor } from './auth.ts';
import type { ApiExtension } from './routes.ts';

/**
 * Batch recall (2.1): where a batch came from, whom it was sold to and what is left of it, read from the batch moves
 * (stock_batch_moves). It is what the records say, no more: what they can't know (a customer nobody named, goods sold
 * before the item kept batches) is said beside it (`gaps`). It changes nothing, and has no cost and no value in it.
 *
 * Only posted documents count: a cancelled one put back what it took. A user limited to branches gets what happened in
 * their own warehouses (`partial`).
 */

export interface BatchFound {
  batchId: string; itemId: string; itemCode: string; itemName: Names; unit: UnitCode;
  number: string; expiry: string | null; held: boolean; onHandMilli: number;
}

export interface RecallHolding {
  warehouseId: string; warehouseCode: string; warehouseName: Names; qtyMilli: number;
  /** the warehouse is a rep's van */
  van: { repId: string; repName: string } | null;
  branchId: string | null; branchName: string | null;
}

export interface RecallReceived {
  /** the purchase, or (goods on consignment) the receipt that brought it */
  invoiceId: string | null; consignmentDocId: string | null;
  number: string | null; date: string; partyId: string | null; partyName: string | null;
  qtyMilli: number;
  /** sent back from that purchase */
  returnedMilli: number;
}

export interface RecallSale {
  invoiceId: string; number: string | null; date: string; warehouseId: string;
  soldMilli: number; returnedMilli: number; netMilli: number;
  /** sold after the batch was put on hold */
  afterHold: boolean;
}

export interface RecallCustomer {
  /** null: sales with no customer on them */
  partyId: string | null; partyName: string | null; phone: string | null;
  soldMilli: number; returnedMilli: number; netMilli: number;
  invoices: RecallSale[];
}

export interface RecallOther {
  /** as in stock_batch_moves; with '_cancel' when a cancelled document left something behind */
  sourceType: string; sourceId: string | null; number: string | null; date: string; warehouseId: string;
  /** what came in (more than 0) or went out (less than 0) */
  qtyMilli: number;
  /** a stock adjustment's reason */
  reason: string | null;
}

export interface RecallView {
  batch: BatchHoldView & { itemCode: string; itemName: Names; unit: UnitCode; trackedSince: string | null };
  partial: boolean;
  /** onHand = in - sold + customerReturns - toSupplier - writtenOff + other */
  totals: { inMilli: number; soldMilli: number; customerReturnsMilli: number; toSupplierMilli: number; writtenOffMilli: number; otherMilli: number; onHandMilli: number };
  holdings: RecallHolding[];
  received: RecallReceived[];
  customers: RecallCustomer[];
  other: RecallOther[];
  gaps: { walkInInvoices: number; walkInMilli: number; noNumber: boolean; salesBeforeTracking: boolean; soldWhileHeldMilli: number };
}

const MAX_FOUND = 50;
/** By date, then by number: the documents of one day stand in the order they were numbered, the same every time. */
const byDate = (a: { date: string; number: string | null }, b: { date: string; number: string | null }): number =>
  a.date !== b.date ? (a.date < b.date ? -1 : 1) : (a.number ?? '') === (b.number ?? '') ? 0 : (a.number ?? '') < (b.number ?? '') ? -1 : 1;
const marks = (list: readonly unknown[]) => list.map(() => '?').join(', ');
const names = (r: { name_ar: string; name_en: string; name_ku: string }): Names => ({ ar: r.name_ar, en: r.name_en, ku: r.name_ku });

/** Rows of a table by id, asked for in parts: a batch sold for a year is on thousands of invoices. */
function byIds<T extends { id: string }>(ids: readonly string[], load: (part: string[]) => T[]): Map<string, T> {
  const out = new Map<string, T>();
  const all = [...new Set(ids)];
  for (let i = 0; i < all.length; i += 500) for (const r of load(all.slice(i, i + 500))) out.set(r.id, r);
  return out;
}

/**
 * Batches by their number, or by the item's name, code or barcode, with stock or without: a batch that was sold out is
 * the one a recall looks for. Nothing typed: the batches on hold now.
 */
export function findBatches(db: Db, q: string, warehouses: readonly string[] | null = null): BatchFound[] {
  if (warehouses && !warehouses.length) return [];
  const typed = q.trim();
  const where: string[] = [];
  const params: string[] = [...(warehouses ?? [])];
  if (typed) {
    where.push(`(${['b.number', 'i.code', "COALESCE(i.barcode, '')", 'i.name_ar', 'i.name_en', 'i.name_ku'].map(foldedLike).join(' OR ')})`);
    params.push(...Array<string>(6).fill(likeFolded(typed)));
  } else where.push('b.held_at IS NOT NULL');
  if (warehouses) {
    where.push(`EXISTS (SELECT 1 FROM stock_batch_moves x WHERE x.batch_id = b.id AND x.warehouse_id IN (${marks(warehouses)}))`);
    params.push(...warehouses);
  }
  const rows = db.prepare(`SELECT b.id, b.number, b.expiry, b.held_at, b.created_at, b.item_id, i.code, i.name_ar, i.name_en, i.name_ku, i.unit, COALESCE(SUM(m.qty_milli), 0) AS qty
                           FROM item_batches b JOIN items i ON i.id = b.item_id
                           LEFT JOIN stock_batch_moves m ON m.batch_id = b.id${warehouses ? ` AND m.warehouse_id IN (${marks(warehouses)})` : ''}
                           WHERE ${where.join(' AND ')}
                           GROUP BY b.id, b.number, b.expiry, b.held_at, b.created_at, b.item_id, i.code, i.name_ar, i.name_en, i.name_ku, i.unit
                           ORDER BY CASE WHEN b.number = ? THEN 0 ELSE 1 END, CASE WHEN b.held_at IS NULL THEN 1 ELSE 0 END, b.created_at DESC, b.id LIMIT ${MAX_FOUND}`)
    .all(...params, typed ? normalizeBatchNo(typed) : '') as {
      id: string; number: string; expiry: string | null; held_at: string | null; item_id: string; code: string; name_ar: string; name_en: string; name_ku: string; unit: UnitCode; qty: number;
    }[];
  return rows.map((r) => ({
    batchId: r.id, itemId: r.item_id, itemCode: r.code, itemName: names(r), unit: r.unit,
    number: r.number, expiry: r.expiry ?? null, held: r.held_at !== null, onHandMilli: Number(r.qty)
  }));
}

interface InvoiceInfo {
  id: string; kind: string; status: string; number: string | null; date: string; return_of: string | null; warehouse_id: string;
  party_id: string | null; name: string | null; phone: string | null;
}

/** Everything the records know about one batch. */
export function batchRecall(db: Db, id: string, warehouses: readonly string[] | null = null): RecallView {
  const hold = batchHold(db, id);
  const item = db.prepare('SELECT code, name_ar, name_en, name_ku, unit FROM items WHERE id = ?').get(hold.itemId) as { code: string; name_ar: string; name_en: string; name_ku: string; unit: UnitCode } | undefined;
  if (!item) throw notFound('item');
  const own = warehouses ? `AND m.warehouse_id IN (${warehouses.length ? marks(warehouses) : 'NULL'})` : '';
  const ownParams = warehouses ?? [];

  // each document's part in this batch, with what cancelling it undid
  const moves = db.prepare(`SELECT m.source_type, m.source_id, MIN(m.warehouse_id) AS warehouse_id, MIN(m.date) AS date, MIN(m.created_at) AS created_at, SUM(m.qty_milli) AS qty
                            FROM stock_batch_moves m WHERE m.batch_id = ? ${own} GROUP BY m.source_type, m.source_id`).all(id, ...ownParams) as
    { source_type: string; source_id: string | null; warehouse_id: string; date: string; created_at: string; qty: number }[];
  interface Doc { type: string; sourceId: string | null; warehouseId: string; date: string; at: string; net: number; cancelled: boolean }
  const docs = new Map<string, Doc>();
  // (the document itself before its cancellation: the document's date and time are the ones shown)
  for (const m of [...moves].sort((a, b) => Number(a.source_type.endsWith('_cancel')) - Number(b.source_type.endsWith('_cancel')))) {
    const undone = m.source_type.endsWith('_cancel');
    const type = undone ? m.source_type.slice(0, -'_cancel'.length) : m.source_type;
    const key = `${type}|${m.source_id ?? ''}`;
    const d = docs.get(key) ?? { type, sourceId: m.source_id, warehouseId: m.warehouse_id, date: m.date, at: m.created_at, net: 0, cancelled: false };
    d.net += Number(m.qty);
    d.cancelled ||= undone;
    docs.set(key, d);
  }

  const idsOf = (...types: string[]) => [...docs.values()].filter((d) => types.includes(d.type) && d.sourceId).map((d) => d.sourceId!);
  const loadInvoices = (part: string[]) => db.prepare(`SELECT v.id, v.kind, v.status, v.number, v.date, v.return_of, v.warehouse_id, v.party_id, p.name, p.phone
                                                      FROM invoices v LEFT JOIN parties p ON p.id = v.party_id WHERE v.id IN (${marks(part)})`).all(...part) as unknown as InvoiceInfo[];
  const invoices = byIds(idsOf('sale', 'sale_return', 'purchase', 'purchase_return'), loadInvoices);
  const consignments = byIds(idsOf('consignment_receipt', 'consignment_return'), (part) => db.prepare(`SELECT d.id, d.number, d.status, d.date, d.supplier_id, p.name
                                                      FROM consignment_docs d JOIN parties p ON p.id = d.supplier_id WHERE d.id IN (${marks(part)})`).all(...part) as
    { id: string; number: string | null; status: string; date: string; supplier_id: string; name: string }[]);
  const adjustments = byIds(idsOf('adjustment'), (part) => db.prepare(`SELECT id, number, reason FROM stock_adjustments WHERE id IN (${marks(part)})`).all(...part) as
    { id: string; number: string | null; reason: string }[]);
  const stockDocs = byIds(idsOf('opening', 'transfer'), (part) => db.prepare(`SELECT id, number FROM stock_docs WHERE id IN (${marks(part)})`).all(...part) as { id: string; number: string | null }[]);

  const totals = { inMilli: 0, soldMilli: 0, customerReturnsMilli: 0, toSupplierMilli: 0, writtenOffMilli: 0, otherMilli: 0, onHandMilli: 0 };
  const received = new Map<string, RecallReceived>();
  const sales = new Map<string, RecallSale & { party: InvoiceInfo }>();
  const other: RecallOther[] = [];
  const putOther = (d: Doc, number: string | null, reason: string | null = null) => {
    other.push({ sourceType: d.cancelled ? `${d.type}_cancel` : d.type, sourceId: d.sourceId, number, date: d.date, warehouseId: d.warehouseId, qtyMilli: d.net, reason });
  };
  // what a return belongs to is read first: the sales and the purchases
  const order = (d: Doc) => (d.type.endsWith('_return') ? 1 : 0);
  for (const d of [...docs.values()].sort((a, b) => order(a) - order(b))) {
    totals.onHandMilli += d.net;
    // a cancelled document, or a transfer between two warehouses that both count here: nothing is left of it
    if (d.net === 0) continue;
    const inv = d.sourceId ? invoices.get(d.sourceId) : undefined;
    const posted = inv?.status === 'posted' && !d.cancelled;
    if (inv && posted && d.type === 'sale') {
      totals.soldMilli += -d.net;
      sales.set(inv.id, { invoiceId: inv.id, number: inv.number, date: inv.date, warehouseId: inv.warehouse_id, soldMilli: -d.net, returnedMilli: 0, netMilli: -d.net, afterHold: hold.heldAt !== null && d.at >= hold.heldAt, party: inv });
      continue;
    }
    if (inv && posted && d.type === 'sale_return') {
      const sale = sales.get(inv.return_of ?? '');
      if (sale) {
        totals.customerReturnsMilli += d.net;
        sale.returnedMilli += d.net;
        sale.netMilli -= d.net;
        continue;
      }
      // the sale took nothing from this batch (made before the item kept batches): its goods came into it all the same
    }
    if (inv && posted && d.type === 'purchase') {
      totals.inMilli += d.net;
      received.set(inv.id, { invoiceId: inv.id, consignmentDocId: null, number: inv.number, date: inv.date, partyId: inv.party_id, partyName: inv.name ?? null, qtyMilli: d.net, returnedMilli: 0 });
      continue;
    }
    if (inv && posted && d.type === 'purchase_return') {
      totals.toSupplierMilli += -d.net;
      const purchase = received.get(inv.return_of ?? '');
      if (purchase) purchase.returnedMilli += -d.net;
      else putOther(d, inv.number);
      continue;
    }
    const consigned = d.sourceId ? consignments.get(d.sourceId) : undefined;
    if (consigned && !d.cancelled && d.type === 'consignment_receipt') {
      totals.inMilli += d.net;
      received.set(consigned.id, { invoiceId: null, consignmentDocId: consigned.id, number: consigned.number, date: consigned.date, partyId: consigned.supplier_id, partyName: consigned.name, qtyMilli: d.net, returnedMilli: 0 });
      continue;
    }
    if (consigned && !d.cancelled && d.type === 'consignment_return') {
      totals.toSupplierMilli += -d.net;
      putOther(d, consigned.number);
      continue;
    }
    const adjustment = d.sourceId ? adjustments.get(d.sourceId) : undefined;
    if (adjustment && !d.cancelled && d.net < 0) {
      totals.writtenOffMilli += -d.net;
      putOther(d, adjustment.number, adjustment.reason);
      continue;
    }
    totals.otherMilli += d.net;
    putOther(d, inv?.number ?? consigned?.number ?? adjustment?.number ?? (d.sourceId ? stockDocs.get(d.sourceId)?.number : null) ?? null, adjustment?.reason ?? null);
  }

  const customers = new Map<string, RecallCustomer>();
  for (const { party, ...sale } of [...sales.values()].sort(byDate)) {
    const key = party.party_id ?? '';
    const c = customers.get(key) ?? { partyId: party.party_id, partyName: party.name ?? null, phone: party.phone || null, soldMilli: 0, returnedMilli: 0, netMilli: 0, invoices: [] };
    c.soldMilli += sale.soldMilli;
    c.returnedMilli += sale.returnedMilli;
    c.netMilli += sale.netMilli;
    c.invoices.push(sale);
    customers.set(key, c);
  }
  const walkIn = customers.get('');

  const holdings = (db.prepare(`SELECT m.warehouse_id, w.code, w.name_ar, w.name_en, w.name_ku, r.id AS rep_id, r.name AS rep_name, g.id AS branch_id, g.name AS branch_name, SUM(m.qty_milli) AS qty
                                FROM stock_batch_moves m JOIN warehouses w ON w.id = m.warehouse_id
                                LEFT JOIN ws_reps r ON r.warehouse_id = m.warehouse_id
                                LEFT JOIN branch_warehouses bw ON bw.warehouse_id = m.warehouse_id LEFT JOIN branches g ON g.id = bw.branch_id
                                WHERE m.batch_id = ? ${own}
                                GROUP BY m.warehouse_id, w.code, w.name_ar, w.name_en, w.name_ku, r.id, r.name, g.id, g.name
                                HAVING SUM(m.qty_milli) <> 0 ORDER BY w.code`).all(id, ...ownParams) as
    { warehouse_id: string; code: string; name_ar: string; name_en: string; name_ku: string; rep_id: string | null; rep_name: string | null; branch_id: string | null; branch_name: string | null; qty: number }[])
    .map((r) => ({
      warehouseId: r.warehouse_id, warehouseCode: r.code, warehouseName: names(r), qtyMilli: Number(r.qty),
      van: r.rep_id ? { repId: r.rep_id, repName: r.rep_name ?? '' } : null, branchId: r.branch_id ?? null, branchName: r.branch_name ?? null
    }));

  const since = db.prepare('SELECT MIN(created_at) AS at FROM stock_batch_moves WHERE item_id = ?').get(hold.itemId) as { at: string | null };
  // a posted sale of the item that names no batch: made before it kept them (or while that was switched off)
  const before = db.prepare(`SELECT 1 FROM stock_moves m JOIN invoices v ON v.id = m.source_id
                             WHERE m.item_id = ? AND m.source_type = 'sale' AND v.status = 'posted' ${own}
                               AND NOT EXISTS (SELECT 1 FROM stock_batch_moves x WHERE x.source_type = 'sale' AND x.source_id = m.source_id AND x.item_id = m.item_id) LIMIT 1`)
    .get(hold.itemId, ...ownParams);

  return {
    batch: { ...hold, itemCode: item.code, itemName: names(item), unit: item.unit, trackedSince: since.at ?? null },
    partial: warehouses !== null,
    totals,
    holdings,
    received: [...received.values()].sort(byDate),
    // who still has the most of it first; the sales with no customer last, as nobody can be called about them
    customers: [...customers.values()].sort((a, b) => Number(a.partyId === null) - Number(b.partyId === null) || b.netMilli - a.netMilli || ((a.partyName ?? '') < (b.partyName ?? '') ? -1 : 1)),
    other: other.sort(byDate),
    gaps: {
      walkInInvoices: walkIn?.invoices.filter((s) => s.netMilli > 0).length ?? 0,
      walkInMilli: walkIn?.netMilli ?? 0,
      noNumber: hold.number === '',
      salesBeforeTracking: !!before,
      soldWhileHeldMilli: [...sales.values()].reduce((s, x) => s + (x.afterHold ? x.soldMilli : 0), 0)
    }
  };
}

// ——— the API ———

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new AppError(400, 'validation', r.error.issues.map((i) => ({ code: 'schema', path: i.path.join('.'), message: i.message })));
  return r.data;
}

/** For the stock team: the customers of a batch, with their phones, are not for every signed-in user. */
export const batchRecallApi: ApiExtension = {
  rules: { 'GET /api/batches/find': 'stock', 'GET /api/batches/:id/recall': 'stock' },
  routes(db, { actorOf }) {
    const scope = (actor: Actor) => userBranchLists(db, actor)?.warehouses ?? null;
    return [
      {
        method: 'GET', path: '/api/batches/find',
        handler: async (req) => {
          const { q } = parse(z.object({ q: z.string().max(100).optional() }), req.query);
          requireBatchHold(db);
          return findBatches(db, q ?? '', scope(actorOf(req)));
        }
      },
      {
        method: 'GET', path: '/api/batches/:id/recall',
        handler: async (req) => {
          const { id } = parse(z.object({ id: z.string().min(1).max(64) }), req.params);
          requireBatchHold(db);
          return batchRecall(db, id, scope(actorOf(req)));
        }
      }
    ];
  }
};
