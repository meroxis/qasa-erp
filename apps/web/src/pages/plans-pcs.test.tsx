import { expect, it } from 'vitest';
import { FREED_SEAT_MAX_DAYS, lowestPlanWith, PLAN_PCS, QUICK_MOVE_DAYS } from '@qasa/core';
import { makeI18n, type Key } from '../i18n.ts';
import { planShort } from '../plan-needed.ts';
import { ROWS } from './Plans.tsx';

// The Plans page says how many PCs each plan's licence is activated on, and what happens when a PC dies.
const LANGS = ['ar', 'en', 'ku'] as const;
const i18nOf = (l: (typeof LANGS)[number]) => makeI18n(l, 'western', () => {}, () => {});

it('has a row of the PCs a licence is activated on, from the seats the portal keeps (Starter 2, Pro 2, Business 5)', () => {
  expect(PLAN_PCS).toEqual({ starter: 2, pro: 2, business: 5 });
  const row = ROWS.find((r) => r.label === 'f_pcs')!;
  expect(row.cells).toEqual(['v_onePc', { key: 'v_upTo', n: 2 }, { key: 'v_upTo', n: 2 }, { key: 'v_upTo', n: 5 }]);
  // right after the users, since the office network's other PCs count as users
  expect(ROWS.indexOf(row)).toBe(ROWS.findIndex((r) => r.label === 'f_users') + 1);
  expect(i18nOf('en').t('v_upTo', { n: 5 })).toBe('Up to 5');
});

it('says in every language how a licence moves to a new PC, with the real waiting days', () => {
  expect(QUICK_MOVE_DAYS).toBe(90);
  expect(FREED_SEAT_MAX_DAYS).toBe(44);
  for (const key of ['f_pcs', 'v_onePc', 'v_upTo', 'f_pcsNote', 'pcDiesQ', 'pcDiesA'] as Key[]) {
    expect(new Set(LANGS.map((l) => i18nOf(l).t(key))).size, key).toBe(3);
  }
  for (const l of LANGS) {
    const i18n = i18nOf(l);
    const answer = i18n.t('pcDiesA', { q: i18n.int(QUICK_MOVE_DAYS), m: i18n.int(FREED_SEAT_MAX_DAYS) });
    // it names the button the Plans page really has, and the customer portal
    expect(answer, l).toContain(i18n.t('ac_moveToPc'));
    expect(answer, l).toContain('my.qasaerp.com');
    expect(answer, l).toContain('90');
    expect(answer, l).toContain('44');
    expect(answer, l).not.toMatch(/\{[a-z]\}/);
  }
});

it('the growth note for a busy Free company names Starter and its price, the smallest plan with a team', () => {
  for (const l of LANGS) {
    const i18n = i18nOf(l);
    for (const n of [1, 2, 5, 300]) {
      const text = i18n.t('nudgeText', { n, p: planShort(lowestPlanWith('officeNetwork'), i18n) });
      expect(text, `${l} ${n}`).toContain('Starter (165,000');
      expect(text, `${l} ${n}`).not.toContain('Pro');
    }
  }
});
