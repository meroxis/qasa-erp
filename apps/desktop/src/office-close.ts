import { text, type Lang, type TextKey } from './texts.ts';

/**
 * 2.0.2: closing the app on the office server PC while other PCs work on its company file stops their work, so it asks
 * first: "N other PCs are still connected…". The count comes from the server process (the Pro module's office network,
 * ProModule.connectedPcs); anything it can't tell (no module, the network off, no answer in time) counts as none, so a
 * failure never keeps the app from closing.
 */

/** The count as the server process gave it: a whole number from 0, anything else 0. */
export function connectedCount(answer: unknown): number {
  return typeof answer === 'number' && Number.isInteger(answer) && answer > 0 ? Math.min(answer, 10_000) : 0;
}

/** The question's words for n PCs: Arabic has its own forms for one, two, 3 to 10 and 11 on. */
export function stillConnectedKey(n: number): TextKey {
  if (n === 1) return 'officeStillConnected1';
  if (n === 2) return 'officeStillConnected2';
  return n % 100 >= 3 && n % 100 <= 10 ? 'officeStillConnectedFew' : 'officeStillConnectedMany';
}

export function stillConnectedText(lang: Lang, n: number): string {
  return text(lang, stillConnectedKey(n), { n: String(n) });
}

export interface CloseWithOthersDeps {
  /** this PC keeps the books (not a PC connected to an office server) and Windows is not shutting down */
  allowed: boolean;
  count(): Promise<unknown>;
  /** asks; true = close anyway */
  ask(n: number): Promise<boolean>;
}

/** Whether to go on closing: yes when no other PC is at work, or when the person says close anyway. */
export async function confirmCloseWithOthers(deps: CloseWithOthersDeps): Promise<boolean> {
  if (!deps.allowed) return true;
  let n = 0;
  try { n = connectedCount(await deps.count()); } catch { n = 0; }
  return n === 0 ? true : deps.ask(n);
}
