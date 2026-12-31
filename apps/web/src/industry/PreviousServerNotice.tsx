import { useEffect, useState } from 'react';
import { localDay } from '@qasa/core';
import { api, type DatabaseStatus } from '../api.ts';
import { ErrorBox, useBuildHas } from '../components.tsx';
import { useI18n } from '../i18n.ts';
import { go } from '../router.ts';
import { inWindowsApp, useDataPlace } from './data-place.ts';

/**
 * 2.1: the company was on its own database server, the server did not answer at a start, and the admin chose to go on
 * with this PC's company file from before the move. The books on the server may be newer, and nothing else says so: this
 * does, on the home page and in Settings → Company database, until the server is used again or forgotten. The password
 * was not kept, so the form opens without it.
 */

export type PreviousServer = NonNullable<DatabaseStatus['previous']>;

/** Home's button leads to the card in Settings, which then opens its form filled in: once, in this window only. */
let asked = false;
export function askForPreviousServer(): void {
  asked = true;
  go('settings/network');
}
export function previousServerAsked(): boolean {
  const was = asked;
  asked = false;
  return was;
}

/** `onOpen`: opens the form filled in (left out where the plan has no database server). */
export function PreviousServerNotice({ previous, onOpen, onForgotten }: { previous: PreviousServer; onOpen?: (() => void) | undefined; onForgotten(): void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // the address stays as it is typed, left to right and in Western digits, whatever the screen's language and digits
  const [before, after] = t('dbPrevious').split('{host}');

  async function forget() {
    if (!window.confirm(t('dbForgetQ').replace('{host}', () => `\u2066${previous.host}\u2069`))) return;
    setBusy(true);
    setError(null);
    try {
      await api.forgetPreviousDatabase();
      onForgotten();
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }

  return (
    <div className="alert warn no-print stack" role="status" style={{ gap: 8 }}>
      <div>{before}<strong className="ltr">{previous.host}</strong>{after}</div>
      <div className="small"><span className="ltr">{previous.host}:{previous.port} / {previous.database}</span> · {t('dbSince')} <span className="num">{i18n.date(localDay(previous.leftAt))}</span></div>
      <ErrorBox error={error} />
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {onOpen && <button type="button" className="btn small" disabled={busy} onClick={onOpen}>{t('dbPreviousOpen')}</button>}
        <button type="button" className="btn small ghost" disabled={busy} onClick={() => void forget()}>{t('dbForget')}</button>
      </div>
    </div>
  );
}

/**
 * The same on the home page, for admins. Asked once a visit, and only where it can be true: in the Windows app, on the
 * PC that has the company, in a build with the database module.
 */
export function PreviousServerHomeNotice({ admin }: { admin: boolean }) {
  const served = useBuildHas('database');
  const place = useDataPlace();
  const here = admin && served && import.meta.env.MODE !== 'demo' && place?.kind === 'local' && inWindowsApp();
  const [previous, setPrevious] = useState<PreviousServer | null>(null);
  useEffect(() => {
    if (!here) return;
    let live = true;
    api.database().then((s) => { if (live) setPrevious(s.previous ?? null); }, () => { /* no such card in this build: nothing to say */ });
    return () => { live = false; };
  }, [here]);
  if (!here || !previous) return null;
  return <PreviousServerNotice previous={previous} onOpen={askForPreviousServer} onForgotten={() => setPrevious(null)} />;
}
