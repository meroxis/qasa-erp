import type { Lang, Names, RsOrderKind, RsStation, RsTicketMode } from '@qasa/core';
import { qs, request, requestQuietly, type InvoiceView } from '../api.ts';
import type { ShiftView } from './pos-api.ts';
import { sendOnce } from './send-once.ts';
import { kitchenPc } from './kitchen-pc.ts';

/** Restaurants and cafés (2.1, Starter, Pro and Business): server side in packages/server/src/restaurant.ts. */

export interface AreaView { id: string; name: Names; family: boolean; sort: number; active: boolean }
export interface TableView { id: string; areaId: string; name: string; seats: number; sort: number; active: boolean }
export interface OrderLineView {
  id: string; lineNo: number; itemId: string; code: string; name: Names; qtyMilli: number; unitPrice: number; amount: number; note: string | null;
  ticket: number | null; sentAt: string | null; voided: { at: string; by: string; reason: string } | null; paidMilli: number; unpaidMilli: number; addedBy: string;
  /** where it is made (once sent), when the kitchen said it is ready, when it went to the table */
  station: RsStation | null; readyAt: string | null; servedAt: string | null;
}
export interface OrderSummary {
  id: string; number: string; kind: RsOrderKind; tableId: string | null; tableName: string | null; areaId: string | null; areaName: Names | null;
  guests: number | null; partyId: string | null; partyName: string | null; phone: string | null; address: string | null; notes: string | null;
  status: 'open' | 'closed' | 'cancelled'; warehouseId: string; openedBy: string; openedAt: string; closedAt: string | null; closedBy: string | null;
  billPrintedAt: string | null; tickets: number; cancelReason: string | null; total: number; paid: number; unpaid: number; unsent: number; ready: number; lineCount?: number;
  /** a cashier who closes blind: a closed order's sums are left out (zero) */
  blind?: true;
  /** the customer's own language, for the bill (null: no customer, or none saved; absent from an older office PC) */
  partyLang?: Lang | null;
}
export interface OrderView extends OrderSummary {
  lines: OrderLineView[];
  sales: { invoiceId: string; number: string | null; status: string; total: number }[];
}
/** A table as it is now. `taken`: an order of another branch's is open on it, which isn't this user's to see. */
export type FloorTable = TableView & { order: OrderSummary | null; taken?: true };
export interface FloorView {
  available: boolean;
  /** how many areas there are, those switched off too */
  rooms: number;
  areas: (AreaView & { tables: FloorTable[] })[];
  orders: OrderSummary[];
}
export interface TicketView {
  orderId: string; number: string; ticket: number; kind: RsOrderKind; tableName: string | null; areaName: Names | null; guests: number | null;
  /** printed on that station's printer (print kind of the same name) */
  station: RsStation;
  by: string; at: string; notes: string | null; type: 'order' | 'cancel';
  lines: { itemId: string; code: string; name: Names; qtyMilli: number; note: string | null; reason?: string; cancelled?: true }[];
  /** it waits on the server until this PC says it printed it (none: a ticket printed again, or a kitchen that works from its screen) */
  printId?: string;
}
/** What paying these lines now comes to, as the sale will be booked: the offers on now, the discount, the dinar rounding of the cash. */
export interface PayPreview { gross: number; offerTotal: number; offers: { offerId: string; names: Names; discount: number }[]; discount: number; total: number; cash: number }
export interface PayInput {
  shiftId: string;
  /** always the lines and quantities shown: a dish added meanwhile stays unpaid */
  lines: { lineId: string; qtyMilli: number }[];
  /** the sum the customer is asked for: refused (rs_total_changed) when the sale would book another */
  expected: number;
  discount?: number; partyId?: string; payments?: { method: 'cash' | 'account'; amount: number }[]; tendered?: number; approvals?: string[];
}
export interface PayResult { order: OrderView; invoice: InvoiceView; shift: ShiftView; rounding: number; tickets: TicketView[] }
export interface KitchenSettings { tickets: RsTicketMode; stations: { categoryId: string; station: RsStation }[] }
export interface KitchenTicketView {
  orderId: string; number: string; kind: RsOrderKind; tableName: string | null; areaName: Names | null; guests: number | null; notes: string | null;
  ticket: number; station: RsStation; sentAt: string; by: string; readyAt: string | null;
  /** all of it was cancelled: shown crossed out for a few minutes */
  cancelledAt?: string | null;
  lines: { id: string; code: string; name: Names; qtyMilli: number; note: string | null; voided: boolean; served: boolean }[];
}
export interface KitchenView { cooking: KitchenTicketView[]; done: KitchenTicketView[]; tickets: RsTicketMode }
export interface RecipePartView { ingredientId: string; code: string; name: Names; unit: string; qtyMilli: number; stockMilli: number; cost?: number | null }
export interface RecipeView { itemId: string; code: string; name: Names; unit: string; salePrice: number; saleCurrency: string; parts: RecipePartView[]; cost?: number | null }

const o = (id: string) => `/api/restaurant/orders/${encodeURIComponent(id)}`;

export const restaurantApi = {
  info: () => request<{ available: boolean; areas: AreaView[]; tables: TableView[]; kitchen: KitchenSettings }>('GET', '/api/restaurant'),
  saveKitchen: (body: KitchenSettings) => request<KitchenSettings>('PUT', '/api/restaurant/kitchen-settings', body),
  kitchen: (station: RsStation | 'all') => request<KitchenView>('GET', '/api/restaurant/kitchen' + qs(station === 'all' ? {} : { station })),
  ready: (id: string, ticket: number, station: RsStation, ready: boolean) => request<{ ok: true }>('POST', `${o(id)}/ready`, { ticket, station, ready }),
  served: (id: string) => request<OrderView>('POST', `${o(id)}/served`, {}),
  recipes: () => request<RecipeView[]>('GET', '/api/restaurant/recipes'),
  saveRecipe: (itemId: string, parts: { ingredientId: string; qtyMilli: number }[]) =>
    request<{ recipe: RecipeView | null }>('PUT', `/api/restaurant/recipes/${encodeURIComponent(itemId)}`, { parts }),
  floor: () => request<FloorView>('GET', '/api/restaurant/floor'),
  quickRoom: (tables: number, family: number) => request<{ areas: AreaView[]; tables: TableView[] }>('POST', '/api/restaurant/room', { tables, family }),
  saveArea: (id: string | null, body: { name: Names; family?: boolean; active?: boolean; sort?: number }) =>
    request<AreaView>(id ? 'PUT' : 'POST', id ? `/api/restaurant/areas/${encodeURIComponent(id)}` : '/api/restaurant/areas', body),
  saveTable: (id: string | null, body: { areaId: string; name: string; seats?: number; active?: boolean; sort?: number }) =>
    request<TableView>(id ? 'PUT' : 'POST', id ? `/api/restaurant/tables/${encodeURIComponent(id)}` : '/api/restaurant/tables', body),
  orders: (f: { status?: 'open' | 'closed' | 'cancelled'; from?: string; to?: string } = {}) => request<{ orders: OrderSummary[] }>('GET', '/api/restaurant/orders' + qs(f)),
  order: (id: string) => request<OrderView>('GET', o(id)),
  /** a new order: sent once, so a lost answer never opens a second order */
  open: (body: { kind: RsOrderKind; tableId?: string; guests?: number; partyId?: string; phone?: string; address?: string; notes?: string }) =>
    sendOnce<OrderView>('POST', '/api/restaurant/orders', body),
  update: (id: string, body: { guests?: number | null; partyId?: string | null; phone?: string | null; address?: string | null; notes?: string | null }) =>
    request<OrderView>('PUT', o(id), body),
  /** dishes added: sent once, so a lost answer never adds them twice */
  add: (id: string, lines: { itemId: string; qtyMilli: number; note?: string }[]) => sendOnce<OrderView>('POST', `${o(id)}/lines`, { lines }),
  changeLine: (id: string, lineId: string, body: { qtyMilli?: number; note?: string | null }) => request<OrderView>('PUT', `${o(id)}/lines/${encodeURIComponent(lineId)}`, body),
  removeLine: (id: string, lineId: string) => request<OrderView>('DELETE', `${o(id)}/lines/${encodeURIComponent(lineId)}`),
  voidLine: (id: string, lineId: string, body: { reason: string; qtyMilli?: number }) =>
    request<{ order: OrderView; ticket: TicketView }>('POST', `${o(id)}/lines/${encodeURIComponent(lineId)}/void`, { ...body, pc: kitchenPc() }),
  send: (id: string) => request<{ order: OrderView; tickets: TicketView[] }>('POST', `${o(id)}/send`, { pc: kitchenPc() }),
  ticket: (id: string, ticket: number) => request<{ tickets: TicketView[] }>('GET', `${o(id)}/ticket` + qs({ n: String(ticket) })),
  bill: (id: string) => request<OrderView>('POST', `${o(id)}/bill`, {}),
  move: (id: string, tableId: string) => request<OrderView>('POST', `${o(id)}/move`, { tableId }),
  merge: (id: string, intoId: string) => request<OrderView>('POST', `${o(id)}/merge`, { intoId }),
  cancel: (id: string, reason: string) => request<{ order: OrderView; tickets: TicketView[] }>('POST', `${o(id)}/cancel`, { reason, pc: kitchenPc() }),
  reopen: (id: string) => request<OrderView>('POST', `${o(id)}/reopen`, {}),
  preview: (id: string, body: { shiftId?: string; lines?: { lineId: string; qtyMilli: number }[]; discount?: number } = {}) => request<PayPreview>('POST', `${o(id)}/preview`, body),
  /** money: sent once with a key, so a lost answer sent again is the same sale, never a second one */
  pay: (id: string, body: PayInput) => sendOnce<PayResult>('POST', `${o(id)}/pay`, { ...body, pc: kitchenPc() }),
  /** the tickets this PC may print now (kitchen-queue.ts says which are which) */
  claimPrints: (pc: string, what: 'phones' | 'own' | 'lost') => requestQuietly<{ on: boolean; busy: boolean; tickets: TicketView[] }>('POST', '/api/restaurant/prints/claim', { pc, what }),
  reportPrint: (printId: string, pc: string, state: 'printed' | 'hold' | 'long') => requestQuietly<{ mine: boolean }>('POST', `/api/restaurant/prints/${encodeURIComponent(printId)}`, { pc, state }),
  printPc: (pc: string) => request<{ on: boolean; others: number }>('GET', '/api/restaurant/print-pc' + qs({ pc })),
  setPrintPc: (pc: string, on: boolean) => request<{ on: boolean; others: number }>('PUT', '/api/restaurant/print-pc', { pc, on })
};
