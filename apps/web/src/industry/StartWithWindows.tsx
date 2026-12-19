import { useEffect, useState } from 'react';
import { useI18n } from '../i18n.ts';
import { useToast } from '../components.tsx';

/**
 * 2.0.2, Settings → Office network (while it is on, so on the office server PC): "Start Qasa with Windows", so the
 * other PCs never wait for someone to open it. The Windows app's main process does it (startup.ts): the installer's
 * app sets its login item; the Microsoft Store app can only send the person to Windows' Startup apps page, where Windows
 * lets them switch on its startup task. In a browser, or on a PC connected to an office server, nothing shows.
 */
export interface StartupBridge {
  get(): Promise<unknown>;
  set(on: boolean): Promise<unknown>;
  openSettings(): Promise<unknown>;
}

export function startupBridge(): StartupBridge | null {
  if (typeof window === 'undefined') return null;
  const b = (window as unknown as { qasaDesktop?: { startup?: Partial<StartupBridge> } }).qasaDesktop?.startup;
  return b && typeof b.get === 'function' && typeof b.set === 'function' && typeof b.openSettings === 'function' ? (b as StartupBridge) : null;
}

export type StartupView = { store: true } | { store: false; on: boolean };

/** The app's answer, or null when it isn't one (an older app, a PC connected to an office server). */
export function startupOf(answer: unknown): StartupView | null {
  if (!answer || typeof answer !== 'object') return null;
  const a = answer as { store?: unknown; on?: unknown };
  if (a.store === true) return { store: true };
  return a.store === false && typeof a.on === 'boolean' ? { store: false, on: a.on } : null;
}

export function StartWithWindowsView({ view, busy, onChange, onOpen }: { view: StartupView; busy: boolean; onChange(on: boolean): void; onOpen(): void }) {
  const { t } = useI18n();
  return (
    <div className="stack" data-start-with-windows style={{ gap: 8, padding: 12, border: '1px solid var(--line)', borderRadius: 10 }}>
      {view.store ? (
        <>
          <strong>{t('sw_title')}</strong>
          <div className="muted small">{t('sw_help')} {t('sw_store')}</div>
          <div><button type="button" className="btn small" disabled={busy} onClick={onOpen}>{t('sw_openSettings')}</button></div>
        </>
      ) : (
        <>
          <label className="row" style={{ gap: 8 }}>
            <input type="checkbox" checked={view.on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
            <strong>{t('sw_title')}</strong>
          </label>
          <div className="muted small">{t('sw_help')}</div>
        </>
      )}
    </div>
  );
}

export function StartWithWindows() {
  const { t } = useI18n();
  const toast = useToast();
  const [bridge] = useState(startupBridge);
  const [view, setView] = useState<StartupView | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!bridge) return;
    let live = true;
    bridge.get().then((a) => { if (live) setView(startupOf(a)); }, () => {});
    return () => { live = false; };
  }, [bridge]);
  if (!bridge || !view) return null;
  const change = async (on: boolean) => {
    setBusy(true);
    let saved: StartupView | null = null;
    try { saved = startupOf(await bridge.set(on)); } catch { saved = null; }
    setBusy(false);
    if (!saved) { toast(t('s14_closeAskNotSaved')); return; }
    setView(saved);
    toast(t('saved'));
  };
  const open = async () => {
    let opened = false;
    try { opened = (await bridge.openSettings()) === true; } catch { opened = false; }
    if (!opened) toast(t('sw_notOpened'));
  };
  return <StartWithWindowsView view={view} busy={busy} onChange={(on) => void change(on)} onOpen={() => void open()} />;
}
