import type { Names, UnitCode } from '@qasa/core';
import { qs, request } from '../api.ts';
import type { AdjustmentView } from './adjustments-api.ts';

/** Batches and expiry dates (every plan). */

export type ExpiryState = 'expired' | 'near' | 'ok' | null;

export interface BatchReportRow {
  itemId: string; itemCode: string; itemName: Names; unit: UnitCode;
  batchId: string; batch: string; expiry: string | null;
  warehouseId: string; warehouseCode: string; warehouseName: Names;
  /** value: absent for someone who may not see cost (1.4) */
  qtyMilli: number; value?: number; daysLeft: number | null; state: ExpiryState;
  /** 2.1: on hold (kept from being sold until it is released): since when (a moment), by whom and why */
  held: boolean; heldAt: string | null; heldBy: string | null; holdReason: string | null;
  /** 2.1: whom it was last bought from; only when asked for, and only to someone who sees the books */
  supplier?: { partyId: string; name: string; invoiceId: string; invoiceNumber: string | null; date: string } | null;
}

/** 2.1: a batch and its hold (the answer of hold and release). */
export interface BatchHoldView {
  id: string; itemId: string; number: string; expiry: string | null;
  held: boolean; heldAt: string | null; heldBy: string | null; holdReason: string | null;
}

/** 2.1: a batch found by its number or its item, with stock or without. */
export interface BatchFound {
  batchId: string; itemId: string; itemCode: string; itemName: Names; unit: UnitCode;
  number: string; expiry: string | null; held: boolean; onHandMilli: number;
}

/** 2.1: one batch as the records have it (packages/server/src/batch-recall.ts). No cost and no value in it. */
export interface RecallSale {
  invoiceId: string; number: string | null; date: string; warehouseId: string;
  soldMilli: number; returnedMilli: number; netMilli: number; afterHold: boolean;
}
export interface RecallCustomer {
  /** null: sales with no customer on them */
  partyId: string | null; partyName: string | null; phone: string | null;
  soldMilli: number; returnedMilli: number; netMilli: number; invoices: RecallSale[];
}
export interface RecallView {
  batch: BatchHoldView & { itemCode: string; itemName: Names; unit: UnitCode; trackedSince: string | null };
  /** the reader is limited to branches: what happened in their own warehouses only */
  partial: boolean;
  totals: { inMilli: number; soldMilli: number; customerReturnsMilli: number; toSupplierMilli: number; writtenOffMilli: number; otherMilli: number; onHandMilli: number };
  holdings: { warehouseId: string; warehouseCode: string; warehouseName: Names; qtyMilli: number; van: { repId: string; repName: string } | null; branchId: string | null; branchName: string | null }[];
  /** invoiceId: the purchase; consignmentDocId: the receipt of goods on consignment */
  received: { invoiceId: string | null; consignmentDocId: string | null; number: string | null; date: string; partyId: string | null; partyName: string | null; qtyMilli: number; returnedMilli: number }[];
  customers: RecallCustomer[];
  other: { sourceType: string; sourceId: string | null; number: string | null; date: string; warehouseId: string; qtyMilli: number; reason: string | null }[];
  gaps: { walkInInvoices: number; walkInMilli: number; noNumber: boolean; salesBeforeTracking: boolean; soldWhileHeldMilli: number };
}

export interface BatchSettingsView { nearExpiryDays: number; expiredSales: 'block' | 'warn'; defaultTrackExpiry: boolean }

export const batchesApi = {
  /** The batches of an item with stock (in one warehouse, or each of them). */
  ofItem: (itemId: string, warehouseId?: string) => request<BatchReportRow[]>('GET', '/api/batches' + qs({ itemId, ...(warehouseId ? { warehouseId } : {}) })),
  report: (f: { state?: 'expired' | 'near' | 'all'; warehouseId?: string; itemId?: string; supplier?: '1' }) =>
    request<{ date: string; nearExpiryDays: number; rows: BatchReportRow[] }>('GET', '/api/batches/report' + qs(f)),
  update: (id: string, body: { number?: string; expiry?: string | null }) => request<unknown>('PUT', `/api/batches/${id}`, body),
  writeOff: (body: { warehouseId: string; rows: { batchId: string; qtyMilli: number }[]; notes?: string }) => request<AdjustmentView>('POST', '/api/batches/write-off', body),
  /** 2.1: keep a batch from being sold, and let it be sold again (not by the person who stopped it); both with a reason */
  hold: (id: string, reason: string) => request<BatchHoldView>('POST', `/api/batches/${id}/hold`, { reason }),
  release: (id: string, reason: string) => request<BatchHoldView>('POST', `/api/batches/${id}/release`, { reason }),
  /** 2.1, batch recall: batches by number or item (nothing typed: those on hold now), and all the records say about one */
  find: (q: string) => request<BatchFound[]>('GET', '/api/batches/find' + qs({ q })),
  recall: (id: string) => request<RecallView>('GET', `/api/batches/${id}/recall`),
  settings: () => request<BatchSettingsView>('GET', '/api/batches/settings'),
  saveSettings: (body: Partial<BatchSettingsView>) => request<BatchSettingsView>('PUT', '/api/batches/settings', body)
};
