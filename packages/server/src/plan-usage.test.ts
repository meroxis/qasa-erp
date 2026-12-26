import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GROWTH_NUDGE_INVOICES } from '@qasa/core';
import { openDatabase, type Db } from './db.ts';
import { planStatus } from './license.ts';

// The plan is asked at every request (who is signed in, every "does the plan have this"); what the company used this
// month is only read by the plan page. It is counted when it is read, and is what it always was.

let db: Db;
beforeEach(() => { db = openDatabase(':memory:'); });
afterEach(() => db.close());

const sale = (id: string, date: string, status = 'posted', kind = 'sale') =>
  db.prepare(`INSERT INTO invoices (id, kind, status, date, warehouse_id, currency, rate_x100, payment, discount, subtotal, total, created_by, created_at, updated_at)
              VALUES (?, ?, ?, ?, (SELECT id FROM warehouses LIMIT 1), 'IQD', 100, 'cash', 0, 0, 0, 'Mer', 'a', 'a')`).run(id, kind, status, date);

describe('what the company used this month', () => {
  it('counts this month\'s posted sales and the warehouses, as before', () => {
    sale('a', '2026-12-01');
    sale('b', '2026-12-31');
    sale('c', '2026-11-30');
    sale('d', '2026-12-15', 'draft');
    sale('e', '2026-12-15', 'posted', 'purchase');
    const status = planStatus(db, '2026-12-26');
    expect(status.usage).toEqual({ warehouses: 1, salesThisMonth: 2 });
    expect(status.nudge).toBe(false);
    // sent to the app like every other part of the plan, in its place
    const sent = JSON.parse(JSON.stringify(status)) as Record<string, unknown>;
    expect(sent.usage).toEqual({ warehouses: 1, salesThisMonth: 2 });
    expect(sent.nudge).toBe(false);
    expect(Object.keys(sent)).toEqual(Object.keys(status));
    expect(Object.keys(status).slice(-4)).toEqual(['usage', 'nudge', 'activation', 'freeRegistration']);
    expect({ ...status }.usage).toEqual({ warehouses: 1, salesThisMonth: 2 });
  });

  it('tells a Free company that has grown, from the same count', () => {
    for (let i = 0; i < GROWTH_NUDGE_INVOICES - 1; i++) sale(`s${i}`, '2026-12-10');
    expect(planStatus(db, '2026-12-26').nudge).toBe(false);
    sale('last', '2026-12-11');
    const status = planStatus(db, '2026-12-26');
    expect(status.plan).toBe('free');
    expect(status.usage.salesThisMonth).toBe(GROWTH_NUDGE_INVOICES);
    expect(status.nudge).toBe(true);
    expect(planStatus(db, '2026-11-26').usage.salesThisMonth).toBe(0);
    expect(planStatus(db, '2026-11-26').nudge).toBe(false);
  });

  it('is not counted when only the plan is asked', () => {
    const asked: string[] = [];
    const watched: Db = { exec: (sql) => db.exec(sql), prepare: (sql) => { asked.push(sql); return db.prepare(sql); }, close: () => undefined };
    const status = planStatus(watched, '2026-12-26');
    expect(status.plan).toBe('free');
    expect(Array.isArray(status.features)).toBe(true);
    expect(status.limits).toHaveProperty('users');
    expect(asked.some((sql) => sql.includes('FROM invoices'))).toBe(false);
    const before = asked.length;
    expect(status.usage.salesThisMonth).toBe(0);
    expect(asked.slice(before).some((sql) => sql.includes('FROM invoices'))).toBe(true);
    // counted once for one answer
    const after = asked.length;
    void status.nudge;
    void status.usage;
    expect(asked.length).toBe(after);
  });
});
