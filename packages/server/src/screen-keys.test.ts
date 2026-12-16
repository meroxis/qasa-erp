import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.ts';
import { openDatabase, type Db } from './db.ts';
import { resetLoginThrottle } from './auth.ts';
import { resetDisplayTries } from './till-rules.ts';

// 2.0.1: a customer screen paired once could never be taken off its till

let db: Db;
let app: FastifyInstance;
let tillId: string;
type H = Record<string, string>;
const owner: H = { 'x-qasa-user': 'Mer', 'x-qasa-client': '1' };
const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown, h: H = owner) => app.inject({ method, url, headers: h, ...(body === undefined ? {} : { payload: body as object }) });
async function ok(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown, h: H = owner) {
  const r = await call(method, url, body, h);
  expect(r.statusCode, `${method} ${url}: ${r.body}`).toBeLessThan(300);
  return r.json();
}
const feed = async (key: string) => (await call('GET', `/api/pos/display/feed?key=${key}`, undefined, {})).statusCode;
const pair = async (till = tillId) => {
  const { code } = await ok('POST', '/api/pos/display/code', { tillId: till });
  return (await ok('POST', '/api/pos/display/pair', { code }, { 'x-qasa-client': '1' })).key as string;
};
const seen = () => (db.prepare('SELECT seen_at FROM pos_display_keys').get() as { seen_at: string | null }).seen_at;
const days = (n: number) => n * 86_400_000;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-16T09:00:00Z'));
  resetLoginThrottle(); resetDisplayTries();
  db = openDatabase(':memory:');
  app = buildApp(db);
  await ok('POST', '/api/plan/trial', {});
  const warehouseId = (await ok('GET', '/api/warehouses'))[0].id;
  tillId = (await ok('POST', '/api/pos/tills', { name: 'C1', cashAccountCode: '1811', warehouseId })).id;
});
afterEach(async () => {
  vi.useRealTimers();
  await app.close();
  db.close();
});

describe('a customer screen', () => {
  it('is taken off its till by an admin: every key and the waiting code stop at once, and it is in the audit log', async () => {
    const [a, b] = [await pair(), await pair()];
    const { code } = await ok('POST', '/api/pos/display/code', { tillId });
    expect([await feed(a), await feed(b)]).toEqual([200, 200]);
    expect(await ok('DELETE', `/api/pos/tills/${tillId}/screens`)).toEqual({ removed: 2 });
    expect([await feed(a), await feed(b)]).toEqual([404, 404]);
    expect((await call('POST', '/api/pos/display/pair', { code }, {})).statusCode).toBe(404);
    expect(db.prepare("SELECT user, entity, entity_id, details FROM audit_log WHERE action = 'display_unpaired'").get())
      .toMatchObject({ user: 'Mer', entity: 'pos_till', entity_id: tillId, details: '{"screens":2}' });
    // a new code pairs it again
    expect(await feed(await pair())).toBe(200);
    expect((await call('DELETE', '/api/pos/tills/none/screens')).statusCode).toBe(404);
  });

  it('is taken off by an admin only', async () => {
    const key = await pair();
    const me = (await ok('GET', '/api/users'))[0];
    await ok('POST', `/api/users/${me.id}/password`, { password: 'admin-pass-123' });
    await ok('POST', '/api/users', { username: 'raz', name: 'Raz', password: 'raz-pass-123', roles: ['pos', 'supervisor', 'sales'] });
    await ok('PUT', '/api/auth/signin', { on: true });
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'raz', password: 'raz-pass-123' }, headers: { 'x-qasa-client': '1' } });
    const raz = { cookie: String(login.headers['set-cookie']).split(';')[0]!, 'x-qasa-client': '1' };
    expect((await call('DELETE', `/api/pos/tills/${tillId}/screens`, undefined, raz)).statusCode).toBe(403);
    expect(await feed(key)).toBe(200);
  });

  it('of a till switched off shows nothing, and gets no new code', async () => {
    const key = await pair();
    db.prepare('UPDATE pos_tills SET active = 0 WHERE id = ?').run(tillId);
    expect(await feed(key)).toBe(404);
    expect((await call('POST', '/api/pos/display/code', { tillId })).statusCode).toBe(404);
  });

  it('says it is in use at most once an hour, and is forgotten after ninety days without use', async () => {
    const key = await pair();
    const start = Date.parse('2026-12-16T09:00:00Z');
    expect(seen()).toBe(new Date(start).toISOString());
    vi.setSystemTime(start + 30 * 60_000);
    expect(await feed(key)).toBe(200);
    expect(seen()).toBe(new Date(start).toISOString());
    vi.setSystemTime(start + 61 * 60_000);
    expect(await feed(key)).toBe(200);
    expect(seen()).toBe(new Date(start + 61 * 60_000).toISOString());
    vi.setSystemTime(start + days(89));
    expect(await feed(key)).toBe(200);
    vi.setSystemTime(start + days(89) + days(90) + 1);
    expect(await feed(key)).toBe(404);
  });

  it('paired before 2.0.1 (it never said when it was used) goes on working after the update', async () => {
    const key = await pair();
    db.prepare('UPDATE pos_display_keys SET seen_at = NULL, created_at = ?').run('2026-01-01T00:00:00.000Z');
    expect(await feed(key)).toBe(200);
    expect(seen()).toBe('2026-12-16T09:00:00.000Z');
    vi.setSystemTime(Date.parse('2026-12-16T09:00:00Z') + days(91));
    expect(await feed(key)).toBe(404);
  });
});
