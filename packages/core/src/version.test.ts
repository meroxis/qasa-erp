import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { APP_VERSION, compareVersions, isVersion } from './version.ts';

describe('version', () => {
  it('matches the Windows app, which names the installer and the release tag', () => {
    const desktop = JSON.parse(readFileSync(new URL('../../../apps/desktop/package.json', import.meta.url), 'utf8')) as { version: string };
    expect(APP_VERSION).toBe(desktop.version);
  });

  it('orders versions as releases do, a beta before its release', () => {
    expect(compareVersions('1.4.9', '1.4.10')).toBeLessThan(0);
    expect(compareVersions('2.0.0', '1.99.99')).toBeGreaterThan(0);
    expect(compareVersions('2.0.0-beta.6', '2.0.0')).toBeLessThan(0);
    expect(compareVersions('2.0.0-beta.10', '2.0.0-beta.2')).toBeGreaterThan(0);
    expect(compareVersions('2.0.0-beta.1', '1.6.0')).toBeGreaterThan(0);
    expect(compareVersions('2.0.3', '2.0.3')).toBe(0);
    // no version: never before or after one
    expect(compareVersions('new', '2.0.3')).toBe(0);
  });

  it('knows a version from anything else', () => {
    for (const good of ['0.1.5', '2.0.3', '2.0.0-beta.6']) expect(isVersion(good), good).toBe(true);
    for (const bad of ['', '2', '2.0', 'v2.0.3', '2.0.3 ', '2.0.3\n', '2.0.3; rm', '<b>x', '99999.0.0', 2, null, undefined, {}]) expect(isVersion(bad), String(bad)).toBe(false);
  });
});
