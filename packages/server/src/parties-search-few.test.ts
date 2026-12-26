import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type Db } from './db.ts';
import { createItem, listWarehouses } from './items.ts';
import { createInvoice, postInvoice } from './invoices.ts';
import { createParty, listParties } from './parties.ts';

// on a database server (QASA_TEST_DB) every search takes the one pass
const onServer = !!process.env.QASA_TEST_DB;

// A search that finds a few customers reads each one's balance from its own lines, not every party's (parties.ts
// listParties). Each must come with the figures the whole list gives it, to the dinar and the cent.

let db: Db;
const user = 'Mer';
beforeEach(() => { db = openDatabase(':memory:'); });
afterEach(() => db.close());

describe('a search of the customers that finds a few', () => {
  it('gives each one the balance, the currencies and the "used" mark of the whole list', () => {
    const warehouse = listWarehouses(db)[0]!.id;
    const tea = createItem(db, { code: 'TEA', name: { ar: 'شاي', en: 'Tea', ku: 'چا' }, unit: 'service', salePrice: 2500, saleCurrency: 'IQD' }, user);
    const names = ['Mer market', 'Las market', 'Raz market', 'Mer and Las', 'Raz stores'];
    const customers = Array.from({ length: 40 }, (_, i) => createParty(db, 'customer', { name: `${names[i % names.length]} ${i}`, phone: `0750000${String(i).padStart(4, '0')}` }, user));
    const supplier = createParty(db, 'supplier', { name: 'Mer supplies' }, user);
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let n = 0; n < 60; n++) {
      const party = customers[Math.floor(rnd() * 30)]!; // the last ten never buy: unused, no balance
      const usd = rnd() < 0.3;
      const inv = createInvoice(db, {
        kind: 'sale', date: '2026-12-01', partyId: party.id, warehouseId: warehouse, currency: usd ? 'USD' : 'IQD', rateX100: usd ? 142_000 : 100, payment: 'credit', discount: 0,
        lines: [{ itemId: tea.id, qtyMilli: 1000 * (1 + Math.floor(rnd() * 5)), unitPrice: usd ? 175 : 2500 }]
      }, user);
      // some stay drafts: no balance from them, but the customer is in use
      if (rnd() < 0.8) postInvoice(db, inv.id, user);
    }
    const whole = listParties(db);
    const byId = new Map(whole.map((p) => [p.id, p]));
    expect(whole.some((p) => p.balance > 0 && p.balances.USD > 0)).toBe(true);
    expect(whole.some((p) => p.type === 'customer' && !p.hasEntries)).toBe(true);
    for (const [q, filters] of [
      ['Raz stores', {}], ['mer', {}], ['las market 1', {}], ['07500000007', {}], ['market 3', { type: 'customer' as const }], ['supplies', {}], ['raz', { owing: true }],
      ['mer', { sort: 'debt' as const }], ['market', { limit: 3 }], ['C00', {}], ['no such customer', {}], ['las', { active: true }], ['0750000', {}], ['0750000', { owing: true }]
    ] as const) {
      const found = listParties(db, { ...filters, q });
      for (const p of found) expect(p, `${q}: ${p.name}`).toEqual(byId.get(p.id));
      // the same parties, in the same order, as the whole list kept to the search
      const ids = new Set(found.map((p) => p.id));
      if (!('limit' in filters) && !('sort' in filters)) expect(found.map((p) => p.id)).toEqual(listParties(db, filters).filter((p) => ids.has(p.id)).map((p) => p.id));
    }
    // few and many found: both ways were taken
    expect(listParties(db, { q: 'Raz stores' }).length).toBeLessThanOrEqual(25);
    expect(listParties(db, { q: '0750000' }).length).toBe(40);
    expect(listParties(db, { q: 'supplies' }).map((p) => p.id)).toEqual([supplier.id]);
  });

  /** The same database, counting what is asked of it; `dialect` as a company on a database server reports itself. */
  const counted = (dialect?: 'mysql') => {
    let asked = 0;
    const watched = new Proxy(db, {
      get(target, prop) {
        if (prop === 'dialect' && dialect) return dialect;
        if (prop === 'prepare') return (sql: string) => { asked += 1; return target.prepare(sql); };
        const value = Reflect.get(target, prop, target) as unknown;
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      }
    });
    return { db: watched, asked: () => asked };
  };

  it('on a database server asks in one pass however few are found: never a trip over the network for each party', () => {
    // 25 customers nobody sold to yet: each would be looked for in every table that can name a party
    for (let i = 0; i < 25; i++) createParty(db, 'customer', { name: `Las new ${i}` }, user);
    const file = counted();
    const found = listParties(file.db, { q: 'las new' });
    expect(found).toHaveLength(25);
    const whole = counted('mysql');
    const all = listParties(whole.db);
    const passes = whole.asked();
    const server = counted('mysql');
    expect(listParties(server.db, { q: 'las new' })).toEqual(found);
    // the search costs what the whole list costs (the same few passes), not more with each party found
    expect(server.asked()).toBe(passes);
    expect(server.asked()).toBeLessThan(10);
    if (!onServer) expect(file.asked()).toBeGreaterThan(25);
    expect(all.filter((p) => p.name.startsWith('Las new'))).toEqual(found);
    // one party found: still the same passes on a server
    const one = counted('mysql');
    expect(listParties(one.db, { q: 'las new 7' })).toHaveLength(1);
    expect(one.asked()).toBe(passes);
  });
});
