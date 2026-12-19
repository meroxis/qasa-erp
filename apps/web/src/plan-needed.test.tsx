import { describe, expect, it } from 'vitest';
import { FEATURES, lowestPlanAllowing, lowestPlanWith, PAID_PLAN_IDS, PLAN_PRICE_IQD, PLANS, type PaidPlanId } from '@qasa/core';
import { ApiError } from './api.ts';
import { errorMessages } from './components.tsx';
import { isKey, makeI18n, type Key } from './i18n.ts';
import { PLAN_NOTES, planForLimit, planNeeded, planNote, type PlanNoteKey } from './plan-needed.ts';

// Every "needs a plan" message names the smallest plan that includes the feature, with its price, read from PLANS.
const LANGS = ['ar', 'en', 'ku'] as const;
const i18nOf = (lang: (typeof LANGS)[number]) => makeI18n(lang, 'western', () => {}, () => {});
const PLAN_NAMES = ['Starter', 'Pro', 'Business'];
const NAME: Record<PaidPlanId, string> = { starter: 'Starter', pro: 'Pro', business: 'Business' };
/** "165,000": the price as each language shows it (Western digits here). */
const price = (plan: PaidPlanId) => PLAN_PRICE_IQD[plan].toLocaleString('en-US');

/** The text names this plan and its price, and no other plan. */
function namesOnly(text: string, plan: PaidPlanId, label: string) {
  expect(text, label).toContain(NAME[plan]);
  expect(text, label).toContain(price(plan));
  for (const other of PLAN_NAMES.filter((n) => n !== NAME[plan])) expect(text, `${label}: ${other}`).not.toContain(other);
  expect(text, label).not.toContain('{plan}');
}

describe('the smallest plan for each feature', () => {
  it('is the first paid plan whose feature list has it, for every feature', () => {
    for (const feature of FEATURES) {
      const plan = lowestPlanWith(feature);
      expect(PLANS[plan].features, feature).toContain(feature);
      for (const smaller of PAID_PLAN_IDS.slice(0, PAID_PLAN_IDS.indexOf(plan))) expect(PLANS[smaller].features, feature).not.toContain(feature);
    }
  });

  it('is Starter for the pharmacy, generators and solar, Pro for Qasa Relay and the cloud backup, Business for real estate', () => {
    for (const f of ['pharmacy', 'generators', 'electricalSolar', 'officeNetwork', 'payroll', 'installments'] as const) expect(lowestPlanWith(f), f).toBe('starter');
    for (const f of ['relay', 'cloudBackup'] as const) expect(lowestPlanWith(f), f).toBe('pro');
    for (const f of ['realEstate', 'branches', 'databaseServer', 'onlineEdition'] as const) expect(lowestPlanWith(f), f).toBe('business');
    expect(lowestPlanAllowing('warehouses', 1)).toBe('starter');
    expect(planForLimit('yearEnd')).toBe('starter');
    expect(planForLimit('users')).toBeNull();
  });
});

describe('the refusal for a plan limit', () => {
  it('names the smallest plan with its price for every feature, in every language', () => {
    for (const lang of LANGS) {
      const i18n = i18nOf(lang);
      for (const feature of FEATURES) {
        const [message] = errorMessages(new ApiError(409, 'plan_limit', { limit: feature, plan: 'free' }), i18n);
        namesOnly(message!, lowestPlanWith(feature), `${lang} ${feature}`);
      }
    }
  });

  it('writes no plan name into any feature refusal: each has {plan} instead', () => {
    for (const feature of FEATURES) {
      const key = `err_plan_limit_${feature}`;
      if (!isKey(key)) continue;
      for (const lang of LANGS) {
        const raw = makeI18n(lang, 'western', () => {}, () => {}).t(key);
        expect(raw, `${lang} ${key}`).toContain('{plan}');
        for (const name of PLAN_NAMES) expect(raw, `${lang} ${key}`).not.toContain(name);
      }
    }
  });

  it('names Starter for a second warehouse and for year-end closing', () => {
    const en = i18nOf('en');
    namesOnly(errorMessages(new ApiError(409, 'plan_limit', { limit: 'warehouses' }), en)[0]!, 'starter', 'warehouses');
    namesOnly(errorMessages(new ApiError(409, 'plan_limit', { limit: 'yearEnd' }), en)[0]!, 'starter', 'yearEnd');
    expect(errorMessages(new ApiError(409, 'plan_limit', { limit: 'pharmacy' }), en)[0]).toBe('The pharmacy pack needs the Starter plan (165,000 IQD a year) or a larger one. See Plan & license.');
    expect(errorMessages(new ApiError(409, 'plan_limit', { limit: 'realEstate' }), en)[0]).toBe('Real estate needs the Business plan (1,000,000 IQD a year). See Plan & license.');
  });
});

describe("the screens' own notes", () => {
  it('each name the smallest plan for their feature with its price, in every language', () => {
    for (const lang of LANGS) {
      const i18n = i18nOf(lang);
      for (const [key, feature] of Object.entries(PLAN_NOTES)) {
        expect(isKey(key), key).toBe(true);
        const raw = i18n.t(key as Key);
        expect(raw, `${lang} ${key}`).toContain('{plan}');
        for (const name of PLAN_NAMES) expect(raw, `${lang} ${key}`).not.toContain(name);
        namesOnly(planNote(key as PlanNoteKey, i18n), lowestPlanWith(feature), `${lang} ${key}`);
      }
    }
  });

  it('says Starter and 165,000 on the pharmacy, generators and solar screens', () => {
    const en = i18nOf('en');
    expect(planNote('phm_needsPro', en)).toBe('The pharmacy pack needs the Starter plan (165,000 IQD a year) or a larger one. Units, batches and expiry dates work on every plan.');
    expect(planNote('gen_needsPro', en)).toContain('the Starter plan (165,000 IQD a year)');
    expect(planNote('sl_needsPro', en)).toContain('the Starter plan (165,000 IQD a year)');
    expect(planNote('phm_needsPro', i18nOf('ar'))).toContain('خطة Starter (165,000 د.ع في السنة) أو أكبر');
    expect(planNote('phm_needsPro', i18nOf('ku'))).toContain('پلانی Starter (165,000 د.ع بۆ ساڵێک) یان گەورەتر');
  });
});

it('the locked page names the smallest plan for its feature too', () => {
  for (const lang of LANGS) {
    const i18n = i18nOf(lang);
    expect(i18n.t('ux_lockedText')).toContain('{plan}');
    for (const f of ['goldShop', 'wholesale', 'clothingShop', 'promotions', 'delivery', 'priceChecker', 'consignment'] as const) {
      namesOnly(i18n.t('ux_lockedText', { plan: planNeeded(f, i18n) }), lowestPlanWith(f), `${lang} ${f}`);
    }
  }
});
