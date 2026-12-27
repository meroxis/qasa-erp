/**
 * Bonus (2.1): goods given or received free beside the ones paid for ("10 + 2"). The base words are بونص, Bonus and
 * بۆنەس; a salary's bonus has its own text (pay_bonus). Arabic, English and Kurdish (Sorani), in that order, like
 * i18n.ts.
 */
export const BONUS_TEXT = {
  // the two report tabs (pages/tabs.ts)
  bns_tab: ['البونص', 'Bonus', 'بۆنەس'],
  bns_tabSupplierPrices: ['أسعار المجهزين', 'Supplier prices', 'نرخی دابینکەران']
} as const satisfies Record<string, readonly [string, string, string]>;
