import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Lang } from '@qasa/core';
import { ApiError, type Permission } from '../api.ts';
import { DataContext } from '../components.tsx';
import { I18nContext, makeI18n, type Key } from '../i18n.ts';
import { ITEM_PICTURES_TEXT } from '../i18n/item-pictures.ts';
import { may } from '../may.ts';
import type { FoundPicture, NoPictureReason, PictureCan, PictureItem } from './item-pictures-api.ts';
import { LibraryCredit } from './LibraryCredit.tsx';
import { enterMeans, MissingPicturesButton, MissingPicturesView, SEEN_MS, whyText } from './MissingPictures.tsx';
import { PictureDesk, type DeskApi } from './picture-desk.ts';
import { LookupSettingView } from './ProductLookup.tsx';

vi.mock('../api.ts', async (importOriginal) => ({ ...(await importOriginal<typeof import('../api.ts')>()), request: vi.fn(() => new Promise(() => {})) }));

// The window "Items without a picture" as it is drawn, in Arabic, English and Kurdish (what it does: picture-desk.test.tsx).

const LANGS: Lang[] = ['ar', 'en', 'ku'];
const i18nOf = (lang: Lang) => makeI18n(lang, 'western', () => {}, () => {});
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
const textOf = (lang: Lang, key: Key, vars?: Record<string, string | number>) => esc(i18nOf(lang).t(key, vars));
const wrap = (node: ReactNode, lang: Lang, permissions: Permission[] = ['stock']) => renderToStaticMarkup(
  <I18nContext.Provider value={i18nOf(lang)}>
    <DataContext.Provider value={{ settings: null, permissions } as never}>{node}</DataContext.Provider>
  </I18nContext.Provider>
);
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

const TEA: PictureItem = { id: 'tea', code: 'TEA', name: { ar: 'شاي', en: 'Tea', ku: 'چا' }, barcode: '5449000000996', publicBarcode: true };
const SERVICE: PictureItem = { id: 'srv', code: 'SRV-1', name: { ar: 'خدمة', en: 'Service', ku: 'خزمەتگوزاری' }, barcode: null, publicBarcode: false };
const CREDIT = 'Mer <b>, CC BY 4.0 (Wikimedia Commons)';
const PICTURES: FoundPicture[] = [
  { id: 'p1', by: 'barcode', title: 'Tea', source: 'openfoodfacts', licence: 'CC BY-SA 3.0', author: null, page: 'https://world.openfoodfacts.org/product/1', credit: 'Open Food Facts, CC BY-SA 3.0' },
  { id: 'p2', by: 'name', title: 'Green tea', source: 'commons', licence: 'CC BY 4.0', author: 'Mer <b>', page: 'https://commons.wikimedia.org/wiki/File:A.jpg', credit: CREDIT },
  { id: 'p3', by: 'name', title: 'Glass', source: 'commons', licence: 'CC0 1.0', author: 'Las', page: 'https://commons.wikimedia.org/wiki/File:B.jpg', credit: null }
];
const ALL: PictureCan = { barcode: true, name: true, sample: false };
/** A desk whose office answers at once. */
async function deskWith(options: { can?: PictureCan; pictures?: FoundPicture[]; reason?: NoPictureReason; hasPicture?: boolean; inactive?: boolean; unknown?: boolean; items?: PictureItem[]; left?: number } = {}) {
  const answer = { itemId: 'tea', pictures: options.pictures ?? [], ...(options.reason ? { reason: options.reason } : {}), ...(options.left !== undefined ? { left: options.left } : {}) };
  const items = options.items ?? [TEA, SERVICE];
  const api: DeskApi = {
    missing: async () => ({ total: items.length, items, next: null, can: options.can ?? ALL }),
    scan: async (code) => (options.unknown ? { found: false, code } : { found: true, code, item: { ...TEA, hasPicture: options.hasPicture === true, active: options.inactive !== true } }),
    look: async () => answer, search: async () => answer, found: async (id) => ({ mime: 'image/jpeg', data: id }), use: async () => ({ itemId: 'tea', updatedAt: 'x' }),
    saveOwn: async () => { throw new ApiError(409, 'picture_there', null); }
  };
  const desk = new PictureDesk(api);
  await desk.open();
  await new Promise((r) => { setTimeout(r, 0); });
  return desk;
}
const view = (desk: PictureDesk, lang: Lang, permissions?: Permission[]) => wrap(<MissingPicturesView desk={desk} onNewItem={() => {}} onClose={() => {}} />, lang, permissions);

describe('the window', () => {
  it.each(LANGS)('%s: how far it is, the scan box with the focus, the list with its marks, and the pictures with whose they are', async (lang) => {
    const html = view(await deskWith({ pictures: PICTURES }), lang);
    expect(html).toContain(textOf(lang, 'mp_done', { n: 0, total: 2 }));
    expect(html).toContain('<progress value="0" max="2"');
    for (const key of ['mp_scan', 'mp_searchList', 'mp_noBarcode', 'plk_useThis', 'plk_chooseFile', 'mp_skip', 'mp_enterHint', 'mp_words', 'mp_searchName', 'mp_sent', 'mp_morePictures', 'mp_photoNote', 'plk_close', 'mp_byBarcode', 'mp_byName'] as const) {
      expect(html, key).toContain(textOf(lang, key));
    }
    expect(html).toContain(textOf(lang, 'mp_found', { n: 3 }));
    expect(html).toContain(`aria-label="${textOf(lang, 'mp_scanLabel')}"`);
    // one picture is chosen; the choice is a set of radio buttons, so the arrow keys move it
    expect(html.match(/<input type="radio" name="mp-picture"/g)).toHaveLength(3);
    expect(html.match(/checked=""/g)).toHaveLength(1);
    // the credit is there before the picture is taken, as text and with its own digits; a free licence is named too
    expect(html).toContain(`<bdi>${esc(CREDIT)}</bdi>`);
    expect(html).toContain('<bdi>Open Food Facts, CC BY-SA 3.0</bdi>');
    expect(html).toContain('<bdi>CC0 1.0 (Wikimedia Commons)</bdi>');
    // the button can be pressed: the chosen picture is on the screen
    expect(html).toMatch(new RegExp(`<button type="button" class="btn primary">(?:(?!</button>).)*${textOf(lang, 'plk_useThis')}</button>`));
  });

  it.each(LANGS)('%s: on a phone "Take a photo" is there too, and nothing speaks of a key that is not', async (lang) => {
    const desk = await deskWith({ pictures: PICTURES });
    expect(view(desk, lang)).not.toContain(textOf(lang, 'plk_takePhoto'));
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
    try {
      const html = view(desk, lang);
      expect(html).toContain(textOf(lang, 'plk_takePhoto'));
      expect(html).toContain('capture="environment"');
      expect(html).not.toContain(textOf(lang, 'mp_enterHint'));
    } finally { vi.unstubAllGlobals(); }
  });

  it.each(LANGS)('%s: every reason for no picture is one plain line, and the photo, the file and "Skip" are always there', async (lang) => {
    const reasons: [NoPictureReason, Key][] = [['not_found', 'plk_noneForItem'], ['no_picture', 'plk_noneForItem'], ['busy', 'plk_busyOne'], ['unreachable', 'mp_unreachable'], ['own', 'mp_own'], ['no_barcode', 'mp_noCode']];
    for (const [reason, key] of reasons) {
      const html = view(await deskWith({ reason }), lang);
      expect(html, reason).toContain(textOf(lang, key));
      expect(html, reason).toContain(textOf(lang, 'plk_chooseFile'));
      expect(html, reason).toContain(textOf(lang, 'mp_skip'));
      expect(html, reason).not.toContain('type="radio"');
      expect(html, reason).toMatch(/<button type="button" class="btn primary" disabled=""/);
    }
    expect(whyText('not_found', 'commons')).toBe('mp_noneByName');
    expect(whyText('used_up', 'openverse')).toBe('mp_usedUp');
    // the first library busy: the other one is named, with the button that asks it; that one busy: only "in a minute"
    expect(whyText('library_busy', 'commons')).toBe('mp_commonsBusy');
    expect(whyText('library_busy', 'openverse')).toBe('mp_libraryBusy');
    const busy = await deskWith({ reason: 'library_busy' });
    await busy.search('commons');
    const html = view(busy, lang);
    expect(html).toContain(textOf(lang, 'mp_commonsBusy'));
    expect(html).toMatch(new RegExp(`<button type="button" class="btn">${textOf(lang, 'mp_morePictures')}</button>`));
    for (const key of ['mp_commonsBusy', 'mp_stillLooking'] as const) expect(i18nOf(lang).t(key), key).toContain(i18nOf(lang).t('mp_morePictures'));
    expect(whyText('words', 'commons')).toBe('mp_noWords');
  });

  it.each(LANGS)('%s: a switch that is off: an admin may turn it on here, anybody else is told whom to ask', async (lang) => {
    const desk = await deskWith({ can: { barcode: false, name: false, sample: false } });
    const admin = view(desk, lang, ['admin']);
    for (const key of ['mp_offBarcode', 'mp_offName', 'plk_turnOn'] as const) expect(admin, key).toContain(textOf(lang, key));
    expect(admin).not.toContain(textOf(lang, 'mp_askAdmin'));
    const keeper = view(desk, lang, ['stock']);
    expect(keeper).toContain(textOf(lang, 'mp_askAdmin'));
    expect(keeper).not.toContain(textOf(lang, 'plk_turnOn'));
    // no box for words nobody may send
    expect(keeper).not.toContain(textOf(lang, 'mp_searchName'));
    expect(keeper).toContain(textOf(lang, 'plk_chooseFile'));
  });

  it.each(LANGS)('%s: an item that has a picture is shown with it, and only "Replace the picture" goes on', async (lang) => {
    const desk = await deskWith({ hasPicture: true, pictures: PICTURES });
    await desk.scan('5449000000996');
    const html = view(desk, lang);
    expect(html).toContain(textOf(lang, 'mp_has'));
    expect(html).toContain(textOf(lang, 'mp_replace'));
    expect(html).not.toContain(textOf(lang, 'plk_useThis'));
    expect(html).not.toContain('type="radio"');
  });

  it.each(LANGS)('%s: an item that is switched off says that it is not counted', async (lang) => {
    for (const hasPicture of [false, true]) {
      const desk = await deskWith({ hasPicture, inactive: true });
      expect(view(desk, lang)).not.toContain(textOf(lang, 'mp_inactive'));
      await desk.scan('5449000000996');
      expect(view(desk, lang)).toContain(textOf(lang, 'mp_inactive'));
    }
  });

  it.each(LANGS)('%s: a barcode no item has: said with its number, and "New item" for whoever may add one', async (lang) => {
    const desk = await deskWith({ unknown: true });
    await desk.scan('6260000000118');
    const html = view(desk, lang);
    expect(html).toContain(textOf(lang, 'mp_unknown'));
    expect(html).toContain('6260000000118');
    expect(html).toContain(textOf(lang, 'newItem'));
    expect(view(desk, lang, ['stockCount' as Permission])).not.toContain(textOf(lang, 'newItem'));
  });

  it.each(LANGS)('%s: Openverse says how many searches the day still has; the demo says nothing is sent', async (lang) => {
    const desk = await deskWith({ pictures: [PICTURES[1]!], left: 3 });
    await desk.search('openverse');
    expect(view(desk, lang)).toContain(textOf(lang, 'mp_left', { n: 3 }));
    const demo = view(await deskWith({ can: { barcode: true, name: true, sample: true }, pictures: [{ ...PICTURES[0]!, source: null, credit: null, licence: null }] }), lang);
    expect(demo).toContain(textOf(lang, 'mp_sentSample'));
    expect(demo).not.toContain(textOf(lang, 'mp_sent'));
    expect(demo).toContain(textOf(lang, 'mp_sample'));
    expect(demo).not.toContain(textOf(lang, 'mp_morePictures'));
  });

  it.each(LANGS)('%s: every item has its picture: it says so', async (lang) => {
    expect(view(await deskWith({ items: [] }), lang)).toContain(textOf(lang, 'mp_allDone'));
  });
});

describe('Enter, the focus and the keys', () => {
  it('Enter scans what is in the box; in the empty box it takes a picture that was on the screen long enough to be looked at', () => {
    expect(enterMeans('5449000000996', 0, false)).toBe('scan');
    expect(enterMeans('  ', 5000, false)).toBe('use');
    expect(enterMeans('', SEEN_MS, false)).toBe('use');
    // none there, or only for a moment (a scanner's second Enter, a key pressed twice)
    expect(enterMeans('', 0, false)).toBe('nothing');
    expect(enterMeans('', 120, false)).toBe('nothing');
    // a key held down confirms nothing, however long the picture is there
    expect(enterMeans('', 60_000, true)).toBe('nothing');
  });

  it('a held Enter over a list whose pictures come at once saves one item, not the next ones', async () => {
    const saved: string[] = [];
    const items = ['a', 'b', 'c', 'd'].map((id): PictureItem => ({ ...TEA, id }));
    const clock = { ms: 0 };
    const desk = new PictureDesk({
      missing: async () => ({ total: 4, items, next: null, can: ALL }), scan: async (code) => ({ found: false, code }),
      look: async (itemId) => ({ itemId, pictures: [{ ...PICTURES[0]!, id: `p-${itemId}` }] }), search: async (itemId) => ({ itemId, pictures: [] }),
      found: async (id) => ({ mime: 'image/jpeg', data: id }), use: async (itemId) => { saved.push(itemId); return { itemId, updatedAt: 'x' }; }, saveOwn: async (itemId) => ({ itemId, updatedAt: 'x' })
    }, () => {}, () => clock.ms);
    await desk.open();
    await new Promise((r) => { setTimeout(r, 0); });
    const press = async (held: boolean) => { if (enterMeans('', desk.seenFor(), held) === 'use') await desk.use(); await new Promise((r) => { setTimeout(r, 0); }); };
    clock.ms = 2_000;
    await press(false);
    for (let i = 0; i < 45; i++) { clock.ms += 33; await press(true); }
    expect(saved).toEqual(['a']);
    // pressed again and again without looking: one for each half second at most
    for (let i = 0; i < 10; i++) { clock.ms += 90; await press(false); }
    expect(saved).toEqual(['a', 'b', 'c']);
  });

  it('the scan box takes the focus when the window opens, after every step and before a key typed elsewhere', () => {
    const source = read('./MissingPictures.tsx');
    expect(source).toContain('useEffect(() => { if (!paused) toBox(); }, [paused, s.chosen?.item.id, s.unknown]);');
    expect(source).toContain('box.current?.focus({ preventScroll: true })');
    for (const step of ['desk.choose(item); toBox();', 'if (e.detail < 2) void desk.use(); toBox();', 'void desk.enterInList(e.currentTarget.value, scanned);\n    toBox();', 'void desk.search(library); toBox();', 'desk.skip(); toBox();', 'desk.replace(); toBox();', 'void desk.scan(code); toBox();']) expect(source, step).toContain(step);
    // both boxes for words listen for a scanner that types into them
    expect(source).toContain('onKeyDown={onListKey}');
    expect(source).toContain('onKeyDown={onWordKey}');
    // what is scanned is read from the box itself, not from the page's last drawing of it
    expect(source).toContain('const text = e.currentTarget.value;');
    // a form open over it gets its own keys
    expect(source).toContain('if (paused) return;');
    // the photo's item is the one on the screen when the button was pressed
    expect(source).toContain('own.current = { item: chosen.item, replace: chosen.replacing }; input?.click();');
  });

  it('is laid out for both directions, narrow windows, and Windows’ own high-contrast colours; nothing in it moves', () => {
    const css = read('./missing-pictures.css');
    expect(css).not.toMatch(/(?:^|[\s;{])(?:margin|padding|border|inset)?-?(?:left|right)\s*:/m);
    expect(css).toContain('@media (forced-colors: active)');
    expect(css).toContain('@media (max-width: 760px)');
    expect(css).not.toMatch(/animation|transition/);
    expect(css).toContain(':focus-visible');
  });
});

describe('where it is wired in', () => {
  it('one button on the Items page for whoever may change an item’s picture, in place of the search over every item, which moved into the window', () => {
    const items = read('../pages/Items.tsx');
    expect(items).toContain('<MissingPicturesButton again={editing === null} />');
    expect(items).not.toContain('FindPicturesButton');
    expect(read('./MissingPictures.tsx')).toContain('<FindAllPictures onAdded=');
    expect(may(['stock'], 'itemPicture')).toBe(true);
    expect(may(['sales'], 'itemPicture')).toBe(false);
    // nothing is drawn until the server has said how many there are (an older office has no such list)
    expect(wrap(<MissingPicturesButton />, 'en')).toBe('');
  });

  it('the credit goes with the picture: the price checker, printed papers, the item’s page and form; About names the libraries', () => {
    expect(read('../pages/PriceCheckerScreen.tsx')).toMatch(/<LibraryCredit credits=/);
    expect(read('./PrintDocument.tsx')).toMatch(/<LibraryCredit credits=/);
    expect(read('../pages/Items.tsx').match(/<ItemPictureCredit itemId=/g)).toHaveLength(2);
    expect(read('./LegalPanel.tsx')).toContain("t('lg_pictureLibraries')");
  });

  it.each(LANGS)('%s: the credit is text, with its own letters, digits and direction', (lang) => {
    const i18n = makeI18n(lang, 'eastern', () => {}, () => {});
    expect(renderToStaticMarkup(<LibraryCredit credits={[CREDIT]} t={i18n.t} />)).toBe(`<span class="library-credit">${textOf(lang, 'mp_credit')} <bdi>${esc(CREDIT)}</bdi></span>`);
    expect(renderToStaticMarkup(<LibraryCredit credits={[CREDIT, 'Las, CC BY 2.0 (flickr.com, Openverse)']} t={i18n.t} />)).toContain('</bdi> · <bdi>Las, CC BY 2.0 (flickr.com, Openverse)</bdi>');
    expect(renderToStaticMarkup(<LibraryCredit credits={[]} t={i18n.t} />)).toBe('');
  });

  it.each(LANGS)('%s: the switch in Settings is off, stands apart from the one for barcodes, and says what is sent and to whom', (lang) => {
    const known = { enabled: true, asked: true, available: true, byName: false };
    const html = wrap(<LookupSettingView known={known} busy={false} error={null} onChange={() => {}} onByName={() => {}} />, lang, ['admin']);
    expect(html.match(/type="checkbox"/g)).toHaveLength(2);
    expect(html.match(/checked=""/g)).toHaveLength(1);
    expect(html).toContain(textOf(lang, 'mp_set'));
    expect(html).toContain(textOf(lang, 'mp_setExplain'));
    for (const name of ['Wikimedia Commons', 'Openverse']) expect(i18nOf(lang).t('mp_setExplain')).toContain(name);
    // an office server from before knows no such switch
    expect(wrap(<LookupSettingView known={{ enabled: true, asked: true, available: true }} busy={false} error={null} onChange={() => {}} onByName={() => {}} />, lang, ['admin'])).not.toContain(textOf(lang, 'mp_set'));
  });

  it('every text is there in three languages, and the page itself asks no library: it has no address of theirs', () => {
    for (const [key, texts] of Object.entries(ITEM_PICTURES_TEXT)) {
      expect(texts, key).toHaveLength(3);
      for (const text of texts) expect(text.trim(), key).not.toBe('');
      const holes = texts.map((s) => (s.match(/\{\w+\}/g) ?? []).sort().join());
      expect(new Set(holes).size, key).toBe(1);
    }
    for (const file of ['./MissingPictures.tsx', './picture-desk.ts', './scan-burst.ts', './item-pictures-api.ts', './LibraryCredit.tsx']) expect(read(file), file).not.toMatch(/https?:\/\//);
  });
});
