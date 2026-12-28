import type { OfficeApi, Settings } from './api';
import { LinkError } from './link';
import { recall, remember } from './office-cache';

/**
 * The safe a sale's or a receipt's money goes on. It is the company's, as on the PC; someone limited to a branch is
 * refused it there ("outside your branches"), so for them it is the first safe of their own (never a bank), by the PC's
 * rule (ownSafe, apps/web/src/industry/quick-voucher.ts). The office names only the safes a person may use.
 */
export function ownSafe(accounts: readonly { code: string }[], main: string): string {
  if (accounts.some((a) => a.code === main)) return main;
  return accounts.find((a) => a.code.startsWith('18') && !a.code.startsWith('183'))?.code ?? main;
}

const TERMS = 'selling.terms';

/** What a sale or a receipt is written with: the safe its money goes on, and the dollar's rate. */
export interface Terms { cash: string; rateX100: number }
/**
 * Not read yet since the app was opened, and the office can't be reached: written as nothing, and filled in when it is
 * sent (fillTerms). A guess would be the company's safe, which someone limited to a branch is refused for good, or an
 * old rate.
 */
const UNKNOWN: Terms = { cash: '', rateX100: 0 };

/** The safe and the rate as read last from this office. */
export const lastTerms = (): Terms => recall<Terms>(TERMS) ?? UNKNOWN;

/**
 * The settings a sale or a receipt is written with, and its safe. The safes are asked for only by someone limited to a
 * branch who sees the figures: a phone link gives them to nobody else (from 2.1 on it names a salesperson's own safe in
 * the settings). Without that list it is as for everyone: the safe the settings name. Without the settings: as read last.
 */
export async function sellingTerms(api: Pick<OfficeApi, 'settings' | 'moneyAccounts'>, limited: boolean, figures: boolean): Promise<Terms & { settings: Settings | null }> {
  const [settings, accounts] = await Promise.all([
    api.settings().catch((): Settings | null => null),
    limited && figures ? api.moneyAccounts().catch(() => []) : []
  ]);
  if (!settings) return { settings, ...lastTerms() };
  const terms: Terms = { cash: ownSafe(accounts, settings.postingAccounts.cash), rateX100: settings.defaultRateX100 };
  remember(TERMS, terms);
  return { settings, ...terms };
}

type Money = { cashAccountCode?: unknown; currency?: unknown; rateX100?: unknown };
const isMoney = (body: unknown): body is Money => !!body && typeof body === 'object';
/** A sale or a receipt written before the safe or the rate was known. */
export const lacksTerms = (body: unknown): boolean => isMoney(body) && (body.cashAccountCode === '' || (body.currency === 'USD' && body.rateX100 === 0));

/** The same, with the safe and the rate the office names now; it waits on while the office doesn't say. */
export function fillTerms(body: unknown, terms: Terms): unknown {
  if (!lacksTerms(body)) return body;
  const b = body as Money;
  const [safe, rate] = [b.cashAccountCode === '', b.currency === 'USD' && b.rateX100 === 0];
  if ((safe && !terms.cash) || (rate && !terms.rateX100)) throw new LinkError('closed');
  return { ...b, ...(safe ? { cashAccountCode: terms.cash } : {}), ...(rate ? { rateX100: terms.rateX100 } : {}) };
}

/**
 * A sale or a receipt the office refused as outside the person's branches, sent again: on the safe it names now, not
 * the one it was refused (theirs may have been changed at the office). Refused, nothing was made: it is a new request.
 */
export const askSafeAgain = (item: { kind: string; error?: string | undefined; body: unknown }): unknown =>
  ((item.kind === 'sale' || item.kind === 'receipt') && item.error === 'branch_forbidden' && isMoney(item.body) && item.body.cashAccountCode ? { ...item.body, cashAccountCode: '' } : undefined);
