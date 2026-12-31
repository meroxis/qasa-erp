import { pairBonus, type BonusRow, type CurrencyCode, type Names, type UnitCode } from '@qasa/core';
import { qs, request, type InvoiceView } from '../api.ts';

/**
 * Bonus (2.1): the two reports about free goods, from packages/server/src/bonus-reports.ts, and an invoice's lines put
 * together again as people read them ("10 + 2"). For someone who reads the books only: the server refuses anyone else.
 */

/** Free goods of one item to one customer (or from one supplier); no party: sales with no customer named. */
export interface BonusReportRow {
  itemId: string; itemCode: string; itemName: Names; unit: UnitCode;
  partyId: string | null; partyName: string | null;
  qtyMilli: number;
  returnedMilli: number;
  netMilli: number;
  /** goods given only: what they cost, in dinars */
  cost?: number;
}
export interface BonusReport { from: string; to: string; given: BonusReportRow[]; received: BonusReportRow[] }

/** One posted purchase of an item: what was paid for, what came free, and what a unit came to. */
export interface SupplierPriceRow {
  invoiceId: string; number: string; date: string; partyId: string; partyName: string;
  currency: CurrencyCode; rateX100: number;
  /** the unit the price is per (null: the item's own) */
  lineUnit: UnitCode | null;
  paidQtyMilli: number; freeQtyMilli: number;
  unitPrice: number;
  costIqd: number; costPerUnitIqd: number;
  returnedMilli: number;
}
export interface SupplierPrices { item: { id: string; code: string; name: Names; unit: UnitCode }; rows: SupplierPriceRow[] }

/** The most purchases the server lists, the newest (MAX_SUPPLIER_PRICES there). */
export const SUPPLIER_PRICES_MAX = 500;

export const bonusApi = {
  report: (f: { from: string; to: string }) => request<BonusReport>('GET', '/api/bonus/report' + qs(f)),
  supplierPrices: (itemId: string, f: { from?: string; to?: string } = {}) => request<SupplierPrices>('GET', '/api/bonus/supplier-prices' + qs({ itemId, ...f }))
};

type InvoiceLine = InvoiceView['lines'][number];

/**
 * An invoice's lines in rows: a free line right after the paid line it goes with (the same item in the same unit) is
 * one row with it. A free line with a note of its own stays a row of its own, so nothing written on it goes unseen.
 * `index`: where the row's first line stands in the invoice (0 on).
 */
export function invoiceRows<T extends Pick<InvoiceLine, 'itemId' | 'unitPrice' | 'qtyMilli' | 'lineUnit' | 'description'>>(lines: readonly T[]): BonusRow<T>[] {
  return pairBonus(lines.map((line) => ({ itemId: line.itemId, unitPrice: line.unitPrice, qtyMilli: line.qtyMilli, unit: line.lineUnit, line }))).flatMap(({ paid, free, index }): BonusRow<T>[] => (
    paid && free?.line.description
      ? [{ paid: paid.line, free: null, index }, { paid: null, free: free.line, index: index + 1 }]
      : [{ paid: paid?.line ?? null, free: free?.line ?? null, index }]
  ));
}
