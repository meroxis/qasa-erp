import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, configureViewOnly } from './app.ts';
import { openDatabase, type Db } from './db.ts';
import { resetLoginThrottle } from './auth.ts';
import { setUserBranches } from './branches.ts';
import { readSetting, writeSetting } from './settings.ts';

// 2.0.3: the cashiers of a company that comes from 1.5.1 or older have the sales role only, so the till refuses them
// since the update. An admin is shown who they are and gives them the Point of sale role, or doesn't.

let db: Db;
let app: FastifyInstance;
let warehouseId: string;
let teaId: string;

const URL = '/api/users/till-role';
const owner = { 'x-qasa-user': encodeURIComponent('Mer'), 'x-qasa-client': '1' };
type H = Record<string, string>;
const post = (url: string, body: unknown, h: H) => app.inject({ method: 'POST', url, payload: body as object, headers: h });
const put = (url: string, body: unknown, h: H) => app.inject({ method: 'PUT', url, payload: body as object, headers: h });
const get = (url: string, h: H) => app.inject({ url, headers: h });
const sale = () => ({ currency: 'IQD', lines: [{ itemId: teaId, qtyMilli: 1_000, unitPrice: 2_500 }] });
const shiftBody = (register: string) => ({ register, cashAccountCode: '1811', warehouseId, openingCash: 0 });

/** The clock stands still between two steps unless a test moves it on, so what came first is never a matter of milliseconds. */
const later = (minutes = 1) => vi.setSystemTime(Date.now() + minutes * 60_000);
const DAY = 24 * 60;

const user = (username: string) => ({ ...db.prepare('SELECT id, username, name, roles, active FROM users WHERE username = ?').get(username) }) as { id: string; username: string; name: string; roles: string; active: number };
const rolesOf = (username: string) => JSON.parse(user(username).roles) as string[];
const lastLog = (entity: string) => {
  const row = db.prepare('SELECT user, action, entity, entity_id, details FROM audit_log WHERE entity = ? ORDER BY id DESC LIMIT 1').get(entity) as Record<string, string>;
  return { ...row, details: JSON.parse(row.details!) as unknown };
};
const logged = () => Number((db.prepare('SELECT COUNT(*) AS n FROM audit_log').get() as { n: number }).n);

/** Sign-in on, with these people (password `<username>-pass-123`); the owner is "admin". */
async function signIn(people: Record<string, string[]>): Promise<Record<string, H>> {
  await post('/api/plan/trial', {}, owner);
  const ownerId = (await get('/api/users', owner)).json()[0].id;
  expect((await post(`/api/users/${ownerId}/password`, { password: 'admin-pass-123' }, owner)).statusCode).toBe(200);
  for (const [username, roles] of Object.entries(people)) {
    const made = await post('/api/users', { username, name: username[0]!.toUpperCase() + username.slice(1), password: `${username}-pass-123`, roles }, owner);
    expect(made.statusCode, made.body).toBe(201);
  }
  expect((await put('/api/auth/signin', { on: true }, owner)).statusCode).toBe(200);
  const out: Record<string, H> = {};
  for (const username of ['admin', ...Object.keys(people)]) out[username] = await login(username);
  return out;
}

async function login(username: string): Promise<H> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: `${username}-pass-123` }, headers: { 'x-qasa-client': '1' } });
  expect(res.statusCode, res.body).toBe(200);
  return { cookie: String(res.headers['set-cookie']).split(';')[0]!, 'x-qasa-client': '1' };
}

/** These people open a shift, sell and close it, as 1.5.1 let the sales role do; the roles are then what 1.5.1 left them. */
async function soldBefore(who: Record<string, H>, ...usernames: string[]): Promise<void> {
  for (const username of usernames) {
    const were = user(username).roles;
    db.prepare('UPDATE users SET roles = ? WHERE username = ?').run('["sales","pos"]', username);
    const opened = await post('/api/pos/shifts', shiftBody(`Counter ${username}`), who[username]!);
    expect(opened.statusCode, opened.body).toBe(201);
    expect((await post(`/api/pos/shifts/${opened.json().id}/sales`, sale(), who[username]!)).statusCode).toBe(201);
    expect((await post(`/api/pos/shifts/${opened.json().id}/close`, { countedCash: 2_500 }, who[username]!)).statusCode).toBe(200);
    db.prepare('UPDATE users SET roles = ? WHERE username = ?').run(were, username);
  }
  later();
}

/** The owner is given the Point of sale role beside their own, a moment before the rest: the log shows the role is there to be given. */
async function tillRoleInUse(admin: H): Promise<void> {
  const owner = user('admin');
  const saved = await put(`/api/users/${owner.id}`, { username: 'admin', name: owner.name, roles: ['admin', 'pos'], active: true }, admin);
  expect(saved.statusCode, saved.body).toBe(200);
  later();
}

const asked = async (h: H) => {
  const res = await get(URL, h);
  expect(res.statusCode, res.body).toBe(200);
  return (res.json().users as { username: string }[]).map((u) => u.username);
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  resetLoginThrottle();
  db = openDatabase(':memory:');
  app = buildApp(db);
  warehouseId = (await get('/api/warehouses', owner)).json()[0].id;
  teaId = (await post('/api/items', { code: 'TEA', name: { ar: 'شاي', en: 'Tea', ku: 'چا' }, unit: 'piece', salePrice: 2_500, saleCurrency: 'IQD' }, owner)).json().id;
  const doc = await post('/api/stock-docs', { kind: 'opening', date: '2026-01-01', warehouseId, counterAccountCode: '21', lines: [{ itemId: teaId, qtyMilli: 50_000, unitCost: 1_500 }] }, owner);
  expect((await post(`/api/stock-docs/${doc.json().id}/post`, {}, owner)).statusCode).toBe(200);
});

afterEach(async () => {
  configureViewOnly(null);
  await app.close();
  db.close();
  vi.useRealTimers();
});

describe('who an admin is asked about', () => {
  it('names the cashiers who sold at the till and have the sales role only, with nothing more than their names', async () => {
    const who = await signIn({ las: ['sales'], raz: ['sales'] });
    await soldBefore(who, 'las');
    // the till refuses them since the update
    expect((await post('/api/pos/shifts', shiftBody('Counter 1'), who.las!)).statusCode).toBe(403);
    expect((await get(URL, who.admin!)).json()).toEqual({ users: [{ id: user('las').id, name: 'Las', username: 'las' }] });
    // Raz writes invoices in the office and never stood at the till: not asked about
    await soldBefore(who, 'raz');
    expect(await asked(who.admin!)).toEqual(['las', 'raz']);
  });

  it('leaves out who has the till already, an admin, a switched-off user and one without the sales role', async () => {
    const who = await signIn({ las: ['sales'], raz: ['sales'] });
    await soldBefore(who, 'las', 'raz');
    const set = db.prepare('UPDATE users SET roles = ?, active = ? WHERE username = ?');
    for (const [roles, active] of [[['sales', 'pos'], 1], [['admin'], 1], [['admin', 'sales'], 1], [['viewer'], 1], [['sales'], 0]] as const) {
      set.run(JSON.stringify(roles), active, 'las');
      expect(await asked(who.admin!), `${roles.join()} ${active}`).toEqual(['raz']);
    }
    set.run('["sales","storekeeper"]', 1, 'las');
    expect(await asked(who.admin!)).toEqual(['las', 'raz']);
  });

  it('leaves out who an admin has saved since they last sold: the role was there to be ticked', async () => {
    const who = await signIn({ las: ['sales'], raz: ['sales'] });
    // the roles of 1.5.2 are in use here: the owner tried the till
    await tillRoleInUse(who.admin!);
    // saved by an admin before they last sold, in the old version: that was no answer
    await put(`/api/users/${user('las').id}`, { username: 'las', name: 'Las', roles: ['sales'], active: true }, who.admin!);
    later();
    await soldBefore(who, 'las', 'raz');
    expect(await asked(who.admin!)).toEqual(['las', 'raz']);
    expect((await put(`/api/users/${user('las').id}`, { username: 'las', name: 'Las', roles: ['sales'], active: true }, who.admin!)).statusCode).toBe(200);
    expect(await asked(who.admin!)).toEqual(['raz']);
    // given the role and it was taken away again: on purpose
    await put(`/api/users/${user('raz').id}`, { username: 'raz', name: 'Raz', roles: ['sales', 'pos'], active: true }, who.admin!);
    later();
    await put(`/api/users/${user('raz').id}`, { username: 'raz', name: 'Raz', roles: ['sales'], active: true }, who.admin!);
    expect(await asked(who.admin!)).toEqual([]);
  });

  it('still asks about who was only saved in Users on 1.5.1 after they last sold: the role was not there to be ticked', async () => {
    const who = await signIn({ las: ['sales'], raz: ['sales'] });
    await soldBefore(who, 'las', 'raz');
    const save = (username: string, roles: string[]) =>
      put(`/api/users/${user(username).id}`, { username, name: username[0]!.toUpperCase() + username.slice(1), roles, active: true }, who.admin!);
    // saved in the old Users page (a name put right, say): the line in the log is the one today's page writes
    expect((await save('las', ['sales'])).statusCode).toBe(200);
    expect(lastLog('user').details).toEqual({ username: 'las', roles: ['sales'], active: true });
    later();
    expect(await asked(who.admin!)).toEqual(['las', 'raz']);
    // somebody gets the role: only what is saved from then on is an answer, not what was saved before
    expect((await save('raz', ['sales', 'pos'])).statusCode).toBe(200);
    expect(await asked(who.admin!)).toEqual(['las']);
    later();
    expect((await save('las', ['sales'])).statusCode).toBe(200);
    expect(await asked(who.admin!)).toEqual([]);
  });

  it('takes the Supervisor role in the log for the same proof, but no user who is called "pos"', async () => {
    const who = await signIn({ las: ['sales'], pos: ['sales'], supervisor: ['viewer'] });
    await soldBefore(who, 'las');
    const save = (username: string, roles: string[]) => put(`/api/users/${user(username).id}`, { username, name: user(username).name, roles, active: true }, who.admin!);
    expect((await save('pos', ['sales'])).statusCode).toBe(200);
    expect((await save('las', ['sales'])).statusCode).toBe(200);
    later();
    expect(await asked(who.admin!)).toEqual(['las']);
    expect((await save('supervisor', ['sales', 'supervisor'])).statusCode).toBe(200);
    expect(await asked(who.admin!)).toEqual(['las']);
    later();
    expect((await save('las', ['sales'])).statusCode).toBe(200);
    expect(await asked(who.admin!)).toEqual([]);
  });

  it('still asks when only the branches of a cashier were changed since: no roles are shown there', async () => {
    const who = await signIn({ las: ['sales'] });
    await soldBefore(who, 'las');
    setUserBranches(db, user('las').id, [], 'Mer');
    expect(db.prepare("SELECT details FROM audit_log WHERE entity = 'user' AND action = 'update' ORDER BY id DESC LIMIT 1").get()).toEqual({ details: '{"branches":0}' });
    expect(await asked(who.admin!)).toEqual(['las']);
  });

  it('counts the last sale on a shift that stayed open, not only its opening', async () => {
    const who = await signIn({ las: ['sales', 'pos'] });
    const shift = (await post('/api/pos/shifts', shiftBody('Counter 1'), who.las!)).json();
    later();
    await put(`/api/users/${user('las').id}`, { username: 'las', name: 'Las', roles: ['sales', 'pos'], active: true }, who.admin!);
    later();
    expect((await post(`/api/pos/shifts/${shift.id}/sales`, sale(), who.las!)).statusCode).toBe(201);
    db.prepare("UPDATE users SET roles = '[\"sales\"]' WHERE username = 'las'").run();
    later();
    expect(await asked(who.admin!)).toEqual(['las']);
  });

  it('leaves out who has not sold for long while the others went on: that shop does it on purpose', async () => {
    const who = await signIn({ las: ['sales'], raz: ['sales', 'pos'] });
    await soldBefore(who, 'las');
    // a shift of Raz's so many days after, as the log keeps it
    const opened = db.prepare("INSERT INTO audit_log (at, user, action, entity, entity_id, details) VALUES (?, 'Raz', 'open', 'pos_shift', 'later', ?)");
    const razOpens = (days: number) => opened.run(new Date(Date.now() + days * DAY * 60_000).toISOString(), JSON.stringify({ userId: user('raz').id }));
    razOpens(29);
    expect(await asked(who.admin!)).toEqual(['las']);
    razOpens(31);
    expect(await asked(who.admin!)).toEqual([]);
  });

  it('leaves out who may not sign in under the plan: the role would not open the till for them', async () => {
    const who = await signIn({ las: ['sales'] });
    await soldBefore(who, 'las');
    // the shop was closed for three weeks: nobody has sold since, so it still asks
    later(21 * DAY);
    expect(await asked(await login('admin'))).toEqual(['las']);
    // the free month is over: one user
    later(20 * DAY);
    expect(await asked(await login('admin'))).toEqual([]);
  });

  it('asks about nobody while sign-in is off, or when the company does not use the till', async () => {
    const who = await signIn({ las: ['sales'] });
    await soldBefore(who, 'las');
    writeSetting(db, 'signin_required', '0');
    expect(await asked(owner)).toEqual([]);
    writeSetting(db, 'signin_required', '1');
    expect(await asked(who.admin!)).toEqual(['las']);
    const off = await put('/api/settings', { posUse: 'off' }, who.admin!);
    expect(off.statusCode, off.body).toBe(200);
    expect(await asked(who.admin!)).toEqual([]);
  });

  it('takes a damaged list of the ones left out as none', async () => {
    const who = await signIn({ las: ['sales'] });
    await soldBefore(who, 'las');
    for (const value of ['not json', '{"las":1}', '[1,null]']) {
      writeSetting(db, 'till_role_left', value);
      expect(await asked(who.admin!), value).toEqual(['las']);
    }
  });
});

describe('giving them the till', () => {
  it('adds the role as a change in Users does: the same line in the log, and it holds in the session they have open', async () => {
    const who = await signIn({ las: ['sales'], raz: ['sales', 'storekeeper'] });
    await soldBefore(who, 'las', 'raz');
    expect((await get('/api/auth/me', who.las!)).json().user.permissions).not.toContain('pos');
    const given = await post(URL, { give: [user('las').id, user('raz').id, user('las').id], leave: [] }, who.admin!);
    expect(given.statusCode, given.body).toBe(200);
    expect([rolesOf('las'), rolesOf('raz')]).toEqual([['sales', 'pos'], ['sales', 'storekeeper', 'pos']]);
    const line = lastLog('user');
    expect(line).toEqual({ user: 'Admin', action: 'update', entity: 'user', entity_id: user('raz').id, details: { username: 'raz', roles: ['sales', 'storekeeper', 'pos'], active: true } });
    // the line a save in Users writes
    await put(`/api/users/${user('raz').id}`, { username: 'raz', name: 'Raz', roles: ['sales', 'storekeeper', 'pos'], active: true }, who.admin!);
    expect(lastLog('user')).toEqual(line);

    expect((await get('/api/auth/me', who.las!)).json().user.permissions).toContain('pos');
    const opened = await post('/api/pos/shifts', shiftBody('Counter 1'), who.las!);
    expect(opened.statusCode, opened.body).toBe(201);
    expect((await post(`/api/pos/shifts/${opened.json().id}/sales`, sale(), who.las!)).statusCode).toBe(201);
    expect(await asked(who.admin!)).toEqual([]);
    expect(readSetting(db, 'till_role_left')).toBeUndefined();
  });

  it('does not ask again about the ones left without a tick', async () => {
    const who = await signIn({ las: ['sales'], raz: ['sales'] });
    await soldBefore(who, 'las', 'raz');
    expect((await post(URL, { give: [user('las').id], leave: [user('raz').id] }, who.admin!)).statusCode).toBe(200);
    expect([rolesOf('las'), rolesOf('raz')]).toEqual([['sales', 'pos'], ['sales']]);
    expect(lastLog('settings')).toEqual({ user: 'Admin', action: 'update', entity: 'settings', entity_id: 'till_role_left', details: { users: ['raz'] } });
    expect(await asked(who.admin!)).toEqual([]);
  });

  it('is only for users on the list, all of them or none: anybody else is refused and nothing is changed', async () => {
    const who = await signIn({ las: ['sales'], raz: ['viewer'] });
    await soldBefore(who, 'las');
    const before = [db.prepare('SELECT * FROM users ORDER BY id').all(), logged()];
    const [las, raz, admin] = [user('las').id, user('raz').id, user('admin').id];
    // a viewer, the admin, somebody who isn't there, a name in the place of an id, and SQL in it
    for (const ids of [[raz], [las, raz], [las, admin], ['nobody'], ['las'], [`${las}' OR '1'='1`]]) {
      const refused = await post(URL, { give: ids, leave: [las] }, who.admin!);
      expect([refused.statusCode, refused.json().error], ids.join()).toEqual([409, 'till_role_changed']);
    }
    const many = Array.from({ length: 1001 }, (_, i) => String(i));
    for (const body of [{}, { give: [las] }, { give: [], leave: [] }, { give: 'las', leave: [] }, { give: [1], leave: [] }, { give: [''], leave: [] }, { give: ['x'.repeat(65)], leave: [] }, { give: many, leave: [] }, { give: [], leave: many }, []]) {
      expect((await post(URL, body, who.admin!)).statusCode, JSON.stringify(body).slice(0, 60)).toBe(400);
    }
    expect([db.prepare('SELECT * FROM users ORDER BY id').all(), logged()]).toEqual(before);
    expect(await asked(who.admin!)).toEqual(['las']);
    // another admin gave it meanwhile: the second answer is refused, not written twice
    expect((await post(URL, { give: [las], leave: [] }, who.admin!)).statusCode).toBe(200);
    expect((await post(URL, { give: [las], leave: [] }, who.admin!)).json().error).toBe('till_role_changed');
    expect(rolesOf('las')).toEqual(['sales', 'pos']);
  });

  it('changes nobody when one of them can’t be changed', async () => {
    const who = await signIn({ las: ['sales'], raz: ['sales'] });
    await soldBefore(who, 'las', 'raz');
    // the last one of the two is refused by the database
    db.exec(`CREATE TRIGGER stop BEFORE UPDATE ON users WHEN OLD.username = 'raz' BEGIN SELECT RAISE(ABORT, 'stop'); END`);
    const before = logged();
    expect((await post(URL, { give: [user('las').id, user('raz').id], leave: [] }, who.admin!)).statusCode).toBeGreaterThanOrEqual(400);
    expect([rolesOf('las'), rolesOf('raz'), logged()]).toEqual([['sales'], ['sales'], before]);
  });
});

describe('“Don’t ask again”', () => {
  it('leaves them as they are, on every PC, and asks about somebody new later', async () => {
    const who = await signIn({ las: ['sales'], raz: ['sales'] });
    await soldBefore(who, 'las');
    // (Raz has not sold yet, so nobody was asked about him: he can't be put away unseen)
    const answer = { give: [], leave: [user('las').id, user('raz').id, 'nobody'] };
    expect((await post(URL, answer, who.admin!)).statusCode).toBe(200);
    expect(await asked(who.admin!)).toEqual([]);
    expect(rolesOf('las')).toEqual(['sales']);
    expect(JSON.parse(readSetting(db, 'till_role_left')!)).toEqual([user('las').id]);
    expect(lastLog('settings')).toMatchObject({ user: 'Admin', action: 'update', entity_id: 'till_role_left', details: { users: ['las'] } });
    // said twice: nothing more to write
    const before = logged();
    expect((await post(URL, answer, who.admin!)).statusCode).toBe(200);
    expect(logged()).toBe(before);
    await soldBefore(who, 'raz');
    expect(await asked(who.admin!)).toEqual(['raz']);
    await post(URL, answer, who.admin!);
    expect(JSON.parse(readSetting(db, 'till_role_left')!)).toEqual([user('las').id, user('raz').id]);
  });
});

describe('only an admin, and not in a company that is view only', () => {
  it('refuses everybody else, the cashier included', async () => {
    const who = await signIn({ las: ['sales'], raz: ['approver', 'preparer', 'checker'] });
    await soldBefore(who, 'las');
    const before = logged();
    const give = { give: [user('las').id], leave: [] };
    for (const h of [who.las!, who.raz!]) {
      expect((await get(URL, h)).statusCode).toBe(403);
      expect((await post(URL, give, h)).statusCode).toBe(403);
      expect((await post(URL, { give: [], leave: give.give }, h)).statusCode).toBe(403);
    }
    // nobody signed in, and a page of another site that has no app header
    expect((await get(URL, {})).statusCode).toBe(401);
    expect((await post(URL, give, { 'x-qasa-client': '1' })).statusCode).toBe(401);
    expect((await post(URL, give, { cookie: who.admin!.cookie! })).statusCode).toBe(403);
    expect([rolesOf('las'), readSetting(db, 'till_role_left'), logged()]).toEqual([['sales'], undefined, before]);
  });

  it('changes nothing in a view-only company', async () => {
    const who = await signIn({ las: ['sales'] });
    await soldBefore(who, 'las');
    configureViewOnly(() => true);
    for (const body of [{ give: [user('las').id], leave: [] }, { give: [], leave: [user('las').id] }]) {
      const refused = await post(URL, body, who.admin!);
      expect([refused.statusCode, refused.json().error]).toEqual([409, 'company_view_only']);
    }
    expect([rolesOf('las'), readSetting(db, 'till_role_left')]).toEqual([['sales'], undefined]);
  });
});
