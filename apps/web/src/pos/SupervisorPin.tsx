import { useState, type FormEvent } from 'react';
import { ErrorBox, Modal, useToast } from '../components.tsx';
import { useI18n } from '../i18n.ts';
import { tillRulesApi } from './rules-api.ts';

/**
 * 2.0.3: a till supervisor sets or changes their own PIN from the menu under their name: Settings → Tills, where the
 * same PIN is set, is an admin's page. The server sets it for the person signed in only, keeps its hash alone, refuses
 * an easy one and writes the change to the audit log (packages/server/src/till-rules.ts setPin).
 */
export function SupervisorPinModal({ onClose }: { onClose(): void }) {
  const { t } = useI18n();
  const toast = useToast();
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await tillRulesApi.setPin(pin);
      toast(t('tu_pinSaved'));
      onClose();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={t('tu_myPin')} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <label className="field"><span>{t('tu_newPin')}</span>
          <input className="input num ltr" type="password" inputMode="numeric" autoComplete="new-password" autoFocus maxLength={8} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
        </label>
        <p className="muted small" style={{ margin: 0 }}>{t('tu_pinRule')}</p>
        <ErrorBox error={error} />
        <div className="row">
          <button type="submit" className="btn primary" disabled={busy || !/^\d{6,8}$/.test(pin)}>{t('tu_setPin')}</button>
          <button type="button" className="btn" onClick={onClose}>{t('cancel')}</button>
        </div>
      </form>
    </Modal>
  );
}
