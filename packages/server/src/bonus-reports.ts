import { z } from 'zod';
import { todayIso, type CurrencyCode, type Names } from '@qasa/core';
import type { Db } from './db.ts';
import { AppError, invalid, notFound } from './errors.ts';
import { branchOf, type BranchFilter } from './brief.ts';
import type { ApiExtension, ApiRequest } from './routes.ts';

/**
 * The bonus report (free quantities given and received) and what each supplier's price came to after discount and
 * bonus (2.1). A free quantity is a line of its own at price 0 (core/bonus.ts), so both are read from the invoices as
 * they are posted: nothing more is kept. What they answer under /api/bonus is for those who read the books only
 * (cost-view.ts); someone kept to some branches gets their warehouses' invoices only, as in the other reports.
 */

/** Free goods of one item to one customer (or from one supplier); without a party: sales with no customer named. */
export interface BonusReportRow {
  itemId: string; itemCode: string; itemName: Names; unit: string;
  partyId: string | null; partyName: string | null;
  qtyMilli: number;
  /** what posted returns of those lines gave back, whenever they were made */
  returnedMilli: number;
  netMilli: number;
  /** goods given: what they cost (dinars), less what came back. Goods received free cost nothing, so they have none. */
  cost?: number;
}

/** One posted purchase of an item: what was paid for, what came free, and what a unit came to. */
export interface SupplierPriceRow {
  invoiceId: string; number: string; date: string; partyId: string; partyName: string;
  currency: CurrencyCode; rateX100: number;
  /** the unit the price is per; null: the item's own unit */
  lineUnit: string | null;
  paidQtyMilli: number; freeQtyMilli: number;
  unitPrice: number;
  /** the goods' cost in dinars after the invoice's discount, as posted */
  costIqd: number;
  /** that cost over every unit that came, the free ones too */
  costPerUnitIqd: number;
  returnedMilli: number;
}

/** The most purchases of an item listed: the newest. */
export const MAX_SUPPLIER_PRICES = 500;

const num = (v: unknown) => Number(v ?? 0);
const marks = (list: readonly unknown[]) => (list.length ? list.map(() => '?').join(', ') : 'NULL');
/** `AND i.warehouse_id IN (…)` for a branch, with its parameters; nothing for the whole company. */
const inWarehouses = (branch: BranchFilter): [string, string[]] => (branch ? [` AND i.warehouse_id IN (${marks(branch.warehouses)})`, branch.warehouses] : ['', []]);

/** The free lines of posted invoices of one kind, per item and party. Only goods kept in stock: a free service is no bonus. */
export function freeGoods(db: Db, kind: 'sale' | 'purchase', from: string, to: string, branch: BranchFilter = null): BonusReportRow[] {
  const [w, wp] = inWarehouses(branch);
  // (every plain column is grouped by: a company on MariaDB runs the same statement)
  const rows = db.prepare(`
    SELECT it.id AS item_id, it.code, it.name_ar, it.name_en, it.name_ku, it.unit, p.id AS party_id, p.name AS party_name,
      SUM(l.qty_milli) AS qty, SUM(COALESCE(l.cost, 0)) AS cost, SUM(COALESCE(b.qty, 0)) AS back_qty, SUM(COALESCE(b.cost, 0)) AS back_cost
    FROM invoices i JOIN invoice_lines l ON l.invoice_id = i.id JOIN items it ON it.id = l.item_id
      LEFT JOIN parties p ON p.id = i.party_id
      LEFT JOIN (
        SELECT ri.return_of AS invoice_id, rl.source_line AS line_no, SUM(rl.qty_milli) AS qty, SUM(COALESCE(rl.cost, 0)) AS cost
        FROM invoices ri JOIN invoice_lines rl ON rl.invoice_id = ri.id
        WHERE ri.status = 'posted' AND ri.return_of IS NOT NULL
        GROUP BY ri.return_of, rl.source_line
      ) b ON b.invoice_id = l.invoice_id AND b.line_no = l.line_no
    WHERE i.kind = ? AND i.status = 'posted' AND i.date >= ? AND i.date <= ? AND l.unit_price = 0 AND it.track_stock = 1${w}
    GROUP BY it.id, it.code, it.name_ar, it.name_en, it.name_ku, it.unit, p.id, p.name
    ORDER BY it.code, p.name`).all(kind, from, to, ...wp) as {
      item_id: string; code: string; name_ar: string; name_en: string; name_ku: string; unit: string; party_id: string | null; party_name: string | null;
      qty: number; cost: number; back_qty: number; back_cost: number;
    }[];
  return rows.map((r) => {
    const qtyMilli = num(r.qty);
    const returnedMilli = num(r.back_qty);
    return {
      itemId: r.item_id, itemCode: r.code, itemName: { ar: r.name_ar, en: r.name_en, ku: r.name_ku }, unit: r.unit,
      partyId: r.party_id ?? null, partyName: r.party_name ?? null,
      qtyMilli, returnedMilli, netMilli: qtyMilli - returnedMilli,
      ...(kind === 'sale' ? { cost: num(r.cost) - num(r.back_cost) } : {})
    };
  });
}

/** Every posted purchase that has the item, newest first: what each supplier's price came to after discount and bonus. */
export function supplierPrices(db: Db, itemId: string, f: { partyId?: string | undefined; from?: string | undefined; to?: string | undefined } = {}, branch: BranchFilter = null): SupplierPriceRow[] {
  const [w, wp] = inWarehouses(branch);
  const where: string[] = [];
  const params: string[] = [];
  if (f.partyId) { where.push('i.party_id = ?'); params.push(f.partyId); }
  if (f.from) { where.push('i.date >= ?'); params.push(f.from); }
  if (f.to) { where.push('i.date <= ?'); params.push(f.to); }
  const invoices = db.prepare(`
    SELECT i.id, i.number, i.date, i.currency, i.rate_x100, p.id AS party_id, p.name AS party_name
    FROM invoices i JOIN parties p ON p.id = i.party_id
    WHERE i.kind = 'purchase' AND i.status = 'posted' AND EXISTS (SELECT 1 FROM invoice_lines l WHERE l.invoice_id = i.id AND l.item_id = ?)
      ${where.map((c) => `AND ${c}`).join(' ')}${w}
    ORDER BY i.date DESC, i.created_at DESC, i.id DESC LIMIT ${MAX_SUPPLIER_PRICES}`).all(itemId, ...params, ...wp) as
    { id: string; number: string; date: string; currency: CurrencyCode; rate_x100: number; party_id: string; party_name: string }[];
  if (!invoices.length) return [];
  const ids = invoices.map((i) => i.id);
  const lines = db.prepare(`
    SELECT invoice_id, qty_milli, unit_price, amount, cost, unit FROM invoice_lines
    WHERE item_id = ? AND invoice_id IN (${marks(ids)}) ORDER BY invoice_id, line_no`).all(itemId, ...ids) as
    { invoice_id: string; qty_milli: number; unit_price: number; amount: number; cost: number | null; unit: string | null }[];
  const back = new Map((db.prepare(`
    SELECT i.return_of AS invoice_id, SUM(l.qty_milli) AS qty FROM invoices i JOIN invoice_lines l ON l.invoice_id = i.id
    WHERE i.status = 'posted' AND l.item_id = ? AND i.return_of IN (${marks(ids)}) GROUP BY i.return_of`).all(itemId, ...ids) as
    { invoice_id: string; qty: number }[]).map((r) => [r.invoice_id, num(r.qty)]));
  const byInvoice = new Map<string, typeof lines>();
  for (const l of lines) byInvoice.set(l.invoice_id, [...(byInvoice.get(l.invoice_id) ?? []), l]);
  const sum = (list: typeof lines, of: (l: (typeof lines)[number]) => number) => list.reduce((t, l) => t + of(l), 0);
  return invoices.map((i) => {
    const own = byInvoice.get(i.id) ?? [];
    const paid = own.filter((l) => num(l.unit_price) > 0);
    const paidQty = sum(paid, (l) => num(l.qty_milli));
    const allQty = sum(own, (l) => num(l.qty_milli));
    const costIqd = sum(own, (l) => num(l.cost));
    // bought twice on one invoice at two prices, or in two units: the average price, per the item's own unit
    const same = paid.every((l) => num(l.unit_price) === num(paid[0]!.unit_price) && (l.unit ?? null) === (paid[0]!.unit ?? null));
    return {
      invoiceId: i.id, number: i.number, date: i.date, partyId: i.party_id, partyName: i.party_name, currency: i.currency, rateX100: num(i.rate_x100),
      lineUnit: same ? paid[0]?.unit ?? null : null,
      paidQtyMilli: paidQty, freeQtyMilli: allQty - paidQty,
      unitPrice: !paid.length ? 0 : same ? num(paid[0]!.unit_price) : Math.round((sum(paid, (l) => num(l.amount)) * 1000) / paidQty),
      costIqd, costPerUnitIqd: allQty ? Math.round((costIqd * 1000) / allQty) : 0,
      returnedMilli: back.get(i.id) ?? 0
    };
  });
}

/* ---------- API ---------- */

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !Number.isNaN(Date.parse(s + 'T00:00:00Z')));
const range = z.object({ from: date.optional(), to: date.optional() });
const priceQuery = range.extend({ itemId: z.string().min(1).max(64), partyId: z.string().min(1).max(64).optional() });

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new AppError(400, 'validation', r.error.issues.map((i) => ({ code: 'schema', path: i.path.join('.'), message: i.message })));
  return r.data;
}

/** The report's days: this month so far unless asked otherwise, as the other reports. */
function period(req: ApiRequest): { from: string; to: string } {
  const q = parse(range, req.query ?? {});
  const to = q.to ?? todayIso();
  const from = q.from ?? `${to.slice(0, 7)}-01`;
  if (from > to) throw invalid([{ code: 'range_invalid' }]);
  return { from, to };
}

export const bonusReportsApi: ApiExtension = {
  routes(db, { actorOf }) {
    return [
      {
        method: 'GET', path: '/api/bonus/report',
        handler: async (req) => {
          const { from, to } = period(req);
          const branch = branchOf(db, req, actorOf(req));
          return { from, to, given: freeGoods(db, 'sale', from, to, branch), received: freeGoods(db, 'purchase', from, to, branch) };
        }
      },
      {
        method: 'GET', path: '/api/bonus/supplier-prices',
        handler: async (req) => {
          const q = parse(priceQuery, req.query ?? {});
          if (q.from && q.to && q.from > q.to) throw invalid([{ code: 'range_invalid' }]);
          const item = db.prepare('SELECT id, code, name_ar, name_en, name_ku, unit FROM items WHERE id = ?').get(q.itemId) as
            { id: string; code: string; name_ar: string; name_en: string; name_ku: string; unit: string } | undefined;
          if (!item) throw notFound('item');
          return {
            item: { id: item.id, code: item.code, name: { ar: item.name_ar, en: item.name_en, ku: item.name_ku }, unit: item.unit },
            rows: supplierPrices(db, item.id, q, branchOf(db, req, actorOf(req)))
          };
        }
      }
    ];
  }
};
