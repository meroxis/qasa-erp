import { useEffect, useState } from 'react';
import { useData } from '../components.tsx';
import { useI18n } from '../i18n.ts';
import { href } from '../router.ts';
import { webApiClient, type WebhookView } from './webapi-api.ts';

/**
 * 2.1: a webhook whose signing secret has to be made again, said on the home page to the admins: one this PC can't
 * read (the books came from another PC: the website is told nothing until then, and nothing else says so), or one that
 * was in the company file as given before 2.1. A paused webhook sends nothing, so it is left alone.
 */
export function webhookNotice(hooks: readonly Pick<WebhookView, 'active' | 'needsSecret' | 'secretWasOpen'>[]): 'wa_noticeStopped' | 'wa_noticeOpen' | null {
  const active = hooks.filter((h) => h.active);
  return active.some((h) => h.needsSecret) ? 'wa_noticeStopped' : active.some((h) => h.secretWasOpen) ? 'wa_noticeOpen' : null;
}

export function WebhookNotice({ admin }: { admin: boolean }) {
  const { t } = useI18n();
  const { plan } = useData();
  const asks = admin && !!plan?.features.includes('websiteApi') && import.meta.env.MODE !== 'demo';
  const [notice, setNotice] = useState<ReturnType<typeof webhookNotice>>(null);
  useEffect(() => {
    if (!asks) { setNotice(null); return; }
    let live = true;
    webApiClient.overview().then((o) => { if (live) setNotice(webhookNotice(o.webhooks)); }, () => { /* no website API in this build: nothing to say */ });
    return () => { live = false; };
  }, [asks]);
  if (!asks || !notice) return null;
  return (
    <div className={'alert plan-banner no-print ' + (notice === 'wa_noticeStopped' ? 'bad' : 'warn')} role="status">
      <span>{t(notice)}</span>
      <a href={href('website-api')}>{t('wa_nav')}</a>
    </div>
  );
}
