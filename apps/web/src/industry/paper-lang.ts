import { useSyncExternalStore } from 'react';
import { isLang, type Lang } from '@qasa/core';

/**
 * 2.0.2: the language a customer's paper prints in (an invoice, a till receipt, and the PDF made from them for WhatsApp).
 * A customer with a saved language (Customers → Language for WhatsApp messages) gets the paper in that language, whoever
 * is at the PC; a customer with none, or a sale with no customer, gets the screen's language as before. While the
 * WhatsApp dialog is open, the language picked there wins, so the PDF and the message read in the same language.
 */

let picked: Lang | null = null;
const listeners = new Set<() => void>();

/** The language picked for the paper while a send dialog is open; null gives the paper back its own language. */
export function choosePaperLang(lang: Lang | null): void {
  const next = lang && isLang(lang) ? lang : null;
  if (picked === next) return;
  picked = next;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/** The language picked in an open send dialog, or null. */
export function usePaperLangChoice(): Lang | null {
  return useSyncExternalStore(subscribe, () => picked, () => picked);
}

/** The paper's language: the one picked for this print, else the customer's saved language, else the screen's. */
export function paperLangFor(customer: Lang | null | undefined, screen: Lang, choice: Lang | null = null): Lang {
  if (choice && isLang(choice)) return choice;
  if (customer && isLang(customer)) return customer;
  return screen;
}
