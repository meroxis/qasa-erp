import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { APP_VERSION, toWesternDigits } from '@qasa/core';
import type { FastifyInstance } from 'fastify';
import { buildApp, configureViewOnly } from './app.ts';
import { openDatabase, type Db } from './db.ts';
import { resetLoginThrottle } from './auth.ts';
import { AFTER_SLOW_MS, BUSY_WAITS_MS, COMMONS_PATIENCE_MS, LIBRARY_PICTURE_BYTES, resetItemPictures, SEARCHES_PER_MINUTE, setSamplePictures } from './item-pictures.ts';
import { configureProductLookup, resetProductLookup } from './product-lookup.ts';

// Items without a picture, as the page uses it, through the API. No test talks to the internet: the answers are the
// recorded ones (fixtures/item-pictures and fixtures/product-lookup), given back by a network of the test's own, which
// also writes down every request the server made.
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const COKE = '5449000000996';
const UNKNOWN = '3600523951369';
const FOOD = 'https://world.openfoodfacts.org/api/v2/product/';
const COKE_400 = 'https://images.openfoodfacts.org/images/products/544/900/000/0996/front_en.1129.400.jpg';
const COMMONS = 'https://commons.wikimedia.org/w/api.php';
const OPENVERSE = 'https://api.openverse.org/v1/images/';
const thumb = (name: string, width = 500) => `https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a0/${name}.jpg/${width}px-${name}.jpg`;
const PIPE_THUMB = `${OPENVERSE}00000001-0b55-4154-8243-90397cfafaa4/thumb/`;

/** a JPEG's beginning that says how large it is, `bytes` long */
const jpeg = (width = 500, height = 332, bytes = 2000, mark = 7) => {
  const b = new Uint8Array(bytes).fill(mark);
  b.set([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255]);
  return b;
};
const base64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
const OWN = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

type Answer = { status?: number; type?: string; body?: string | Uint8Array; headers?: Record<string, string> } | 'down';
let calls: { url: string; headers: Record<string, string>; redirect: string | undefined }[];
let net: Map<string, Answer | (() => Answer | Promise<Answer>)>;
let clock: number;
let slept: number[];
const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  calls.push({ url, headers: { ...(init?.headers as Record<string, string>) }, redirect: init?.redirect });
  const known = net.get(url.split('?')[0]!);
  const answer = typeof known === 'function' ? await known() : known;
  if (!answer || answer === 'down') throw new TypeError('fetch failed');
  const body = answer.body ?? '';
  return new Response(typeof body === 'string' ? body : Buffer.from(body), { status: answer.status ?? 200, headers: { 'content-type': answer.type ?? 'application/json; charset=utf-8', ...(answer.headers ?? {}) } });
}) as typeof fetch;

let db: Db;
let app: FastifyInstance;
type Headers = Record<string, string>;
const headers: Headers = { 'x-qasa-user': encodeURIComponent('Mer'), 'x-qasa-client': '1' };
const send = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown, h: Headers = headers) =>
  app.inject({ method, url, headers: h, ...(body === undefined ? {} : { payload: body as object }) });
const switchOn = async (patch: Record<string, boolean>) => { expect((await send('PUT', '/api/items/lookup/settings', patch)).statusCode).toBe(200); };
let n = 0;
const addItem = async (en: string, more: Record<string, unknown> = {}) => {
  const res = await send('POST', '/api/items', { code: `I${String(++n).padStart(3, '0')}`, name: { ar: en, en, ku: en }, unit: 'piece', salePrice: 1000, saleCurrency: 'IQD', trackStock: false, ...more });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string; code: string };
};
const missing = async (query = '') => (await send('GET', `/api/item-pictures/missing${query}`)).json();
const scan = async (code: string) => (await send('GET', `/api/item-pictures/scan?code=${encodeURIComponent(code)}`)).json();
const look = async (itemId: string, code?: string) => (await send('POST', '/api/item-pictures/look', { itemId, ...(code ? { code } : {}) })).json();
const search = async (itemId: string, words: string, library = 'commons') => (await send('POST', '/api/item-pictures/search', { itemId, words, library })).json();
const found = (id: string) => send('GET', `/api/item-pictures/found/${id}`);
const use = (itemId: string, pictureId: string, more: Record<string, unknown> = {}) => send('POST', '/api/item-pictures/use', { itemId, pictureId, ...more });
const count = (sql: string) => Number((db.prepare(sql).get() as { n: number }).n);

beforeEach(() => {
  n = 0;
  resetLoginThrottle();
  resetProductLookup();
  resetItemPictures();
  calls = [];
  slept = [];
  clock = Date.parse('2026-12-26T10:00:00Z');
  net = new Map<string, Answer | (() => Answer)>([
    [FOOD + COKE, { body: fixture(`product-lookup/found-${COKE}.json`) }],
    [FOOD + UNKNOWN, { status: 404, body: fixture(`product-lookup/not-found-${UNKNOWN}.json`) }],
    [COKE_400, { type: 'image/jpeg', body: jpeg(400, 400) }],
    [COMMONS, { body: fixture('item-pictures/commons-tea.json') }],
    [OPENVERSE, { body: fixture('item-pictures/openverse-copper-pipe.json'), headers: { 'x-ratelimit-available-anon_search': '9', 'x-ratelimit-available-anon_sustained': '990' } }],
    [thumb('Green_tea_leaves'), { type: 'image/jpeg', body: jpeg() }],
    [thumb('Tea_glass_with_tea'), { type: 'image/jpeg', body: jpeg(500, 667, 3000) }],
    [PIPE_THUMB, { type: 'image/jpeg', body: jpeg(600, 347) }]
  ]);
  configureProductLookup({ fetch: fakeFetch, now: () => clock, sleep: async (ms) => { slept.push(ms); clock += ms; }, server: true });
  db = openDatabase(':memory:');
  app = buildApp(db);
});
afterEach(async () => {
  configureViewOnly(null);
  resetProductLookup();
  resetItemPictures();
  await app.close();
  db.close();
});

describe('the list', () => {
  it('counts and lists the items in use that have no picture, a page at a time, by code', async () => {
    const items = [];
    for (const name of ['Tea', 'Sugar', 'Rice', 'Salt', 'Oil']) items.push(await addItem(name, name === 'Tea' ? { barcode: COKE } : {}));
    await send('PUT', `/api/items/${items[1]!.id}/image`, { data: OWN });
    const off = await addItem('Old');
    db.prepare('UPDATE items SET active = 0 WHERE id = ?').run(off.id);
    const gone = await addItem('Removed');
    db.prepare("UPDATE items SET removed_at = '2026-01-01' WHERE id = ?").run(gone.id);
    const first = await missing('?limit=2');
    expect(first).toEqual({
      total: 4, next: items[2]!.id, can: { barcode: false, name: false, sample: false },
      items: [
        { id: items[0]!.id, code: 'I001', name: { ar: 'Tea', en: 'Tea', ku: 'Tea' }, barcode: COKE, publicBarcode: true },
        { id: items[2]!.id, code: 'I003', name: { ar: 'Rice', en: 'Rice', ku: 'Rice' }, barcode: null, publicBarcode: false }
      ]
    });
    expect((await missing(`?limit=2&after=${first.next}`)).items.map((i: { code: string }) => i.code)).toEqual(['I004', 'I005']);
    expect((await missing(`?limit=2&after=${first.next}`)).next).toBeNull();
    // the button asks for the number alone; it follows every change
    expect(await missing('?limit=0')).toMatchObject({ total: 4, items: [] });
    await send('PUT', `/api/items/${items[0]!.id}/image`, { data: OWN });
    expect((await missing('?limit=0')).total).toBe(3);
    await send('DELETE', `/api/items/${items[0]!.id}/image`);
    expect((await missing('?limit=0')).total).toBe(4);
    // searching: as on the Items page, only among the ones without a picture; the number stays the whole
    expect(await missing('?q=su')).toMatchObject({ total: 4, items: [] });
    expect((await missing(`?q=${COKE}`)).items.map((i: { code: string }) => i.code)).toEqual(['I001']);
    expect((await missing('?q=%25')).items).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('pages through a search too', async () => {
    for (let i = 0; i < 7; i++) await addItem(`Tea ${i}`);
    const codes: string[] = [];
    for (let after = ''; ;) {
      const page = await missing(`?q=tea&limit=3${after && `&after=${after}`}`);
      codes.push(...page.items.map((i: { code: string }) => i.code));
      if (!page.next) break;
      after = page.next;
    }
    expect(codes.sort()).toEqual(['I001', 'I002', 'I003', 'I004', 'I005', 'I006', 'I007']);
  });

  it('refuses what is no page, no code and no item', async () => {
    for (const bad of ['?limit=101', '?limit=-1', '?limit=x', `?q=${'x'.repeat(101)}`]) expect((await send('GET', `/api/item-pictures/missing${bad}`)).statusCode, bad).toBe(400);
    expect((await send('GET', '/api/item-pictures/scan')).statusCode).toBe(400);
    expect((await send('GET', `/api/item-pictures/scan?code=${'1'.repeat(65)}`)).statusCode).toBe(400);
    expect((await send('POST', '/api/item-pictures/look', { itemId: 'nobody' })).statusCode).toBe(404);
    expect((await send('POST', '/api/item-pictures/search', { itemId: 'nobody', words: 'tea', library: 'commons' })).statusCode).toBe(404);
    const item = await addItem('Tea');
    expect((await send('POST', '/api/item-pictures/search', { itemId: item.id, words: 'tea', library: 'google' })).statusCode).toBe(400);
    expect((await send('POST', '/api/item-pictures/search', { itemId: item.id, words: 'x'.repeat(201), library: 'commons' })).statusCode).toBe(400);
  });
});

describe('scanning', () => {
  it('finds the item by any of its barcodes, in Arabic or Kurdish digits too, by a scale’s label, and by its code', async () => {
    const cola = await addItem('Cola', { barcode: COKE, units: [{ unit: 'carton', factorMilli: 24_000, barcode: '6260000000118', salePrice: 20_000 }] });
    const cheese = await addItem('Cheese', { barcode: '2100017', unit: 'kg' });
    for (const code of [COKE, '٥٤٤٩٠٠٠٠٠٠٩٩٦', '۵۴۴۹۰۰۰۰۰۰۹۹۶', ` ${COKE} `, '6260000000118', cola.code]) {
      expect(await scan(code), code).toMatchObject({ found: true, code: toWesternDigits(code.trim()), item: { id: cola.id, barcode: COKE, hasPicture: false } });
    }
    // the label a scale printed for 1.250 kg of it
    expect(await scan('2100017012503')).toMatchObject({ found: true, item: { id: cheese.id, publicBarcode: false } });
    await send('PUT', `/api/items/${cola.id}/image`, { data: OWN });
    expect((await scan(COKE)).item).toMatchObject({ hasPicture: true, active: true });
    // one that is switched off is found, and says so: it is not among the items counted
    db.prepare('UPDATE items SET active = 0 WHERE id = ?').run(cheese.id);
    expect((await scan('2100017')).item).toMatchObject({ id: cheese.id, hasPicture: false, active: false });
    expect((await missing('?limit=0')).total).toBe(0);
    expect(await scan('4006381333931')).toEqual({ found: false, code: '4006381333931' });
    // finding the item asks nobody anything
    expect(calls).toEqual([]);
  });
});

describe('a picture by the barcode', () => {
  it('nothing is asked while the setting is off, for a shop’s own barcode, or for an item without one', async () => {
    const cola = await addItem('Cola', { barcode: COKE });
    expect(await look(cola.id)).toEqual({ itemId: cola.id, pictures: [], reason: 'off' });
    await switchOn({ enabled: true });
    const cheese = await addItem('Cheese', { barcode: '2100017' });
    const none = await addItem('Service');
    expect(await look(cheese.id)).toEqual({ itemId: cheese.id, pictures: [], reason: 'own' });
    expect(await look(none.id)).toEqual({ itemId: none.id, pictures: [], reason: 'no_barcode' });
    // a code that is not this item's is not asked about for it
    expect(await look(cheese.id, COKE)).toEqual({ itemId: cheese.id, pictures: [], reason: 'own' });
    expect(calls).toEqual([]);
  });

  it('is found, shown from this server and saved with its source', async () => {
    await switchOn({ enabled: true });
    const cola = await addItem('Cola', { barcode: COKE });
    const answer = await look(cola.id, COKE);
    expect(answer).toEqual({ itemId: cola.id, pictures: [{
      id: expect.stringMatching(/^[0-9a-f-]{36}$/), by: 'barcode', title: 'كوكاكولا', source: 'openfoodfacts', licence: 'CC BY-SA 3.0', author: null,
      page: `https://world.openfoodfacts.org/product/${COKE}`, credit: 'Open Food Facts, CC BY-SA 3.0'
    }] });
    expect(count('SELECT COUNT(*) AS n FROM item_images')).toBe(0);
    expect((await found(answer.pictures[0].id)).json()).toEqual({ id: answer.pictures[0].id, mime: 'image/jpeg', data: base64(jpeg(400, 400)) });
    const saved = await use(cola.id, answer.pictures[0].id);
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toMatchObject({ itemId: cola.id, source: { source: 'openfoodfacts', licence: 'CC BY-SA 3.0' } });
    expect((await send('GET', '/api/item-images')).json()).toEqual([{ itemId: cola.id, updatedAt: expect.any(String), source: 'openfoodfacts' }]);
    expect(await look((await addItem('Shampoo', { barcode: UNKNOWN })).id)).toMatchObject({ pictures: [], reason: 'not_found' });
  });
});

describe('a picture by name', () => {
  it('is off until an admin switches it on, apart from the lookup by barcode; off means no request', async () => {
    const tea = await addItem('Tea');
    expect((await send('GET', '/api/items/lookup/settings')).json()).toEqual({ enabled: false, asked: false, available: true, byName: false });
    await switchOn({ enabled: true });
    expect((await send('GET', '/api/items/lookup/settings')).json()).toMatchObject({ enabled: true, byName: false });
    for (const library of ['commons', 'openverse']) expect(await search(tea.id, 'green tea', library)).toEqual({ itemId: tea.id, pictures: [], reason: 'off' });
    expect(calls).toEqual([]);
    // one switch does not move the other, nor answer its question
    await switchOn({ enabled: false });
    await switchOn({ byName: true });
    expect((await send('GET', '/api/items/lookup/settings')).json()).toMatchObject({ enabled: false, byName: true });
    expect((await missing('?limit=0')).can).toEqual({ barcode: false, name: true, sample: false });
  });

  it('sends the words of the box and nothing else, and offers the pictures that may be used, with who made them', async () => {
    await switchOn({ byName: true });
    const tea = await addItem('Mer’s secret tea', { barcode: COKE, salePrice: 7777 });
    const answer = await search(tea.id, '  Green TEA -box ');
    expect(calls).toHaveLength(1);
    const asked = new URL(calls[0]!.url);
    expect(asked.origin + asked.pathname).toBe(COMMONS);
    expect(asked.searchParams.get('gsrsearch')).toBe('green tea box filetype:bitmap haslicense:attribution|unrestricted');
    expect(calls[0]!.headers).toEqual({ 'user-agent': `QasaERP/${APP_VERSION} (info@qasaerp.com; https://qasaerp.com)`, accept: 'application/json' });
    expect(calls[0]!.redirect).toBe('manual');
    expect(decodeURIComponent(calls[0]!.url)).not.toMatch(/secret|Mer\b|7777|5449000000996/);
    expect(answer.itemId).toBe(tea.id);
    expect(answer.pictures.map((p: { title: string; credit: string | null }) => [p.title, p.credit])).toEqual([
      ['Green tea leaves', '© Mer, CC BY 4.0 (Wikimedia Commons)'], ['Tea glass old', null], ['Tea glass with tea', null], ['Tall tea glass', 'Raz, CC BY 2.0 (Wikimedia Commons)'],
      ['Pitcher of iced tea', 'Raz from Erbil, Iraq, CC BY 2.0 (Wikimedia Commons)'], ['Tea box with a trade mark', null]
    ]);
    // the page is given no address of a file: the pictures come through this server
    expect(JSON.stringify(answer)).not.toMatch(/thumb\.wikimedia|upload\.wikimedia/);
    // the same words within the hour are answered from what is kept
    await search(tea.id, 'green tea box');
    expect(calls).toHaveLength(1);
  });

  it('a number alone is not sent (a barcode scanned into the words)', async () => {
    await switchOn({ byName: true });
    const tea = await addItem('Tea');
    for (const words of [COKE, '0750 123 4567', '', '  ', '٢٥٠٠٠']) expect(await search(tea.id, words), words).toEqual({ itemId: tea.id, pictures: [], reason: 'words' });
    expect(calls).toEqual([]);
  });

  it('a barcode scanned into the words never leaves the building, whichever page sent it', async () => {
    await switchOn({ byName: true });
    const tea = await addItem('Tea');
    // the shop's own barcodes: a long one the app made, a short one, and one on a carton
    await addItem('Bread', { barcode: '2000000000015' });
    await addItem('Sugar', { barcode: '4711', units: [{ unit: 'carton', factorMilli: 24_000, barcode: '88221', salePrice: 20_000 }] });
    for (const words of ['tea2000000000015', 'tea ٢٠٠٠٠٠٠٠٠٠٠١٥', 'Tea4711', 'tea 88221', 'tea٤٧١١']) {
      for (const library of ['commons', 'openverse']) await search(tea.id, words, library);
    }
    // one question to each library, and it says "tea": the same words again are answered from what is kept
    expect(calls.map((c) => new URL(c.url).searchParams).map((q) => q.get('gsrsearch') ?? q.get('q'))).toEqual(['tea filetype:bitmap haslicense:attribution|unrestricted', 'tea']);
    for (const c of calls) expect(decodeURIComponent(c.url)).not.toMatch(/4711|88221|٤٧١١|0{5}/);
    expect((await search(tea.id, '4711')).reason).toBe('words');
    expect(calls).toHaveLength(2);
  });

  it('the picture used keeps its author, licence and page, shown wherever it leaves the shop, until it is replaced', async () => {
    await switchOn({ byName: true });
    const tea = await addItem('Tea', { barcode: '4006381333931' });
    const [first] = (await search(tea.id, 'green tea')).pictures;
    expect((await found(first.id)).json()).toEqual({ id: first.id, mime: 'image/jpeg', data: base64(jpeg()) });
    const source = { source: 'commons', licence: 'CC BY 4.0', url: 'https://commons.wikimedia.org/wiki/File:Green_tea_leaves.jpg', author: '© Mer' };
    expect((await use(tea.id, first.id)).json().source).toEqual(source);
    expect((await send('GET', `/api/items/${tea.id}/image`)).json().source).toEqual(source);
    expect((await send('GET', '/api/item-images')).json()).toEqual([{ itemId: tea.id, updatedAt: expect.any(String), credit: '© Mer, CC BY 4.0 (Wikimedia Commons)' }]);
    // the row as an older app reads it: a source it does not know, and an address that opens the page
    expect({ ...db.prepare('SELECT source, licence, url FROM item_image_sources').get() }).toEqual({ source: 'commons', licence: 'CC BY 4.0', url: `${source.url}#author=%C2%A9%20Mer` });
    // the price checker in the aisle
    await send('POST', '/api/plan/trial');
    const warehouseId = (await send('GET', '/api/warehouses')).json()[0].id;
    const device = (await send('POST', '/api/price-checker/devices', { name: 'Aisle 3', warehouseId })).json() as { token: string };
    const check = async () => (await app.inject({ method: 'GET', url: '/api/price-check?code=4006381333931', headers: { 'x-qasa-price-checker': device.token } })).json();
    const shown = await check();
    expect(shown.imageCredit).toBe('© Mer, CC BY 4.0 (Wikimedia Commons)');
    expect('imageSource' in shown).toBe(false);
    // the shop's own photo in its place: no credit any more
    await send('PUT', `/api/items/${tea.id}/image`, { data: OWN });
    expect((await send('GET', '/api/item-images')).json()).toEqual([{ itemId: tea.id, updatedAt: expect.any(String) }]);
    expect('imageCredit' in await check()).toBe(false);
    expect(count('SELECT COUNT(*) AS n FROM item_image_sources')).toBe(0);
  });

  it('a picture in the public domain needs no credit and keeps where it is from', async () => {
    await switchOn({ byName: true });
    const tea = await addItem('Tea');
    const glass = (await search(tea.id, 'tea')).pictures.find((p: { title: string }) => p.title === 'Tea glass with tea');
    expect((await use(tea.id, glass.id)).json().source).toMatchObject({ source: 'commons', licence: 'CC0 1.0', author: 'Las' });
    expect((await send('GET', '/api/item-images')).json()).toEqual([{ itemId: tea.id, updatedAt: expect.any(String) }]);
  });

  it('Openverse: asked only on request, its small pictures from its own address, and it says how many searches are left', async () => {
    await switchOn({ byName: true });
    const pipe = await addItem('Copper pipe');
    const answer = await search(pipe.id, 'copper pipe', 'openverse');
    expect(calls.map((c) => c.url)).toEqual([`${OPENVERSE}?q=copper+pipe&license=cc0%2Cpdm%2Cby&page_size=20&mature=false`]);
    expect(answer.left).toBe(9);
    expect(answer.pictures[0]).toMatchObject({ by: 'name', source: 'openverse', author: 'Mer', credit: 'Mer, CC BY 2.0 (flickr.com, Openverse)', page: 'https://www.flickr.com/photos/sample/1' });
    expect((await found(answer.pictures[0].id)).statusCode).toBe(200);
    expect(calls[1]).toMatchObject({ url: PIPE_THUMB, headers: { accept: '*/*' } });
    expect((await use(pipe.id, answer.pictures[0].id)).json().source).toEqual({ source: 'openverse', licence: 'CC BY 2.0', url: 'https://www.flickr.com/photos/sample/1', author: 'Mer' });
  });
});

describe('the libraries’ limits', () => {
  beforeEach(() => switchOn({ byName: true }));

  const BUSY: Answer = { body: fixture('item-pictures/commons-too-busy.json') };
  const TEA: Answer = { body: fixture('item-pictures/commons-tea.json') };

  it('“too busy” is asked again after a pause, a few times; busy every time, it is said', async () => {
    const tea = await addItem('Tea');
    let times = 0;
    net.set(COMMONS, () => (++times <= 3 ? BUSY : TEA));
    expect((await search(tea.id, 'green tea')).pictures).toHaveLength(6);
    expect(slept).toEqual(BUSY_WAITS_MS.slice(0, 3));
    expect(Math.min(...BUSY_WAITS_MS)).toBeGreaterThanOrEqual(5_000);
    slept = [];
    calls = [];
    net.set(COMMONS, BUSY);
    expect(await search(tea.id, 'black tea')).toEqual({ itemId: tea.id, pictures: [], reason: 'library_busy' });
    expect(slept).toEqual(BUSY_WAITS_MS);
    expect(calls).toHaveLength(BUSY_WAITS_MS.length + 1);
    // an answer they cut short is no "nothing found": it is asked for again too
    times = 0;
    net.set(COMMONS, () => (++times === 1 ? { body: '{"continue":{"continue":"-||"}}' } : TEA));
    expect((await search(tea.id, 'white tea')).pictures).toHaveLength(6);
  });

  it('asked to wait longer than a person stands there for: it does, and says so at once', async () => {
    const tea = await addItem('Tea');
    net.set(COMMONS, { status: 429, type: 'text/plain', body: 'slow down', headers: { 'retry-after': '120' } });
    expect((await search(tea.id, 'white tea')).reason).toBe('library_busy');
    expect(slept).toEqual([]);
    clock += 60_000;
    expect((await search(tea.id, 'white tea')).reason).toBe('library_busy');
    expect(calls).toHaveLength(1);
    clock += 60_000;
    net.set(COMMONS, TEA);
    expect((await search(tea.id, 'white tea')).pictures).toHaveLength(6);
  });

  it('a slow answer is waited for, and the next search leaves them five seconds; no answer in a minute is a busy library, not a missing internet', async () => {
    const tea = await addItem('Tea');
    net.set(COMMONS, () => { clock += 27_000; return TEA; });
    expect((await search(tea.id, 'green tea')).pictures).toHaveLength(6);
    expect(slept).toEqual([]);
    net.set(COMMONS, TEA);
    await search(tea.id, 'black tea');
    expect(slept).toEqual([AFTER_SLOW_MS]);
    // a quick answer asks for no pause
    await search(tea.id, 'white tea');
    expect(slept).toEqual([AFTER_SLOW_MS]);
    net.set(COMMONS, () => { clock += COMMONS_PATIENCE_MS; return 'down'; });
    expect((await search(tea.id, 'red tea')).reason).toBe('library_busy');
    clock += AFTER_SLOW_MS;
    net.set(COMMONS, 'down');
    expect((await search(tea.id, 'mint tea')).reason).toBe('unreachable');
  });

  it('a search that waited a minute for its turn is told so, not sent; one waiting when the switch goes off is not sent either', async () => {
    const tea = await addItem('Tea');
    let release = () => {};
    const held = new Promise<void>((r) => { release = r; });
    net.set(COMMONS, async () => { await held; clock += COMMONS_PATIENCE_MS; return TEA; });
    const first = search(tea.id, 'green tea');
    const second = search(tea.id, 'black tea');
    await new Promise((r) => { setTimeout(r, 20); });
    release();
    expect((await first).pictures).toHaveLength(6);
    expect((await second).reason).toBe('library_busy');
    expect(calls).toHaveLength(1);
    clock += 60_000;
    net.set(COMMONS, async () => { await switchOn({ byName: false }); return BUSY; });
    expect((await search(tea.id, 'white tea')).reason).toBe('off');
    expect(calls).toHaveLength(2);
  });

  it('a company that searches too often uses up its own limit, not the one of the others on the server', async () => {
    const tea = await addItem('Tea');
    net.set(COMMONS, { body: '{"batchcomplete":true}' });
    const other = openDatabase(':memory:');
    const otherApp = buildApp(other);
    try {
      const reasons = [];
      for (let i = 0; i < 25; i++) reasons.push((await search(tea.id, `tea no${i}`)).reason);
      expect(reasons.filter((r) => r === 'busy')).toHaveLength(25 - SEARCHES_PER_MINUTE);
      const ask = async (method: 'POST' | 'PUT', url: string, payload: object) => (await otherApp.inject({ method, url, headers, payload })).json();
      await ask('PUT', '/api/items/lookup/settings', { byName: true });
      const rice = await ask('POST', '/api/items', { code: 'R', name: { ar: 'Rice', en: 'Rice', ku: 'Rice' }, unit: 'piece', salePrice: 1000, saleCurrency: 'IQD', trackStock: false });
      for (let i = 0; i < SEARCHES_PER_MINUTE; i++) expect((await ask('POST', '/api/item-pictures/search', { itemId: rice.id, words: `rice no${i}`, library: 'commons' })).reason).toBe('not_found');
    } finally {
      await otherApp.close();
      other.close();
    }
  });

  it('one search at a time goes to Commons, whoever asks', async () => {
    const tea = await addItem('Tea');
    let open = 0; let most = 0;
    net.set(COMMONS, async () => { most = Math.max(most, ++open); await new Promise((r) => { setTimeout(r, 5); }); open--; return { body: '{"batchcomplete":true}' }; });
    const answers = await Promise.all(['a tea', 'b tea', 'c tea'].map((w) => search(tea.id, w)));
    expect(answers.map((a) => a.reason)).toEqual(['not_found', 'not_found', 'not_found']);
    expect(most).toBe(1);
  });

  it(`at most ${SEARCHES_PER_MINUTE} searches a minute from one company`, async () => {
    const tea = await addItem('Tea');
    net.set(COMMONS, { body: '{"batchcomplete":true}' });
    for (let i = 0; i < SEARCHES_PER_MINUTE; i++) expect((await search(tea.id, `tea no${i}`)).reason).toBe('not_found');
    expect((await search(tea.id, 'one more')).reason).toBe('busy');
    expect(calls).toHaveLength(SEARCHES_PER_MINUTE);
    clock += 61_000;
    expect((await search(tea.id, 'one more')).reason).toBe('not_found');
  });

  it('Openverse’s searches of the day used up: it is said, and not asked again until the first of them counts no more', async () => {
    const pipe = await addItem('Copper pipe');
    net.set(OPENVERSE, { body: '{"results":[]}', headers: { 'x-ratelimit-available-anon_search': '0' } });
    expect(await search(pipe.id, 'copper pipe', 'openverse')).toEqual({ itemId: pipe.id, pictures: [], reason: 'not_found', left: 0 });
    expect(await search(pipe.id, 'copper roll', 'openverse')).toEqual({ itemId: pipe.id, pictures: [], reason: 'used_up', left: 0 });
    clock += 23 * 3_600_000;
    expect((await search(pipe.id, 'copper roll', 'openverse')).reason).toBe('used_up');
    expect(calls).toHaveLength(1);
    // Commons goes on meanwhile
    expect((await search(pipe.id, 'copper roll')).pictures.length).toBeGreaterThan(0);
    clock += 3_700_000;
    net.set(OPENVERSE, { status: 429, body: '{"detail":"Request was throttled."}', headers: { 'retry-after': '40000' } });
    expect((await search(pipe.id, 'copper roll', 'openverse')).reason).toBe('used_up');
  });
});

describe('answers that can’t be trusted', () => {
  beforeEach(() => switchOn({ byName: true }));

  it('no internet, a page in place of an answer, an answer without end: said plainly, never an error', async () => {
    const tea = await addItem('Tea');
    const bad: Answer[] = ['down', { type: 'text/html', body: '<html>' }, { status: 500, body: '{}' }, { body: `{"query":${'['.repeat(900 * 1024)}` }, { body: '[1,2' },
      { status: 302, headers: { location: 'https://evil.example/w/api.php' } }, { status: 302, headers: { location: 'http://commons.wikimedia.org/w/api.php' } }, { status: 302, headers: { location: 'https://127.0.0.1/' } }];
    for (const [i, answer] of bad.entries()) {
      net.set(COMMONS, answer);
      const res = await send('POST', '/api/item-pictures/search', { itemId: tea.id, words: `tea no${i}`, library: 'commons' });
      expect(res.statusCode).toBe(200);
      expect(res.json(), String(i)).toEqual({ itemId: tea.id, pictures: [], reason: 'unreachable' });
      clock += 10_000;
    }
    expect(calls.every((c) => c.url.startsWith(`${COMMONS}?`))).toBe(true);
  });

  it('a picture is taken only from their own addresses, when its bytes are one and it fits', async () => {
    const tea = await addItem('Tea');
    const file = thumb('Green_tea_leaves');
    const small = thumb('Green_tea_leaves', 330);
    let i = 0;
    const take = async (answer: Answer, smaller: Answer = 'down') => {
      net.set(file, answer);
      net.set(small, smaller);
      clock += 61_000;
      const [p] = (await search(tea.id, `green tea ${'abcdefghijklmnop'[i++]}b`)).pictures;
      const res = await found(p.id);
      if (res.statusCode !== 200) { expect(res.json()).toMatchObject({ error: 'picture_gone' }); expect((await use(tea.id, p.id)).statusCode).toBe(409); }
      return res.statusCode;
    };
    expect(await take({ type: 'image/jpeg', body: jpeg() })).toBe(200);
    for (const [what, answer] of Object.entries<Answer>({
      'a page': { type: 'text/html', body: jpeg() }, 'a page called a picture': { type: 'image/jpeg', body: '<html><script>alert(1)</script>' },
      'a drawing with a script': { type: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>' }, 'a GIF': { type: 'image/gif', body: 'GIF89a' },
      'too large on a side': { type: 'image/jpeg', body: jpeg(1280, 850) }, 'no size in it': { type: 'image/jpeg', body: new Uint8Array(500).fill(255) }, 'far too many bytes': { type: 'image/jpeg', body: jpeg(500, 332, 2 * 1024 * 1024) },
      'not there': { status: 404, type: 'image/jpeg', body: jpeg() }, 'somewhere else': { status: 302, headers: { location: 'https://evil.example/a.jpg' } }, 'the office’s own network': { status: 301, headers: { location: 'https://192.168.1.1/a.jpg' } }, down: 'down'
    })) expect(await take(answer), what).toBe(409);
    // moved between their own picture addresses: followed
    net.set('https://upload.wikimedia.org/wikipedia/commons/moved.jpg', { type: 'image/jpeg', body: jpeg() });
    expect(await take({ status: 302, headers: { location: 'https://upload.wikimedia.org/wikipedia/commons/moved.jpg' } })).toBe(200);
    // heavier than it may be: the smaller one Commons keeps is taken in its place
    expect(await take({ type: 'image/jpeg', body: jpeg(500, 332, LIBRARY_PICTURE_BYTES + 1) }, { type: 'image/jpeg', body: jpeg(330, 219) })).toBe(200);
    expect(await take({ type: 'image/jpeg', body: jpeg(500, 332, LIBRARY_PICTURE_BYTES + 1) }, { type: 'image/jpeg', body: jpeg(330, 219, LIBRARY_PICTURE_BYTES + 1) })).toBe(409);
    expect(count('SELECT COUNT(*) AS n FROM item_images')).toBe(0);
    expect(calls.some((c) => /evil|192\.168/.test(c.url))).toBe(false);
  });

  it('switched off while pictures are waiting to be shown: nothing more is fetched', async () => {
    const tea = await addItem('Tea');
    const [p] = (await search(tea.id, 'green tea')).pictures;
    await switchOn({ byName: false });
    expect((await found(p.id)).statusCode).toBe(409);
    expect(calls).toHaveLength(1);
  });

  it('at most two pictures are fetched at once, and one asked for twice is fetched once', async () => {
    const tea = await addItem('Tea');
    let open = 0; let most = 0;
    for (const name of ['Green_tea_leaves', 'Tea_glass_old', 'Tea_glass_with_tea', 'Tall_tea_glass', 'Pitcher_of_iced_tea']) {
      net.set(thumb(name), async () => { most = Math.max(most, ++open); await new Promise((r) => { setTimeout(r, 5); }); open--; return { type: 'image/jpeg', body: jpeg() }; });
    }
    const pictures = (await search(tea.id, 'tea')).pictures.slice(0, 5) as { id: string }[];
    const answers = await Promise.all([...pictures, pictures[4]!].map((p) => found(p.id)));
    expect(answers.map((a) => a.statusCode)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(most).toBe(2);
    expect(calls).toHaveLength(6);
  });
});

describe('a picture never lands on the wrong item, and never on one that has its own', () => {
  beforeEach(() => switchOn({ byName: true }));

  it('a picture found for one item is refused for another, however late', async () => {
    const tea = await addItem('Tea');
    const rice = await addItem('Rice');
    const [p] = (await search(tea.id, 'green tea')).pictures;
    const wrong = await use(rice.id, p.id);
    expect(wrong.statusCode).toBe(409);
    expect(wrong.json().error).toBe('picture_other_item');
    // the same words for the other item give numbers of its own
    const [again] = (await search(rice.id, 'green tea')).pictures;
    expect(again.id).not.toBe(p.id);
    expect((await use(rice.id, again.id)).statusCode).toBe(200);
    expect(db.prepare('SELECT item_id FROM item_images').all().map((r) => (r as { item_id: string }).item_id)).toEqual([rice.id]);
  });

  it('an item that got a picture meanwhile keeps it, unless the person says to replace it; a photo and a file alike', async () => {
    const tea = await addItem('Tea');
    const [p] = (await search(tea.id, 'green tea')).pictures;
    await send('PUT', `/api/items/${tea.id}/image`, { data: OWN });
    const refused = await use(tea.id, p.id);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toBe('picture_there');
    expect((await send('PUT', `/api/items/${tea.id}/image`, { data: OWN, onlyIfNone: true })).json().error).toBe('picture_there');
    expect((await send('GET', `/api/items/${tea.id}/image`)).json().source).toBeUndefined();
    expect((await use(tea.id, p.id, { replace: true })).statusCode).toBe(200);
    expect((await send('GET', `/api/items/${tea.id}/image`)).json().source.author).toBe('© Mer');
  });

  it('nobody can write a credit: the answer to “use” is what the library gave, whatever the client adds', async () => {
    const tea = await addItem('Tea');
    const [p] = (await search(tea.id, 'green tea')).pictures;
    const saved = await use(tea.id, p.id, { author: 'Raz', licence: 'CC0 1.0', source: { source: 'commons', licence: 'CC0 1.0', url: 'https://evil.example', author: 'Raz' } });
    expect(saved.json().source).toEqual({ source: 'commons', licence: 'CC BY 4.0', url: 'https://commons.wikimedia.org/wiki/File:Green_tea_leaves.jpg', author: '© Mer' });
    await send('PUT', `/api/items/${tea.id}/image`, { data: OWN, source: { source: 'commons', licence: 'CC BY 4.0', url: 'https://evil.example', author: 'Raz' } });
    expect(count('SELECT COUNT(*) AS n FROM item_image_sources')).toBe(0);
    for (const id of ['00000000-0000-4000-8000-000000000000', 'x', '__proto__']) expect((await use(tea.id, id, { replace: true })).json().error, id).toBe('picture_gone');
  });

  it('what was found is forgotten after an hour, and belongs to one company', async () => {
    const tea = await addItem('Tea');
    const [p] = (await search(tea.id, 'green tea')).pictures;
    const other = openDatabase(':memory:');
    const otherApp = buildApp(other);
    try {
      expect((await otherApp.inject({ method: 'GET', url: `/api/item-pictures/found/${p.id}`, headers })).json().error).toBe('picture_gone');
    } finally {
      await otherApp.close();
      other.close();
    }
    clock += 3_600_001;
    expect((await use(tea.id, p.id)).json().error).toBe('picture_gone');
  });
});

describe('who may', () => {
  it('whoever may change an item’s picture; switching the search by name on is an admin’s; a view-only company none of it', async () => {
    await switchOn({ byName: true });
    const tea = await addItem('Tea');
    const [p] = (await search(tea.id, 'green tea')).pictures;
    await send('POST', '/api/plan/trial');
    const ownerId = (await send('GET', '/api/users')).json()[0].id;
    expect((await send('POST', `/api/users/${ownerId}/password`, { password: 'admin-pass-123' })).statusCode).toBe(200);
    expect((await send('POST', '/api/users', { username: 'las', name: 'Las', password: 'las-pass-123', roles: ['storekeeper'] })).statusCode).toBe(201);
    expect((await send('POST', '/api/users', { username: 'raz', name: 'Raz', password: 'raz-pass-123', roles: ['sales'] })).statusCode).toBe(201);
    expect((await send('PUT', '/api/auth/signin', { on: true })).statusCode).toBe(200);
    const login = async (username: string): Promise<Headers> => {
      const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: `${username}-pass-123` }, headers: { 'x-qasa-client': '1' } });
      return { cookie: String(res.headers['set-cookie']).split(';')[0]!, 'x-qasa-client': '1' };
    };
    const las = await login('las');
    const raz = await login('raz');
    const all: ['GET' | 'POST', string, unknown?][] = [
      ['GET', '/api/item-pictures/missing'], ['GET', '/api/item-pictures/scan?code=1'], ['GET', `/api/item-pictures/found/${p.id}`],
      ['POST', '/api/item-pictures/look', { itemId: tea.id }], ['POST', '/api/item-pictures/search', { itemId: tea.id, words: 'tea', library: 'commons' }], ['POST', '/api/item-pictures/use', { itemId: tea.id, pictureId: p.id }]
    ];
    calls = [];
    for (const [method, url, body] of all) {
      expect((await send(method, url, body, { 'x-qasa-client': '1' })).statusCode, `${url} signed out`).toBe(401);
      expect((await send(method, url, body, raz)).statusCode, `${url} for a seller`).toBe(403);
      if (method === 'POST') expect((await send(method, url, body, { cookie: las.cookie! })).statusCode, `${url} from another site`).toBe(403);
    }
    expect(calls).toEqual([]);
    expect((await send('PUT', '/api/items/lookup/settings', { byName: false }, las)).statusCode).toBe(403);
    // over the plan's limit: the list may be read, nothing is asked for and nothing is changed
    configureViewOnly(() => true);
    for (const [method, url, body] of all.slice(3)) expect((await send(method, url, body, las)).json().error, url).toBe('company_view_only');
    expect((await send('GET', '/api/item-pictures/missing', undefined, las)).json().total).toBe(1);
    expect(calls).toEqual([]);
    configureViewOnly(null);
    for (const [method, url, body] of all) expect((await send(method, url, body, las)).statusCode, url).toBe(200);
  });
});

describe('the website demo', () => {
  it('draws samples of its own in place of found pictures and asks nobody; a real server never does', async () => {
    const drawn: [string, number][] = [];
    setSamplePictures(async (name, many) => { drawn.push([name, many]); return Array.from({ length: many }, () => ({ data: OWN })); });
    const tea = await addItem('Tea', { barcode: '6260000000073' });
    // on a real server the samples are not used, whoever set them
    expect(await look(tea.id)).toEqual({ itemId: tea.id, pictures: [], reason: 'off' });
    configureProductLookup({ server: false });
    expect((await missing()).can).toEqual({ barcode: true, name: true, sample: true });
    expect((await missing()).items[0].publicBarcode).toBe(true);
    const [p] = (await look(tea.id)).pictures;
    expect(p).toMatchObject({ by: 'barcode', source: null, licence: null, author: null, credit: null });
    expect((await search(tea.id, 'Tea', 'commons')).pictures).toHaveLength(3);
    expect((await use(tea.id, p.id)).json().source).toBeUndefined();
    expect(drawn).toEqual([['Tea', 1], ['Tea', 3]]);
    expect(calls).toEqual([]);
  });
});
