import { OfficeError } from './answers';
import type { Key } from './i18n';
import { LinkError } from './link';
import { OWNER_ERRORS } from './owner/errors';
import type { Me } from './roles';
import { STAFF_ERRORS } from './staff/errors';

/**
 * The office's and the link's refusals, in the user's language (never a raw message with someone's data in it). An
 * office error code, or the code of a detail of a 400 validation answer (the first one with a text), names its text;
 * the details' values fill it in (a period, a line, a number of days).
 */

export type Translate = (k: Key, v?: Record<string, string | number>) => string;

/**
 * The text of an office refusal: a key, or a key with the values it takes from the refusal's details (`vars`; null when
 * the details lack them: the text is then not used, rather than shown with a gap).
 */
export type ErrorText = Key | { key: Key; vars?: ((details: Record<string, unknown>) => Record<string, string | number> | null) | undefined };

export const BASE_ERRORS: Record<string, ErrorText> = {
  plan_limit: 'planLimit',
  // an entry, an invoice or an order someone else deleted or finished meanwhile
  not_found: 'gone',
  // (a change that waited keeps the refusal's code only)
  forbidden: 'forbidden',
  // an answer too big for one message (phone link 1.1): the office says so instead of dropping the link
  answer_too_large: 'tooLarge',
  // a change sent again while its first try is still being made
  in_progress: 'stillMaking'
};

/** Every refusal the app explains: its own, and phone app 1.1's for the owner and the managers and for the staff. */
export const ERRORS: Record<string, ErrorText> = { ...BASE_ERRORS, ...OWNER_ERRORS, ...STAFF_ERRORS };

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The text for a code (with its details' values), or null when there is none. */
function textOf(t: Translate, code: string, details: Record<string, unknown> | null): string | null {
  const text = Object.prototype.hasOwnProperty.call(ERRORS, code) ? ERRORS[code] : undefined;
  if (!text) return null;
  if (typeof text === 'string') return t(text);
  if (!text.vars) return t(text.key);
  const vars = details ? text.vars(details) : null;
  return vars ? t(text.key, vars) : null;
}

/**
 * `me`: who the phone acts as, as the office said, for a refusal of the phone link (403 with details.phone): an office
 * that tells what its phone link offers (me.phoneLink) refused it on purpose; an office that tells nothing (before phone
 * app 1.1) may be too old for it.
 */
export function explainWith(t: Translate, error: unknown, me: Me | null = null): string {
  if (error instanceof OfficeError) {
    if (error.code === 'answer_too_large') return t('tooLarge');
    if (error.status === 403 && isRecord(error.details) && error.details.phone === true) return t(me?.phoneLink ? 'phoneRefused' : 'officeOld');
    const own = textOf(t, error.code, isRecord(error.details) ? error.details : null);
    if (own) return own;
    if (error.code === 'validation' && Array.isArray(error.details)) {
      for (const d of error.details) {
        const text = isRecord(d) && typeof d.code === 'string' ? textOf(t, d.code, d) : null;
        if (text) return text;
      }
    }
    if (error.status === 403) return t('forbidden');
    if (error.code === 'validation') return t('validation');
    return `${t('error')} ${error.code}`;
  }
  if (error instanceof LinkError) {
    const map: Partial<Record<LinkError['code'], Key>> = {
      unreachable: 'offline', timeout: 'offline', closed: 'offline', plan_limit: 'planLimit', phone_limit: 'phoneLimit',
      pairing_invalid: 'pairingInvalid', unknown_device: 'unknownDevice', stale: 'stale', tampered: 'tampered', bad_message: 'tampered'
    };
    const k = map[error.code];
    return k ? t(k) : `${t('error')} ${error.code}`;
  }
  return t('loadFailed');
}

/**
 * A refusal about a line of what was sent, with its item's name above it: the list may be gone from the screen by then.
 * `items`: the names in the order of the lines.
 */
export function withItem(text: string, error: unknown, items: readonly string[] | undefined): string {
  const details = error instanceof OfficeError && Array.isArray(error.details) ? error.details : [];
  const line = details.map((d) => (isRecord(d) ? d.line : null)).find((n) => typeof n === 'number');
  const name = typeof line === 'number' ? items?.[line - 1] : undefined;
  return name ? `${name}\n${text}` : text;
}
