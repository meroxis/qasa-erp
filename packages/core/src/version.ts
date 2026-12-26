/** The Qasa ERP version the app shows. Kept equal to apps/desktop/package.json, which names the installer and the release tag. */
export const APP_VERSION = '2.1.0-beta.1';

/** A version as the app names it: 1.4.2, or a beta such as 1.5.0-beta.1. */
const VERSION = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})(?:-([0-9A-Za-z.]{1,32}))?$/;

/** Whether a value read from elsewhere (an update file, an older copy, a user agent) is a version at all. */
export function isVersion(value: unknown): value is string {
  return typeof value === 'string' && VERSION.test(value);
}

/**
 * Orders two versions as releases do: 1.4.9 before 1.4.10, and a beta before its release (1.5.0-beta.2 before 1.5.0).
 * Something that is no version orders as equal: ask isVersion first where that would matter.
 */
export function compareVersions(a: string, b: string): number {
  const x = VERSION.exec(a);
  const y = VERSION.exec(b);
  if (!x || !y) return 0;
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i]) - Number(y[i]);
    if (d !== 0) return d;
  }
  const p = x[4]?.split('.') ?? [];
  const q = y[4]?.split('.') ?? [];
  // a release comes after its betas
  if (!p.length || !q.length) return q.length - p.length;
  for (let i = 0; i < Math.min(p.length, q.length); i++) {
    const s = p[i]!;
    const t = q[i]!;
    if (s === t) continue;
    const sNum = /^\d+$/.test(s);
    const tNum = /^\d+$/.test(t);
    if (sNum && tNum) {
      const d = Number(s) - Number(t);
      if (d !== 0) return d;
      continue;
    }
    if (sNum !== tNum) return sNum ? -1 : 1;
    return s < t ? -1 : 1;
  }
  return p.length - q.length;
}
