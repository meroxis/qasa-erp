import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { attempt } from './components.tsx';
import { ApiError } from './api.ts';
import { makeI18n } from './i18n.ts';

// 2.0.1: some buttons did nothing when the server refused, or blamed the plan whatever the reason was

const here = fileURLToPath(new URL('.', import.meta.url));
const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? files(path) : name.endsWith('.tsx') && !name.endsWith('.test.tsx') ? [path] : [];
});

describe('a button the server refuses', () => {
  it('says why in the user’s words, and does not go on', async () => {
    const i18n = makeI18n('en', 'western', () => {}, () => {});
    const toast = vi.fn();
    const done = vi.fn();
    await attempt(Promise.reject(new ApiError(409, 'action_not_allowed', null)), i18n, toast, done);
    expect(toast).toHaveBeenCalledWith(i18n.t('err_action_not_allowed'));
    await attempt(Promise.reject(new ApiError(403, 'forbidden', null)), i18n, toast, done);
    expect(toast).toHaveBeenLastCalledWith(i18n.t('err_forbidden'));
    expect(done).not.toHaveBeenCalled();
    await attempt(Promise.resolve(), i18n, toast, done);
    expect(done).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledTimes(2);
  });

  it('is never left without an answer: each request a button sends says what to do when it fails', () => {
    const silent: string[] = [];
    for (const path of files(here)) {
      for (const m of readFileSync(path, 'utf8').matchAll(/onClick=\{\(\) => (?:\{[^}]*)?void (?:request|\w+Api\.\w+)\(.*/g)) {
        // .then(done) alone, or nothing at all: a refusal goes nowhere
        if (!/\.catch\(|setError\)|, \(\) =>/.test(m[0])) silent.push(`${path.slice(here.length)}: ${m[0].slice(0, 140)}`);
      }
    }
    expect(silent).toEqual([]);
    // the plan is blamed only where the plan is the reason
    expect(readFileSync(join(here, 'pages/Solar.tsx'), 'utf8')).not.toContain("toast(t('sl_needsPro'))");
  });
});
