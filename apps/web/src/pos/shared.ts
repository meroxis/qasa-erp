import { todayIso, type CurrencyCode } from '@qasa/core';
import { isNetworkError, type ItemView } from '../api.ts';
import type { I18n } from '../i18n.ts';
import { posApi, type Money2 } from '../industry/pos-api.ts';
import { thisTill } from '../industry/till.ts';
import { outboxClient, outboxWho, whoKey } from '../industry/outbox.ts';
import { rememberTill, tillCache } from '../industry/offline-till.ts';
import { salePriceFor, type LineUnit } from '../industry/units.ts';
import { priceIn } from '../pages/pos-logic.ts';

/**
 * What the till's parts share (2.0: the till is split into the files of this folder; pages/Pos.tsx is the page).
 */

export const REGISTER_KEY = 'qasa.pos.register';
export const remembered = () => { try { return localStorage.getItem(REGISTER_KEY) ?? ''; } catch { return ''; } };
export const remember = (v: string) => { try { localStorage.setItem(REGISTER_KEY, v); } catch { /* not available */ } };

/**
 * qtyMilli: in the line's unit (null: the item's base unit); unitPrice: per that unit. batchId: the batch picked by
 * hand ('' automatic); rxSeen: a pharmacy's "prescription seen" tick (a reminder; 2.1: for a controlled medicine it
 * starts the tick of the question before the sale, and that one is sent and kept in the register). openNo: a line of
 * the open-price item, by a number of its own (two amounts in one basket are two lines); note: what was sold on it;
 * dinars: the amount typed for it, which is in dinars whatever the sale is in (its unitPrice is made from it).
 */
export interface CartLine { item: ItemView; qtyMilli: number; unitPrice: number; unit: LineUnit; batchId?: string; rxSeen?: boolean; openNo?: number; note?: string; dinars?: number }
export const lineKey = (l: Pick<CartLine, 'item' | 'unit' | 'openNo'>) => `${l.item.id}|${l.unit ?? ''}${l.openNo ? `|${l.openNo}` : ''}`;

/** A line put in the basket: more of the one with its key (the same item and unit), else a line of its own at the end. */
export function addToCart(cart: readonly CartLine[], line: CartLine): CartLine[] {
  const key = lineKey(line);
  return cart.some((l) => lineKey(l) === key) ? cart.map((l) => (lineKey(l) === key ? { ...l, qtyMilli: l.qtyMilli + line.qtyMilli } : l)) : [...cart, line];
}

/** What the open-price lines are, as the sale's notes say it (the server takes 500 letters). */
export const openNotes = (cart: readonly CartLine[], name: (l: CartLine) => string): string =>
  cart.flatMap((l) => (l.note ? [`${name(l)}: ${l.note}`] : [])).join(' · ').slice(0, 500);

/** How much of each item the basket has, by item: in the unit it is sold in when every line of it has the same one, else in its base unit. */
export function cartCounts(cart: readonly CartLine[], base: (l: CartLine) => number): Map<string, number> {
  const units = new Map<string, { unit: LineUnit; mixed: boolean }>();
  for (const l of cart) {
    const u = units.get(l.item.id);
    if (!u) units.set(l.item.id, { unit: l.unit, mixed: false });
    else if (u.unit !== l.unit) u.mixed = true;
  }
  const counts = new Map<string, number>();
  for (const l of cart) counts.set(l.item.id, (counts.get(l.item.id) ?? 0) + (units.get(l.item.id)!.mixed ? base(l) : l.qtyMilli));
  return counts;
}

export const lineTotal = (l: CartLine) => Math.round((l.qtyMilli * l.unitPrice) / 1000);

/** An item's list price per the line's unit, in this currency at this rate: the unit's own price when it has one. */
export function listPriceIn(item: ItemView, unit: LineUnit, currency: CurrencyCode, rateX100: number): number {
  const own = unit ? item.units.find((u) => u.unit === unit)?.salePrice ?? null : null;
  return salePriceFor(item, unit, priceIn(item, currency, rateX100), { own: own !== null ? priceIn({ salePrice: own, saleCurrency: item.saleCurrency }, currency, rateX100) : null });
}

/**
 * A line's price in dinars, for what is in dinars whatever the till is on (a delivery order). On dollars: the dinars
 * typed for it or its list price in them, not its cents turned back (a dinar or two off); a price changed by hand is
 * what its cents are worth.
 */
export function dinarPriceOf(l: CartLine, currency: CurrencyCode, rateX100: number): number {
  if (currency === 'IQD') return l.unitPrice;
  const listed = l.dinars ?? listPriceIn(l.item, l.unit, 'IQD', rateX100);
  const asSold = l.dinars !== undefined ? priceIn({ salePrice: l.dinars, saleCurrency: 'IQD' }, currency, rateX100) : listPriceIn(l.item, l.unit, currency, rateX100);
  return asSold === l.unitPrice ? listed : priceIn({ salePrice: l.unitPrice, saleCurrency: currency }, 'IQD', rateX100);
}

/**
 * 2.1: the basket as the question about controlled medicines reads it (PharmacyPrompts useControlledBefore). A line's
 * number is its place in the basket as it is now (1 on): the same place it has in the sale's `lines`, which is how the
 * server finds the line of each answer, whatever was removed or moved before.
 */
export const controlledSaleLines = (cart: readonly CartLine[]) =>
  cart.map((l, i) => ({ lineNo: i + 1, itemId: l.item.id, itemName: l.item.name, ...(l.rxSeen ? { rxSeen: true } : {}) }));

export function money2(i18n: I18n, m: Money2): string {
  return m.USD ? `${i18n.money(m.IQD, 'IQD')} · ${i18n.money(m.USD, 'USD')}` : i18n.money(m.IQD, 'IQD');
}

/**
 * When a shift opened or closed, as this PC's clock reads it: the date and the time both local (1.4.1; the date was
 * the UTC one, a day behind for a shift opened between midnight and 3 am in Iraq).
 */
export function shiftTime(i18n: Pick<I18n, 'date' | 'digitsOf'>, iso: string | null): string {
  if (!iso) return '—';
  const at = new Date(iso);
  return `${i18n.date(todayIso(at))} ${i18n.digitsOf(at.toTimeString().slice(0, 5))}`;
}

/** Two letters for an item without a picture. */
export const initials = (s: string) => s.trim().split(/\s+/).slice(0, 2).map((w) => w[0] ?? '').join('').toUpperCase();

/** Whose the till's memory is: the person signed in now. */
export const tillWho = () => whoKey(outboxWho());

/**
 * What the till had from the server, or (on a PC with an outbox, while the server can't be reached) what it last had:
 * the offline till (industry/offline-till.ts). Anything else fails as before.
 */
export async function fromServerOrTill<T>(load: () => Promise<T>, keep: (v: T) => void, cached: () => T | null | undefined): Promise<T> {
  try {
    const value = await load();
    keep(value);
    return value;
  } catch (e) {
    const kept = outboxClient() && isNetworkError(e) ? cached() : null;
    if (kept) return kept;
    throw e;
  }
}

export const currentShift = () => fromServerOrTill(() => posApi.current(thisTill()), (r) => rememberTill(tillWho(), { shift: r.shift }),
  () => { const shift = tillCache(tillWho())?.shift; return shift ? { shift } : null; });
