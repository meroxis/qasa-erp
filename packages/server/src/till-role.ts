import { z } from 'zod';
import { posShown } from '@qasa/core';
import type { Db } from './db.ts';
import { transaction } from './db.ts';
import { audit } from './audit.ts';
import { listUsers, signInRequired, updateUser, type Actor, type UserView } from './auth.ts';
import { conflict, invalid } from './errors.ts';
import { getSettings, readSetting, writeSetting } from './settings.ts';
import type { ApiExtension } from './routes.ts';

/**
 * Cashiers without the Point of sale role after an update (2.0.3). Since 1.5.2 the till needs that role, and nobody
 * gets it by an update: an admin gives it (the owner's decision, auth.ts). A company that comes from 1.5.1 or older
 * therefore has cashiers who sold yesterday and are refused today. The app shows an admin who they are, once, and
 * gives them the role when the admin says so. Nobody gets it without that.
 *
 * Asked about: active users who sell (the sales role) without the Point of sale role, who may sign in under the plan,
 * and who really worked at the till not long ago. Not asked about: a user an admin has saved since they last did (in
 * Users the role is there to be ticked: that was the admin's answer), and one an admin left without it here. A save in
 * Users made while the app was still 1.5.1 or older answered nothing, as the role was not there to be ticked, and the
 * log writes it just the same: so a save counts only from the first time anybody here was given one of the roles 1.5.2
 * and 2.0 brought (firstTillRole). Nothing is asked while sign-in is off (then every PC is the owner) or when the
 * company does not use the till.
 */

/** The users an admin left without the till here: a list of user ids, with the company, so it holds on every PC. */
const LEFT_SETTING = 'till_role_left';
/**
 * How long before the newest shift somebody may have last worked at the till and still be asked about. Where others
 * have gone on selling for longer than this without them (a shop that has been on 1.5.2 or later), it is on purpose.
 */
const RECENT_DAYS = 30;

function leftWithout(db: Db): string[] {
  try {
    const ids = JSON.parse(readSetting(db, LEFT_SETTING) ?? '[]') as unknown;
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/** The last shift each user opened, from the log (it names the user, not only their name), and when the newest one was opened. */
function lastShifts(db: Db): { of: Map<string, { shiftId: string; at: string }>; newest: string | null } {
  const of = new Map<string, { shiftId: string; at: string }>();
  let newest: string | null = null;
  const rows = db.prepare("SELECT entity_id, at, details FROM audit_log WHERE entity = 'pos_shift' AND action = 'open' ORDER BY id").all() as
    { entity_id: string; at: string; details: string | null }[];
  for (const row of rows) {
    newest = row.at;
    let userId: unknown = null;
    try { userId = row.details ? (JSON.parse(row.details) as { userId?: unknown }).userId : null; } catch { /* no user named */ }
    if (typeof userId === 'string') of.set(userId, { shiftId: row.entity_id, at: row.at });
  }
  return { of, newest };
}

/**
 * When a user was first saved with the Point of sale or the Supervisor role, which 1.5.1 and older don't have: from then
 * on this company surely had the version whose Users page shows them. Empty: nobody ever was. (The roles come after the
 * user name in the log's details, so a user called "pos" is not taken for the role.)
 */
function firstTillRole(db: Db): string {
  const row = db.prepare(`SELECT MIN(at) AS at FROM audit_log WHERE entity = 'user' AND action IN ('create', 'update')
                          AND (details LIKE ? OR details LIKE ?)`).get('%"roles":[%"pos"%', '%"roles":[%"supervisor"%') as { at: string | null } | undefined;
  return row?.at ?? '';
}

/** The users to ask about, with what the Users page knows of them. */
function askedAbout(db: Db): UserView[] {
  if (!signInRequired(db) || !posShown(getSettings(db))) return [];
  const left = new Set(leftWithout(db));
  const without = listUsers(db).filter((u) =>
    u.active && !u.overLimit && u.roles.includes('sales') && !u.roles.includes('pos') && !u.roles.includes('admin') && !left.has(u.id));
  if (!without.length) return [];
  const shifts = lastShifts(db);
  if (!shifts.newest) return [];
  const since = new Date(Date.parse(shifts.newest) - RECENT_DAYS * 86_400_000).toISOString();
  // a shift may stay open for months: the last sale they rang up on it counts, not only its opening
  const lastSale = db.prepare('SELECT MAX(i.posted_at) AS at FROM pos_sales s JOIN invoices i ON i.id = s.invoice_id WHERE s.shift_id = ? AND i.posted_by = ?');
  // saved in Users, where the roles are: the branches a user is limited to are saved elsewhere, with no roles in sight
  const lastSaved = db.prepare("SELECT MAX(at) AS at FROM audit_log WHERE entity = 'user' AND entity_id = ? AND action = 'update' AND details LIKE ?");
  const at = (row: unknown) => (row as { at: string | null } | undefined)?.at ?? '';
  const roleSince = firstTillRole(db);
  return without.filter((u) => {
    const shift = shifts.of.get(u.id);
    if (!shift) return false;
    const sale = at(lastSale.get(shift.shiftId, u.name));
    const last = sale > shift.at ? sale : shift.at;
    if (last < since) return false;
    // the admin's answer: saved after that last sale, and when the role was there to be ticked
    const saved = at(lastSaved.get(u.id, '%"roles":%'));
    return !(saved > last && roleSince !== '' && saved >= roleSince);
  });
}

export interface TillRoleUser { id: string; name: string; username: string }

export function usersWithoutTill(db: Db): TillRoleUser[] {
  return askedAbout(db).map(({ id, name, username }) => ({ id, name, username }));
}

/**
 * The admin's answer. `give` get the Point of sale role: a change of their roles like one made in Users (the same
 * checks, the same line in the log, and it holds from their next request), all of them or none, and only users asked
 * about. `leave` stay as they are and are not asked about again, on any PC (those the admin left without a tick, or
 * all of them with "Don't ask again").
 */
export function answerTillRole(db: Db, answer: { give: readonly string[]; leave: readonly string[] }, actor: Actor): void {
  transaction(db, () => {
    const asked = askedAbout(db);
    const chosen = new Set(answer.give);
    const give = asked.filter((u) => chosen.has(u.id));
    // somebody else has answered meanwhile, or one of them is no user this is about: nothing is given
    if (give.length !== chosen.size) throw conflict('till_role_changed');
    for (const u of give) updateUser(db, u.id, { username: u.username, name: u.name, roles: [...u.roles, 'pos'], active: u.active }, actor);
    const stay = asked.filter((u) => !chosen.has(u.id) && answer.leave.includes(u.id));
    if (!stay.length) return;
    writeSetting(db, LEFT_SETTING, JSON.stringify([...leftWithout(db), ...stay.map((u) => u.id)]));
    audit(db, actor.name, 'update', 'settings', LEFT_SETTING, { users: stay.map((u) => u.username) });
  });
}

const ids = z.array(z.string().min(1).max(64)).max(1000);
const answerSchema = z.object({ give: ids, leave: ids }).refine((a) => a.give.length + a.leave.length > 0);

/**
 * An admin's only, as Users is. A company that is view only refuses the answer with every other change (app.ts
 * VIEW_ONLY_ALLOWED does not name it).
 */
export const tillRoleApi: ApiExtension = {
  rules: { 'GET /api/users/till-role': 'admin', 'POST /api/users/till-role': 'admin' },
  routes: (db, { actorOf }) => [
    { method: 'GET', path: '/api/users/till-role', handler: async () => ({ users: usersWithoutTill(db) }) },
    {
      method: 'POST', path: '/api/users/till-role',
      handler: async (req) => {
        const body = answerSchema.safeParse(req.body);
        if (!body.success) throw invalid(body.error.issues.map((i) => ({ code: 'schema', path: i.path.join('.'), message: i.message })));
        answerTillRole(db, body.data, actorOf(req));
        return { ok: true };
      }
    }
  ]
};
