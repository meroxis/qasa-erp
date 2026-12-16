/** This PC among those that print a restaurant's kitchen tickets (2.1, kitchen-queue.ts). */

import { newIdempotencyKey } from '../api.ts';

const PC_STORE = 'qasa.kitchen.pc';
const PHONES_STORE = 'qasa.kitchen.phones';
let pcId: string | null = null;

/** This PC's id among those that print kitchen tickets, made once and kept on it. */
export function kitchenPc(): string {
  if (pcId) return pcId;
  let kept: string | null = null;
  try { kept = window.localStorage.getItem(PC_STORE); } catch { /* for this visit only */ }
  pcId = kept && /^[\w-]{8,64}$/.test(kept) ? kept : newIdempotencyKey();
  if (pcId !== kept) { try { window.localStorage.setItem(PC_STORE, pcId); } catch { /* for this visit only */ } }
  return pcId;
}

/** An admin chose this PC to print what phones send (the server has the same choice, and decides). */
export function printsPhones(): boolean {
  try { return window.localStorage.getItem(PHONES_STORE) === '1'; } catch { return false; }
}
export const PHONES_EVENT = 'qasa:kitchen-phones';
export function keepPrintsPhones(on: boolean): void {
  try { if (on) window.localStorage.setItem(PHONES_STORE, '1'); else window.localStorage.removeItem(PHONES_STORE); } catch { /* the server has it */ }
  try { window.dispatchEvent(new Event(PHONES_EVENT)); } catch { /* no page */ }
}
