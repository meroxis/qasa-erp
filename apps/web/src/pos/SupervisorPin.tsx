import { useState, type FormEvent } from 'react';
import { ErrorBox, Modal, useToast } from '../components.tsx';
import { useI18n } from '../i18n.ts';
import { tillRulesApi } from './rules-api.ts';

/**
 * 2.0.3: a till supervisor sets or changes their own PIN from the menu under their name: Settings → Tills, where the
 * same PIN is set, is an admin's page. The server sets it for the person signed in only, keeps its hash alone, refuses
 * an easy one and writes the change to the audit log (packages/server/src/till-rules.ts setPin).
 *
 * 2.1: with sign-in on (`askPassword`) the person's own account password is asked as well, for a first PIN and a
 * change alike: the PIN approves voids and refunds at every till, and a PC left signed in must not be enough to set
 * one. The server refuses without it and counts wrong ones; the password is cleared here after every try.
 */
export function SupervisorPinModal({ askPassword, onClose }: { askPassword: boolean; onClose(): void }) {
  const { t } = useI18n();
  const toast = useToast();
  const [pin, setPin] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await tillRulesApi.setPin(pin, askPassword ? password : undefined);
      toast(t('tu_pinSaved'));
      onClose();
    } catch (err) {
      setError(err);
      setPassword('');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={t('tu_myPin')} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <label className="field"><span>{t('tu_newPin')}</span>
          {/* (not a password of the account: a browser must not offer to keep it as one, beside the real one below) */}
          <input className="input num ltr" type="password" inputMode="numeric" autoComplete="off" autoFocus maxLength={8} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
        </label>
        <p className="muted small" style={{ margin: 0 }}>{t('tu_pinRule')}</p>
        {askPassword && (
          <label className="field"><span>{t('currentPassword')}</span>
            <input className="input ltr" type="password" autoComplete="current-password" maxLength={200} value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
        )}
        <ErrorBox error={error} />
        <div className="row">
          <button type="submit" className="btn primary" disabled={busy || !/^\d{6,8}$/.test(pin) || (askPassword && !password)}>{t('tu_setPin')}</button>
          <button type="button" className="btn" onClick={onClose}>{t('cancel')}</button>
        </div>
      </form>
    </Modal>
  );
}
