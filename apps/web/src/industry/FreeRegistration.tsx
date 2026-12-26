import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { todayIso } from '@qasa/core';
import { ApiError, PLAN_CHANGED_EVENT } from '../api.ts';
import { ErrorBox, Icon, Modal, useData, useLoad, useToast } from '../components.tsx';
import { useI18n, type Key } from '../i18n.ts';
import { go, href } from '../router.ts';
import { canSwitchCompanies, companiesApi } from './companies-api.ts';
import { encodeQr, qrSvgPath } from './qr.ts';
import {
  askCardToBegin, clockDaysLeft, daysOf, freeRegistrationApi, freeRegistrationBar, freeRegistrationPopup, hideNoticeFor, isCheckCode, isOfflineRegistrationUrl, isRegistrationUrl,
  MAX_DOCUMENT, nextAskMs, notePopupShown, noticeHiddenOn, popupShownOn, showsRegistrationCard, stillWaiting, takeCardBegin, type ClaimState, type FreePopup, type StartAnswer
} from './free-registration.ts';

/** What the card says when the waiting stopped without a registration. */
const STOPPED: Partial<Record<ClaimState, Key>> = { expired: 'fr_expired', none: 'fr_expired', pc_limit: 'fr_pcLimit', used: 'fr_used', failed: 'fr_failed' };

/**
 * Plans page: "Register this PC, free". One big button opens the website in the browser (Continue with Google there,
 * then one button); the card shows the check code the website shows too and waits, asking the app's own server every
 * few seconds, until the registration arrives by itself. A second way for a PC without internet: a QR code for a
 * phone, and the registration text pasted or opened from a file. Says honestly what is sent.
 */
export function FreeRegistrationCard() {
  const i18n = useI18n();
  const { t } = i18n;
  const toast = useToast();
  const { plan, reloadPlan, permissions } = useData();
  const registration = plan?.freeRegistration;
  const admin = !permissions || permissions.includes('admin');
  const [started, setStarted] = useState<StartAnswer | null>(null);
  const [note, setNote] = useState<ClaimState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const waiting = useRef(false);

  // while the card waits: ask, wait as long as the answer says, ask again; stops with the card
  useEffect(() => {
    if (!started) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    waiting.current = true;
    const ask = async () => {
      let answer;
      try {
        answer = await freeRegistrationApi.claim();
      } catch {
        // the app's own server did not answer this once: asked again a little later
        answer = { state: 'offline' as const, waitMs: 6000 };
      }
      if (!live) return;
      if (answer.state === 'registered') {
        waiting.current = false;
        setStarted(null);
        setNote(null);
        await reloadPlan();
        toast(t('fr_done'));
        return;
      }
      setNote(answer.state);
      if (stillWaiting(answer.state)) timer = setTimeout(() => void ask(), nextAskMs(answer));
      else {
        waiting.current = false;
        setStarted(null);
      }
    };
    timer = setTimeout(() => void ask(), nextAskMs(started));
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [started]);
  // the card closed while it waited (another page, the window): the secret is forgotten
  useEffect(() => () => { if (waiting.current) void freeRegistrationApi.cancel().catch(() => {}); }, []);
  // "Register with Google" was pressed in the window over another page: this card goes on from there
  useEffect(() => {
    if (!takeCardBegin() || !admin || !registration || !showsRegistrationCard(registration) || registration.state === 'registered' || registration.problem === 'pc') return;
    document.getElementById('free-registration')?.scrollIntoView({ block: 'nearest' });
    void begin();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!registration || !showsRegistrationCard(registration)) return null;

  async function begin() {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const answer = await freeRegistrationApi.start();
      if (answer.state === 'registered') {
        await reloadPlan();
        return;
      }
      // only the portal's own registration page is ever opened (the Windows app hands it to the system browser)
      if (!isRegistrationUrl(answer.url) || !isCheckCode(answer.check)) {
        void freeRegistrationApi.cancel().catch(() => {});
        setNote('failed');
        return;
      }
      window.open(answer.url, '_blank', 'noopener,noreferrer');
      setStarted(answer);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  function stop() {
    waiting.current = false;
    setStarted(null);
    setNote(null);
    void freeRegistrationApi.cancel().catch(() => {});
  }

  if (registration.state === 'registered' && registration.registration) {
    return (
      <div className="card pad stack">
        <div className="row">
          <h2>{t('fr_title')}</h2>
          <span className="chip ok">{t('fr_registered')}</span>
        </div>
        <p className="muted" style={{ margin: 0 }}>
          {t('fr_registeredHelp', { id: registration.registration.id, d: i18n.date(registration.registration.issued) })}
        </p>
      </div>
    );
  }

  const due = registration.state === 'due';
  // this PC can't be told on books that know a PC: what to do, and the days of use left (it can't register meanwhile)
  const pcDays = registration.problem === 'pc' ? daysOf(registration.pcDaysLeft) : null;
  // the days of use will run out before the deadline's date: they are said, not the date
  const useDays = !due && registration.problem === null ? daysOf(registration.useDaysLeft) : null;
  return (
    <div className="card pad stack" id="free-registration">
      <h2>{t('fr_title')}</h2>
      <p style={{ margin: 0 }}>{t('fr_intro')}</p>
      {registration.state === 'unchecked' && registration.problem === 'pc' && pcDays === null && <div className="alert info" role="status">{t('fr_pcUnknown')}</div>}
      {registration.state === 'unchecked' && registration.problem === 'pc' && pcDays !== null && <div className="alert warn" role="status">{t('fr_pcDays', { n: pcDays })}</div>}
      {due && registration.problem === 'pc' && <div className="alert warn" role="status">{t('fr_pcDue')}</div>}
      {registration.state === 'unchecked' && registration.problem === 'clock' && <div className="alert warn" role="status">{clockNote(t, clockDaysLeft(registration))}</div>}
      {due && registration.problem === 'clock' && <div className="alert warn" role="status">{t('fr_clockDue')}</div>}
      {registration.deadline && registration.problem === null && useDays === null && (
        <div className={'alert ' + (due ? 'warn' : 'info')} role="status">{t(due ? 'fr_due' : 'fr_deadline', { d: i18n.date(registration.deadline) })}</div>
      )}
      {useDays !== null && <div className="alert warn" role="status">{t('fr_deadlineDays', { n: useDays })}</div>}
      {!admin && <p className="muted" style={{ margin: 0 }}>{t('fr_askAdmin')}</p>}

      {admin && registration.problem !== 'pc' && !started && (
        <>
          <div className="row">
            <button type="button" className="btn primary" style={{ fontSize: 16, padding: '12px 22px' }} disabled={busy} onClick={() => void begin()}>
              <Icon name="star" size={18} />{t('fr_google')}
            </button>
          </div>
          <p className="muted small" style={{ margin: 0 }}>{t('fr_googleHint')}</p>
          {note && STOPPED[note] && <div className="alert warn" role="status">{t(STOPPED[note]!)}</div>}
        </>
      )}

      {admin && started && (
        <div className="alert info stack" role="status" aria-live="polite">
          <strong>{t(note === 'offline' ? 'fr_offlineWait' : 'fr_waiting')}</strong>
          <span>{t('fr_googleHint')}</span>
          <div className="row" style={{ gap: 12, alignItems: 'baseline' }}>
            <span>{t('fr_check')}</span>
            <strong className="ltr num" style={{ fontSize: 26, letterSpacing: 2 }}>{started.check}</strong>
          </div>
          <span className="small">{t('fr_checkHelp')}</span>
          <div className="row">
            {isRegistrationUrl(started.url) && <a className="btn small" href={started.url} target="_blank" rel="noopener noreferrer">{t('fr_openAgain')}</a>}
            <button type="button" className="btn small ghost" onClick={stop}>{t('fr_stop')}</button>
          </div>
        </div>
      )}

      <p className="muted small" style={{ margin: 0 }}>{t('fr_sent')}</p>
      <ErrorBox error={error} />
      {admin && registration.problem !== 'pc' && <NoInternet onDone={async () => { stop(); await reloadPlan(); toast(t('fr_done')); }} />}
    </div>
  );
}

/** The warning about the PC's date: with the days of use left when they are counted. */
const clockNote = (t: ReturnType<typeof useI18n>['t'], daysLeft: number | null): string => (daysLeft === null ? t('fr_clock') : t('fr_clockDays', { n: daysLeft }));

/** The second way: this PC has no internet. A QR code for a phone, then the registration text pasted or opened here. */
function NoInternet({ onDone }: { onDone(): Promise<void> }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const { data } = useLoad(() => (open ? freeRegistrationApi.view() : Promise.resolve(null)), [open]);
  const offline = data?.offline && isOfflineRegistrationUrl(data.offline.url) ? data.offline : null;
  const qr = useMemo(() => (offline ? qrSvgPath(encodeQr(offline.url, 'M'), 2) : null), [offline]);

  async function fromFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    // a registration is a few hundred characters: a larger file is not one
    if (file.size > 64 * 1024) {
      setError(new ApiError(400, 'free_registration_invalid', null));
      return;
    }
    setText((await file.text()).slice(0, MAX_DOCUMENT));
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await freeRegistrationApi.enter(text.slice(0, MAX_DOCUMENT));
      setText('');
      await onDone();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <details open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary style={{ cursor: 'pointer', fontWeight: 600 }}>{t('fr_noInternet')}</summary>
      {open && (
        <div className="stack" style={{ marginTop: 10 }}>
          <p style={{ margin: 0 }}>{t('fr_noInternetHelp')}</p>
          {offline && qr && (
            <div className="row" style={{ gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
              <svg role="img" aria-label={t('fr_qrLabel')} width={168} height={168} viewBox={`0 0 ${qr.size} ${qr.size}`} shapeRendering="crispEdges" style={{ flexShrink: 0, background: '#fff' }}>
                <path d={qr.path} fill="#000" />
              </svg>
              <div className="plan-facts">
                <span className="muted">{t('fr_pcCode')}</span><strong className="ltr num" style={{ wordBreak: 'break-all', userSelect: 'all' }}>{offline.code}</strong>
                <span className="muted">{t('fr_check')}</span><strong className="ltr num">{offline.check}</strong>
              </div>
            </div>
          )}
          <label className="field">
            <span>{t('fr_paste')}</span>
            <textarea className="input ltr license-key" rows={4} spellCheck={false} autoComplete="off" maxLength={MAX_DOCUMENT} value={text} onChange={(e) => setText(e.target.value)} placeholder="QREG1.…" />
          </label>
          <div className="row">
            <button type="button" className="btn primary" disabled={busy || !text.trim()} onClick={() => void save()}>{t('fr_save')}</button>
            <label className="btn">
              {t('fr_openFile')}
              <input type="file" accept=".txt,.qreg,text/plain" hidden onChange={(e) => void fromFile(e)} />
            </label>
          </div>
          <ErrorBox error={error} />
        </div>
      )}
    </details>
  );
}

/**
 * The registration's one bar over the pages (free-registration.ts decides which, if any): view only until the PC is
 * registered, a till shift that goes on selling until it is closed, the friendly note with its date (on every day
 * for a company that already had books), or the warning about the PC's date. The note and the warning can be put
 * away for the day.
 */
export function FreeRegistrationBar({ admin, page }: { admin: boolean; page: string }) {
  const i18n = useI18n();
  const { t } = i18n;
  const { plan, reloadPlan } = useData();
  const registration = plan?.freeRegistration;
  const today = todayIso();
  // the plan this page holds grows old while the app stays open over the deadline: read again when the server refuses
  // a change for the registration, and now and then while a registration is still to come
  const unsettled = !!registration && ['early', 'notice', 'due', 'unchecked'].includes(registration.state);
  useEffect(() => {
    if (!unsettled) return;
    const again = () => { void reloadPlan(); };
    window.addEventListener(PLAN_CHANGED_EVENT, again);
    const timer = setInterval(again, 15 * 60_000);
    return () => {
      window.removeEventListener(PLAN_CHANGED_EVENT, again);
      clearInterval(timer);
    };
  }, [unsettled, reloadPlan]);
  const [hiddenOn, setHiddenOn] = useState<string | null>(() => noticeHiddenOn());
  // a company past the plan's company limit has that bar, and only that one (asked only when this one would show)
  const mayShow = !!registration && (registration.viewOnly || registration.state === 'due');
  const { data: limit } = useLoad(() => (mayShow && canSwitchCompanies() ? companiesApi.state() : Promise.resolve({ viewOnly: false })), [mayShow, plan?.plan]);
  const bar = freeRegistrationBar(registration, { admin, page, today, hiddenOn, companyLimit: mayShow && (limit?.viewOnly ?? false) });
  if (!bar) return null;
  const register = admin
    ? <a className="btn small primary" href={href('plans')}>{t('fr_barRegister')}</a>
    : <span>{t('fr_askAdmin')}</span>;
  const later = (
    <button type="button" className="btn small ghost" onClick={() => { hideNoticeFor(today); setHiddenOn(today); }}>{t('fr_later')}</button>
  );
  if (bar.kind === 'viewOnly' || bar.kind === 'viewOnlyPc') {
    return (
      <div className="alert warn no-print" role="status" style={{ margin: 0, borderRadius: 0, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <strong>{t('fr_barViewOnly')}</strong>
        <span>{t(bar.kind === 'viewOnlyPc' ? 'fr_barViewOnlyPc' : 'fr_barViewOnlyText')}</span>
        {page !== 'plans' && bar.kind === 'viewOnly' && register}
      </div>
    );
  }
  if (bar.kind === 'shift') {
    return (
      <div className="alert warn no-print" role="status" style={{ margin: 0, borderRadius: 0, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <span>{t('fr_barShift', { d: i18n.dateTime(bar.until) })}</span>
        {page !== 'plans' && register}
      </div>
    );
  }
  if (bar.kind === 'pc') {
    return (
      <div className="alert warn no-print" role="status" style={{ margin: 0, borderRadius: 0, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <span style={{ flex: 1 }}>{t('fr_pcDays', { n: bar.daysLeft })}</span>
        {later}
      </div>
    );
  }
  const text = bar.kind === 'clock' ? clockNote(t, bar.daysLeft)
    : bar.kind === 'noticeDays' ? t('fr_barNoticeDays', { n: bar.daysLeft })
      : t('fr_barNotice', { d: i18n.date(bar.deadline) });
  return (
    <div className={'alert no-print ' + (bar.kind === 'notice' ? 'info' : 'warn')} role="status" style={{ margin: 0, borderRadius: 0, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
      <span style={{ flex: 1 }}>{text}</span>
      {(bar.kind !== 'clock' || bar.daysLeft !== null) && register}
      {later}
    </div>
  );
}

/**
 * The note as a window (free-registration.ts decides when): it opens as a page opens and never over one in use, so it
 * can't come between somebody and what they are typing. `ready`: no other window of the app's start is open or about
 * to be ("What's new" after an update, the welcome tour, the first question). The bar stays, whatever is pressed here.
 */
export function FreeRegistrationPopup({ admin, page, route, ready }: { admin: boolean; page: string; route: string; ready: boolean }) {
  const { plan } = useData();
  const registration = plan?.freeRegistration;
  const loaded = !!registration;
  const [open, setOpen] = useState<{ route: string; popup: FreePopup } | null>(null);
  useEffect(() => {
    const today = todayIso();
    const popup = ready ? freeRegistrationPopup(registration, { admin, page, today, hiddenOn: noticeHiddenOn(), shownOn: popupShownOn() }) : null;
    setOpen(popup && { route, popup });
    // as a page opens, or once the app has started; not when the plan is read again under a page in use
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, loaded, route]);
  if (!open || open.route !== route || registration?.state !== 'notice') return null;
  // noted as shown when somebody closes it, not when it opens: a window the app moved on from was not read
  return <FreeRegistrationWindow popup={open.popup} onClose={() => { notePopupShown(todayIso()); setOpen(null); }} />;
}

/** Windows' own time for a double click. */
const NOT_MEANT_MS = 500;

export function FreeRegistrationWindow({ popup, onClose }: { popup: FreePopup; onClose(): void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const box = useRef<HTMLDivElement>(null);
  const openedAt = useRef(performance.now());
  // The window takes the keyboard, on no button (a barcode reader's Enter must not press one), and holds it while it is
  // open: a page still loading behind it may put the cursor in its search box. That box gets it back afterwards.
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
  // the second click of a double click on what was here before (What's new's button, a menu row) presses nothing
  const meant = (then: () => void) => () => { if (performance.now() - openedAt.current >= NOT_MEANT_MS) then(); };
  return (
    <Modal title={t('fr_title')} onClose={onClose} stay>
      <div className="stack" ref={box} tabIndex={-1} style={{ outline: 'none' }}>
        <p style={{ margin: 0 }}>{t('fr_popupIntro')}</p>
        <div className={'alert ' + (popup.last ? 'warn' : 'info')}>
          {popup.deadline !== null ? t('fr_deadline', { d: i18n.date(popup.deadline) }) : t('fr_deadlineDays', { n: popup.daysLeft })}
        </div>
        <div className="row">
          <button type="button" className="btn primary" onClick={meant(() => { askCardToBegin(); onClose(); go('plans'); })}><Icon name="star" size={16} />{t('fr_google')}</button>
          <button type="button" className="btn ghost" onClick={meant(onClose)}>{t('fr_popupLater')}</button>
        </div>
        <p className="muted small" style={{ margin: 0 }}>{t('fr_sent')}</p>
      </div>
    </Modal>
  );
}
