import { EmptyState, usePageNav } from '../components.tsx';
import { useI18n } from '../i18n.ts';
import { href } from '../router.ts';

/**
 * Batch recall (2.1, stock → Batch recall): one batch, where it is and who has it. `batchId`: the batch the link names
 * (#/recall/<batchId>, from the Expiry & batches page). The report itself comes with the hold on a batch; until then
 * the page says what it is for and leads to the batches.
 */
export function Recall({ batchId: _batchId }: { batchId?: string }) {
  const { t } = useI18n();
  usePageNav({ key: 'rcl_title', group: 'gStock' });
  return (
    <div className="stack">
      <p className="muted" style={{ margin: 0 }}>{t('rcl_help')}</p>
      <div className="card">
        <EmptyState icon="box" title={t('rcl_pick')} text={t('rcl_pickHelp')} action={{ label: t('ex_title'), href: href('expiry'), icon: 'clock' }} />
      </div>
    </div>
  );
}
