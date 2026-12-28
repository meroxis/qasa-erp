import { createContext, useContext, useEffect, useRef } from 'react';
import type { Party, Warehouse } from './api';
import { leftAfter, type CartLine, type CountLine, type Payment } from './documents';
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

/**
 * For a form that is sent and stays open: asked when the answer comes, whether it holds something else by then than what
 * was sent. The next one was begun, and what the office refused must not become one with it.
 */
export function useNextBegun(...form: unknown[]): () => boolean {
  const latest = useRef(form);
  useEffect(() => { latest.current = form; });
  return () => form.some((v, i) => v !== latest.current[i]);
}

/**
 * The sale being made: its lines, whom it is for and how it goes. `rest`: other sales still to be sent, each with its own
 * customer: what is left of one in two currencies (each currency goes on its own) once the next sale was begun.
 */
export interface Sale { cart: CartLine[]; customer: Party | null; saleAs: SaleAs; rest?: Sale[] }
export const NO_SALE: Sale = { cart: [], customer: null, saleAs: NEW_SALE };

/** Something was added or chosen for the next sale since `sent` was sent: `now` is no longer only that one. */
export const nextBegun = (now: Sale, sent: Sale): boolean => leftAfter(now.cart, sent.cart).length > 0
  || now.customer?.id !== sent.customer?.id || now.saleAs.mode !== sent.saleAs.mode || now.saleAs.payment !== sent.saleAs.payment;

const withRest = (sale: Sale, rest: readonly Sale[]): Sale => (rest.length ? { ...sale, rest: [...rest] } : sale);

/**
 * What the sale's screen holds once `gone` has been sent (a slow office answers long after): what was added and chosen
 * for the next sale stays. How that one goes stays as the screen showed it, also when it wasn't tapped again: a next
 * sale begun under "On credit" asks for its customer, and never turns into a cash sale by itself. `whole`: the lines as
 * they were when it was sent. Those in the other currency are still of the same sale: they keep its customer, and wait
 * apart when the next one was begun, never on that one's invoice.
 */
export function afterSale(now: Sale, gone: Sale, whole: readonly CartLine[] = gone.cart): Sale {
  const left = leftAfter(now.cart, gone.cart);
  const added = leftAfter(left, leftAfter([...whole], gone.cart));
  const still = leftAfter(left, added);
  const waiting = now.rest ?? [];
  // (the same customer chosen anew is chosen for the next one)
  const begun = added.length > 0 || now.customer !== gone.customer;
  if (still.length && !begun) return withRest({ cart: still, customer: gone.customer, saleAs: now.saleAs }, waiting);
  if (!begun && waiting.length) return saleEmptied(now);
  return withRest(
    { cart: added, customer: unlessChosen(gone.customer, null)(now.customer), saleAs: begun ? now.saleAs : unlessChosen(gone.saleAs, NEW_SALE)(now.saleAs) },
    still.length ? [...waiting, { cart: still, customer: gone.customer, saleAs: gone.saleAs }] : waiting
  );
}

/** No line is left: the next sale begins with nothing of this one, or one that waited takes its place. */
export const saleEmptied = ({ rest: [next, ...others] = [] }: Sale): Sale => (next ? withRest(next, others) : NO_SALE);

/** One that waits is taken up; the one on the screen, when it has a line, waits instead. */
export function takeUp(now: Sale, waiting: Sale): Sale {
  const others = (now.rest ?? []).filter((s) => s !== waiting);
  return withRest(waiting, now.cart.length ? [...others, { cart: now.cart, customer: now.customer, saleAs: now.saleAs }] : others);
}

/** What arrived of a purchase order, being counted. */
export type Arrival = { orderId: string; lines: StockLine[] } | null;

/** The sale being made and the count being taken, kept by the app while it runs (until sent). */
export interface Lists {
  cart: CartLine[];
  setCart: SetList<CartLine>;
  customer: Party | null;
  setCustomer(p: Party | null): void;
  /** as it was chosen, until the sale is sent or emptied (choosing the customer or an item leaves the sale's screen) */
  saleAs: SaleAs;
  setSaleAs(as: SaleAs): void;
  /** what the lists hold at this moment: a sending that ends has its screen's copy from before it */
  now(): { sale: Sale; transfer: StockLine[]; transferWarehouses: { from: string | null; to: string | null } };
  /** `gone` was sent, of `whole`: what is left is the next sale (afterSale) */
  saleGone(gone: Sale, whole: readonly CartLine[]): void;
  /** its last line was taken off (saleEmptied) */
  saleEmptied(): void;
  /** the sales that wait for their own sending, and one of them taken up (takeUp) */
  rest?: Sale[];
  takeUp(waiting: Sale): void;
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
