import { deflateRawSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { makeI18n } from '../i18n.ts';
import { colIndex, importWarehouses, MAX_INFLATED_BYTES, readXlsx, TEMPLATE_ROWS } from './Import.tsx';

// A sheet received from someone else must not be able to exhaust the window's memory (and leave it blank).
it('reads column letters up to Excel’s last column and refuses references past it', () => {
  expect(colIndex('A1')).toBe(0);
  expect(colIndex('AA10')).toBe(26);
  expect(colIndex('XFD1')).toBe(16_383);
  expect(() => colIndex('XFE1')).toThrow('format');
  expect(() => colIndex('ZZZZZZZZ1')).toThrow('format');
});

/** A one-file .zip (an .xlsx is one), deflated, for readXlsx. */
function zipOne(name: string, content: Buffer): ArrayBuffer {
  const data = deflateRawSync(content);
  const nameBytes = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(nameBytes.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(content.length, 24);
  central.writeUInt16LE(nameBytes.length, 28); central.writeUInt32LE(0, 42);
  const centralAt = local.length + nameBytes.length + data.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + nameBytes.length, 12); end.writeUInt32LE(centralAt, 16);
  const all = Buffer.concat([local, nameBytes, data, central, nameBytes, end]);
  return all.buffer.slice(all.byteOffset, all.byteOffset + all.length) as ArrayBuffer;
}

it('offers the warehouses in use only, and sends the one it shows (2.1)', () => {
  const old = { id: 'old', active: false };
  const main = { id: 'main', active: true };
  const shop = { id: 'shop', active: true };
  // the closed one sorts first: the box showed its name, and the goods went into the main warehouse
  expect(importWarehouses([old, main, shop], '')).toEqual({ open: [main, shop], id: 'main' });
  expect(importWarehouses([old, main, shop], 'shop').id).toBe('shop');
  expect(importWarehouses([old, main, shop], 'old').id).toBe('main');
  expect(importWarehouses(null, '')).toEqual({ open: [], id: undefined });
  const page = readFileSync(new URL('./Import.tsx', import.meta.url), 'utf8');
  expect(page).toContain('warehouseId: intoWarehouse');
  expect(page).toContain('value={intoWarehouse}');
  expect(page).not.toMatch(/warehouses\.data!/);
});

it("says a purchase price is in the row's currency, in the column's name and by the template's row in dollars (2.1)", () => {
  const said = { ar: 'بعملة الصف', en: 'the row’s currency', ku: 'بە دراوی ڕیزەکە' };
  for (const lang of ['ar', 'en', 'ku'] as const) {
    const { t } = makeI18n(lang, 'western', () => {}, () => {});
    expect(t('md_fPurchasePrice')).toContain(said[lang]);
    expect(t('md_hItems')).toContain(said[lang]);
  }
  // currency, purchase price: columns 7 and 12
  expect(TEMPLATE_ROWS.items.map((r) => [r.length, r[6], r[11]])).toEqual([[13, 'IQD', '9000'], [13, 'USD', '48.50']]);
});

it('stops a small .xlsx that inflates past the limit before it fills the memory', async () => {
  // the same check as the 100 MB default, at a 1 MB limit so the test stays quick under a full parallel run
  const limit = 1024 * 1024;
  const bomb = zipOne('xl/worksheets/sheet1.xml', Buffer.alloc(2 * limit, 0x20));
  expect(bomb.byteLength).toBeLessThan(limit / 50);
  await expect(readXlsx(bomb, { maxInflated: limit })).rejects.toThrow('too_large');
  // the default limit is the one the app uses
  expect(MAX_INFLATED_BYTES).toBe(100 * 1024 * 1024);
});
