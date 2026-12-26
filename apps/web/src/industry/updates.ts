import { useEffect, useState } from 'react';
import { compareVersions, isVersion, LANGS, type Lang } from '@qasa/core';
import { UPD_TEXT } from '../i18n/updates.ts';
import { sellingPage } from '../selling-pages.ts';

/** What the Windows app reports (apps/desktop/src/updates-logic.ts UpdateState). */
export interface UpdateState {
  current: string;
  fromStore: boolean;
  development: boolean;
  channel: 'stable' | 'beta';
  status: 'idle' | 'checking' | 'none' | 'downloading' | 'ready' | 'error';
  version: string | null;
  percent: number | null;
  notes: string | null;
  lastChecked: string | null;
  error: string | null;
  /** the version found asks every copy as old as this one to update; a Windows app from before 2.0.3 never says so */
  required?: boolean;
}

/** The Windows app's updates API (app-preload.ts); absent in a browser and on the website demo. */
export interface DesktopUpdates {
  get(): Promise<UpdateState | null>;
  check(): Promise<UpdateState | null>;
  install(): Promise<UpdateState | null>;
  setChannel(channel: 'stable' | 'beta'): Promise<UpdateState | null>;
  openStore(): void;
  onState(listener: (state: UpdateState) => void): () => void;
}

export const desktopUpdates = (): DesktopUpdates | null =>
  (window as unknown as { qasaUpdates?: DesktopUpdates }).qasaUpdates ?? null;

/** The update state, kept live from the app's messages; null outside the Windows app. */
export function useUpdates(): UpdateState | null {
  return useUpdatesAsked().state;
}

/** The same, with whether the Windows app has answered (true at once where there is nobody to ask). */
export function useUpdatesAsked(): { state: UpdateState | null; asked: boolean } {
  const [state, setState] = useState<UpdateState | null>(null);
  const [asked, setAsked] = useState(() => desktopUpdates() === null);
  useEffect(() => {
    const api = desktopUpdates();
    if (!api) return;
    let live = true;
    api.get().then((s) => { if (live && s) setState(s); }).catch(() => undefined).finally(() => { if (live) setAsked(true); });
    const off = api.onState((s) => { if (live) setState(s); });
    return () => { live = false; off(); };
  }, []);
  return { state, asked };
}

/**
 * "Restart to update". The Windows app answers when it installs nothing after all (the person let the other PCs on
 * this company file finish first), so the button works again.
 */
export function useInstall(): { installing: boolean; install(): Promise<void> } {
  const [installing, setInstalling] = useState(false);
  const install = async () => {
    setInstalling(true);
    try { await desktopUpdates()?.install(); } catch { /* the same: nothing was installed */ }
    setInstalling(false);
  };
  return { installing, install };
}

// ——— 2.0.3: a copy that has to be updated (RequiredUpdate.tsx) ———

/**
 * A PC connected to an office server runs the server's pages in its own Windows app, which can be much older. From this
 * version on that app is new enough; below it the bar is firm. A fixed version, one the Microsoft Store has too.
 */
export const OLDEST_SUPPORTED_SHELL = '2.0.0';

/** What helps now: restart, wait for the download or the check, check, the Store's page, or close and open the app. */
export type FirmStep = 'restart' | 'downloading' | 'checking' | 'check' | 'store' | 'reopen';
export interface FirmUpdate {
  /** the version this PC has */
  current: string;
  step: FirmStep;
  /** the version found, with 'restart' and 'downloading' */
  version: string;
  percent: number | null;
  /** the last check or download failed */
  failed: boolean;
}

/**
 * Whether this PC's copy has to be updated, and what helps now; null for every other copy. Two reasons: the release
 * found asks for it (state.required; never a Store copy, the Store updates those), or the Windows app is from before
 * 2.0.0. The apps 0.1.5 to 0.1.8 tell the page nothing about updates: their version is in the user agent
 * ("QasaERP/0.1.8"), and closing them is what installs an update they have downloaded.
 */
export function firmUpdate(
  { state, asked }: { state: UpdateState | null; asked: boolean },
  userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent
): FirmUpdate | null {
  const old = (version: string) => compareVersions(version, OLDEST_SUPPORTED_SHELL) < 0;
  if (!state) {
    const current = asked ? /\bQasaERP\/(\S+)/.exec(userAgent)?.[1] : undefined;
    return isVersion(current) && old(current) ? { current, step: 'reopen', version: '', percent: null, failed: false } : null;
  }
  if (!isVersion(state.current)) return null;
  if (!old(state.current) && (state.required !== true || state.fromStore)) return null;
  const step = state.fromStore ? 'store'
    : state.status === 'ready' ? 'restart'
      : state.status === 'downloading' || state.status === 'checking' ? state.status
        : 'check';
  return { current: state.current, step, version: state.version ?? '', percent: state.percent, failed: state.status === 'error' };
}

/**
 * Whether the window opens as well, over the page that just opened: once a day, and only when the person can do it now
 * (the update is ready, or it waits in the Store). Never on the till, nor while sales wait on this PC to be sent.
 */
export function updateWindowDue(firm: FirmUpdate | null, o: { page: string; waiting: number; today: string; shownOn: string | null }): boolean {
  return !!firm && (firm.step === 'restart' || firm.step === 'store') && !sellingPage(o.page) && o.waiting === 0 && o.shownOn !== o.today;
}

const WINDOW_KEY = 'qasa.updateWindow';
/** kept here too: where nothing can be stored the window still opens once a day, not on every page */
let windowDay: string | null = null;
/** The last day somebody saw the window and closed it on this PC, or null when nobody did. */
export function updateWindowShownOn(): string | null {
  if (windowDay !== null) return windowDay;
  try { return localStorage.getItem(WINDOW_KEY); } catch { return null; }
}
export function noteUpdateWindowShown(day: string): void {
  windowDay = day;
  try { localStorage.setItem(WINDOW_KEY, day); } catch { /* windowDay holds it until the app closes */ }
}

export type UpdKey = keyof typeof UPD_TEXT;

/** The texts in the person's language (these keys live in i18n/updates.ts). */
export function upd(lang: Lang, key: UpdKey, vars: Record<string, string | number> = {}): string {
  const text = UPD_TEXT[key][Math.max(0, LANGS.indexOf(lang))] as string;
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}
