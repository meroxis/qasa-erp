import { useEffect, useMemo, useRef, useState } from 'react';
import { todayIso } from '@qasa/core';
import { ApiError } from '../api.ts';
import { ErrorBox, Modal, useData, useToast } from '../components.tsx';
import { useI18n } from '../i18n.ts';
import { askTillRole, noteTillRoleLater, tillRoleApi, tillRoleDue, tillRoleLater, type TillRoleAnswer, type TillRoleUser } from './till-role.ts';

/** What this page has had: the window open on it, the window closed on it, or no window of this kind. */
type Turn = { route: string; is: 'open' | 'had' | 'free' };

/**
 * An admin is shown which cashiers can't sell since an update, and gives them the till with one press. It opens as a
 * page opens and never over one in use. `ready`: no other window of the app's start is open or about to be.
 * `onOpenChange` says whether another window has to wait: true while this one is on the screen, until it is known that
 * it does not open here, and for the rest of a page it was closed on (never two windows on one page); false otherwise.
 */
export function TillRoleNotice({ admin, page, route, ready, onOpenChange }: { admin: boolean; page: string; route: string; ready: boolean; onOpenChange?(open: boolean): void }) {
  const { plan } = useData();
  // asked once as the app starts, and once more on the first page of a later day in an app that stays open
  const today = useMemo(() => todayIso(), [route]); // eslint-disable-line react-hooks/exhaustive-deps
  const [asked, setAsked] = useState<{ day: string; users: TillRoleUser[] } | null>(null);
  useEffect(() => {
    if (!admin) { setAsked(null); return; }
    let live = true;
    void askTillRole().then((users) => { if (live) setAsked({ day: today, users }); });
    return () => { live = false; };
  }, [admin, today]);

  const [turn, setTurn] = useState<Turn | null>(null);
  const known = ready && asked?.day === today && !!plan;
  useEffect(() => {
    if (!known) return;
    const due = tillRoleDue(asked!.users, { page, today, viewOnly: plan!.freeRegistration?.viewOnly === true, later: tillRoleLater() });
    setTurn((was) => (was?.route === route && was.is === 'had' ? was : { route, is: due ? 'open' : 'free' }));
    // as a page opens, or once the app has started; not when the plan is read again under a page in use
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [known, route]);
  const here = known && turn?.route === route ? turn.is : null;
  const open = here === 'open' && asked!.users.length > 0;

  const taken = admin && here !== 'free';
  useEffect(() => { onOpenChange?.(taken); }, [taken]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null;
  return (
    <TillRoleWindow users={asked!.users}
      onLater={() => { noteTillRoleLater({ day: today, ids: asked!.users.map((u) => u.id) }); setTurn({ route, is: 'had' }); }}
      onDone={() => { setAsked({ day: today, users: [] }); setTurn({ route, is: 'had' }); }}
      onList={(users) => setAsked({ day: today, users })} />
  );
}

/** Windows' own time for a double click. */
const NOT_MEANT_MS = 500;

export function TillRoleWindow({ users, onLater, onDone, onList }: { users: readonly TillRoleUser[]; onLater(): void; onDone(): void; onList(users: TillRoleUser[]): void }) {
  const { t } = useI18n();
  const toast = useToast();
  // all of them are ticked: who is left out is what the admin says
  const [without, setWithout] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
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
  // Escape while the answer is on its way: the window waits for it
  const later = () => { if (!busy) onLater(); };

  const give = users.filter((u) => !without.includes(u.id)).map((u) => u.id);
  async function answer(body: TillRoleAnswer) {
    setBusy(true);
    setError(null);
    try {
      await tillRoleApi.answer(body);
      if (body.give.length) toast(t('trl_given'));
      onDone();
    } catch (e) {
      // somebody answered at another PC, or changed one of them: the list as it is now, or nothing left to ask
      if (e instanceof ApiError && e.code === 'till_role_changed') {
        const now = await askTillRole();
        if (!now.length) { toast(t('trl_answered')); onDone(); return; }
        onList(now);
      }
      setError(e);
      setBusy(false);
    }
  }

  return (
    <Modal title={t('trl_title')} onClose={later} stay>
      <div className="stack" ref={box} tabIndex={-1} style={{ outline: 'none' }}>
        <p style={{ margin: 0 }}>{t('trl_text')}</p>
        <div className="stack" style={{ gap: 8, maxBlockSize: '40vh', overflowY: 'auto' }}>
          {users.map((u) => (
            <label key={u.id} className="role-option">
              <input type="checkbox" checked={!without.includes(u.id)} disabled={busy}
                onChange={(e) => setWithout(e.target.checked ? without.filter((id) => id !== u.id) : [...without, u.id])} />
              <span><strong>{u.name}</strong> <span className="muted small ltr">{u.username}</span></span>
            </label>
          ))}
        </div>
        <p className="muted small" style={{ margin: 0 }}>{t('trl_unticked')}</p>
        <ErrorBox error={error} />
        <div className="row">
          <button type="button" className="btn primary" disabled={busy || !give.length} onClick={meant(() => void answer({ give, leave: users.map((u) => u.id).filter((id) => !give.includes(id)) }))}>{t('trl_give')}</button>
          <button type="button" className="btn" disabled={busy} onClick={meant(later)}>{t('trl_notNow')}</button>
          <span className="spacer" />
          <button type="button" className="btn subtle" disabled={busy} onClick={meant(() => void answer({ give: [], leave: users.map((u) => u.id) }))}>{t('trl_never')}</button>
        </div>
      </div>
    </Modal>
  );
}
