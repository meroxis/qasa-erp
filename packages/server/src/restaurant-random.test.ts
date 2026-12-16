import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { todayIso } from '@qasa/core';
import { buildApp } from './app.ts';
import { openDatabase, type Db } from './db.ts';
import { resetLoginThrottle } from './auth.ts';

// Restaurants (2.1): a restaurant's day in random steps (the same ones each run: a fixed seed). Whatever is done in
// whatever order (orders, sending, cancelling, paying in parts or whole, in cash or on account, with offers, discounts
// and the dinar rounding, sales cancelled and returned, orders reopened and joined, recipes and stock changed), after
// every step each entry balances, the stock's value is what its account says, the drawer holds what the books say, and
// what an order says is paid is what its sales still standing paid.
// A longer run: QASA_RANDOM_STEPS=600 QASA_RANDOM_SEEDS=1,2,3 npx vitest run packages/server/src/restaurant-random.test.ts
const STEPS = Number(process.env.QASA_RANDOM_STEPS ?? 90);
const SEEDS = (process.env.QASA_RANDOM_SEEDS ?? '3').split(',').map(Number);

let db: Db;
let app: FastifyInstance;
afterEach(async () => { await app.close(); db.close(); });

const owner = { 'x-qasa-user': encodeURIComponent('Mer'), 'x-qasa-client': '1' };
const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) => {
  const res = await app.inject({ method, url, headers: owner, ...(body === undefined ? {} : { payload: body as object }) });
  return { status: res.statusCode, body: res.body ? res.json() : null, text: res.body };
};
const ok = async (...args: Parameters<typeof call>) => { const r = await call(...args); expect(r.status, `${args[0]} ${args[1]}: ${r.text}`).toBeLessThan(300); return r.body; };
const n = (en: string) => ({ ar: en, en, ku: en });

/** mulberry32: the same numbers for the same seed, everywhere */
function dice(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Line { id: string; unpaidMilli: number; qtyMilli: number; ticket: number | null; voided: unknown }
interface Order { id: string; status: string; kind: string; partyId: string | null; unpaid: number; paid: number; total: number; lines: Line[]; sales: { invoiceId: string; status: string; total: number }[] }

describe('a restaurant\'s day in random steps', () => {
  it.each(SEEDS)(`keeps the books, the stock and the drawer agreeing (seed %i, ${STEPS} steps)`, async (seed) => {
    resetLoginThrottle();
    db = openDatabase(':memory:');
    app = buildApp(db);
    const roll = dice(seed);
    const int = (max: number) => Math.floor(roll() * max);
    const pick = <T,>(list: readonly T[]): T | undefined => list[int(list.length)];
    await ok('POST', '/api/plan/trial', {});
    const warehouseId = (await ok('GET', '/api/warehouses'))[0].id as string;
    const account = (db.prepare('SELECT account_code AS c FROM warehouses WHERE id = ?').get(warehouseId) as { c: string }).c;
    const make = async (code: string, price: number, extra: object = {}) =>
      (await ok('POST', '/api/items', { code, name: n(code), unit: 'piece', salePrice: price, saleCurrency: 'IQD', trackStock: false, ...extra })).id as string;
    const [kebab, soup, tea] = [await make('KEBAB', 7_777), await make('SOUP', 3_250), await make('TEA', 1_000)];
    const [cola, bread] = [await make('COLA', 1_500, { trackStock: true }), await make('BREAD', 333, { trackStock: true })];
    const meat = await make('MEAT', 0, { unit: 'kg', trackStock: true });
    const stocked = [cola, bread, meat];
    const menu = [kebab, soup, tea, cola, bread];
    const recipes = [
      [{ ingredientId: meat, qtyMilli: 250 }, { ingredientId: bread, qtyMilli: 2_000 }], [{ ingredientId: meat, qtyMilli: 133 }], [{ ingredientId: bread, qtyMilli: 1_000 }, { ingredientId: cola, qtyMilli: 333 }]
    ];
    const restock = async (itemId: string) => {
      const doc = await ok('POST', '/api/stock-docs', { kind: 'opening', date: todayIso(), warehouseId, counterAccountCode: '21', lines: [{ itemId, qtyMilli: (1 + int(20)) * 777, unitCost: 100 + int(9_000) }] });
      await ok('POST', `/api/stock-docs/${doc.id}/post`);
    };
    for (const id of stocked) await restock(id);
    await ok('PUT', `/api/restaurant/recipes/${kebab}`, { parts: recipes[0] });
    const tables = (await ok('POST', '/api/restaurant/room', { tables: 5, family: 0 })).tables as { id: string }[];
    const party = (await ok('POST', '/api/parties', { type: 'customer', name: 'Raz' })).id as string;
    const offer = (await ok('POST', '/api/offers', {
      code: 'B2G1', names: n('Buy 2, get 1'), kind: 'buyGet', priority: 0, exclusive: false, maxPerSale: null, startsOn: null, endsOn: null, weekdays: null, fromTime: null, toTime: null, branchIds: null,
      items: [tea, cola], categories: [], getItems: [], getCategories: [], buyMilli: 2_000, getMilli: 1_000, getPercent: 100, bundleMilli: null, bundlePrice: null, price: null, percentOff: null
    })).id as string;
    const shift = (await ok('POST', '/api/pos/shifts', { register: 'Counter 1', cashAccountCode: '1811', warehouseId, openingCash: 0 })).id as string;

    const orders = async (status: string): Promise<Order[]> => {
      const list = (await ok('GET', `/api/restaurant/orders?status=${status}`)).orders as { id: string }[];
      return Promise.all(list.map((o) => ok('GET', `/api/restaurant/orders/${o.id}`)));
    };
    const sum = (sql: string, ...p: string[]) => Number((db.prepare(sql).get(...p) as { v: number | null }).v ?? 0);
    const check = async (step: string) => {
      const off = db.prepare('SELECT entry_id FROM entry_lines GROUP BY entry_id HAVING SUM(debit) <> SUM(credit) OR SUM(base_debit) <> SUM(base_credit)').all();
      expect(off, `${step}: an entry out of balance`).toEqual([]);
      const balance = (code: string) => sum('SELECT SUM(base_debit) - SUM(base_credit) AS v FROM entry_lines WHERE account_code = ?', code);
      expect(sum('SELECT SUM(value) AS v FROM stock_moves'), `${step}: the stock's value`).toBe(balance(account));
      for (const s of db.prepare('SELECT item_id, SUM(qty_milli) AS q, SUM(value) AS v FROM stock_moves GROUP BY item_id').all() as { item_id: string; q: number; v: number }[]) {
        expect(s.q >= 0 && s.v >= 0 && (s.q !== 0 || s.v === 0), `${step}: ${JSON.stringify(s)}`).toBe(true);
        expect(stocked, `${step}: only what is kept in stock moves`).toContain(s.item_id);
      }
      expect((await ok('GET', `/api/pos/shifts/${shift}`)).expected.IQD, `${step}: the drawer`).toBe(balance('1811'));
      for (const o of [...await orders('open'), ...await orders('closed')]) {
        expect(o.paid + o.unpaid, `${step}: order ${o.id}`).toBe(o.total);
        expect(o.lines.every((l) => l.unpaidMilli >= 0 && l.unpaidMilli <= l.qtyMilli), step).toBe(true);
        if (o.paid > 0) expect(o.sales.some((s) => s.status === 'posted'), `${step}: paid by a sale still standing`).toBe(true);
      }
    };

    const done: Record<string, number> = {};
    const steps: Record<string, () => Promise<{ status: number; body: { error?: string } | null; text: string } | null>> = {
      open: async () => { const table = pick(tables)!; return roll() < 0.5 ? call('POST', '/api/restaurant/orders', { kind: 'takeaway' }) : call('POST', '/api/restaurant/orders', { kind: 'table', tableId: table.id, guests: 2 }); },
      add: async () => { const o = pick(await orders('open')); return o ? call('POST', `/api/restaurant/orders/${o.id}/lines`, { lines: Array.from({ length: 1 + int(3) }, () => ({ itemId: pick(menu)!, qtyMilli: roll() < 0.8 ? (1 + int(4)) * 1000 : 500 + int(900) })) }) : null; },
      send: async () => { const o = pick(await orders('open')); return o ? call('POST', `/api/restaurant/orders/${o.id}/send`, {}) : null; },
      void: async () => {
        const o = pick((await orders('open')).filter((x) => x.lines.some((l) => l.ticket !== null && !l.voided && l.unpaidMilli > 0)));
        const l = o && pick(o.lines.filter((x) => x.ticket !== null && !x.voided && x.unpaidMilli > 0));
        return o && l ? call('POST', `/api/restaurant/orders/${o.id}/lines/${l.id}/void`, { reason: 'Changed', ...(roll() < 0.5 && l.unpaidMilli > 1 ? { qtyMilli: 1 + int(l.unpaidMilli - 1) } : {}) }) : null;
      },
      pay: async () => {
        const o = pick((await orders('open')).filter((x) => x.unpaid > 0));
        if (!o) return null;
        let lines = o.lines.filter((l) => l.unpaidMilli > 0).map((l) => ({ lineId: l.id, qtyMilli: l.unpaidMilli }));
        if (roll() < 0.5) lines = lines.filter(() => roll() < 0.6).map((l) => ({ ...l, qtyMilli: roll() < 0.5 ? l.qtyMilli : 1 + int(l.qtyMilli) }));
        if (!lines.length) return null;
        const onAccount = roll() < 0.25;
        if (onAccount && !o.partyId) await ok('PUT', `/api/restaurant/orders/${o.id}`, { partyId: party });
        const p = await ok('POST', `/api/restaurant/orders/${o.id}/preview`, { shiftId: shift, lines, ...(roll() < 0.3 ? { discount: int(2_000) } : {}) }) as { total: number; cash: number; discount: number };
        if (p.total <= 0) return null;
        const paid = await call('POST', `/api/restaurant/orders/${o.id}/pay`, {
          shiftId: shift, lines, expected: onAccount ? p.total : p.cash, ...(p.discount ? { discount: p.discount } : {}),
          ...(onAccount ? { payments: [{ method: 'account', amount: p.total }] } : roll() < 0.5 ? { tendered: p.cash + int(5_000) } : {})
        });
        // what was shown is what was booked, every time
        if (paid.status === 200) expect(paid.body.invoice.total + (onAccount ? 0 : paid.body.rounding)).toBe(onAccount ? p.total : p.cash);
        return paid;
      },
      cancelSale: async () => {
        const sale = pick(db.prepare("SELECT id FROM invoices WHERE kind = 'sale' AND status = 'posted' ORDER BY posted_at, id").all() as { id: string }[]);
        return sale ? call('POST', `/api/invoices/${sale.id}/cancel`, {}) : null;
      },
      returnSale: async () => {
        const sale = pick(db.prepare("SELECT id, party_id FROM invoices WHERE kind = 'sale' AND status = 'posted' ORDER BY posted_at, id").all() as { id: string; party_id: string | null }[]);
        if (!sale) return null;
        const view = await ok('GET', `/api/invoices/${sale.id}`) as { payment: string; lines: { lineNo: number; qtyMilli: number }[] };
        const l = pick(view.lines)!;
        return call('POST', `/api/invoices/${sale.id}/returns`, {
          date: todayIso(), ...(view.payment === 'credit' ? { payment: 'credit' } : { payment: 'cash', cashAccountCode: '1811' }), lines: [{ lineNo: l.lineNo, qtyMilli: 1 + int(l.qtyMilli) }]
        });
      },
      reopen: async () => { const o = pick((await orders('closed')).filter((x) => x.unpaid > 0)); return o ? call('POST', `/api/restaurant/orders/${o.id}/reopen`) : null; },
      merge: async () => { const open = await orders('open'); const a = pick(open); const b = pick(open); return a && b ? call('POST', `/api/restaurant/orders/${a.id}/merge`, { intoId: b.id }) : null; },
      cancelOrder: async () => { const o = pick(await orders('open')); return o && roll() < 0.4 ? call('POST', `/api/restaurant/orders/${o.id}/cancel`, { reason: 'Left' }) : null; },
      rounding: async () => call('PUT', '/api/pos/rules', { rounding: { step: pick([0, 250, 500, 1_000])!, mode: pick(['nearest', 'up', 'down'])! } }),
      offer: async () => call('POST', `/api/offers/${offer}/active`, { active: roll() < 0.6 }),
      recipe: async () => call('PUT', `/api/restaurant/recipes/${pick([kebab, soup])!}`, { parts: roll() < 0.2 ? [] : pick(recipes)! }),
      restock: async () => { await restock(pick(stocked)!); return null; },
      // refused while the dish has a recipe or was sold at its cost; a price that moves never stops an order
      item: async () => call('PUT', `/api/items/${soup}`, { code: 'SOUP', name: n('SOUP'), unit: 'piece', salePrice: 2_000 + int(3_000), saleCurrency: 'IQD', trackStock: false, active: roll() < 0.8 }),
      track: async () => {
        const cost = !!db.prepare('SELECT 1 FROM item_recipes WHERE item_id = ? UNION ALL SELECT 1 FROM invoice_lines WHERE item_id = ? AND cost IS NOT NULL LIMIT 1').get(kebab, kebab);
        if (!cost) return null;
        const res = await call('PUT', `/api/items/${kebab}`, { code: 'KEBAB', name: n('KEBAB'), unit: 'piece', salePrice: 7_777, saleCurrency: 'IQD', trackStock: true });
        expect(res.body?.error).toBe('item_has_recipe');
        return res;
      }
    };
    // (how often each comes up)
    const bag = Object.entries({ open: 3, add: 7, send: 4, void: 2, pay: 8, cancelSale: 2, returnSale: 2, reopen: 2, merge: 1, cancelOrder: 1, rounding: 1, offer: 1, recipe: 1, restock: 2, item: 1, track: 1 })
      .flatMap(([name, times]) => Array<string>(times).fill(name));
    for (let i = 0; i < STEPS; i++) {
      const name = pick(bag)!;
      const res = await steps[name]!();
      // a refusal is an answer (a table in use, nothing left to pay, not enough in stock); a fault never is
      if (res) expect(res.status, `step ${i} ${name}: ${res.text}`).toBeLessThan(500);
      const why = res?.body?.error === 'validation' ? (res.body as unknown as { details: { code: string }[] }).details[0]?.code : res?.body?.error;
      const key = res && res.status >= 300 ? `${name}:${why}` : name;
      if (res) done[key] = (done[key] ?? 0) + 1;
      await check(`step ${i} ${name}`);
    }
    if (process.env.QASA_RANDOM_STEPS) console.log(seed, JSON.stringify(done));
    // the run did something of everything that moves money
    for (const name of ['add', 'send', 'pay', 'void', 'cancelSale', 'returnSale']) expect(done[name], name).toBeGreaterThan(0);
  }, 600_000);
});
