import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { STARTUP_SETTINGS_URL, startupHandlers, type StartupDeps } from './startup.ts';

const page = { from: 'app' };
const deps = (over: Partial<StartupDeps> = {}) => {
  let on = false;
  const d: StartupDeps = {
    fromAppPage: (e) => e === page, remote: () => false, store: false,
    getLoginItem: () => ({ openAtLogin: on }), setLoginItem: vi.fn((v: boolean) => { on = v; }),
    openExternal: vi.fn(async () => {}), log: () => {}, ...over
  };
  return d;
};

describe('Start Qasa with Windows', () => {
  it('in the installer\'s app, turns the login item on and off, from the app window only, with true or false only', () => {
    const d = deps();
    const h = startupHandlers(d);
    expect(h.get(page)).toEqual({ store: false, on: false });
    expect(h.set(page, true)).toEqual({ store: false, on: true });
    expect(h.set(page, 'yes')).toBeNull();
    expect(h.set({ from: 'elsewhere' }, false)).toBeNull();
    expect(h.get({ from: 'elsewhere' })).toBeNull();
    expect(d.setLoginItem).toHaveBeenCalledTimes(1);
  });

  it('in the Store app (MSIX), never sets a login item: it opens Windows\' Startup apps page only', async () => {
    const d = deps({ store: true });
    const h = startupHandlers(d);
    expect(h.get(page)).toEqual({ store: true, on: null });
    expect(h.set(page, true)).toBeNull();
    expect(d.setLoginItem).not.toHaveBeenCalled();
    expect(await h.openSettings(page)).toBe(true);
    expect(d.openExternal).toHaveBeenCalledWith('ms-settings:startupapps');
    expect(STARTUP_SETTINGS_URL).toBe('ms-settings:startupapps');
    expect(await h.openSettings({ from: 'elsewhere' })).toBe(false);
    expect(await startupHandlers(deps({ store: true, openExternal: async () => { throw new Error('no'); } })).openSettings(page)).toBe(false);
  });

  it('shows nothing on a PC connected to an office server', async () => {
    const h = startupHandlers(deps({ remote: () => true }));
    expect(h.get(page)).toBeNull();
    expect(h.set(page, true)).toBeNull();
    expect(await startupHandlers(deps({ remote: () => true, store: true })).openSettings(page)).toBe(false);
  });

  it('declares the startup task in the Store package, off at first, in the namespace the manifest already has', () => {
    const xml = readFileSync(new URL('../build/appxmanifest.xml', import.meta.url), 'utf8');
    expect(xml).toContain('xmlns:desktop="http://schemas.microsoft.com/appx/manifest/desktop/windows10"');
    expect(xml).toContain('<desktop:Extension Category="windows.startupTask" Executable="${executable}" EntryPoint="Windows.FullTrustApplication">');
    expect(xml).toContain('<desktop:StartupTask TaskId="QasaERPStartup" Enabled="false" DisplayName="${displayName}" />');
    // one Extensions element: electron-builder's own placeholder is gone (it would make a second one)
    expect(xml.match(/<Extensions>/g)).toHaveLength(1);
    expect(xml).not.toMatch(/\$\{extensions\}/);
    // every placeholder is one electron-builder fills in (it stops at any other)
    const known = new Set(['identityName', 'arch', 'publisher', 'version', 'displayName', 'publisherDisplayName', 'description', 'logo', 'resourceLanguages', 'minVersion', 'maxVersionTested', 'applicationId', 'executable', 'backgroundColor', 'square150x150Logo', 'square44x44Logo', 'lockScreen', 'defaultTile', 'splashScreen', 'capabilities', 'extensions']);
    for (const m of xml.matchAll(/\$\{([a-zA-Z0-9]+)\}/g)) expect(known.has(m[1]!), m[1]).toBe(true);
  });

  it('is wired in the main process and the preload with the app page check', () => {
    const main = readFileSync(new URL('./main.ts', import.meta.url), 'utf8');
    expect(main).toContain("store: FROM_STORE,");
    expect(main).toContain("fromAppPage: (event) => invokedByAppPage(event as Electron.IpcMainInvokeEvent),");
    const preload = readFileSync(new URL('./app-preload.ts', import.meta.url), 'utf8');
    expect(preload).toContain("set: (on: boolean) => ipcRenderer.invoke('app:startup:set', on === true)");
  });
});
