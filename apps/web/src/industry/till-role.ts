import { request, requestQuietly } from '../api.ts';
import { canSwitchCompanies, companiesApi } from './companies-api.ts';
import { sellingPage } from '../selling-pages.ts';

/**
 * Cashiers who can't sell since an update (packages/server till-role.ts says who and why): what the page asks and
 * answers, and when the window opens. No screen here (TillRole.tsx).
 */
export interface TillRoleUser { id: string; name: string; username: string }

/** The admin's answer: who gets the Point of sale role, and who stays without it and is not asked about again. */
export interface TillRoleAnswer { give: string[]; leave: string[] }

export const tillRoleApi = {
  /** in the background: no busy bar for it */
  users: () => requestQuietly<{ users: TillRoleUser[] }>('GET', '/api/users/till-role'),
  answer: (body: TillRoleAnswer) => request<{ ok: true }>('POST', '/api/users/till-role', body)
};

/**
 * Who to ask about, or nobody: an office server from before 2.0.3 does not know the question (404), and in a company
 * past the plan's company limit the answer would be refused. No error is shown for a question nobody asked for.
 */
export async function askTillRole(): Promise<TillRoleUser[]> {
  try {
    const { users } = await tillRoleApi.users();
    if (!Array.isArray(users) || !users.length) return [];
    // (a server that can't say it is no reason to leave the question out)
    const viewOnly = canSwitchCompanies() && (await companiesApi.state().catch(() => ({ viewOnly: false }))).viewOnly;
    return viewOnly ? [] : users;
  } catch {
    return [];
  }
}

/**
 * Whether the window opens over the page that just opened: somebody to ask about, in a company that takes changes, not
 * on a day "Not now" was pressed for these same people. Never on the till, where it would stand in the way of a sale,
 * and not on Users: that page holds the roles as it read them, and its next save would take the till away again.
 */
export function tillRoleDue(users: readonly TillRoleUser[], o: { page: string; today: string; viewOnly: boolean; later: Later | null }): boolean {
  if (!users.length || o.viewOnly || sellingPage(o.page) || o.page === 'users') return false;
  return o.later?.day !== o.today || users.some((u) => !o.later!.ids.includes(u.id));
}

/** "Not now": the day it was pressed and who was asked about. Kept on this PC: the admin at another one was not asked. */
export interface Later { day: string; ids: string[] }
const LATER_KEY = 'qasa.tillRole.later';
/** kept here too: where nothing can be stored the window still stays away for the day */
let laterHere: Later | null = null;

export function tillRoleLater(): Later | null {
  if (laterHere) return laterHere;
  try {
    const kept = JSON.parse(localStorage.getItem(LATER_KEY) ?? 'null') as Partial<Later> | null;
    return typeof kept?.day === 'string' && Array.isArray(kept.ids) ? { day: kept.day, ids: kept.ids } : null;
  } catch {
    return null;
  }
}

export function noteTillRoleLater(later: Later): void {
  laterHere = later;
  try { localStorage.setItem(LATER_KEY, JSON.stringify(later)); } catch { /* laterHere holds it until the app closes */ }
}
