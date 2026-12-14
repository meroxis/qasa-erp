import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { DataContext } from '../components.tsx';
import { I18nContext, makeI18n } from '../i18n.ts';
import { may } from '../may.ts';
import type { ItemView } from '../api.ts';
import { RemoveItem } from './Items.tsx';

// 2.0.0: an item that has moved can't be deleted; an admin removes it (hidden from new work, kept in the books) and
// can restore it. The confirm says what removing does and warns when the item still has stock.

vi.mock('../api.ts', async (importOriginal) => ({ ...(await importOriginal<typeof import('../api.ts')>()), api: new Proxy({}, { get: () => () => new Promise(() => {}) }) }));

const i18n = makeI18n('en', 'western', () => {}, () => {});
const item = (over: Partial<ItemView> = {}): ItemView => ({
  id: 'i1', code: 'RICE', barcode: '', name: { ar: 'رز', en: 'Rice 5 kg', ku: 'برنج' }, unit: 'piece', salePrice: 12_000, saleCurrency: 'IQD',
  trackStock: true, active: true, qtyMilli: 8_000, value: 72_000, hasMoves: true, units: [], saleUnit: null, purchaseUnit: null, updatedAt: null,
  trackBatches: false, trackExpiry: false, categoryId: null, brandId: null, reorderMilli: null, ...over
} as ItemView);
const render = (it: ItemView) => renderToStaticMarkup(
  <I18nContext.Provider value={i18n}>
    <DataContext.Provider value={{ accounts: [], settings: null, plan: null, online: true, permissions: ['admin'] } as never}>
      <RemoveItem item={it} onClose={() => {}} onRemoved={() => {}} />
    </DataContext.Provider>
  </I18nContext.Provider>
);

describe('removing an item', () => {
  it('says what removing does, and warns that stock on hand and its value stay in the books', () => {
    const html = render(item());
    expect(html).toContain('Remove item RICE');
    expect(html).toContain('so it can’t be deleted');
    expect(html).toContain('stays as it is in old invoices, reports, statements and its stock card');
    expect(html).toContain('the item still has 8 piece in stock, worth 72,000 IQD');
    expect(html).toContain('That stock and its value stay in the books');
  });

  it('gives no stock warning when nothing is left', () => {
    expect(render(item({ qtyMilli: 0, value: 0 }))).not.toContain('still has');
    expect(render(item({ trackStock: false, qtyMilli: 0 }))).not.toContain('still has');
  });

  it('offers Remove and Restore to an admin only (the server answers 403 to anyone else)', () => {
    expect(may(['admin'], 'itemRemove')).toBe(true);
    expect(may(['admin'], 'itemRestore')).toBe(true);
    for (const permissions of [['stock'], ['stock', 'purchases', 'sales'], ['pos']]) {
      expect(may(permissions, 'itemRemove'), permissions.join()).toBe(false);
      expect(may(permissions, 'itemRestore'), permissions.join()).toBe(false);
    }
    // deleting an unused item stays with whoever keeps the items
    expect(may(['stock'], 'item')).toBe(true);
  });

  it('has its texts in Arabic, English and Kurdish', () => {
    for (const lang of ['ar', 'en', 'ku'] as const) {
      const t = makeI18n(lang, 'western', () => {}, () => {}).t;
      for (const key of ['ir_remove', 'ir_restore', 'ir_removedList', 'ir_removeText', 'ir_removeStock', 'ir_removedBanner', 'err_item_removed', 'err_item_on_open_document', 'a_reinstate'] as const) {
        expect(t(key), `${lang} ${key}`).not.toBe(key);
      }
    }
  });
});
