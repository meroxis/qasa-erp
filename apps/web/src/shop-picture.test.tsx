import { existsSync, readFileSync, statSync } from 'node:fs';
import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ShopPicture } from './industry/ShopPicture.tsx';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

it('shows the petrol station and gold shop pictures as decoration, with their size', () => {
  for (const [name, file] of [['petrolStation', 'petrol-station'], ['goldShop', 'gold-shop']] as const) {
    const html = renderToStaticMarkup(<ShopPicture name={name} />);
    expect(html).toContain(`${file}.webp`);
    expect(html).toContain('alt=""');
    expect(html).toContain('width="280" height="210"');
    const url = new URL(`./industry/art/${file}.webp`, import.meta.url);
    expect(existsSync(url)).toBe(true);
    expect(statSync(url).size).toBeLessThan(80_000);
  }
});

it('is served as a picture by the Windows app, whose pages refuse a file of an unknown type (nosniff)', () => {
  expect(read('../../desktop/src/server-process.ts')).toContain("'.webp': 'image/webp'");
});
