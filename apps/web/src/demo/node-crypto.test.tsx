import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import * as shim from './node-crypto.ts';

// The website demo bundles the server with `node:crypto` replaced by node-crypto.ts (vite.config.ts). A name the
// server imports but the stand-in lacks fails `npm run build:demo` (MISSING_EXPORT), and with it the website build.
it('the demo crypto stand-in exports every name the server imports from node:crypto', () => {
  const dir = fileURLToPath(new URL('../../../../packages/server/src/', import.meta.url));
  const needed = new Set<string>();
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
    for (const m of readFileSync(dir + file, 'utf8').matchAll(/import\s*\{([^}]*)\}\s*from\s*'node:crypto'/g)) {
      for (const part of m[1]!.split(',').map((p) => p.trim()).filter((p) => p && !p.startsWith('type '))) needed.add(part.split(/\s+as\s+/)[0]!);
    }
  }
  expect(needed.size).toBeGreaterThan(0);
  expect([...needed].filter((name) => !(name in shim)).sort()).toEqual([]);
});

afterEach(() => {
  vi.doUnmock('node:crypto');
  vi.resetModules();
});

// Most of the stand-in throws when it is called. A file of the server that hashes something while it loads would stop the
// whole demo before its first page, and no other test would see it: they all run on the real node:crypto.
it('every file of the server the demo loads can load with the stand-in', async () => {
  expect(() => shim.createHash()).toThrow('not in the demo');
  vi.resetModules();
  vi.doMock('node:crypto', () => ({ ...shim, default: shim }));
  const server = await import('@qasa/server/browser');
  expect(typeof server.apiRoutes).toBe('function');
}, 60_000);
