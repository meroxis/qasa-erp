import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.ts';
import { resetLoginThrottle } from './auth.ts';
import { openDatabase, type Db } from './db.ts';
import { AppError } from './errors.ts';
import { checkCustomerLicence, controlledPolicy, customerLicence, licencePolicy } from './medicine-rules.ts';
import { createParty } from './parties.ts';
import { updateSettings, writeSetting } from './settings.ts';

// 2.1: the company's own rules for selling medicines: a customer's licence (off, warn, block) and controlled medicines
// (warn, block), and what a customer's card says about their licence on a day.

let db: Db;
let app: FastifyInstance;
type Headers = Record<string, string>;
const owner: Headers = { 'x-qasa-client': '1', 'x-qasa-user': 'Mer' };

beforeEach(() => {
  db = openDatabase(':memory:');
  app = buildApp(db);
});
afterEach(async () => {
  await app.close();
  db.close();
});

const read = async (headers = owner) => (await app.inject({ url: '/api/medicine/settings', headers })).json();
const put = (payload: object, headers = owner) => app.inject({ method: 'PUT', url: '/api/medicine/settings', headers, payload });
const customer = (name: string, licenceNo: string | null, expiry: string | null): string => {
  const { id } = createParty(db, 'customer', { name }, 'Mer');
  db.prepare('UPDATE parties SET licence_no = ?, licence_expiry = ? WHERE id = ?').run(licenceNo, expiry, id);
  return id;
};
const refusal = (run: () => unknown): { status: number; code: string; details: unknown } => {
  try { run(); } catch (error) { if (error instanceof AppError) return { status: error.status, code: error.code, details: error.details }; throw error; }
  throw new Error('nothing was refused');
};

describe('the two rules', () => {
  it('start as they should: no licence is looked at but for a medicine warehouse, which is warned; controlled medicines are a warning', async () => {
    expect(await read()).toEqual({ licencePolicy: 'off', controlledPolicy: 'warn' });
    for (const businessType of ['trade', 'pharmacy', 'wholesale'] as const) {
      updateSettings(db, { businessType, businessTypesExtra: [] }, 'Mer');
      expect(await read(), businessType).toEqual({ licencePolicy: 'off', controlledPolicy: 'warn' });
    }
    updateSettings(db, { businessType: 'medicineWarehouse' }, 'Mer');
    expect(await read()).toEqual({ licencePolicy: 'warn', controlledPolicy: 'warn' });
  });

  it('keep what an admin chose, whatever the company does later, and write it in the audit log', async () => {
    const saved = await put({ licencePolicy: 'block' });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toEqual({ licencePolicy: 'block', controlledPolicy: 'warn' });
    // one at a time: the other stays
    expect((await put({ controlledPolicy: 'block' })).json()).toEqual({ licencePolicy: 'block', controlledPolicy: 'block' });
    updateSettings(db, { businessType: 'medicineWarehouse' }, 'Mer');
    expect(await read()).toEqual({ licencePolicy: 'block', controlledPolicy: 'block' });
    expect((await put({ licencePolicy: 'off' })).json()).toMatchObject({ licencePolicy: 'off' });
    expect(licencePolicy(db)).toBe('off');
    const log = db.prepare("SELECT user, action, details FROM audit_log WHERE entity = 'settings' AND entity_id = 'medicine' ORDER BY id").all() as { user: string; action: string; details: string }[];
    expect(log.map((r) => [r.user, r.action, JSON.parse(r.details)])).toEqual([
      ['Mer', 'update', { licencePolicy: 'block' }], ['Mer', 'update', { controlledPolicy: 'block' }], ['Mer', 'update', { licencePolicy: 'off' }]
    ]);
  });

  it('refuse a value they do not know, a field of another kind and anything that is no choice', async () => {
    for (const payload of [{ licencePolicy: 'always' }, { controlledPolicy: 'off' }, { licencePolicy: null }, { licencePolicy: 'warn', creditPolicy: 'off' }, ['warn']]) {
      const res = await put(payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      expect(res.json().error).toBe('validation');
    }
    expect(await read()).toEqual({ licencePolicy: 'off', controlledPolicy: 'warn' });
  });

  it('read a value from a newer version as the default', () => {
    writeSetting(db, 'customer_licence_policy', 'ask');
    writeSetting(db, 'controlled_policy', 'ask');
    expect([licencePolicy(db), controlledPolicy(db)]).toEqual(['off', 'warn']);
    updateSettings(db, { businessType: 'medicineWarehouse' }, 'Mer');
    expect(licencePolicy(db)).toBe('warn');
  });

  it('are read by everyone signed in and changed by an admin only', async () => {
    resetLoginThrottle();
    const signIn = async (username: string, password: string): Promise<Headers> => {
      const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password }, headers: { 'x-qasa-client': '1' } });
      expect(res.statusCode, res.body).toBe(200);
      return { cookie: String(res.headers['set-cookie']).split(';')[0]!, 'x-qasa-client': '1' };
    };
    expect((await app.inject({ method: 'POST', url: '/api/plan/trial', payload: {}, headers: owner })).statusCode).toBe(200);
    const first = (await app.inject({ url: '/api/users', headers: owner })).json()[0] as { id: string; username: string };
    expect((await app.inject({ method: 'POST', url: `/api/users/${first.id}/password`, payload: { password: 'admin-pass-123' }, headers: owner })).statusCode).toBe(200);
    for (const [username, name, roles] of [['las', 'Las', ['sales', 'pos']], ['raz', 'Raz', ['storekeeper']]] as const) {
      const made = await app.inject({ method: 'POST', url: '/api/users', payload: { username, name, password: `${username}-pass-1234`, roles }, headers: owner });
      expect(made.statusCode, made.body).toBe(201);
    }
    expect((await app.inject({ method: 'PUT', url: '/api/auth/signin', payload: { on: true }, headers: owner })).statusCode).toBe(200);
    for (const username of ['las', 'raz']) {
      const mine = await signIn(username, `${username}-pass-1234`);
      expect(await read(mine), username).toEqual({ licencePolicy: 'off', controlledPolicy: 'warn' });
      expect((await put({ licencePolicy: 'warn' }, mine)).statusCode, username).toBe(403);
    }
    expect((await app.inject({ url: '/api/medicine/settings', headers: { 'x-qasa-client': '1' } })).statusCode).toBe(401);
    expect((await put({ licencePolicy: 'warn' }, await signIn(first.username, 'admin-pass-123'))).json()).toMatchObject({ licencePolicy: 'warn' });
  });
});

describe('a customer’s licence on a day', () => {
  it('counts through its last day and ends the day after', () => {
    const id = customer('Mer', 'PH-1207', '2026-12-31');
    expect(customerLicence(db, id, '2026-12-30')).toEqual({ state: 'ok', licenceNo: 'PH-1207', expiry: '2026-12-31' });
    expect(customerLicence(db, id, '2026-12-31').state).toBe('ok');
    expect(customerLicence(db, id, '2027-01-01')).toEqual({ state: 'ended', licenceNo: 'PH-1207', expiry: '2026-12-31' });
  });

  it('is missing without a number (a date alone is no licence), and counts with a number that has no date', () => {
    expect(customerLicence(db, customer('Las', null, null), '2026-12-01')).toEqual({ state: 'missing', licenceNo: null, expiry: null });
    expect(customerLicence(db, customer('Raz', '  ', '2027-12-31'), '2026-12-01')).toEqual({ state: 'missing', licenceNo: null, expiry: '2027-12-31' });
    expect(customerLicence(db, customer('Mer', 'PH-9', null), '2036-12-01')).toEqual({ state: 'ok', licenceNo: 'PH-9', expiry: null });
  });

  it('is no one’s when the document names no customer, or one that is not there', () => {
    const none = { state: 'no_customer', licenceNo: null, expiry: null };
    for (const id of [null, undefined, '', 'gone']) expect(customerLicence(db, id, '2026-12-01')).toEqual(none);
  });
});

describe('a sale under the licence rule', () => {
  const day = '2026-12-27';
  const states = () => ({ good: customer('Mer', 'PH-1', '2027-06-30'), ended: customer('Las', 'PH-2', '2026-12-26'), missing: customer('Raz', null, null) });

  it('off: looks at nothing', () => {
    const p = states();
    for (const id of [p.good, p.ended, p.missing, null]) expect(checkCustomerLicence(db, id, day)).toBe('ok');
  });

  it('warn: goes on, and says when there is something to write down', () => {
    writeSetting(db, 'customer_licence_policy', 'warn');
    const p = states();
    expect([p.good, p.ended, p.missing, null].map((id) => checkCustomerLicence(db, id, day))).toEqual(['ok', 'warn', 'warn', 'warn']);
  });

  it('block: refuses with what is wrong, and never a sale a cut-off till kept', () => {
    writeSetting(db, 'customer_licence_policy', 'block');
    const p = states();
    expect(checkCustomerLicence(db, p.good, day)).toBe('ok');
    expect(refusal(() => checkCustomerLicence(db, p.ended, day))).toEqual({ status: 409, code: 'customer_licence_blocked', details: { reason: 'ended', expiry: '2026-12-26' } });
    expect(refusal(() => checkCustomerLicence(db, p.missing, day))).toEqual({ status: 409, code: 'customer_licence_blocked', details: { reason: 'missing' } });
    expect(refusal(() => checkCustomerLicence(db, null, day))).toMatchObject({ code: 'customer_licence_blocked', details: { reason: 'no_customer' } });
    // the goods and the money changed hands already: it is taken, with the warning
    for (const id of [p.ended, p.missing]) expect(checkCustomerLicence(db, id, day, { kept: true })).toBe('warn');
  });

  it('is not about a walk-in at the till: with no customer named, a counter sale is neither refused nor written down', () => {
    const p = states();
    for (const policy of ['warn', 'block']) {
      writeSetting(db, 'customer_licence_policy', policy);
      expect(checkCustomerLicence(db, null, day, { counter: true }), policy).toBe('ok');
      expect(checkCustomerLicence(db, null, day, { counter: true, kept: true }), policy).toBe('ok');
    }
    // one who is named at the till follows the rule as anywhere else
    expect(refusal(() => checkCustomerLicence(db, p.ended, day, { counter: true }))).toMatchObject({ details: { reason: 'ended' } });
  });
});
