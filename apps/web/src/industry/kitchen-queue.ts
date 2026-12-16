import { RS_PRINT_HOLD_SECONDS } from '@qasa/core';
import { isNetworkError } from '../api.ts';
import { desktopPrinters, notifyPrint, printAlone, printingOther, savedChoices, type PrintNotice, type PrintResult } from './printing.ts';
import { kitchenPc } from './kitchen-pc.ts';
import { restaurantApi, type TicketView } from './restaurant-api.ts';

/**
 * The kitchen tickets this PC prints (2.1), one after the other, whatever page is open: the order's page, the pay
 * window and "print again" put them here, and KitchenQueue.tsx (mounted in App.tsx) draws and prints them.
 *
 * A ticket leaves the queue only once it went to the printer (or its print window opened), or a person put it aside
 * after being told it failed. While another paper is still going out the printer answers "busy": the ticket waits and
 * tries again, without a word. The server keeps each ticket until then (restaurant.ts rs_prints): this PC says it
 * still holds it, and drops one that another PC took over after its hold ran out.
 */

export interface QueuedTicket {
  key: string;
  ticket: TicketView;
  /** sent from a phone (or from a PC that was switched off): nobody pressed Print at this PC */
  auto: boolean;
  /** when this PC got it, or last heard that it is its own */
  heldAt: number;
  failed: boolean;
}

/** what became of one try */
export type TicketOutcome = 'printed' | 'failed' | 'busy';

export interface QueueDeps {
  /** waits until the ticket is drawn on the page */
  drawn(): Promise<void>;
  print(ticket: TicketView, auto: boolean): Promise<TicketOutcome>;
  /** whether the print window opens for this station (the page stops while it is open, and can't say it is still at it) */
  asks(ticket: TicketView): Promise<boolean>;
  report(printId: string, state: 'printed' | 'hold' | 'long'): Promise<{ mine: boolean }>;
  wait(ms: number): Promise<void>;
  now(): number;
}

/** after "busy": a little more than the gap the Windows app keeps between two prints (1.5 s) */
export const BUSY_WAIT_MS = 1_700;
/** the server is away and this PC's hold may have run out: asked again after this */
const AWAY_WAIT_MS = 5_000;

export class KitchenPrintQueue {
  private items: readonly QueuedTicket[] = [];
  private printing: QueuedTicket | null = null;
  private running = false;
  private attached = false;
  private n = 0;
  /** tickets printed here (or put aside) that the server has not heard of yet, and those it has */
  private untold = new Set<string>();
  private known = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private readonly deps: QueueDeps;

  constructor(deps: QueueDeps) { this.deps = deps; }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private changed(): void { for (const l of [...this.listeners]) l(); }
  /** the ticket being printed now (drawn for the printer) */
  current = (): QueuedTicket | null => this.printing;
  all = (): readonly QueuedTicket[] => this.items;

  /** Tickets to print: one this PC has already, or printed before, is not taken twice (an answer that came again). */
  add(tickets: readonly TicketView[], auto = false): void {
    const fresh = tickets.filter((t) => !t.printId || !this.known.has(t.printId));
    if (!fresh.length) return;
    for (const t of fresh) if (t.printId) this.known.add(t.printId);
    this.items = [...this.items, ...fresh.map((ticket) => ({ key: `t${++this.n}`, ticket, auto, heldAt: this.deps.now(), failed: false }))];
    this.changed();
    void this.run();
  }

  /** The component is on the page: the tickets are drawn and printed. */
  attach(): () => void {
    this.attached = true;
    void this.run();
    return () => { this.attached = false; };
  }

  /** Print a ticket that failed once more. */
  again(key: string): void {
    this.items = this.items.map((i) => (i.key === key ? { ...i, failed: false, auto: false } : i));
    this.changed();
    void this.run();
  }

  /** A person was told it failed and puts it aside (the kitchen was told, or it went through the print window). */
  async aside(key: string): Promise<void> {
    const item = this.items.find((i) => i.key === key);
    if (!item) return;
    this.drop(key);
    await this.tellPrinted(item.ticket.printId);
  }

  /** Another PC took it over: not this one's any more, unless the server gives it back later. */
  private lost(item: QueuedTicket): void {
    if (item.ticket.printId) this.known.delete(item.ticket.printId);
    this.drop(item.key);
  }

  private drop(key: string): void {
    this.items = this.items.filter((i) => i.key !== key);
    this.changed();
  }

  private async tellPrinted(printId: string | undefined): Promise<void> {
    if (!printId) return;
    this.untold.add(printId);
    try {
      await this.deps.report(printId, 'printed');
      this.untold.delete(printId);
    } catch { /* told with the next renewal */ }
  }

  /** Every so often: this PC still has these, and has printed those. */
  async renew(): Promise<void> {
    for (const id of [...this.untold]) await this.tellPrinted(id);
    for (const item of this.items) {
      if (!item.ticket.printId || item.key === this.printing?.key) continue;
      try {
        const { mine } = await this.deps.report(item.ticket.printId, item.failed ? 'long' : 'hold');
        if (mine) this.items = this.items.map((i) => (i.key === item.key ? { ...i, heldAt: this.deps.now() } : i));
        else this.lost(item);
      } catch { /* the server is away: asked again with the next one */ }
    }
  }

  /** Whether the ticket is still this PC's to print: 'away' when the server can't say and the hold may have run out. */
  private async stillMine(item: QueuedTicket): Promise<'yes' | 'no' | 'away'> {
    if (!item.ticket.printId) return 'yes';
    try {
      const { mine } = await this.deps.report(item.ticket.printId, (await this.deps.asks(item.ticket)) ? 'long' : 'hold');
      return mine ? 'yes' : 'no';
    } catch {
      return this.deps.now() - item.heldAt < (RS_PRINT_HOLD_SECONDS - 20) * 1000 ? 'yes' : 'away';
    }
  }

  private async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (;;) {
        const item = this.attached ? this.items.find((i) => !i.failed) : undefined;
        if (!item) return;
        const mine = await this.stillMine(item);
        if (mine === 'no') { this.lost(item); continue; }
        if (mine === 'away') { await this.deps.wait(AWAY_WAIT_MS); continue; }
        this.printing = item;
        this.changed();
        let outcome: TicketOutcome;
        try {
          await this.deps.drawn();
          outcome = await this.deps.print(item.ticket, item.auto);
        } catch { outcome = 'failed'; }
        this.printing = null;
        if (outcome === 'busy') { this.changed(); await this.deps.wait(BUSY_WAIT_MS); continue; }
        if (outcome === 'printed') { this.drop(item.key); await this.tellPrinted(item.ticket.printId); continue; }
        this.items = this.items.map((i) => (i.key === item.key ? { ...i, failed: true } : i));
        this.changed();
        if (item.ticket.printId) await this.deps.report(item.ticket.printId, 'long').catch(() => undefined);
      }
    } finally {
      this.running = false;
      this.printing = null;
      this.changed();
    }
  }
}

/** One ticket to its station's printer: "busy" stays quiet here, every other trouble is said as for any paper. */
export async function printTicket(ticket: TicketView, auto: boolean, print: typeof printAlone = printAlone, tell: (n: PrintNotice) => void = notifyPrint, dialog: () => void = () => window.print()): Promise<TicketOutcome> {
  if (printingOther('rs-printing-ticket')) return 'busy';
  let trouble = false;
  const result: PrintResult = await print(ticket.station, 'rs-printing-ticket', {
    notify: (n) => {
      if (n.code === 'busy') return;
      if (n.code !== 'fallback') trouble = true;
      tell(n);
    },
    // a phone's ticket with the printer in trouble: no print window on a PC where perhaps nobody sits; the ticket waits
    // on the page with "print again" instead
    dialog: () => { if (!(auto && trouble)) dialog(); }
  });
  if (result === 'busy') return 'busy';
  return result === 'failed' || (result === 'dialog' && auto && trouble) ? 'failed' : 'printed';
}

export const kitchenQueue = new KitchenPrintQueue({
  drawn: () => new Promise((resolve) => { setTimeout(resolve, 60); }),
  print: (ticket, auto) => printTicket(ticket, auto),
  asks: async (ticket) => {
    const desktop = desktopPrinters();
    if (!desktop) return true;
    const choice = (await savedChoices(desktop))[ticket.station];
    return !choice?.printer || !choice.silent;
  },
  report: (id, state) => restaurantApi.reportPrint(id, kitchenPc(), state),
  wait: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
  now: () => Date.now()
});

/** The tickets of an answer that this PC holds (none while the kitchen works from its screen only). */
export const queueTickets = (tickets: readonly TicketView[]): void => kitchenQueue.add(tickets.filter((t) => t.printId));
/** A ticket printed again because somebody asked: printed whatever the kitchen works from. */
export const queueAgain = (tickets: readonly TicketView[]): void => kitchenQueue.add(tickets);

/**
 * A request that sends something to the kitchen got no answer: it may have been done, and its tickets wait on the server
 * in this PC's name. They are asked for a few times, until the server answers.
 */
export async function askAfterLost(error: unknown, wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => { setTimeout(r, ms); })): Promise<void> {
  if (!isNetworkError(error)) return;
  for (let i = 0; i < 12; i++) {
    await wait(i === 0 ? 1_000 : 5_000);
    try {
      queueTickets((await restaurantApi.claimPrints(kitchenPc(), 'lost')).tickets);
      return;
    } catch { /* still away */ }
  }
}
