import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { addDays, trialEndsOn } from '@qasa/core';
import { DataContext } from '../components.tsx';
import { I18nContext, makeI18n, type Key } from '../i18n.ts';
import { planToKeep, TRIAL_NOTICE_DAY, TrialEndBanner, trialEndNotice } from './TrialEndBanner.tsx';

// The free month's last week: a notice once a day, for admins, with the plans one click away.
const started = '2026-12-01';
const ends = trialEndsOn(started); // 2026-12-30
const trial = { source: 'trial', trialActive: true, trialStarted: started, trialEnds: ends } as const;
const en = makeI18n('en', 'western', () => {}, () => {});
const render = (node: ReactNode, plan: object | null = trial, lang: 'ar' | 'en' | 'ku' = 'en', settings: object | null = null) => renderToStaticMarkup(
  <I18nContext.Provider value={makeI18n(lang, 'western', () => {}, () => {})}>
    <DataContext.Provider value={{ accounts: [], settings, plan, online: true, reloadAccounts: async () => {}, reloadSettings: async () => {}, reloadPlan: async () => {} } as never}>
      {node}
    </DataContext.Provider>
  </I18nContext.Provider>
);

const g = globalThis as unknown as { localStorage?: unknown };
let kept: Map<string, string>;
beforeEach(() => {
  kept = new Map();
  g.localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); } };
});
afterEach(() => { delete g.localStorage; });

describe('when the free month ends', () => {
  it('says so from day 23 of the trial to its last day, and not before, after, on a licence or on Free', () => {
    expect(TRIAL_NOTICE_DAY).toBe(23);
    expect(trialEndNotice(trial, addDays(started, 21))).toBeNull(); // day 22
    expect(trialEndNotice(trial, addDays(started, 22))).toEqual({ ends, daysLeft: 7 }); // day 23
    expect(trialEndNotice(trial, ends)).toEqual({ ends, daysLeft: 0 });
    expect(trialEndNotice({ ...trial, trialActive: false }, addDays(ends, 1))).toBeNull();
    expect(trialEndNotice({ ...trial, source: 'license' }, addDays(started, 25))).toBeNull();
    expect(trialEndNotice({ ...trial, source: 'free' }, addDays(started, 25))).toBeNull();
    expect(trialEndNotice(null, addDays(started, 25))).toBeNull();
  });

  // 2.1: what comes after the month is said too: the Free plan, with all the data (it read as if the work were lost)
  const until = `Your free month runs until the end of ${en.date(ends)}. After that Qasa ERP goes back to the Free plan, and all your data stays.`;
  const banner = (lang: 'ar' | 'en' | 'ku', businessTypes?: string[]) => render(<TrialEndBanner admin today={addDays(started, 24)} />, trial, lang, businessTypes ? { businessTypes } : null);

  it('tells a general trader until when, what comes after and that the office network needs Starter, with a button to the plans', () => {
    for (const types of [undefined, [], ['trade'], ['trade', 'market']]) {
      const html = banner('en', types);
      expect(html).toContain(`${until} To keep the office network you need the Starter plan (165,000 IQD a year) or a larger one. “See plans” shows what each plan adds.`);
      // it has no pages of its own that could go
      expect(html).not.toContain('your kind of business');
      expect(html).toContain('href="#/plans"');
      expect(html).toContain(en.t('tr_endLater'));
    }
  });

  it('names the pages of the company\u2019s own kind of business where it has some', () => {
    for (const types of [['pharmacy'], ['trade', 'pharmacy']]) {
      expect(banner('en', types)).toContain(`${until} To keep the office network and the pages for your kind of business, you need the Starter plan (165,000 IQD a year) or a larger one.`);
    }
  });

  it('calls the button to the plans by its name, and says in every language that the data stays', () => {
    const stays = { ar: 'وتبقى كل بياناتك', en: 'all your data stays', ku: 'هەموو داتاکانت دەمێنن' };
    for (const lang of ['ar', 'en', 'ku'] as const) {
      const i18n = makeI18n(lang, 'western', () => {}, () => {});
      expect(i18n.t('tr_endNoticeTrade'), lang).toContain(i18n.t('seePlans'));
      for (const types of [['trade'], ['pharmacy'], ['realEstate']]) {
        const html = banner(lang, types);
        expect(html, lang).toContain(stays[lang]);
        expect(html, lang).toContain(i18n.date(ends));
        expect(html, lang).toContain(types[0] === 'realEstate' ? 'Business' : 'Starter');
        expect(html, lang).not.toMatch(/\{\w+\}/);
      }
    }
  });

  it('names the smallest plan that still has the company\u2019s own kind of work: Business for real estate (the trial runs on Business)', () => {
    expect(planToKeep(null)).toBe('starter');
    expect(planToKeep(['trade', 'pharmacy', 'generators'])).toBe('starter');
    expect(planToKeep(['trade', 'realEstate'])).toBe('business');
    const html = banner('en', ['realEstate']);
    expect(html).toContain('you need the Business plan (1,000,000 IQD a year).');
    // there is no larger one, and it is no starting price
    expect(html).not.toMatch(/or a larger one|plans start|Keep everything/);
  });

  it('never shows to a cashier, nor before day 23', () => {
    expect(render(<TrialEndBanner admin={false} today={addDays(started, 24)} />)).toBe('');
    expect(render(<TrialEndBanner admin today={addDays(started, 10)} />)).toBe('');
  });

  it('put away, stays away for the rest of that day only', () => {
    kept.set('qasa.trialEndHidden', addDays(started, 24));
    expect(render(<TrialEndBanner admin today={addDays(started, 24)} />)).toBe('');
    expect(render(<TrialEndBanner admin today={addDays(started, 25)} />)).not.toBe('');
  });

  it('has its words in Arabic, English and Kurdish', () => {
    for (const key of ['tr_endNotice', 'tr_endNoticeTrade', 'tr_endLater'] as Key[]) {
      const texts = (['ar', 'en', 'ku'] as const).map((l) => makeI18n(l, 'western', () => {}, () => {}).t(key));
      expect(new Set(texts).size, key).toBe(3);
    }
  });
});
