import { isFeature, lowestPlanAllowing, lowestPlanWith, PLAN_PRICE_IQD, type Feature, type PaidPlanId } from '@qasa/core';
import type { I18n, Key } from './i18n.ts';

/**
 * "Needs a plan" messages name the smallest plan that includes what was asked for, with its price a year, read from
 * the plan table in @qasa/core (PLANS): Starter where Starter has it, Pro where only Pro and Business do, Business
 * where only Business does. No message writes a plan name of its own; each has a {plan} this fills.
 */

/** The smallest plan for a feature as words: "the Starter plan (165,000 IQD a year) or a larger one". */
export function planPhrase(plan: PaidPlanId, i18n: I18n): string {
  return i18n.t(plan === 'business' ? 'plan_needOnly' : 'plan_needFrom', { plan: i18n.t(`plan_${plan}` as Key), price: i18n.int(PLAN_PRICE_IQD[plan]) });
}

/** A plan and its price, for a sentence that starts with it: "Starter (165,000 IQD a year)". */
export function planShort(plan: PaidPlanId, i18n: I18n): string {
  return i18n.t('plan_short', { plan: i18n.t(`plan_${plan}` as Key), price: i18n.int(PLAN_PRICE_IQD[plan]) });
}

export function planNeeded(feature: Feature, i18n: I18n): string {
  return planPhrase(lowestPlanWith(feature), i18n);
}

/** The screens' own notes, each with the feature it is about (a test checks every one names the right plan). */
export const PLAN_NOTES = {
  bkNeedsPro: 'autoBackup', dbNeedsBusiness: 'databaseServer', exportNeedsPro: 'finalAccountsExport', insNeedsPro: 'installments',
  netNeedsPro: 'officeNetwork', bn_needsBusiness: 'branches', cl_needsPro: 'cloudBackup', ew_needsPro: 'engineeringWorks',
  gen_needsPro: 'generators', gd_needsPlan: 'goldShop', ly_needsPro: 'loyalty', mx_deliveryNeedsPlan: 'delivery',
  mx_pcNeedsPlan: 'priceChecker', mob_needsPro: 'mobileShop', of_needsPlan: 'promotions', pt_needsPro: 'autoParts',
  pay_needsPro: 'payroll', ps_needsPro: 'petrolStation', phm_needsPro: 'pharmacy', ph_needsPro: 'phoneApp',
  pl_needsPro: 'pipeline', re_needsBusiness: 'realEstate', rl_needsPro: 'relay', sl_needsPro: 'electricalSolar',
  tl_multiNeedsPlan: 'multiTill', wa_needsPro: 'websiteApi', ws_needsPlan: 'wholesale', bl_plan_limit: 'finalAccountsExport',
  bk_reconPro: 'bankReconciliation', cw_planHint: 'clothingShop', cg_planHint: 'consignment', pp_logoLocked: 'companyLogo',
  // builds without the paid module (the open-source build, the browser): where the feature comes from
  netOfficial: 'officeNetwork', bkOfficial: 'autoBackup', insOfficial: 'installments', ew_notAvailable: 'engineeringWorks',
  gen_notAvailable: 'generators', mob_official: 'mobileShop', pay_notAvailable: 'payroll', pl_notAvailable: 'pipeline',
  re_official: 'realEstate', sl_notAvailable: 'electricalSolar'
} as const satisfies Partial<Record<Key, Feature>>;
export type PlanNoteKey = keyof typeof PLAN_NOTES;

/** A screen's note with the smallest plan for its feature filled in. */
export function planNote(key: PlanNoteKey, i18n: I18n): string {
  return i18n.t(key, { plan: planNeeded(PLAN_NOTES[key], i18n) });
}

/** Refusals whose limit is no feature name of its own (server codes), with the feature or limit they stand for. */
const LIMIT_ALIASES: Readonly<Record<string, Feature>> = { yearEnd: 'finalAccountsExport' };

/** The smallest plan a refused plan limit ("pharmacy", "yearEnd", "warehouses") points to, or null when none fits. */
export function planForLimit(limit: string | undefined): PaidPlanId | null {
  if (!limit) return null;
  if (isFeature(limit)) return lowestPlanWith(limit);
  if (LIMIT_ALIASES[limit]) return lowestPlanWith(LIMIT_ALIASES[limit]);
  // a second warehouse: the Free plan has one
  if (limit === 'warehouses') return lowestPlanAllowing('warehouses', 1);
  return null;
}
