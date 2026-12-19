/**
 * 2.0.2: Settings → Office network → "Start Qasa with Windows", for the office server PC, so the other PCs never wait
 * for someone to open it. The Microsoft Store app (MSIX) can't set itself to start: Windows only lets the person switch
 * on the startup task the package declares (build/appxmanifest.xml, TaskId QasaERPStartup, off at first), so there the
 * setting opens Windows' Startup apps page with a word on what to do. The installer's app uses Electron's login item.
 * Only the app window's own page may ask, never on a PC connected to an office server, and only true or false crosses.
 */
export const STARTUP_SETTINGS_URL = 'ms-settings:startupapps';

export interface StartupDeps {
  fromAppPage(event: unknown): boolean;
  /** a PC connected to an office server: no books here, nothing to start */
  remote(): boolean;
  /** the Microsoft Store app (process.windowsStore) */
  store: boolean;
  getLoginItem(): { openAtLogin: boolean };
  setLoginItem(on: boolean): void;
  openExternal(url: string): Promise<void>;
  log(...args: unknown[]): void;
}

/** What the setting shows: in the Store app, the way to Windows' page; otherwise whether it is on. */
export type StartupState = { store: true; on: null } | { store: false; on: boolean };

export function startupHandlers(deps: StartupDeps) {
  const allowed = (event: unknown) => deps.fromAppPage(event) && !deps.remote();
  const state = (): StartupState => (deps.store ? { store: true, on: null } : { store: false, on: deps.getLoginItem().openAtLogin === true });
  return {
    get(event: unknown): StartupState | null {
      if (!allowed(event)) return null;
      try { return state(); } catch (error) { deps.log('could not read the start with Windows setting:', error); return null; }
    },
    set(event: unknown, on: unknown): StartupState | null {
      if (!allowed(event) || deps.store || typeof on !== 'boolean') return null;
      try {
        deps.setLoginItem(on);
      } catch (error) {
        deps.log('could not save the start with Windows setting:', error);
        return null;
      }
      deps.log(`start with Windows: ${on ? 'on' : 'off'}`);
      return state();
    },
    async openSettings(event: unknown): Promise<boolean> {
      if (!allowed(event) || !deps.store) return false;
      try {
        await deps.openExternal(STARTUP_SETTINGS_URL);
        return true;
      } catch (error) {
        deps.log('could not open the Startup apps page:', error);
        return false;
      }
    }
  };
}
