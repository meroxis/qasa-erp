import { createContext, useContext } from 'react';
import type { Party, Warehouse } from './api';
import type { CartLine, CountLine, Payment } from './documents';
import type { StockLine } from './staff/stock';

/** A list set to something, or worked out from what it holds at that moment (after a wait, the screen's own copy is old). */
type SetList<L> = (lines: L[] | ((now: L[]) => L[])) => void;

/** How a sale goes: a draft invoice (cash or on credit) or an order. */
export interface SaleAs { mode: 'sale' | 'order'; payment: Payment }
export const NEW_SALE: SaleAs = { mode: 'sale', payment: 'cash' };

/**
 * For what a sale that has gone was made with: nothing of it for the next one, except what was chosen for the next one
 * while it was still on its way.
 */
export const unlessChosen = <T>(gone: T, fresh: T) => (now: T): T => (now === gone ? fresh : now);

/** What arrived of a purchase order, being counted. */
export type Arrival = { orderId: string; lines: StockLine[] } | null;

/** The sale being made and the count being taken, kept by the app while it runs (until sent). */
export interface Lists {
  cart: CartLine[];
  setCart: SetList<CartLine>;
  customer: Party | null;
  setCustomer(p: Party | null | ((now: Party | null) => Party | null)): void;
  /** as it was chosen, until the sale is sent or emptied (choosing the customer or an item leaves the sale's screen) */
  saleAs: SaleAs;
  setSaleAs(as: SaleAs | ((now: SaleAs) => SaleAs)): void;
  count: CountLine[];
  setCount: SetList<CountLine>;
  /** the warehouse picked for sales and counts (the first active one until the user picks) */
  warehouseId: string | null;
  setWarehouseId(id: string): void;
  warehouses: Warehouse[];
  /** 1.1: the stock being moved between two warehouses (until sent) */
  transfer: StockLine[];
  setTransfer: SetList<StockLine>;
  transferWarehouses: { from: string | null; to: string | null };
  setTransferWarehouses(w: { from: string | null; to: string | null }): void;
  /** 1.1: what arrived of a purchase order, being counted (until sent) */
  arrival: Arrival;
  setArrival(a: Arrival | ((now: Arrival) => Arrival)): void;
}

export const ListsCtx = createContext<Lists | null>(null);
export function useLists(): Lists {
  const l = useContext(ListsCtx);
  if (!l) throw new Error('outside the app');
  return l;
}
