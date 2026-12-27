import { useState } from 'react';
import { addDays, businessFeatures, daysBetween, lowestPlanWith, PAID_PLAN_IDS, todayIso, type BusinessType, type PaidPlanId } from '@qasa/core';
import type { PlanStatus } from '../api.ts';
import { Icon, useData } from '../components.tsx';
import { useI18n } from '../i18n.ts';
import { planPhrase } from '../plan-needed.ts';
import { href } from '../router.ts';

/**
 * The free month's end, on the home page, for admins (never a cashier): from day TRIAL_NOTICE_DAY of the trial to its
 * last day it says until when the month runs, what comes after it (the Free plan, with all the data) and which plan
 * keeps the work going, with the plans one click away. Put away, it stays away for the rest of that day only (kept in
 * this browser), so it comes back once a day until the month ends.
 */

/** The trial's day (1 = the day it started) from which the notice shows: the last week of a 30-day month. */
export const TRIAL_NOTICE_DAY = 23;
const KEY = 'qasa.trialEndHidden';

export interface TrialEnd { ends: string; daysLeft: number }

/** The trial's last day when today is from its notice day to its end, else null (a licence, Free, or before day 23). */
export function trialEndNotice(plan: Pick<PlanStatus, 'source' | 'trialActive' | 'trialStarted' | 'trialEnds'> | null | undefined, today: string): TrialEnd | null {
  if (!plan || plan.source !== 'trial' || !plan.trialActive || !plan.trialStarted || !plan.trialEnds) return null;
  if (today < addDays(plan.trialStarted, TRIAL_NOTICE_DAY - 1) || today > plan.trialEnds) return null;
  return { ends: plan.trialEnds, daysLeft: daysBetween(today, plan.trialEnds) };
}

/**
 * The smallest plan that still has this company's own kind of work: Starter for the office network and most industry
 * packs, Business for real estate. The trial runs on Business, so the notice never promises "everything" with a smaller
 * plan; it names the plan this company needs.
 */
export function planToKeep(businessTypes: readonly BusinessType[] | null | undefined): PaidPlanId {
  let keep: PaidPlanId = lowestPlanWith('officeNetwork');
  for (const type of businessTypes ?? []) {
    // every feature the kind of work uses (2.1: a medicine warehouse has the wholesale and the pharmacy pages)
    for (const feature of businessFeatures(type)) {
      const plan = lowestPlanWith(feature);
      if (PAID_PLAN_IDS.indexOf(plan) > PAID_PLAN_IDS.indexOf(keep)) keep = plan;
    }
  }
  return keep;
}

function hiddenOn(): string | null {
  try { return localStorage.getItem(KEY); } catch { return null; }
}

export function TrialEndBanner({ admin, today = todayIso() }: { admin: boolean; today?: string }) {
  const i18n = useI18n();
  const { t } = i18n;
  const { plan, settings } = useData();
  const [hidden, setHidden] = useState(hiddenOn);
  const notice = trialEndNotice(plan, today);
  if (!admin || !notice || hidden === today) return null;
  const hide = () => {
    try { localStorage.setItem(KEY, today); } catch { /* shown again next time */ }
    setHidden(today);
  };
  const types: readonly BusinessType[] = settings?.businessTypes ?? [];
  // general trade and markets have no pages of their own to lose: only the office network is named
  const ownPages = types.some((type) => businessFeatures(type).length > 0);
  return (
    <div className="alert info no-print plan-banner" role="status">
      <Icon name="star" size={18} />
      <span style={{ flex: 1 }}>{t(ownPages ? 'tr_endNotice' : 'tr_endNoticeTrade', { d: i18n.date(notice.ends), plan: planPhrase(planToKeep(types), i18n) })}</span>
      <a className="btn primary small" href={href('plans')}>{t('seePlans')}</a>
      <button type="button" className="btn small ghost" onClick={hide}>{t('tr_endLater')}</button>
    </div>
  );
}
