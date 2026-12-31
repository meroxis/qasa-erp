import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BUSINESS_FEATURE, BUSINESS_TYPES, PLANS, PRINT_KINDS, USUAL_PAPER, posByBusiness } from '@qasa/core';
import { RESTAURANT_TEXT } from '../i18n/restaurant.ts';
import { I18nContext, isKey, makeI18n } from '../i18n.ts';
import { NAV } from '../nav.ts';
import { BUSINESS_CARDS } from '../industry/business-cards.ts';
import { printKindsFor } from '../industry/Printers.tsx';
import { DataContext } from '../components.tsx';
import { DishButton } from './Kitchen.tsx';
import { BillDialog, BillPaper, dinarPriceOf, newAreaName, nextTableName, RestaurantOrder, TableTile, TicketContent, type RestaurantPeople } from './Restaurant.tsx';

// Restaurants and cafés (2.1) in the app: the texts in the three languages (one for every refusal the server gives),
// the business type and its plan, the kitchen's own printer, and what the page works out by itself.

// what a page's requests answered, in the order it asks (null: as the app does it, nothing answered yet)
const answers = vi.hoisted(() => ({ list: null as unknown[] | null }));
vi.mock('../components.tsx', async (importOriginal) => {
  const real = await importOriginal<typeof import('../components.tsx')>();
  const answered = () => ({ data: answers.list!.shift() ?? null, error: null, loading: false, reload: () => {} });
  return { ...real, useLoad: ((...args: Parameters<typeof real.useLoad>) => (answers.list ? answered() : real.useLoad(...args))) as typeof real.useLoad };
});
afterEach(() => { answers.list = null; });

const entries = Object.entries(RESTAURANT_TEXT) as [string, readonly [string, string, string]][];
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');

describe('texts', () => {
  it('has every text in the three languages, with the same placeholders', () => {
    const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
    for (const [key, [ar, en, ku]] of entries) {
      for (const text of [ar, en, ku]) expect(text.trim(), key).not.toBe('');
      if (key.endsWith('__one')) continue;
      expect(placeholders(ar), key).toBe(placeholders(en));
      expect(placeholders(ku), key).toBe(placeholders(en));
      if (/\bshift\b/i.test(en)) expect(ku, key).toMatch(/شەفت/);
    }
  });

  it('says every refusal the server\'s restaurant gives, and every text the page asks for is there', () => {
    const server = read('../../../../packages/server/src/restaurant.ts');
    const codes = new Set([...server.matchAll(/(?:conflict\(|code: )'(rs_[a-z_]+)'/g)].map((m) => m[1]!));
    expect(codes.size).toBeGreaterThan(12);
    for (const code of codes) expect(isKey(`err_${code}`), code).toBe(true);
    for (const m of read('./Restaurant.tsx').matchAll(/\bt\('([a-zA-Z0-9_]+)'/g)) expect(isKey(m[1]!), m[1]).toBe(true);
  });
});

describe('a table on the floor', () => {
  it('with another branch\'s order on it is neither free nor to be opened', () => {
    const table = { id: 't', areaId: 'a', name: '7', seats: 4, sort: 0, active: true, order: null };
    for (const lang of ['ar', 'en', 'ku'] as const) {
      const i18n = makeI18n(lang, 'western', () => {}, () => {});
      const draw = (taken: boolean) => renderToStaticMarkup(<I18nContext.Provider value={i18n}><TableTile table={{ ...table, ...(taken ? { taken: true as const } : {}) }} order={null} now={0} onOpen={() => {}} /></I18nContext.Provider>);
      expect(draw(true)).toContain(i18n.t('rs_elsewhere'));
      expect(draw(true)).toMatch(/<button[^>]* disabled=""/);
      expect(draw(true)).not.toContain(i18n.t('rs_free'));
      expect(draw(false)).toContain(i18n.t('rs_free'));
      expect(draw(false)).not.toContain('disabled');
    }
  });
});

describe('the business type', () => {
  it('is a business type of its own, on Starter, Pro and Business, never Free, with a menu page, a card and the till', () => {
    expect(BUSINESS_TYPES).toContain('restaurant');
    expect(BUSINESS_FEATURE.restaurant).toBe('restaurant');
    expect(PLANS.free.features).not.toContain('restaurant');
    for (const p of ['starter', 'pro', 'business'] as const) expect(PLANS[p].features, p).toContain('restaurant');
    expect(NAV.flatMap((g) => g.items).find((i) => i.path === 'restaurant')).toMatchObject({ key: 'rs_restaurant', business: 'restaurant', match: ['restaurant', 'restaurant-order'] });
    expect(BUSINESS_CARDS.find((c) => c.type === 'restaurant')?.pages[0]).toBe('rs_restaurant');
    // a café sells at a counter too
    expect(posByBusiness(['restaurant'])).toBe(true);
  });

  it('prints kitchen tickets on a printer of their own, on a receipt roll, without the print window', () => {
    expect(PRINT_KINDS).toContain('kitchen');
    expect(USUAL_PAPER.kitchen).toBe('receipt80');
    expect(isKey('prn_kind_kitchen')).toBe(true);
    expect(isKey('prn_also_kitchen')).toBe(true);
    // the printer page lists the kitchen's row for a restaurant only: a shop's page keeps its six rows
    expect(printKindsFor(['restaurant'])).toContain('kitchen');
    expect(printKindsFor(['market', 'trade'])).not.toContain('kitchen');
    expect(printKindsFor(null)).toEqual(['invoice', 'voucher', 'quote', 'receipt', 'label', 'report']);
  });
});

describe('the page', () => {
  it('names the next table after the highest one', () => {
    expect(nextTableName([])).toBe('1');
    expect(nextTableName([{ name: '1' }, { name: '9' }, { name: '3' }])).toBe('10');
    expect(nextTableName([{ name: 'F1' }, { name: 'F2' }])).toBe('F3');
    expect(nextTableName([{ name: 'Window' }])).toBe('2');
  });

  it('prices a dollar item in dinars at the company rate, as the server does', () => {
    expect(dinarPriceOf({ salePrice: 12_000, saleCurrency: 'IQD' }, 142_000)).toBe(12_000);
    expect(dinarPriceOf({ salePrice: 500, saleCurrency: 'USD' }, 142_000)).toBe(7_100);
  });

  it('draws a kitchen ticket: where, which ticket, each dish with its note, and a cancel ticket says so', () => {
    const i18n = makeI18n('en', 'western', () => {}, () => {});
    const ticket = {
      orderId: 'o', number: '12', ticket: 2, kind: 'table' as const, tableName: '4', areaName: null, guests: 3, by: 'Las', at: '2026-11-26T18:30:00Z', notes: null,
      station: 'kitchen' as const, type: 'order' as const, lines: [{ itemId: 'k', code: 'KEBAB', name: { ar: 'كباب', en: 'Kebab', ku: 'کەباب' }, qtyMilli: 2_000, note: 'no onion' }]
    };
    const html = renderToStaticMarkup(<I18nContext.Provider value={i18n}><TicketContent ticket={ticket} /></I18nContext.Provider>);
    expect(html).toContain('KITCHEN');
    expect(html).toContain('Table 4');
    expect(html).toContain('#12 · Ticket 2');
    expect(html).toContain('Kebab');
    expect(html).toContain('no onion');
    const cancel = renderToStaticMarkup(<I18nContext.Provider value={i18n}><TicketContent ticket={{ ...ticket, type: 'cancel', lines: [{ ...ticket.lines[0]!, reason: 'Burnt' }] }} /></I18nContext.Provider>);
    expect(cancel).toContain('CANCEL · KITCHEN');
    expect(cancel).toContain('Cancelled: Burnt');
    // 2.1: each station's ticket says whose it is
    const grill = renderToStaticMarkup(<I18nContext.Provider value={i18n}><TicketContent ticket={{ ...ticket, station: 'grill' }} /></I18nContext.Provider>);
    expect(grill).toContain('GRILL');
    expect(grill).not.toContain('KITCHEN');
  });
});

describe('amounts typed', () => {
  it('reads dinars in Western, Arabic and Persian digits, with separators', async () => {
    const { wholeDinars } = await import('./Restaurant.tsx');
    expect(wholeDinars('25,000')).toBe(25_000);
    expect(wholeDinars('٢٥٠٠٠')).toBe(25_000);
    expect(wholeDinars('۱۰۰۰')).toBe(1_000);
    expect(wholeDinars('')).toBe(0);
  });
});

describe('the kitchen side (2.1): stations, the kitchen screen and recipes', () => {
  it('names every station in three languages, and each has a printer of its own for a restaurant only', async () => {
    const { stationKey } = await import('./Kitchen.tsx');
    const { RS_STATIONS } = await import('@qasa/core');
    for (const s of RS_STATIONS) {
      expect(isKey(stationKey(s))).toBe(true);
      expect(PRINT_KINDS).toContain(s);
      expect(USUAL_PAPER[s]).toBe('receipt80');
      expect(isKey(`prn_kind_${s}`)).toBe(true);
      expect(isKey(`prn_also_${s}`)).toBe(true);
      expect(printKindsFor(['restaurant'])).toContain(s);
      expect(printKindsFor(['market'])).not.toContain(s);
    }
    expect(read('../industry/Printers.tsx')).toContain("const STRAIGHT_KINDS: readonly PrintKind[] = ['receipt', 'label', 'kitchen', 'grill', 'bar'];");
  });

  it('turns a ticket amber, then red, as it waits; counts minutes from when it was sent', async () => {
    const { lateness, minutesAgo, LATE_MINUTES, VERY_LATE_MINUTES } = await import('./Kitchen.tsx');
    expect([lateness(0), lateness(LATE_MINUTES), lateness(VERY_LATE_MINUTES)]).toEqual(['', 'late', 'very-late']);
    const now = Date.parse('2026-11-26T18:30:00Z');
    expect(minutesAgo('2026-11-26T18:12:30Z', now)).toBe(17);
    expect(minutesAgo('2026-11-26T18:31:00Z', now)).toBe(0);
  });

  it('reads what a dish takes of an ingredient, in its unit, and the profit of a plate', async () => {
    const { marginOf, partMilli } = await import('./Kitchen.tsx');
    expect(partMilli('0.25')).toBe(250);
    expect(partMilli('٢')).toBe(2_000);
    expect(partMilli('0')).toBeNull();
    expect(partMilli('a')).toBeNull();
    expect(marginOf(12_000, 5_500)).toBe(54);
    expect(marginOf(12_000, null)).toBeNull();
    expect(marginOf(0, 100)).toBeNull();
  });

  it('puts the kitchen screen and the recipes in the menu for restaurants, with their texts', () => {
    const items = NAV.flatMap((g) => g.items);
    for (const key of ['rs_kitchenScreen', 'rs_recipes'] as const) {
      const item = items.find((i) => i.key === key);
      expect(item?.business).toBe('restaurant');
      expect(isKey(key)).toBe(true);
    }
    for (const key of Object.keys(RESTAURANT_TEXT)) {
      const words = RESTAURANT_TEXT[key as keyof typeof RESTAURANT_TEXT];
      expect(words.every((w) => w.trim().length > 0), key).toBe(true);
    }
  });
});

describe('the sum shown is the sum booked', () => {
  const name = (x: string) => ({ ar: x, en: x, ku: x });
  const line = (id: string, qtyMilli: number, unitPrice: number) => ({
    id, lineNo: 1, itemId: id, code: id, name: name(id), qtyMilli, unitPrice, amount: (qtyMilli * unitPrice) / 1000, note: null, ticket: 1, sentAt: null, voided: null, paidMilli: 0,
    unpaidMilli: qtyMilli, addedBy: 'Las', station: 'kitchen' as const, readyAt: null, servedAt: null
  });
  const order = {
    id: 'o', number: '7', kind: 'table' as const, tableId: 't', tableName: '4', areaId: 'a', areaName: null, guests: 2, partyId: null, partyName: null, phone: null, address: null, notes: null,
    status: 'open' as const, warehouseId: 'w', openedBy: 'Las', openedAt: '2026-12-16T18:00:00Z', closedAt: null, closedBy: null, billPrintedAt: null, tickets: 1, cancelReason: null,
    total: 3_000, paid: 0, unpaid: 3_000, unsent: 0, ready: 0, lines: [line('Tea', 3_000, 1_000)], sales: []
  };
  const sums = { gross: 3_000, offerTotal: 1_000, offers: [{ offerId: 'b', names: name('Buy 2, get 1'), discount: 1_000 }], discount: 100, total: 1_900, cash: 2_000 };

  it('pays the lines shown, at the sum shown: the rounded cash, or the exact total on account', async () => {
    const { payBody } = await import('./Restaurant.tsx');
    const shown = [{ line: { id: 'l1' }, qtyMilli: 3_000 }];
    expect(payBody('s', shown, sums, 'cash', 10_000)).toEqual({ shiftId: 's', lines: [{ lineId: 'l1', qtyMilli: 3_000 }], expected: 2_000, discount: 100, tendered: 10_000 });
    expect(payBody('s', shown, sums, 'account', 0, ['tok'])).toEqual({
      shiftId: 's', lines: [{ lineId: 'l1', qtyMilli: 3_000 }], expected: 1_900, discount: 100, payments: [{ method: 'account', amount: 1_900 }], approvals: ['tok']
    });
    expect(payBody('s', shown, sums, 'cash', 1_000)).not.toHaveProperty('tendered');
  });

  it('prints the bill with that sum, its offers and rounding, the company\'s own lines, and the shop\'s day after midnight', async () => {
    const { BillContent } = await import('./Restaurant.tsx');
    const { DataContext } = await import('../components.tsx');
    const { setPrintSetup } = await import('../industry/print-api.ts');
    setPrintSetup({ profile: { showLogo: true, logo: { mime: 'image/png', data: 'AAAA' }, address: '60 Street, Erbil', phone: '0750 000 0000', taxNumber: 'TX-9', footer: 'See you again' } as never });
    const i18n = makeI18n('en', 'western', () => {}, () => {});
    // one in the morning here: still yesterday in UTC (Iraq is three hours ahead)
    const at = new Date(2026, 11, 16, 1, 5);
    const html = renderToStaticMarkup(
      <DataContext.Provider value={{ accounts: [], settings: { companyName: name('Las Café') }, plan: { features: [] }, online: true } as never}>
        <I18nContext.Provider value={i18n}><BillContent order={order as never} people={2} sums={sums} at={at} /></I18nContext.Provider>
      </DataContext.Provider>
    );
    for (const text of ['Las Café', '60 Street, Erbil', '0750 000 0000', 'TX-9', 'See you again', 'data:image/png;base64,AAAA', 'qasaerp.com', 'Buy 2, get 1', i18n.date('2026-12-16'), '01:05']) expect(html, text).toContain(text);
    expect(html).toContain(i18n.money(2_000, 'IQD'));
    // each of two pays half of it
    expect(html).toContain(i18n.money(1_000, 'IQD'));
    expect(html.match(/pos-r-total.*?<\/div>/)![0]).toContain(i18n.money(2_000, 'IQD'));
    setPrintSetup({ profile: null as never });
  });

  it('marks a bill printed only when it went to the printer or its window opened', async () => {
    const { billWasPrinted } = await import('./Restaurant.tsx');
    expect((['printed', 'dialog', 'failed', 'busy'] as const).map(billWasPrinted)).toEqual([true, true, false, false]);
  });

  it('says the two sums when the server refuses a payment, in the three languages', async () => {
    const { errorMessages } = await import('../components.tsx');
    const { ApiError } = await import('../api.ts');
    for (const lang of ['ar', 'en', 'ku'] as const) {
      const i18n = makeI18n(lang, 'western', () => {}, () => {});
      const [said] = errorMessages(new ApiError(409, 'rs_total_changed', { shown: 3_000, now: 2_000 }), i18n);
      expect(said).toContain(i18n.money(3_000, 'IQD'));
      expect(said).toContain(i18n.money(2_000, 'IQD'));
    }
    expect(errorMessages(new ApiError(409, 'count_again', { items: 2, codes: 'RICE, TEA' }), makeI18n('en', 'western', () => {}, () => {}))[0]).toContain('RICE, TEA');
  });
});

// 2.1: the bill followed the screen's language, while the till's receipt follows the customer's
describe('the bill\u2019s language', () => {
  const name = (ar: string, en: string, ku: string) => ({ ar, en, ku });
  const order = {
    id: 'o', number: '7', kind: 'table' as const, tableId: 't', tableName: '4', areaId: 'a', areaName: null, guests: 2, partyId: 'p', partyName: 'Las', phone: null, address: null, notes: null,
    status: 'open' as const, warehouseId: 'w', openedBy: 'Mer', openedAt: '2026-12-16T18:00:00Z', closedAt: null, closedBy: null, billPrintedAt: null, tickets: 1, cancelReason: null,
    total: 3_000, paid: 0, unpaid: 3_000, unsent: 0, ready: 0, sales: [],
    lines: [{
      id: 'l', lineNo: 1, itemId: 'i', code: 'TEA', name: name('شاي', 'Tea', 'چا'), qtyMilli: 3_000, unitPrice: 1_000, amount: 3_000, note: null, ticket: 1, sentAt: null, voided: null,
      paidMilli: 0, unpaidMilli: 3_000, addedBy: 'Mer', station: 'kitchen' as const, readyAt: null, servedAt: null
    }]
  };
  const sums = { gross: 3_000, offerTotal: 0, offers: [], discount: 0, total: 3_000, cash: 3_000 };
  const draw = (node: ReactNode, screen: 'ar' | 'en' | 'ku') => renderToStaticMarkup(
    <DataContext.Provider value={{ accounts: [], settings: { companyName: name('مقهى لاس', 'Las Café', 'کافێی لاس') }, plan: { features: [] }, online: true } as never}>
      <I18nContext.Provider value={makeI18n(screen, 'western', () => {}, () => {})}>{node}</I18nContext.Provider>
    </DataContext.Provider>
  );
  const bill = (lang: 'ar' | 'en' | 'ku', screen: 'ar' | 'en' | 'ku' = 'ar') => draw(<BillPaper order={order as never} people={1} sums={sums} lang={lang} />, screen);

  it('is the paper\u2019s own, every text on it, whatever the screen is in', () => {
    const ku = bill('ku');
    expect(ku).toContain('<div class="rs-bill-host" dir="rtl" lang="ckb">');
    for (const text of ['کافێی لاس', RESTAURANT_TEXT.rs_bill[2], 'مێزی 4', 'چا', RESTAURANT_TEXT.rs_billNotReceipt[2]]) expect(ku, text).toContain(text);
    expect(ku).not.toContain(RESTAURANT_TEXT.rs_billNotReceipt[0]);
    const en = bill('en');
    expect(en).toContain('<div class="rs-bill-host" dir="ltr" lang="en">');
    for (const text of ['Las Café', 'BILL', 'Table 4', 'Tea', 'Not a receipt']) expect(en, text).toContain(text);
    expect(bill('ar', 'en')).toContain('<div class="rs-bill-host" dir="rtl" lang="ar">');
    // no sum changes with the language
    for (const lang of ['ar', 'en', 'ku'] as const) expect(bill(lang)).toContain(makeI18n(lang, 'western', () => {}, () => {}).money(3_000, 'IQD'));
  });

  it('starts at the customer\u2019s language, else the screen\u2019s, and can be changed before printing', () => {
    const picked = (partyLang: 'ar' | 'en' | 'ku' | null | undefined) => {
      answers.list = [null];
      const html = draw(<BillDialog order={{ ...order, ...(partyLang === undefined ? {} : { partyLang }) } as never} cashier={false} onClose={() => {}} />, 'ar');
      expect(html).toContain(`<span>${RESTAURANT_TEXT.rs_billLang[0]}</span><select class="input">`);
      return /<option value="(\w+)" selected="">/.exec(html)?.[1];
    };
    expect(picked('ku')).toBe('ku');
    expect(picked('en')).toBe('en');
    // no customer, none saved, or an office PC from before 2.1, which does not say
    expect(picked(null)).toBe('ar');
    expect(picked(undefined)).toBe('ar');
    // the bill takes the one picked, and the kitchen's tickets stay in the staff's
    expect(read('./Restaurant.tsx')).toContain('{p && <Bill order={order} people={people} sums={p} lang={lang} />}');
    expect(read('../industry/KitchenQueue.tsx')).not.toContain('paperLangFor');
  });

  it('is named with the word the bill has in each language', () => {
    expect(RESTAURANT_TEXT.rs_billLang).toEqual(['لغة الحساب', 'Bill language', 'زمانی حیساب']);
    expect(RESTAURANT_TEXT.rs_printBill[0]).toContain('الحساب');
    expect(RESTAURANT_TEXT.rs_printBill[2]).toContain('حیساب');
  });
});

describe('the restaurant\u2019s screens (2.1)', () => {
  const css = read('../styles.css').replace(/\r\n/g, '\n');
  const draw = (node: ReactNode, lang: 'ar' | 'en' | 'ku' = 'en') => renderToStaticMarkup(
    <DataContext.Provider value={{ accounts: [], settings: { defaultRateX100: 142_000 }, plan: { features: ['restaurant'] }, online: true } as never}>
      <I18nContext.Provider value={makeI18n(lang, 'western', () => {}, () => {})}>{node}</I18nContext.Provider>
    </DataContext.Provider>
  );
  const everyone: RestaurantPeople = { admin: true, waiter: true, cashier: true, supervisor: true, stock: true };
  const greens = (unsent: number, who = everyone) => {
    const line = { id: 'l', lineNo: 1, itemId: 'i', code: 'TEA', name: { ar: 'شاي', en: 'Tea', ku: 'چا' }, qtyMilli: 1_000, unitPrice: 1_000, amount: 1_000, note: null, ticket: unsent ? null : 1, sentAt: null, voided: null, paidMilli: 0, unpaidMilli: 1_000, addedBy: 'Mer', station: null, readyAt: null, servedAt: null };
    answers.list = [{
      id: 'o', number: '7', kind: 'table', tableId: 't', tableName: '4', areaId: 'a', areaName: null, guests: 2, partyId: null, partyName: null, phone: null, address: null, notes: null, status: 'open',
      warehouseId: 'w', openedBy: 'Mer', openedAt: '2026-12-16T18:00:00Z', closedAt: null, closedBy: null, billPrintedAt: null, tickets: 1, cancelReason: null, partyLang: null,
      total: 1_000, paid: 0, unpaid: 1_000, unsent, ready: 0, lines: [line], sales: []
    }, [], []];
    const html = draw(<RestaurantOrder id="o" who={who} />);
    return [...html.matchAll(/<button [^>]*class="([^"]*)"[^>]*>(.*?)<\/button>/g)].filter((m) => m[1]!.split(' ').includes('primary')).map((m) => m[2]!.replace(/<[^>]*>/g, ''));
  };

  it('have one green button at a time: send what the kitchen does not have, then pay', () => {
    expect(greens(1)).toEqual(['Send to the kitchen (1)']);
    expect(greens(0)).toEqual(['Pay all']);
    // a waiter who takes no money has none once everything is sent
    expect(greens(0, { ...everyone, cashier: false })).toEqual([]);
  });

  it('name a new area in each language\u2019s own word', () => {
    expect(newAreaName(3)).toEqual({ ar: 'القسم 3', en: 'Area 3', ku: 'بەش 3' });
    expect(read('./Restaurant.tsx')).toContain('restaurantApi.saveArea(null, { name: newAreaName(areas.length + 1) })');
  });

  it('say which dish is open, not by its colour alone', () => {
    const dish = (open: boolean) => draw(<DishButton name="Kebab" parts={open ? 2 : null} open={open} onOpen={() => {}} />);
    expect(dish(true)).toContain('class="rs-dish on" aria-pressed="true"');
    expect(dish(false)).toContain('class="rs-dish" aria-pressed="false"');
    expect(css).toContain('.rs-dish.on { background: var(--accent-soft); color: var(--ink); }');
    expect(read('./Kitchen.tsx')).toContain('open={dishId === d.id}');
  });

  it('keep words inside a table\u2019s tile and a kitchen card\u2019s head, and join Arabic letters on a ticket', () => {
    expect(css).toContain('.rs-table .chip { white-space: normal; text-align: center; max-inline-size: 100%; }');
    expect(css.indexOf('\n.rs-table .chip {')).toBeGreaterThan(css.indexOf('\n.chip {'));
    expect(/\n\.rs-kticket-head \{[^}]*\}/.exec(css)?.[0]).toContain('flex-wrap: wrap;');
    expect(css).toContain('\n.rs-kticket .rs-ticket-note {');
    // letter-spacing on the restaurant's paper and screens is English's alone
    const spaced = [...css.matchAll(/\n *(\.rs-[^{]*)\{([^}]*)\}/g)].filter((m) => /letter-spacing/.test(m[2]!)).map((m) => m[1]!.trim());
    expect(spaced).toEqual(['.rs-ticket-head:lang(en)']);
  });

  it('keep the order beside a long menu, with its lines scrolling inside themselves', () => {
    const wide = /\n@media screen and \(min-width: 901px\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
    expect(wide).toMatch(/\.rs-order > \.rs-ticket \{\s*position: sticky; inset-block-start: 0; overflow: auto;\s*max-block-size: calc\(100dvh - /);
    // (the list alone would give way to everything else in the card: it keeps its height, and the card scrolls)
    expect(wide).toMatch(/\.rs-order \.rs-lines \{ flex-shrink: 0; max-height: max\(160px, calc\(100dvh - \d+px\)\); \}/);
    // after the usual rule for the lines, or that one would win; one column below 901 px, where nothing is pinned
    expect(css.indexOf('\n@media screen and (min-width: 901px) {')).toBeGreaterThan(css.indexOf('\n.rs-lines {'));
    expect(css).toContain('@media (max-width: 900px) { .rs-order { grid-template-columns: 1fr; } }');
  });

  it('call the printers what the app calls them in Kurdish', () => {
    for (const [key, [, , ku]] of entries) expect(ku, key).not.toContain('پرینتەر');
    expect(RESTAURANT_TEXT.rs_kitchenHint[2]).toContain('چاپکەرەکان');
  });
});

describe('what the pages reach', () => {
  const page = read('./Restaurant.tsx');
  it('closed orders of today from the room, to open one again', () => {
    expect(RESTAURANT_TEXT.rs_closedToday).toEqual(['أُغلقت اليوم', 'Closed today', 'ئەمڕۆ داخراون']);
    expect(page).toContain('<ClosedToday />');
    expect(page).toContain("restaurantApi.orders({ status: 'closed', from: today, to: today })");
  });
  it('a customer on an order, a supervisor for a discount, and what the page does without the plan', () => {
    expect(page).toContain('<PartyPicker type="customer"');
    expect(page).toContain('partyId: partyId || null');
    expect(page).toContain('useSupervisor(');
    expect(page).toContain("!plan.features.includes('restaurant')) return <><LockedFeature feature=\"restaurant\"");
  });
  it('one word for takeaway in Kurdish, in the app, the phone and the notes', () => {
    const win = (text: string) => text.split('\n').filter((l) => l.includes('بردنەوە'));
    expect(win(read('../i18n/restaurant.ts'))).toEqual([]);
    expect(win(read('../../../mobile/src/staff/i18n.ts'))).toEqual([]);
    expect(win(read('../../../desktop/release-notes/2.1.0.md'))).toEqual([]);
  });
  it('never shows a raw error on the kitchen screen', () => {
    expect(read('./Kitchen.tsx')).not.toContain('e.message');
  });
});
