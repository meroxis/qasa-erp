import type { OfficeApi, Settings } from './api';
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

const SAFE = 'own.safe';

/** The safe of someone limited to a branch as read last, for when the office can't be reached; else the usual one. */
export const lastSafe = (): string => recall<string>(SAFE) ?? '1811';

/**
 * The settings a sale or a receipt is written with, and its safe. The safes are asked for only by someone limited to a
 * branch who sees the figures: a phone link gives them to nobody else (from 2.1 on it names a salesperson's own safe in
 * the settings). Without an answer it is as for everyone: the safe the settings name.
 */
export async function sellingTerms(api: Pick<OfficeApi, 'settings' | 'moneyAccounts'>, limited: boolean, figures: boolean): Promise<{ settings: Settings | null; cash: string }> {
  const [settings, accounts] = await Promise.all([
    api.settings().catch((): Settings | null => null),
    limited && figures ? api.moneyAccounts().catch(() => []) : []
  ]);
  if (!settings) return { settings, cash: ownSafe(accounts, lastSafe()) };
  const cash = ownSafe(accounts, settings.postingAccounts.cash);
  remember(SAFE, limited ? cash : null);
  return { settings, cash };
}
