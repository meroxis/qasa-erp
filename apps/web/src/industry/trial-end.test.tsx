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

  it('shows admins the date and Starter at 165,000 IQD a year, with a button to the plans', () => {
    const html = render(<TrialEndBanner admin today={addDays(started, 24)} />);
    expect(html).toContain(`Your free month ends on ${en.date(ends)}. To keep the paid features of your work, plans start at Starter for 165,000 IQD a year.`);
    expect(html).toContain('href="#/plans"');
    expect(html).toContain(en.t('tr_endLater'));
    for (const lang of ['ar', 'ku'] as const) expect(render(<TrialEndBanner admin today={addDays(started, 24)} />, trial, lang)).toContain('Starter');
  });

  it('names the smallest plan that still has the company\u2019s own kind of work: Business for real estate (the trial runs on Business)', () => {
    expect(planToKeep(null)).toBe('starter');
    expect(planToKeep(['trade', 'pharmacy', 'generators'])).toBe('starter');
    expect(planToKeep(['trade', 'realEstate'])).toBe('business');
    const html = render(<TrialEndBanner admin today={addDays(started, 24)} />, trial, 'en', { businessTypes: ['realEstate'] });
    expect(html).toContain('plans start at Business for 1,000,000 IQD a year.');
    expect(html).not.toContain('Keep everything');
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
    for (const key of ['tr_endNotice', 'tr_endLater'] as Key[]) {
      const texts = (['ar', 'en', 'ku'] as const).map((l) => makeI18n(l, 'western', () => {}, () => {}).t(key));
      expect(new Set(texts).size, key).toBe(3);
    }
  });
});
