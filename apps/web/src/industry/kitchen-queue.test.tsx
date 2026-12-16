import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { I18nContext, makeI18n } from '../i18n.ts';
import { KitchenPrintQueue, printTicket, type QueueDeps, type TicketOutcome } from './kitchen-queue.ts';
import { TicketContent } from './KitchenQueue.tsx';
import { printAlone, type AlonePage } from './printing.ts';
import type { TicketView } from './restaurant-api.ts';

// Restaurants (2.1), the tickets a PC prints (kitchen-queue.ts): each station's goes out, one after the other, whatever
// the printer's answer and whatever page is open, and none is dropped unless it printed or a person was told.

const ticket = (station: TicketView['station'], printId?: string): TicketView => ({
  orderId: 'o', number: '12', ticket: 1, kind: 'table', tableName: '4', areaName: null, guests: 2, station, by: 'Las', at: '2026-12-16T18:30:00Z', notes: null, type: 'order',
  lines: [{ itemId: 'k', code: 'KEBAB', name: { ar: 'كباب', en: 'Kebab', ku: 'کەباب' }, qtyMilli: 1_000, note: null }], ...(printId ? { printId } : {})
});
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');

let clock = 0;
let printed: string[] = [];
let answers: TicketOutcome[] = [];
let reports: [string, string][] = [];
let waits: number[] = [];
let report: (id: string, state: string) => Promise<{ mine: boolean }>;
let asks = false;
const queue = () => new KitchenPrintQueue({
  drawn: async () => {}, asks: async () => asks, now: () => clock,
  print: async (t) => { const a = answers.shift() ?? 'printed'; if (a === 'printed') printed.push(t.station); return a; },
  report: async (id, state) => { reports.push([id, state]); return report(id, state); },
  wait: async (ms) => { waits.push(ms); clock += ms; }
} satisfies QueueDeps);
const settle = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); };

beforeEach(() => {
  clock = 0; printed = []; answers = []; reports = []; waits = []; asks = false;
  report = async () => ({ mine: true });
});

describe('the queue', () => {
  it('prints every station\'s ticket: while the printer is busy it waits and tries again', async () => {
    const q = queue();
    q.attach();
    answers = ['printed', 'busy', 'busy', 'printed', 'busy', 'printed'];
    q.add([ticket('kitchen', 'a'), ticket('grill', 'b'), ticket('bar', 'c')]);
    await settle();
    expect(printed).toEqual(['kitchen', 'grill', 'bar']);
    expect(waits.every((ms) => ms > 1_500)).toBe(true);
    expect(waits).toHaveLength(3);
    expect(q.all()).toEqual([]);
    expect(reports.filter(([, s]) => s === 'printed').map(([id]) => id)).toEqual(['a', 'b', 'c']);
  });

  it('keeps a ticket that failed until a person prints it again or puts it aside, and goes on with the others', async () => {
    const q = queue();
    q.attach();
    answers = ['failed', 'printed'];
    q.add([ticket('kitchen', 'a'), ticket('bar', 'b')]);
    await settle();
    expect(printed).toEqual(['bar']);
    expect(q.all().map((i) => [i.ticket.station, i.failed])).toEqual([['kitchen', true]]);
    // the server keeps it for this PC meanwhile: no other PC prints it behind the person's back
    expect(reports.at(-1)).toBeDefined();
    expect(reports.filter(([id]) => id === 'a').at(-1)).toEqual(['a', 'long']);
    q.again(q.all()[0]!.key);
    await settle();
    expect(printed).toEqual(['bar', 'kitchen']);
    expect(q.all()).toEqual([]);
    answers = ['failed'];
    q.add([ticket('grill', 'c')]);
    await settle();
    await q.aside(q.all()[0]!.key);
    expect(q.all()).toEqual([]);
    expect(reports.at(-1)).toEqual(['c', 'printed']);
  });

  it('waits for its place on the page, takes no ticket twice, and goes on after the page that sent it is gone', async () => {
    const q = queue();
    q.add([ticket('kitchen', 'a')]);
    await settle();
    expect(printed).toEqual([]);
    q.attach();
    await settle();
    q.add([ticket('kitchen', 'a')]);
    await settle();
    expect(printed).toEqual(['kitchen']);
    // a ticket printed again because someone asked has no place on the server: printed each time
    q.add([ticket('kitchen')]);
    q.add([ticket('kitchen')]);
    await settle();
    expect(printed).toHaveLength(3);
  });

  it('drops a ticket another PC took over, and takes it again if the server gives it back', async () => {
    const q = queue();
    q.attach();
    report = async () => ({ mine: false });
    q.add([ticket('kitchen', 'a')]);
    await settle();
    expect(printed).toEqual([]);
    expect(q.all()).toEqual([]);
    report = async () => ({ mine: true });
    q.add([ticket('kitchen', 'a')]);
    await settle();
    expect(printed).toEqual(['kitchen']);
  });

  it('prints while the office PC is away as long as the ticket is surely its own, then waits until it is heard', async () => {
    const q = queue();
    q.attach();
    report = async () => { throw new Error('away'); };
    q.add([ticket('kitchen', 'a')]);
    await settle();
    expect(printed).toEqual(['kitchen']);
    // told once the server is back
    report = async () => ({ mine: true });
    await q.renew();
    expect(reports.at(-1)).toEqual(['a', 'printed']);
    const late = queue();
    let tries = 0;
    report = async () => { if (++tries < 3) throw new Error('away'); return { mine: true }; };
    late.add([ticket('bar', 'b')]);
    clock += 200_000;
    late.attach();
    await settle();
    expect(printed).toEqual(['kitchen', 'bar']);
    expect(waits).toEqual([5_000, 5_000]);
  });

  it('holds a ticket longer when the print window opens for it (the page stops meanwhile)', async () => {
    const q = queue();
    q.attach();
    asks = true;
    q.add([ticket('kitchen', 'a')]);
    await settle();
    expect(reports[0]).toEqual(['a', 'long']);
  });
});

describe('one ticket to its printer', () => {
  const page = (): AlonePage => ({ addClass() {}, removeClass() {}, onAfterPrint() {}, offAfterPrint() {}, later(run) { run(); } });
  const desktop = (answer: object) => ({ list: async () => [], get: async () => ({ choices: {} }), set: async () => null, print: async () => answer });
  const through = (answer: object): typeof printAlone => (kind, cls, env) => printAlone(kind, cls, { ...env, page: page(), desktop: desktop(answer), paint: async () => {}, markPaper: () => {} });

  it('says nothing while the printer is busy, and says every real trouble', async () => {
    const told = vi.fn();
    const dialog = vi.fn();
    expect(await printTicket(ticket('grill'), false, through({ status: 'busy' }), told, dialog)).toBe('busy');
    expect(told).not.toHaveBeenCalled();
    expect(await printTicket(ticket('grill'), false, through({ status: 'printed' }), told, dialog)).toBe('printed');
    expect(await printTicket(ticket('grill'), false, through({ status: 'failed', reason: 'printer' }), told, dialog)).toBe('failed');
    expect(told).toHaveBeenCalledTimes(1);
    expect(dialog).toHaveBeenCalledTimes(1);
  });

  it('opens no print window for a phone\'s ticket when the printer is in trouble: it waits on the page', async () => {
    const told = vi.fn();
    const dialog = vi.fn();
    for (const answer of [{ status: 'missing', printer: 'XP-80' }, { status: 'noPrinters' }, { status: 'failed', reason: 'printer' }]) {
      expect(await printTicket(ticket('bar'), true, through(answer), told, dialog)).toBe('failed');
    }
    expect(dialog).not.toHaveBeenCalled();
    expect(told).toHaveBeenCalledTimes(3);
    // "ask every time": the person chose the window
    expect(await printTicket(ticket('bar'), true, through({ status: 'ask' }), told, dialog)).toBe('printed');
    expect(dialog).toHaveBeenCalledTimes(1);
  });
});

describe('where it lives', () => {
  it('is mounted in the app, not on the order\'s page, and the page only puts tickets in it', () => {
    expect(read('../App.tsx')).toContain('<KitchenQueue />');
    const order = read('../pages/Restaurant.tsx');
    expect(order).not.toContain('setQueue');
    expect(order).not.toContain('KitchenTicket');
    // sent, paid, one dish cancelled, the whole order cancelled
    expect(order.match(/queueTickets\(/g)).toHaveLength(4);
  });

  it('crosses out what was cancelled before a late ticket printed', () => {
    const i18n = makeI18n('en', 'western', () => {}, () => {});
    const t = ticket('kitchen');
    const html = renderToStaticMarkup(<I18nContext.Provider value={i18n}><TicketContent ticket={{ ...t, lines: [t.lines[0]!, { ...t.lines[0]!, note: 'no onion', cancelled: true }] }} /></I18nContext.Provider>);
    expect(html).toContain('<strong>Kebab</strong>');
    expect(html).toContain('✕ CANCEL');
    expect(html).toContain('<s>Kebab</s>');
    expect(html).not.toContain('no onion');
  });
});
