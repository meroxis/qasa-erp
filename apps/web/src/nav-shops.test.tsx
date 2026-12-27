import { describe, expect, it } from 'vitest';
import { canSee, NAV, type NavViewer } from './nav.ts';
import { posShown, type BusinessType } from '@qasa/core';
import type { Permission } from './api.ts';

const item = (key: string) => NAV.flatMap((g) => g.items).find((i) => i.key === key)!;
const viewer = (businessTypes: BusinessType[]): NavViewer => ({ admin: true, permissions: [], businessTypes, branchLimited: false, noBooks: false, pos: true });

// 2.0.0 (the product review): an engineering works or a real estate office saw the supermarket pages
describe('the shop pages in the menu', () => {
  it('shows offers, price checkers, daily suppliers, delivery and consignment to shops only', () => {
    for (const key of ['of_title', 'mx_pcTitle', 'mx_dsTitle', 'mx_deliveryTitle', 'cg_title']) {
      expect(canSee(item(key), viewer(['market'])), key).toBe(true);
      expect(canSee(item(key), viewer(['engineeringWorks'])), key).toBe(false);
      expect(canSee(item(key), viewer(['realEstate'])), key).toBe(false);
    }
    // a company that has not said what it does still sees them, and an extra type is enough
    expect(canSee(item('of_title'), viewer([]))).toBe(true);
    expect(canSee(item('of_title'), viewer(['engineeringWorks', 'trade']))).toBe(true);
  });

  it('keeps debt reminders for every business that sells on credit', () => {
    for (const b of ['engineeringWorks', 'realEstate', 'wholesale', 'goldShop'] as const) expect(canSee(item('mx_rmTitle'), viewer([b])), b).toBe(true);
  });

  // the third review: both pages are older than 2.0, and an upgrade hid them from companies that used them
  it('keeps "Barcode labels" and "Expiry & batches" for every company, as before 2.0 (a wholesaler, a workshop, a clothes shop)', () => {
    const every: BusinessType[][] = [[], ['wholesale'], ['goldShop'], ['clothingShop'], ['engineeringWorks'], ['realEstate'], ['pharmacy'], ['market'], ['generators']];
    for (const types of every) {
      expect(canSee(item('lb_title'), viewer(types)), `labels ${types}`).toBe(true);
      expect(canSee(item('ex_title'), viewer(types)), `expiry ${types}`).toBe(true);
    }
    expect(item('lb_title').businesses).toBeUndefined();
    expect(item('ex_title').businesses).toBeUndefined();
  });

  // 2.1: a medicine warehouse is one choice that brings the pages of two others, and none of the counter's
  it('gives a medicine warehouse the wholesale and the pharmacy pages, and no counter page', () => {
    const v = viewer(['medicineWarehouse']);
    for (const key of ['ws_title', 'phm_title', 'ex_title', 'rcl_title', 'lb_title', 'mx_rmTitle']) expect(canSee(item(key), v), key).toBe(true);
    for (const key of ['of_title', 'mx_pcTitle', 'mx_dsTitle', 'mx_deliveryTitle', 'cg_title', 'cw_title', 'gd_title', 'rs_restaurant', 'mob_nav']) expect(canSee(item(key), v), key).toBe(false);
    // the till is off for it until the company turns it on (core posShown)
    expect(posShown({ businessTypes: ['medicineWarehouse'], posUse: 'auto' })).toBe(false);
    expect(canSee(item('pos_title'), { ...v, pos: false })).toBe(false);
    // the pages come with the kind of work and not the other way round: a pharmacy gets no wholesale pages
    expect(canSee(item('ws_title'), viewer(['pharmacy']))).toBe(false);
    expect(canSee(item('phm_title'), viewer(['wholesale']))).toBe(false);
  });

  it('shows Batch recall to the stock team of those that sell medicines or goods to other shops', () => {
    for (const b of ['medicineWarehouse', 'pharmacy', 'wholesale'] as const) expect(canSee(item('rcl_title'), viewer([b])), b).toBe(true);
    for (const b of ['engineeringWorks', 'realEstate', 'goldShop'] as const) expect(canSee(item('rcl_title'), viewer([b])), b).toBe(false);
    // the server sends the report to the stock role only
    const person = (permissions: Permission[]): NavViewer => ({ ...viewer(['medicineWarehouse']), admin: false, permissions });
    expect(canSee(item('rcl_title'), person(['stock']))).toBe(true);
    expect(canSee(item('rcl_title'), person(['sales']))).toBe(false);
  });
});
