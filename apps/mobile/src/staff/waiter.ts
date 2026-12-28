import { ok, refused, safeId, waitedOut } from '../answers';
import type { Names } from '../api';
import { nameIn, translate, type Lang } from '../i18n';
import type { Requests } from '../link';

/**
 * A restaurant's waiter at the table (phone app 1.3, with an office of Qasa ERP 2.1 that offers 'waiter'): the room
 * (each area's tables, free or with their order), a table's order, dishes added with a note and sent to the kitchen,
 * and what the kitchen made ready taken to the table. Paying, cancelling what the kitchen has, moving and joining
 * tables stay at the till. The office's own API (packages/server/src/restaurant.ts) checks each call, and the phone
 * link (pro/src/phone/staff-routes.ts) checks what a phone may send.
 */

export type RsStation = 'kitchen' | 'grill' | 'bar';

export interface RsLine {
  id: string; lineNo: number; itemId: string; code: string; name: Names; qtyMilli: number; unitPrice: number; amount: number; note: string | null;
  ticket: number | null; voided: { reason: string } | null; station: RsStation | null; readyAt: string | null; servedAt: string | null;
}
export interface RsOrderSummary {
  id: string; number: string; kind: 'table' | 'takeaway' | 'delivery'; tableId: string | null; tableName: string | null; guests: number | null;
  status: 'open' | 'closed' | 'cancelled'; total: number; paid: number; unpaid: number; unsent: number; ready: number; openedAt: string;
  billPrintedAt: string | null;
}
export interface RsOrder extends RsOrderSummary { lines: RsLine[] }
/** `taken`: an order of another branch's is open on it, which isn't this user's to see */
export interface RsTable { id: string; name: string; seats: number; order: RsOrderSummary | null; taken?: boolean }
export interface RsFloor {
  available: boolean;
  areas: { id: string; name: Names; family: boolean; tables: RsTable[] }[];
  orders: RsOrderSummary[];
}

/**
 * An area's heading: its name, and that it is the family section unless its name says so already (as the PC's room does:
 * areaIsFamily in apps/web/src/pages/Restaurant.tsx; rsFamily is the name the office gives a new room's family section).
 */
export function areaTitle(lang: Lang, area: Pick<RsFloor['areas'][number], 'name' | 'family'>): string {
  const name = nameIn(lang, area.name);
  const family = translate(lang, 'rsFamily');
  return area.family && name.trim() !== family ? `${name} · ${family}` : name;
}

/** At most this many dishes on one request, and characters in a dish's note ("no onion"), as the office takes. */
export const RS_MAX_ADD = 50;
export const RS_MAX_NOTE = 120;
export const RS_MAX_GUESTS = 99;

/** A dish picked on the phone, not on the order yet. */
export interface DishDraft { itemId: string; name: Names; qtyMilli: number; note: string }

/** A dish picked again: one more of it (the same dish with a note stays a line of its own). */
export function addDish(list: readonly DishDraft[], item: { id: string; name: Names }): DishDraft[] {
  const same = list.findIndex((d) => d.itemId === item.id && !d.note.trim());
  if (same >= 0) return list.map((d, i) => (i === same ? { ...d, qtyMilli: d.qtyMilli + 1000 } : d));
  return [...list, { itemId: item.id, name: item.name, qtyMilli: 1000, note: '' }];
}

/** A picked dish's number changed: none takes it off. */
export function setDishCount(list: readonly DishDraft[], index: number, count: number): DishDraft[] {
  if (count <= 0) return list.filter((_, i) => i !== index);
  return list.map((d, i) => (i === index ? { ...d, qtyMilli: Math.min(count, 999) * 1000 } : d));
}

/** What the office is sent for the picked dishes (a note only when there is one, at most 120 characters). */
export function dishesBody(list: readonly DishDraft[]): { lines: { itemId: string; qtyMilli: number; note?: string }[] } {
  return {
    lines: list.slice(0, RS_MAX_ADD).map((d) => {
      const note = d.note.trim().slice(0, RS_MAX_NOTE);
      return { itemId: d.itemId, qtyMilli: d.qtyMilli, ...(note ? { note } : {}) };
    })
  };
}

/**
 * What is picked for an order on this phone: the dishes still changing, and those on their way (`sent`), frozen with
 * their key. The office knows a request by its key, so a lost answer is followed by the very same dishes with the same
 * key; what is picked after that goes by itself, with a key of its own.
 */
export interface Picks { draft: DishDraft[]; sent: { key: string; dishes: DishDraft[] } | null }
const NOTHING: Picks = { draft: [], sent: null };
/** Kept while the app is open, so leaving a table's screen (Back, a call) never throws picked dishes away. */
const kept = new Map<string, Picks>();
export const picksOf = (orderId: string): Picks => kept.get(orderId) ?? NOTHING;
const watching = new Set<() => void>();
export function keepPicks(orderId: string, picks: Picks): void {
  if (picks.draft.length || picks.sent) kept.set(orderId, picks); else kept.delete(orderId);
  for (const changed of watching) changed();
}
/**
 * The open screen is told of every change of what is picked, also one made by a sending that an earlier screen of the
 * same table began: its list goes by place, and a tap on an old drawing of it took off the dish after the one meant.
 */
export function watchPicks(changed: () => void): () => void {
  watching.add(changed);
  return () => { watching.delete(changed); };
}
/** The phone is unpaired: what was picked was for that office's tables. */
export const forgetPicks = (): void => kept.clear();

/**
 * What the tables' screens show when reading them again failed: what was read last, as long as nobody said no (the link
 * dropped, the office is in trouble), so what a waiter is picking or typing stays on the screen. Nothing when the office
 * refused (the order is gone, the user may no longer take orders) or when nothing was read yet.
 */
export const stillShown = <T>(load: { data: T | undefined; error: unknown }): T | undefined => (refused(load.error) ? undefined : load.data);

/**
 * The room as read last, with an order as the office has just answered it: a table opened since, or one whose dishes went
 * on it, shows so when the link is down and the room can't be read again.
 */
export function roomWith(room: RsFloor, order: RsOrder): RsFloor {
  const { lines: _lines, ...summary } = order;
  const open = order.status === 'open';
  const others = room.orders.filter((o) => o.id !== order.id);
  return {
    ...room,
    areas: room.areas.map((a) => ({
      ...a,
      tables: a.tables.map((t) => (open && t.id === order.tableId ? { ...t, order: summary } : t.order?.id === order.id ? { ...t, order: null } : t))
    })),
    orders: open && !order.tableId ? [...others, summary] : others
  };
}

/** An order's dishes the kitchen hasn't got: those on the order not sent, and those still on this phone. */
export function notSent(order: Pick<RsOrderSummary, 'id' | 'unsent'>): number {
  const { draft, sent } = picksOf(order.id);
  return order.unsent + draft.length + (sent?.dishes.length ?? 0);
}

/** What is under way for an order; `settling`: only what went out before and got no answer; `tapped`: the picked dishes going. */
interface Putting { work: Promise<void>; settling: boolean; tapped: ReadonlySet<DishDraft> }
const putting = new Map<string, Putting>();
/** The picked dishes going onto their orders at this moment: done when all of them have an answer (null: none are). */
export const putsUnderWay = (): Promise<unknown> | null => (putting.size ? Promise.allSettled([...putting.values()].map((p) => p.work)) : null);
/**
 * Puts what is picked on the order: first what went out before and got no answer, exactly as it was, then the rest.
 * Throws as the office or the link does: what was refused is picked again, what got no answer waits as it was sent.
 * Only what was picked when it was asked for goes: a dish picked or changed since is still being typed ("no…" of "no
 * onion"), and waits for the next tap or for the table being left. Asked again while it is under way, it is the same one,
 * or comes after it when more has been picked; and not at all when the office refused what is under way: that is picked
 * again, for the waiter to look at.
 */
export function putPicks(orderId: string, add: (dishes: readonly DishDraft[], key: string) => Promise<unknown>, newKey: () => string): Promise<void> {
  const now = putting.get(orderId);
  const tapped = new Set(picksOf(orderId).draft);
  if (now && !now.settling && [...tapped].every((d) => now.tapped.has(d))) return now.work;
  if (!now && picksOf(orderId) === NOTHING) return Promise.resolve();
  return begin(orderId, false, tapped, async () => {
    if (now) await now.work;
    await putAll(orderId, add, newKey, tapped);
  });
}
/**
 * Only what went out and got no answer, exactly as it was: asked before the order is read again. The office may have
 * those dishes, and an order read before that is known shows them twice; the one taken off then would be the only one.
 * What is still being picked stays on the phone.
 */
export function settlePicks(orderId: string, add: (dishes: readonly DishDraft[], key: string) => Promise<unknown>): Promise<void> {
  const now = putting.get(orderId);
  if (now) return now.work;
  return picksOf(orderId).sent ? begin(orderId, true, new Set(), () => putAll(orderId, add, () => '', new Set())) : Promise.resolve();
}
/** The same for every order with dishes out: before the tables are read. What the office refused is picked again. */
export async function settleAll(add: (orderId: string, dishes: readonly DishDraft[], key: string) => Promise<unknown>): Promise<void> {
  for (const [orderId, p] of [...kept]) if (p.sent) await settlePicks(orderId, (dishes, key) => add(orderId, dishes, key)).catch(() => {});
}

function begin(orderId: string, settling: boolean, tapped: ReadonlySet<DishDraft>, put: () => Promise<void>): Promise<void> {
  const work = put().finally(() => { if (putting.get(orderId)?.work === work) putting.delete(orderId); });
  putting.set(orderId, { work, settling, tapped });
  return work;
}
async function putAll(orderId: string, add: (dishes: readonly DishDraft[], key: string) => Promise<unknown>, newKey: () => string, tapped: ReadonlySet<DishDraft>): Promise<void> {
  for (;;) {
    const now = picksOf(orderId);
    // (a dish changed since is another one: it isn't among those tapped)
    const going = now.draft.filter((d) => tapped.has(d)).slice(0, RS_MAX_ADD);
    if (!now.sent && !going.length) return;
    const sent = now.sent ?? { key: newKey(), dishes: going };
    if (!now.sent) keepPicks(orderId, { draft: now.draft.filter((d) => !going.includes(d)), sent });
    try {
      await add(sent.dishes, sent.key);
    } catch (e) {
      if (refused(e)) keepPicks(orderId, { draft: [...sent.dishes, ...picksOf(orderId).draft], sent: null });
      throw e;
    }
    keepPicks(orderId, { draft: picksOf(orderId).draft, sent: null });
  }
}

/** Where a dish is: picked here, on the order but not sent, cooking, ready to take, at the table, or cancelled. */
export type LineState = 'unsent' | 'cooking' | 'ready' | 'served' | 'cancelled';
export function lineState(l: Pick<RsLine, 'voided' | 'ticket' | 'readyAt' | 'servedAt'>): LineState {
  if (l.voided) return 'cancelled';
  if (l.ticket === null) return 'unsent';
  if (l.servedAt) return 'served';
  if (l.readyAt) return 'ready';
  return 'cooking';
}

/** Minutes a table has been eating (never below none). */
export const minutesSince = (iso: string, now: number): number => Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));

/** `waitMs`: between two questions about a change the office is still making. */
export function waiterApi(link: Requests, waitMs?: number) {
  const order = (id: string) => `/api/restaurant/orders/${safeId(id)}`;
  return {
    rsFloor: async () => ok(await link.request<RsFloor>('GET', '/api/restaurant/floor')),
    rsOrder: async (id: string) => ok(await link.request<RsOrder>('GET', order(id))),
    /** a table's new order (or one to take away), with its key: a lost answer sent again opens one order */
    rsOpen: async (body: { kind: 'table' | 'takeaway'; tableId?: string; guests?: number }, key: string) =>
      waitedOut(async () => ok(await link.request<RsOrder>('POST', '/api/restaurant/orders', body, key)), waitMs),
    /** dishes onto the order, with their key: sent again, they are added once */
    rsAdd: async (id: string, dishes: readonly DishDraft[], key: string) =>
      waitedOut(async () => ok(await link.request<RsOrder>('POST', `${order(id)}/lines`, dishesBody(dishes), key)), waitMs),
    rsChangeLine: async (id: string, lineId: string, qtyMilli: number) => ok(await link.request<RsOrder>('PUT', `${order(id)}/lines/${safeId(lineId)}`, { qtyMilli })),
    rsRemoveLine: async (id: string, lineId: string) => ok(await link.request<RsOrder>('DELETE', `${order(id)}/lines/${safeId(lineId)}`)),
    /** `printing` 'none': the kitchen works on paper and no office PC prints what phones send now */
    rsSend: async (id: string) => ok(await link.request<{ order: RsOrder; printing?: 'pc' | 'none' | 'screen' }>('POST', `${order(id)}/send`, {})),
    rsServed: async (id: string) => ok(await link.request<RsOrder>('POST', `${order(id)}/served`, {}))
  };
}
