import type { Answer } from './link';

/**
 * The office's answers as the API calls read them: a refusal becomes an OfficeError (its status, code and details, for
 * the screens to explain), and what goes into a path is checked first. api.ts and the calls of phone app 1.1 (owner/api.ts)
 * share them from here, so neither imports the other.
 */

/** A refusal from the office (status and its error code), for the screens to explain. */
export class OfficeError extends Error {
  constructor(readonly status: number, readonly code: string, readonly details: unknown) {
    super(code);
  }
}

export function ok<T>(answer: Answer<T>): T {
  if (answer.s >= 200 && answer.s < 300) return answer.b;
  const body = answer.b as { error?: string; details?: unknown } | null;
  throw new OfficeError(answer.s, body?.error ?? 'error', body?.details ?? null);
}

/** The office is still making the first try of a change sent again with its key: not refused, and maybe done in a moment. */
export const stillMaking = (e: unknown): boolean => e instanceof OfficeError && e.status === 409 && e.code === 'in_progress';

/** A change with its key, asked about again with the same key while the office is still making its first try. */
export async function waitedOut<T>(send: () => Promise<T>, waitMs = 1500, tries = 8): Promise<T> {
  for (let left = tries; ; left--) {
    try {
      return await send();
    } catch (e) {
      if (!stillMaking(e) || left <= 1) throw e;
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
}

export const q = (params: Record<string, string>) => '?' + Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');

/** Ids from the office go into paths only as they are: letters, digits, dashes, underscores. */
export const safeId = (id: string) => {
  if (!/^[\w-]{1,64}$/.test(id)) throw new OfficeError(400, 'validation', null);
  return id;
};

/** The office said no: nothing was done. Anything else (no answer, an office in trouble or still at it) may have been. */
export const refused = (e: unknown): boolean => e instanceof OfficeError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429 && !stillMaking(e);
