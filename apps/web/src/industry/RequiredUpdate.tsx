import { useEffect, useRef, useState, type ReactNode } from 'react';
import { todayIso, type Lang } from '@qasa/core';
import { Modal } from '../components.tsx';
import { useI18n } from '../i18n.ts';
import { outboxCounts, useOutbox } from './OutboxBanner.tsx';
import { sellingPage } from '../selling-pages.ts';
import {
  desktopUpdates, firmUpdate, noteUpdateWindowShown, upd, updateWindowDue, updateWindowShownOn, useInstall, useUpdatesAsked, type FirmUpdate
} from './updates.ts';

/**
 * A copy that has to be updated (updates.ts firmUpdate says which): the bar without "Later", and a window once a day.
 * Neither stops anything: the PC sells and works as before, and nothing restarts without the person's click.
 */

/** The sales and receipts kept on this PC until the office server can be reached (none on any other PC). */
function useWaiting(): number {
  const state = useOutbox();
  return state ? outboxCounts(state).waiting : 0;
}

/** What this PC has, and what to do now. Restarting and the Store's page wait until what is kept here has been sent. */
function sentences(lang: Lang, firm: FirmUpdate, waiting: number): string[] {
  const now = firm.step === 'restart' ? upd(lang, 'up_ready', { v: firm.version })
    : firm.step === 'downloading' ? upd(lang, 'up_available', { v: firm.version })
      : firm.step === 'store' ? upd(lang, 'up_firmStore')
        : firm.step === 'reopen' ? upd(lang, 'up_firmReopen')
          : firm.failed ? upd(lang, 'up_failed') : '';
  const wait = waiting > 0 && (firm.step === 'restart' || firm.step === 'store');
  return [upd(lang, 'up_firm', { c: firm.current }), wait && firm.step === 'store' ? '' : now, wait ? upd(lang, 'up_firmWaiting') : ''].filter(Boolean);
}

/** The bar. On the till (and a restaurant's tables and kitchen) it is only the words: nothing there may close the app under a sale. */
export function RequiredUpdateBar({ firm, page }: { firm: FirmUpdate; page: string }) {
  const { lang } = useI18n();
  const waiting = useWaiting();
  const { installing, install } = useInstall();
  const act = !sellingPage(page);
  return (
    <div className="alert warn no-print" role="status" style={{ margin: 0, borderRadius: 0, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
      <span style={{ flex: 1 }}>{installing ? upd(lang, 'up_restarting') : sentences(lang, firm, waiting).join(' ')}</span>
      {act && firm.step === 'downloading' && firm.percent !== null && <span className="ltr">{firm.percent}%</span>}
      {act && firm.step === 'restart' && waiting === 0 && <button type="button" className="btn small primary" disabled={installing} onClick={() => void install()}>{upd(lang, 'up_restart')}</button>}
      {act && firm.step === 'store' && waiting === 0 && <button type="button" className="btn small primary" onClick={() => desktopUpdates()?.openStore()}>{upd(lang, 'up_openStore')}</button>}
      {act && (firm.step === 'check' || firm.step === 'checking') && (
        <button type="button" className="btn small" disabled={firm.step === 'checking'} onClick={() => { desktopUpdates()?.check().catch(() => undefined); }}>
          {upd(lang, firm.step === 'checking' ? 'up_checking' : 'up_checkNow')}
        </button>
      )}
    </div>
  );
}

/** What this page has had: the window open on it, the window closed on it, or no window of this kind. */
type Turn = { route: string; is: 'open' | 'had' | 'free' };

/**
 * The window (updates.ts updateWindowDue decides when): it opens as a page opens and never over one in use. `ready`: no
 * other window of the app's start is open or about to be, and it is known what waits on this PC to be sent. `children`
 * is the window that comes after this one, told whether the page is free for it: never both on one page.
 */
export function RequiredUpdatePopup({ page, route, ready, children }: { page: string; route: string; ready: boolean; children(free: boolean): ReactNode }) {
  const updates = useUpdatesAsked();
  const firm = firmUpdate(updates);
  const waiting = useWaiting();
  const [turn, setTurn] = useState<Turn | null>(null);
  const known = ready && updates.asked;
  useEffect(() => {
    if (!known) return;
    const due = updateWindowDue(firm, { page, waiting, today: todayIso(), shownOn: updateWindowShownOn() });
    setTurn((was) => (was?.route === route && was.is === 'had' ? was : { route, is: due ? 'open' : 'free' }));
    // as a page opens, or once the app has started; not when a download ends under a page in use
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [known, route]);
  const here = known && turn?.route === route ? turn.is : null;
  // noted as shown when somebody closes it, not when it opens: a window the app moved on from was not read
  const close = () => { noteUpdateWindowShown(todayIso()); setTurn({ route, is: 'had' }); };
  return (
    <>
      {here === 'open' && firm && waiting === 0 && <RequiredUpdateWindow firm={firm} onClose={close} />}
      {children(here === 'free')}
    </>
  );
}

/** Windows' own time for a double click. */
const NOT_MEANT_MS = 500;

export function RequiredUpdateWindow({ firm, onClose }: { firm: FirmUpdate; onClose(): void }) {
  const { lang } = useI18n();
  const { installing, install } = useInstall();
  const box = useRef<HTMLDivElement>(null);
  const openedAt = useRef(performance.now());
  // as the registration's window (FreeRegistration.tsx): it takes the keyboard, on no button (a barcode reader's Enter
  // must not press one), holds it while it is open, and gives it back to the page afterwards
  useEffect(() => {
    let back = document.activeElement;
    const hold = (e: FocusEvent) => {
      if (!(e.target instanceof HTMLElement) || box.current?.closest('.modal')?.contains(e.target)) return;
      back = e.target;
      box.current?.focus();
    };
    box.current?.focus();
    document.addEventListener('focusin', hold);
    return () => {
      document.removeEventListener('focusin', hold);
      if (back instanceof HTMLElement && back.isConnected) back.focus();
    };
  }, []);
  // the second click of a double click on what was here before presses nothing
  const meant = (then: () => void) => () => { if (performance.now() - openedAt.current >= NOT_MEANT_MS) then(); };
  const store = firm.step === 'store';
  const go = store
    ? () => { desktopUpdates()?.openStore(); onClose(); }
    // it answers only when the update waits after all (other PCs are at work): the bar stays, the window goes
    : () => { void install().then(onClose); };
  return (
    <Modal title={upd(lang, 'up_firmTitle')} onClose={onClose} stay>
      <div className="stack" ref={box} tabIndex={-1} style={{ outline: 'none' }}>
        {installing ? <p role="status" style={{ margin: 0 }}>{upd(lang, 'up_restarting')}</p> : (
          <>
            <p style={{ margin: 0 }}>{sentences(lang, firm, 0).join(' ')}</p>
            <p style={{ margin: 0 }}>{upd(lang, 'up_firmQuiet')}</p>
          </>
        )}
        <div className="row">
          <button type="button" className="btn primary" disabled={installing} onClick={meant(go)}>{upd(lang, store ? 'up_openStore' : 'up_restart')}</button>
          <button type="button" className="btn ghost" disabled={installing} onClick={meant(onClose)} title={store ? undefined : upd(lang, 'up_laterHelp')}>{upd(lang, 'up_later')}</button>
        </div>
      </div>
    </Modal>
  );
}
