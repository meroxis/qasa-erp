import { readFileSync } from 'node:fs';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { todayIso } from '@qasa/core';
import { comboRows, DataContext } from '../components.tsx';
import { I18nContext, makeI18n } from '../i18n.ts';
import type { ItemView } from '../api.ts';
import type { GoldDocKind, GoldDocView } from '../industry/gold-api.ts';
import type { MedicineView } from '../industry/pharmacy-api.ts';
import { pharmacyApi } from '../industry/pharmacy-api.ts';
import { ROWS_AT_ONCE } from '../industry/LongList.tsx';
import type { LinkableDocView } from '../industry/works-api.ts';
import { Delivery } from './Delivery.tsx';
import { withFound } from './EngineeringWorks.tsx';
import { DocList, GOLD_DOCS_AT_ONCE, newestDocs } from './Gold.tsx';
import { ItemDetail, movePath } from './Items.tsx';
import { dishMargin, IngredientName, Recipes } from './Kitchen.tsx';
import { MoreReports } from './MoreReports.tsx';
import { ControlledRegisterView, Medicines } from './Pharmacy.tsx';
import { SlowStock } from './SlowStock.tsx';

// Lists that ended without a word: what a page asks for, that its totals and its files hold every row, and that it
// says when some are not shown yet. (Server side: brief, slow-stock, gold, market-extras and works tests.)

// what the server answers, by address; every address asked is kept
const server = vi.hoisted(() => ({ asked: [] as string[], answer: (_url: string): unknown => null }));
vi.mock('../api.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api.ts')>()),
  request: async (_method: string, url: string) => { server.asked.push(url); return server.answer(url); }
}));
// what the page's requests answered, by the order it asks (nothing: it only asks)
const loads = vi.hoisted(() => ({ data: [] as unknown[], started: [] as (() => Promise<unknown>)[] }));
vi.mock('../components.tsx', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../components.tsx')>()),
  useLoad: (load: () => Promise<unknown>) => { loads.started.push(load); return { data: loads.data.shift() ?? null, error: null, loading: false, reload: () => {} }; }
}));
afterEach(() => { server.asked = []; server.answer = () => null; loads.data = []; loads.started = []; });

const draw = (node: ReactNode, lang: 'ar' | 'en' | 'ku' = 'en') => renderToStaticMarkup(
  <DataContext.Provider value={{ accounts: [], settings: { defaultRateX100: 142_000 }, seesBooks: true, permissions: ['admin', 'sales', 'purchases', 'stock'], plan: { features: ['delivery', 'pharmacy', 'goldShop'] }, online: true } as never}>
    <I18nContext.Provider value={makeI18n(lang, 'western', () => {}, () => {})}>{node}</I18nContext.Provider>
  </DataContext.Provider>
);
const one = (t: string) => ({ ar: t, en: t, ku: t });
const src = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const rowsOf = (html: string) => [...html.matchAll(/ITEM-(\d+)</g)].length;

describe('delivery: today’s finished orders', () => {
  it('are those that finished today, not those taken today', async () => {
    draw(<Delivery tab="board" />);
    for (const load of loads.started) await load().catch(() => {});
    const lists = server.asked.filter((u) => u.startsWith('/api/delivery/orders'));
    expect(lists).toEqual(['/api/delivery/orders?status=open', `/api/delivery/orders?finishedOn=${todayIso()}`]);
  });
});

describe('sales and profit by item, slow sellers', () => {
  const sold = Array.from({ length: 700 }, (_, i) => ({ itemId: `i${i}`, code: `C${i}`, name: one(`ITEM-${i}`), qtyMilli: 1_000, sales: 1_000, cost: 400, profit: 600 }));

  it('draw a few hundred rows, say how many are left, and total every one', () => {
    for (const tab of ['sales-items', 'profit'] as const) {
      loads.data = [{ from: '2026-12-01', to: '2026-12-31', rows: sold }];
      const html = draw(<MoreReports tab={tab} />);
      expect(rowsOf(html), tab).toBe(ROWS_AT_ONCE);
      expect(html, tab).toContain('400 more rows not shown');
      expect(html, tab).toContain('700,000');
    }
    // the Excel file is made of all the rows, not of those drawn
    expect(src('./MoreReports.tsx')).toContain('...rows.map((r) => [r.code, i18n.name(r.name), r.qtyMilli / 1000');
  });

  it('does the same for what sits on the shelf', () => {
    const rows = sold.map((r) => ({ ...r, barcode: '', unit: 'piece', categoryId: null, categoryName: null, value: 1_000, soldMilli: 0, lastSale: null, idleDays: 120, coverDays: null, firstIn: null }));
    loads.data = [[], [], { rows, total: { items: 700, qtyMilli: 700_000, value: 700_000 } }];
    const html = draw(<SlowStock date="2026-12-31" />);
    expect(rowsOf(html)).toBe(ROWS_AT_ONCE);
    expect(html).toContain('400 more rows not shown');
    expect(src('./SlowStock.tsx')).toContain('slowStockCsv(rows, withValue,');
  });
});

describe('the medicines of a pharmacy', () => {
  const med = (i: number) => ({ itemId: `m${i}`, code: `M${i}`, barcode: '', name: one(`ITEM-${i}`), unit: 'piece', price: 1_000, currency: 'IQD', active: true, stockMilli: 0, nearestExpiry: null, hasDetails: true,
    genericName: '', form: 'tablet', strength: '', manufacturer: '', rxOnly: false, controlled: false, shelf: '' }) as MedicineView;
  /** a server with this many medicines: at most 500 in one answer, 200 when it is not told how many */
  const serve = (total: number) => {
    server.answer = (url) => {
      const q = new URL(url, 'http://x').searchParams;
      const offset = Number(q.get('offset') ?? 0);
      const limit = Number(q.get('limit') ?? 200);
      expect(limit).toBeGreaterThan(0);
      expect(limit).toBeLessThanOrEqual(500);
      return { items: Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, i) => med(offset + i)), total };
    };
  };

  it('come as many as asked for, or all of them, with how many there are', async () => {
    serve(1_205);
    const first = await pharmacyApi.firstMedicines({ q: 'para' }, ROWS_AT_ONCE);
    expect([first.items.length, first.total]).toEqual([ROWS_AT_ONCE, 1_205]);
    expect(server.asked).toEqual([`/api/pharmacy/items?q=para&limit=${ROWS_AT_ONCE}&offset=0`]);
    const all = await pharmacyApi.firstMedicines({}, Number.POSITIVE_INFINITY);
    expect(new Set(all.items.map((m) => m.itemId)).size).toBe(1_205);
    // (the Rx and controlled marks on a sale take every one, as before)
    expect(await pharmacyApi.controlledItemIds()).toHaveLength(1_205);
    serve(0);
    expect(await pharmacyApi.firstMedicines({}, ROWS_AT_ONCE)).toEqual({ items: [], total: 0 });
  });

  it('say how many are not shown yet, with a way to see them', async () => {
    serve(1_205);
    draw(<Medicines />);
    const page = await loads.started[0]!() as { items: MedicineView[]; total: number };
    loads.data = [page];
    const html = draw(<Medicines />);
    expect(rowsOf(html)).toBe(ROWS_AT_ONCE);
    expect(html).toContain('905 more rows not shown');
    expect(html).toContain('Show all');
    loads.data = [{ items: page.items.slice(0, 5), total: 5 }];
    expect(draw(<Medicines />)).not.toContain('more-rows');
  });

  it('are all there to choose from for the register of one controlled medicine', async () => {
    serve(1_205);
    draw(<ControlledRegisterView />);
    const all = await loads.started[0]!() as { items: MedicineView[] };
    expect(server.asked[0]).toContain('controlled=1');
    expect(new Set(all.items.map((m) => m.itemId)).size).toBe(1_205);
    // and the last of them is found by typing its code
    loads.data = [all];
    expect(comboRows(all.items.map((m) => ({ id: m.itemId, code: m.code, label: m.name.en })), 'M1204').map((o) => o.id)).toEqual(['m1204']);
  });
});

describe('a gold shop’s documents', () => {
  const doc = (kind: GoldDocKind, i: number, date: string, status = 'posted') => ({ id: `${kind}-${i}`, kind, number: `${kind}-${i}`, date, status, createdAt: `${date}T10:00:00.${String(i).padStart(3, '0')}Z`,
    partyName: null, customerName: 'Raz', karat: 21, weightMg: 1_000, karatOut: null, weightOutMg: null, amount: 0, currency: 'IQD', lines: [] }) as unknown as GoldDocView;
  /** 300 purchases of old gold since one draft receipt of a supplier */
  const serve = () => {
    const kept = [...Array.from({ length: 300 }, (_, i) => doc('buy', i, '2026-12-20')).reverse(), doc('receipt', 1, '2026-12-01', 'draft')];
    server.answer = (url) => {
      const q = new URL(url, 'http://x').searchParams;
      return kept.filter((d) => !q.get('kind') || d.kind === q.get('kind')).slice(0, Number(q.get('limit') ?? 200));
    };
  };

  it('are asked for kind by kind, so a draft receipt stays in the suppliers’ list', async () => {
    serve();
    draw(<DocList kinds={['receipt', 'delivery']} reloadKey={0} onChange={() => {}} />);
    loads.data = [await loads.started[0]!()];
    const html = draw(<DocList kinds={['receipt', 'delivery']} reloadKey={0} onChange={() => {}} />);
    expect(html).toContain('receipt-1');
    expect(html).toContain('Post</button>');
    expect(html).not.toContain('No documents yet');
    expect(html).not.toContain('more-rows');
  });

  it('say when older ones are not shown, newest first across the kinds', async () => {
    serve();
    const cut = await newestDocs(['buy', 'receipt'], GOLD_DOCS_AT_ONCE);
    expect(cut.more).toBe(true);
    expect(cut.rows).toHaveLength(GOLD_DOCS_AT_ONCE + 1);
    expect([cut.rows[0]!.id, cut.rows.at(-1)!.id]).toEqual(['buy-299', 'receipt-1']);
    loads.data = [cut];
    const html = draw(<DocList kinds={['buy', 'melt']} reloadKey={0} onChange={() => {}} />);
    expect(html).toContain('Older documents are not shown yet');
    expect(html).toContain('Show more');
    const all = await newestDocs(['buy', 'receipt'], GOLD_DOCS_AT_ONCE * 2);
    expect([all.rows.length, all.more]).toEqual([301, false]);
  });
});

describe('an item’s movements', () => {
  it('open the document that moved it: goods on consignment and gold have no invoice', () => {
    expect(movePath('sale', 'x')).toBe('invoice/x');
    expect(movePath('purchase_return_cancel', 'x')).toBe('invoice/x');
    expect(movePath('opening', 'x')).toBe('stock-doc/x');
    expect(movePath('transfer_cancel', 'x')).toBe('stock-doc/x');
    expect(movePath('adjustment', 'x')).toBe('stock-adjustment/x');
    for (const s of ['consignment_receipt', 'consignment_receipt_cancel', 'consignment_return', 'consignment_return_cancel']) expect(movePath(s, 'x'), s).toBe('consignment/docs');
    for (const s of ['gold_receipt', 'gold_receipt_cancel']) expect(movePath(s, 'x'), s).toBe('gold/suppliers');
  });

  it('are named in the three languages, never by the server’s own code', () => {
    const move = (id: number, sourceType: string) => ({ id, date: '2026-12-01', warehouseCode: 'MAIN', qtyMilli: 1_000, value: 1_000, sourceType, sourceId: 'd', sourceNumber: 'GR-2026-0001', balanceQtyMilli: 1_000 });
    const item = { id: 'i', code: 'RING', barcode: '', name: one('Ring'), unit: 'piece', salePrice: 0, saleCurrency: 'IQD', trackStock: true, trackBatches: false, active: true, units: [], qtyMilli: 1_000, value: 1_000, stock: [], hasMoves: true,
      moves: [move(1, 'gold_receipt'), move(2, 'gold_receipt_cancel'), move(3, 'consignment_receipt')] };
    for (const lang of ['ar', 'en', 'ku'] as const) {
      loads.data = [item];
      const html = draw(<ItemDetail id="i" />, lang);
      expect(html, lang).toContain('GR-2026-0001');
      expect(html, lang).not.toMatch(/gold_receipt|consignment_receipt/);
    }
  });
});

describe('the dishes of the Recipes page', () => {
  const dish = (i: number) => ({ id: `d${i}`, code: `D${i}`, barcode: '', name: one(`ITEM-${i}`), unit: 'piece', salePrice: 5_000, saleCurrency: 'IQD', trackStock: false });
  const page = (n: number, lang: 'ar' | 'en' | 'ku' = 'en') => {
    loads.data = [Array.from({ length: n }, (_, i) => dish(i)), []];
    return draw(<Recipes who={{ admin: true, stock: true } as never} />, lang);
  };

  it('say how many are not shown yet, with a way to see them', () => {
    const html = page(750);
    expect(rowsOf(html)).toBe(ROWS_AT_ONCE);
    expect(html).toContain('<li class="more-rows no-print">');
    expect(html).toContain('450 more rows not shown');
    expect(html).toContain('Show 300 more');
    expect(html).toContain('Show all');
    for (const lang of ['ar', 'ku'] as const) expect(page(750, lang), lang).toContain('450');
    // (the line looks the same as a table's)
    expect(src('../styles.css')).toContain('.more-rows td, li.more-rows { text-align: center;');
  });

  it('are all shown when they are few', () => {
    expect(rowsOf(page(ROWS_AT_ONCE))).toBe(ROWS_AT_ONCE);
    expect(page(ROWS_AT_ONCE)).not.toContain('more-rows');
  });
});

describe('a recipe', () => {
  it('names an ingredient switched off since, and marks it', () => {
    const was = { name: { ar: 'رز', en: 'Rice', ku: 'برنج' } };
    for (const [lang, name, off] of [['ar', 'رز', 'موقوف'], ['en', 'Rice', 'Inactive'], ['ku', 'برنج', 'ناچالاک']] as const) {
      const html = draw(<IngredientName item={undefined} was={was} />, lang);
      expect(html).toContain(name);
      expect(html).toContain(`<span class="chip warn small">${off}</span>`);
      expect(draw(<IngredientName item={was} was={was} />, lang)).toBe(name);
    }
    expect(src('./Kitchen.tsx')).toContain('<IngredientName item={it} was={was} />');
    expect(src('./Kitchen.tsx')).toContain('const unit = it?.unit ?? was?.unit;');
  });

  it('works out the profit of a dish priced in dollars at the company’s rate', () => {
    const dish = (salePrice: number, saleCurrency: ItemView['saleCurrency']) => ({ salePrice, saleCurrency });
    // $10.00 at 1,420 is 14,200 dinars
    expect(dishMargin(dish(1_000, 'USD'), 2_000, 142_000)).toBe(86);
    expect(dishMargin(dish(10_000, 'IQD'), 2_000, 142_000)).toBe(80);
    // no rate, or an ingredient with no cost: nothing rather than a wrong figure
    expect(dishMargin(dish(1_000, 'USD'), 2_000, 0)).toBeNull();
    expect(dishMargin(dish(1_000, 'USD'), null, 142_000)).toBeNull();
  });
});

describe('the cost of a job: its documents', () => {
  const doc = (id: string, number: string): LinkableDocView => ({ kind: 'invoice', id, number, date: '2026-03-05', party: 'Las', description: '', amount: 1_000, free: 1_000 });

  it('keep the newest and add what a search finds, each once', () => {
    const newest = [doc('b', 'PI-2026-0205'), doc('a', 'PI-2026-0204')];
    const all = withFound(newest, [doc('old', 'PI-2026-0001'), doc('a', 'PI-2026-0204')]);
    expect(all.map((d) => d.id)).toEqual(['b', 'a', 'old']);
    // and the box finds it by the number typed
    expect(comboRows(all.map((d) => ({ id: d.id, code: d.number ?? '', label: d.party })), 'PI-2026-0001').map((o) => o.id)).toEqual(['old']);
  });

  it('are looked for on the server as they are typed', () => {
    expect(src('../components.tsx')).toContain('setOpen(true); onQuery?.(e.target.value); }}');
    const works = src('./EngineeringWorks.tsx');
    expect(works).toContain('onQuery={setTyped}');
    expect(works).toContain('worksApi.linkable(kind, q).then((more) => { if (alive) setFound((had) => withFound(had, more)); }');
    expect(works).toContain('const picked = all.find((d) => d.id === docId);');
    expect(works).toContain('<ErrorBox error={docs.error ?? error} />');
  });
});
