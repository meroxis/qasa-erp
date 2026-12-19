import type { PaidPlanId } from '@qasa/core';
import { useI18n } from './i18n.ts';
import { href } from './router.ts';
import { planNote, type PlanNoteKey } from './plan-needed.ts';

/** A screen's "needs a plan" note, naming the smallest plan that has its feature, with its price a year. */
export function PlanNote({ k }: { k: PlanNoteKey }) {
  const i18n = useI18n();
  return <>{planNote(k, i18n)}</>;
}

/** The chip beside something locked: the smallest plan that has it ("Starter"), linking to the plans when asked. */
export function PlanChip({ plan, link = false, className = 'chip plan-' }: { plan: PaidPlanId; link?: boolean; className?: string }) {
  const { t } = useI18n();
  const label = t(`plan_${plan}`);
  return link ? <a className={className + plan} href={href('plans')}>{label}</a> : <span className={className + plan}>{label}</span>;
}
