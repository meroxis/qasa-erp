import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ItemView } from '../api.ts';
import { I18nContext, makeI18n } from '../i18n.ts';
import { cartCounts, type CartLine } from './shared.ts';
import { medicineLine, PosTile } from './Tiles.tsx';

// 2.0.x: a tile says how much of its item the sale has already: a number on its corner, and in words for a screen reader.
const item = (over: Partial<ItemView> = {}) => ({
  id: 'inv', code: 'INV-5K', barcode: null, name: { ar: 'انفرتر 5 كيلوواط', en: 'Inverter 5 kW', ku: 'ئینڤێرتەر 5 کیلۆوات' }, unit: 'piece', units: [], saleUnit: null,
  salePrice: 908_800, saleCurrency: 'IQD', trackStock: true, qtyMilli: 9000, ...over
}) as unknown as ItemView;
const wrap = (node: ReactNode, lang: 'ar' | 'en' | 'ku' = 'en') => renderToStaticMarkup(
  <I18nContext.Provider value={makeI18n(lang, 'western', () => {}, () => {})}>{node}</I18nContext.Provider>
);
const tile = (over: Partial<Parameters<typeof PosTile>[0]> = {}) => (
  <PosTile item={item()} currency="IQD" priceRate={142_000} medicine={null} inSale={0} editing={false} quick={false} onTap={() => {}} {...over} />
);

describe('how much of an item is in the sale', () => {
  const line = (id: string, qtyMilli: number, unit: string | null = null) => ({ item: item({ id }), qtyMilli, unit, unitPrice: 1 }) as CartLine;
  const base = (l: CartLine) => l.qtyMilli * (l.unit === 'roll' ? 20 : 1);

  it('adds its lines, in the unit they are sold in', () => {
    const counts = cartCounts([line('inv', 2000), line('pipe', 3000, 'roll')], base);
    expect(counts.get('inv')).toBe(2000);
    expect(counts.get('pipe')).toBe(3000);
    expect(counts.has('ac')).toBe(false);
    expect(cartCounts([], base).size).toBe(0);
  });

  it('counts in the base unit when the same item is there in two units (1 roll of 20 m and 5 m are 25)', () => {
    expect(cartCounts([line('pipe', 1000, 'roll'), line('pipe', 5000)], base).get('pipe')).toBe(25_000);
  });
});

describe('a tile', () => {
  it.each([['ar', 'في هذا البيع'], ['en', 'in this sale'], ['ku', 'لەم فرۆشتنەدا']] as const)('%s: shows the number on its corner, and says it in words', (lang, words) => {
    const html = wrap(tile({ inSale: 2000 }), lang);
    expect(html).toMatch(/<span class="pos-tile-count num" aria-hidden="true">2<\/span>/);
    expect(html).toContain(`<span class="visually-hidden">2 ${words}</span>`);
    expect(wrap(tile({ inSale: 1_250 }))).toContain('>1.25</span>');
  });

  it('shows no number for what the sale has none of, nor while the quick buttons are being chosen', () => {
    expect(wrap(tile())).not.toContain('pos-tile-count');
    const editing = wrap(tile({ inSale: 2000, editing: true, quick: true }));
    expect(editing).not.toContain('pos-tile-count');
    expect(editing).toContain('aria-pressed="true"');
    expect(editing).toContain('★');
    expect(wrap(tile())).not.toContain('aria-pressed');
  });

  it('still says its name, price, stock, that it is out of stock, and a medicine’s generic name', () => {
    const html = wrap(tile({ medicine: 'Paracetamol · A3' }));
    for (const s of ['Inverter 5 kW', '908,800', 'Stock: 9', 'Paracetamol · A3']) expect(html).toContain(s);
    expect(wrap(tile({ item: item({ qtyMilli: 0 }) }))).toContain('class="pos-tile out"');
    expect(medicineLine({ genericName: 'Paracetamol', shelf: 'A3', rxOnly: true })).toBe('Paracetamol · A3 · Rx');
    expect(medicineLine({ genericName: null, shelf: 'A3', rxOnly: true })).toBeNull();
    expect(medicineLine(undefined)).toBeNull();
  });
});
