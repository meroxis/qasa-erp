import type { CurrencyCode, UnitCode } from '@qasa/core';
import type { ItemView } from '../api.ts';
import { salePriceFor } from '../industry/units.ts';
import { findByScaleBarcode } from '../industry/scale-barcode.ts';

/**
 * The rate used to price items in a sale. A dollar sale uses the rate typed on the register; a dinar sale uses the
 * company's default rate, so a dollar-priced item is converted to dinars (never a fixed 1:1 or 1:100 factor).
 */
export function priceRateFor(currency: CurrencyCode, typedRateX100: number, defaultRateX100: number | undefined): number {
  return currency === 'USD' ? typedRateX100 : defaultRateX100 ?? 0;
}

/** An item's sale price in the sale's currency (IQD dinars or USD cents), at the given dinars-per-dollar rate (x100). */
export function priceIn(item: Pick<ItemView, 'saleCurrency' | 'salePrice'>, currency: CurrencyCode, rateX100: number): number {
  if (item.saleCurrency === currency) return item.salePrice;
  if (!rateX100) return 0;
  return currency === 'USD'
    ? Math.round((item.salePrice * 10000) / rateX100) // IQD → cents
    : Math.round((item.salePrice * rateX100) / 10000); // cents → IQD
}

/** Whether an item can be sold in this currency: a foreign-priced item needs a rate. */
export const canPrice = (item: Pick<ItemView, 'saleCurrency'>, currency: CurrencyCode, rateX100: number): boolean =>
  item.saleCurrency === currency || rateX100 > 0;

/** The price a tile shows, or null when it cannot be priced (no rate to convert it): the tile shows "—", never 0. */
export const tilePrice = (item: Pick<ItemView, 'saleCurrency' | 'salePrice'>, currency: CurrencyCode, rateX100: number): number | null =>
  canPrice(item, currency, rateX100) ? priceIn(item, currency, rateX100) : null;

/**
 * Why an item the cashier picked cannot go into the sale: no rate to convert its price ('pos_noRate', not the
 * "no item with this code" message, since the item exists), or null when it can be sold.
 */
export const addRefusal = (item: Pick<ItemView, 'saleCurrency'>, currency: CurrencyCode, rateX100: number): 'pos_noRate' | null =>
  canPrice(item, currency, rateX100) ? null : 'pos_noRate';

/**
 * What the cashier typed or scanned: an exact barcode or code wins (a code such as "12x5" is a code, not 12 × "5");
 * otherwise "3*code" or "3x code" sells three of that code. A barcode of one of an item's units (a box, a strip) finds
 * the item with that unit (`unit`; null: the item's own barcode or code, its base unit).
 */
export function parseScan<T extends Pick<ItemView, 'barcode' | 'code'> & { units?: ItemView['units']; unit?: UnitCode; salePrice?: number; saleCurrency?: CurrencyCode }>(
  raw: string, items: readonly T[], pricePrefixes: readonly string[] = []
): {
  code: string; qtyMilli: number; exact: T | undefined; unit: UnitCode | null;
} {
  const find = (code: string): { item: T; unit: UnitCode | null } | undefined => {
    const own = items.find((it) => it.barcode === code || it.code.toLowerCase() === code.toLowerCase());
    if (own) return { item: own, unit: null };
    for (const it of items) {
      const u = it.units?.find((x) => x.barcode && x.barcode === code);
      if (u) return { item: it, unit: u.unit };
    }
    return undefined;
  };
  const whole = find(raw);
  if (whole) return { code: raw, qtyMilli: 1000, exact: whole.item, unit: whole.unit };
  // 1.4 — a scale's label (markets): the item by the label's first seven digits, the weight on it as the quantity
  const weighed = findByScaleBarcode(raw, items, pricePrefixes);
  if (weighed) return { code: raw, qtyMilli: weighed.qtyMilli, exact: weighed.item, unit: null };
  const star = /^(\d+(?:\.\d+)?)\s*[*x×]\s*(.+)$/i.exec(raw);
  if (!star) return { code: raw, qtyMilli: 1000, exact: undefined, unit: null };
  const code = star[2]!.trim();
  const found = find(code);
  return { code, qtyMilli: Math.round(Number(star[1]) * 1000), exact: found?.item, unit: found?.unit ?? null };
}

/**
 * The note under "Cash / Credit" on an invoice while credit has nobody to go on: worded for the customer on a sale and
 * for the supplier on a purchase. A new purchase opens on credit with no supplier yet, so the note waits until it was
 * asked for (partyAskedAfter): the party box was used and left empty, or a save was tried.
 */
export function creditPartyNote(
  kind: 'sale' | 'purchase', payment: 'cash' | 'credit', partyId: string, asked: boolean
): 's14_creditNeedsCustomer' | 's14_creditNeedsSupplier' | null {
  if (payment !== 'credit' || partyId || !asked) return null;
  return kind === 'sale' ? 's14_creditNeedsCustomer' : 's14_creditNeedsSupplier';
}

/**
 * Whether the note above has been asked for, after something happened on the invoice form:
 * - 'credit': Credit was chosen, or pressed again. That asks nothing: the person has not been to the party box yet;
 * - 'leave': the party box lost the focus. It asks only when the box was used (typed in or clicked into: `touched`),
 *   not when the focus merely passed through it on the way to another field;
 * - 'save': a save was tried. It asks: the invoice cannot be saved on credit without the party;
 * - 'new': the form was emptied for the next invoice.
 */
export function partyAskedAfter(asked: boolean, event: 'credit' | 'leave' | 'save' | 'new', touched = false): boolean {
  if (event === 'new') return false;
  if (event === 'save') return true;
  if (event === 'leave') return asked || touched;
  return asked;
}

/**
 * The till's note while the cart holds more of an item than the stock last known (an item with none left was added,
 * or the quantity was raised past it): the items, each with what is left ("TEA (0)"), or '' when the cart is within
 * the stock. A warning only: the cashier may know better (goods just arrived), and the server decides at Pay.
 */
export function cartShortNote(short: readonly { code: string; haveMilli: number }[], one: (code: string, haveMilli: number) => string, separator: string): string {
  return short.map((s) => one(s.code, s.haveMilli)).join(separator);
}

/**
 * 1.4: the till offers two ways of paying, in every company: cash, or credit ('account': the whole sale on the
 * customer's account). A card or a wallet is not a choice at the till; sales paid that way before still show under
 * their own names (receipts, shift reports, the day close).
 */
export type TillMethod = 'cash' | 'account';

/** What the till offers now: both, or cash alone while the server can't be reached (credit needs its credit-limit check). */
export const tillMethods = (offline: boolean): TillMethod[] => (offline ? ['cash'] : ['cash', 'account']);

/**
 * A sale is paid one way. Cash is what the till always did (nothing is sent: the whole sale goes into the shift's
 * safe); credit is sent as the one part that pays what is due. Nothing due (points paid it all): nothing is sent.
 */
export function salePayments<M extends string>(method: M, due: number): { method: M; amount: number }[] | undefined {
  return method === 'cash' || due <= 0 ? undefined : [{ method, amount: due }];
}

/** The way of paying the till shows as chosen: the one picked while it is still offered, else cash. */
export function chosenMethod<M extends string>(picked: M, offered: readonly M[]): M | 'cash' {
  return offered.includes(picked) ? picked : 'cash';
}

/**
 * The pick once the till's link to the server changes. Credit picked and the link drops: the sale is cash, and it
 * stays cash when the link returns (the cashier may have taken the money meanwhile). Credit is chosen again on purpose.
 */
export function pickAfterLink<M extends string>(picked: M, offered: readonly M[]): M | 'cash' {
  return chosenMethod(picked, offered);
}

/** A sale on credit goes on a customer's account: it needs one. */
export const creditNeedsCustomer = (method: string, partyId: string): boolean => method === 'account' && !partyId;

/**
 * A cart line as the sale sends it: in its unit (or the base unit), and pinned to the batch the cashier picked ('':
 * automatic, the earliest expiry first).
 */
export function posSaleLine(l: { item: { id: string }; unit: UnitCode | null; qtyMilli: number; unitPrice: number; batchId?: string }):
  ({ itemId: string; qtyMilli: number; unitPrice: number } | { itemId: string; unit: UnitCode; unitQtyMilli: number; unitPrice: number }) & { batchId?: string } {
  const batch = l.batchId ? { batchId: l.batchId } : {};
  return l.unit
    ? { itemId: l.item.id, unit: l.unit, unitQtyMilli: l.qtyMilli, unitPrice: l.unitPrice, ...batch }
    : { itemId: l.item.id, qtyMilli: l.qtyMilli, unitPrice: l.unitPrice, ...batch };
}

/**
 * A cart line taken to another unit (the unit chip): when the cart already has a line of that item in that unit, the
 * two become one (that line takes the quantity), so the cart never holds two lines with the same item and unit.
 */
export function changeLineUnit<L extends { item: { id: string }; unit: UnitCode | null; qtyMilli: number; unitPrice: number }>(
  cart: readonly L[], index: number, unit: UnitCode | null, unitPrice: number
): L[] {
  const line = cart[index];
  if (!line) return [...cart];
  const into = cart.findIndex((l, i) => i !== index && l.item.id === line.item.id && l.unit === unit);
  if (into < 0) return cart.map((l, i) => (i === index ? { ...l, unit, unitPrice } : l));
  return cart.flatMap((l, i) => (i === index ? [] : i === into ? [{ ...l, qtyMilli: l.qtyMilli + line.qtyMilli }] : [l]));
}

/**
 * What a tile shows: the price of the unit a tap adds (the item's sale unit; its own price, or the base price × its
 * factor), in the sale's currency; null when it cannot be priced (no rate).
 */
export function tileOffer(item: Pick<ItemView, 'saleCurrency' | 'salePrice' | 'saleUnit' | 'units'>, currency: CurrencyCode, rateX100: number): { unit: UnitCode | null; price: number | null } {
  const unit = item.saleUnit ?? null;
  if (!canPrice(item, currency, rateX100)) return { unit, price: null };
  const own = unit ? item.units?.find((u) => u.unit === unit)?.salePrice ?? null : null;
  const ownIn = own !== null ? priceIn({ salePrice: own, saleCurrency: item.saleCurrency }, currency, rateX100) : null;
  return { unit, price: salePriceFor(item, unit, priceIn(item, currency, rateX100), { own: ownIn }) };
}

/* ---------- the quick buttons (every company that uses the till) ---------- */

/**
 * The company's quick buttons as the till shows them: from the settings when they came with them (an office server
 * from before the quick buttons sends none: no row), else, while the server can't be reached, the list last known on
 * this PC (the offline till), else none.
 */
export function quickIdsFor(fromSettings: readonly string[] | undefined, lastKnown: readonly string[] | null | undefined): string[] {
  return [...(fromSettings ?? lastKnown ?? [])];
}

/**
 * What the grid shows before anything is typed. A restaurant (2.1) shows its menu: what has no price is what the kitchen
 * cooks with (rice, meat, oil), as on the Restaurant page and the waiters' phones. Typed or scanned, it is still found.
 */
export const onTheGrid = <I extends Pick<ItemView, 'salePrice'>>(items: readonly I[], restaurant: boolean): readonly I[] =>
  (restaurant ? items.filter((it) => it.salePrice > 0) : items);

/** The quick buttons' items, in the list's order; an id of an item the till does not list (deleted, inactive) has none. */
export function quickRowItems<I extends { id: string }>(ids: readonly string[], items: readonly I[]): I[] {
  const byId = new Map(items.map((it) => [it.id, it] as const));
  return ids.flatMap((id) => { const it = byId.get(id); return it ? [it] : []; });
}

/**
 * Edit buttons: a tap on a tile puts the item at the end of the quick buttons, or takes it off. A full row takes none
 * more (`full`: said to the admin, nothing changes).
 */
export function toggleQuick(ids: readonly string[], id: string, max: number): { next: string[]; full: boolean } {
  if (ids.includes(id)) return { next: ids.filter((x) => x !== id), full: false };
  if (ids.length >= max) return { next: [...ids], full: true };
  return { next: [...ids, id], full: false };
}

/** Edit buttons: a quick button one place back (-1) or forward (+1) in the row; at an end it stays where it is. */
export function moveQuick(ids: readonly string[], id: string, step: -1 | 1): string[] {
  const at = ids.indexOf(id);
  const to = at + step;
  if (at < 0 || to < 0 || to >= ids.length) return [...ids];
  const next = [...ids];
  [next[at], next[to]] = [next[to]!, next[at]!];
  return next;
}

/* ---------- 2.0: card and wallets at the till, and dollar notes on a dinar sale ---------- */

/** The ways a sale paid now can be split over at the till: cash and, once an admin gave them accounts, card and wallets. */
export type SplitMethod = 'cash' | 'card' | 'fib' | 'zaincash' | 'qi';
export const SPLIT_METHODS: readonly SplitMethod[] = ['cash', 'card', 'fib', 'zaincash', 'qi'];

/**
 * The parts a sale paid now is sent with: what the cashier typed for each card or wallet, and cash for the rest. Nothing
 * typed: undefined (all cash, as before). Answers null when the card and wallet parts pass what is due, or more than
 * four parts would be sent (the server takes four).
 */
export function splitPayments(due: number, typed: Partial<Record<Exclude<SplitMethod, 'cash'>, number | null>>): { method: SplitMethod; amount: number }[] | undefined | null {
  const parts = (Object.entries(typed) as [Exclude<SplitMethod, 'cash'>, number | null][])
    .filter(([, a]) => (a ?? 0) > 0).map(([method, amount]) => ({ method: method as SplitMethod, amount: amount! }));
  if (!parts.length) return undefined;
  const other = parts.reduce((s, p) => s + p.amount, 0);
  if (other > due) return null;
  const all = other < due ? [{ method: 'cash' as SplitMethod, amount: due - other }, ...parts] : parts;
  return all.length > 4 ? null : all;
}

/** The cash part of a sale paid now: what is left after the card and wallet parts. */
export const cashPartOf = (due: number, parts: readonly { method: string; amount: number }[] | undefined): number =>
  parts ? parts.filter((p) => p.method === 'cash').reduce((s, p) => s + p.amount, 0) : Math.max(0, due);

/** The dinars dollar notes stand for at a rate (cents × dinars-per-dollar × 100 / 10 000). */
export const usdWorth = (cents: number, rateX100: number): number => Math.round((cents * rateX100) / 10000);

/**
 * What the drawer gives back on a cash part, in dinars: the dinars handed over plus what the dollar notes stand for,
 * less the cash due. Negative: still short. The server refuses dollars worth a 100-dollar note past what is due.
 */
export function changeInDinars(cashDue: number, dinars: number, usdCents: number, rateX100: number): number {
  return dinars + (usdCents > 0 ? usdWorth(usdCents, rateX100) : 0) - cashDue;
}
