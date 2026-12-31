import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nContext, makeI18n } from '../i18n.ts';
import { cutOut, lostInTheDark, type Pixels } from './picture-cut.ts';
import { shrinkPicture } from './ItemImage.tsx';
import { Pictures3dSetting } from './PosBigPicturesSetting.tsx';
import { StandingPictures, type StandingPicture } from './standing-pictures.ts';
import { leanAt, PICTURES_3D_KEY, pictures3d, setPictures3d } from './till-pictures.ts';

// 3D pictures on the till: the plain white taken off around a product, the pictures kept for the visit, and this PC's switch.

/** A picture drawn point by point: what stands at (x, y), or nothing for the background. */
type Colour = readonly [number, number, number] | readonly [number, number, number, number];
function draw(w: number, h: number, back: Colour | ((x: number, y: number) => Colour), at: (x: number, y: number) => Colour | null = () => null): Pixels {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = at(x, y) ?? (typeof back === 'function' ? back(x, y) : back);
    data.set([c[0], c[1], c[2], c[3] ?? 255], (y * w + x) * 4);
  }
  return { data, width: w, height: h };
}
const alpha = (p: Pixels, x: number, y: number) => p.data[(y * p.width + x) * 4 + 3]!;
const colour = (p: Pixels, x: number, y: number) => [...p.data.subarray((y * p.width + x) * 4, (y * p.width + x) * 4 + 3)];
const inside = (x: number, y: number, x0: number, y0: number, x1: number, y1: number) => x >= x0 && x < x1 && y >= y0 && y < y1;
/** the marks a saved photo leaves: a colour one or two away, always the same ones */
const noise = (x: number, y: number) => ((x * 7 + y * 13) % 5 === 0 ? 2 : (x * 3 + y) % 4 === 0 ? 1 : 0);
const WHITE: Colour = [255, 255, 255];

describe('the background taken off a product picture', () => {
  it('a product on white: the white joined to the edges goes, cropped to the product; the white inside it stays', () => {
    // a dark box with a white label in the middle
    const cut = cutOut(draw(100, 80, WHITE, (x, y) => (inside(x, y, 30, 20, 70, 60) ? (inside(x, y, 42, 32, 58, 48) ? WHITE : [40, 60, 120]) : null)));
    expect(cut.kind).toBe('cut');
    // 40 × 40, and one clear point around it
    expect([cut.pixels.width, cut.pixels.height]).toEqual([42, 42]);
    expect(alpha(cut.pixels, 0, 0)).toBe(0);
    expect(alpha(cut.pixels, 20, 10)).toBe(255);
    expect(colour(cut.pixels, 20, 10)).toEqual([40, 60, 120]);
    expect(alpha(cut.pixels, 21, 21)).toBe(255);
    expect(colour(cut.pixels, 21, 21)).toEqual([255, 255, 255]);
  });

  it('a saved photo’s background is never quite white: a little grey, a little uneven, and it goes all the same', () => {
    const cut = cutOut(draw(100, 80, (x, y) => [246 - noise(x, y), 246 - noise(y, x), 244 - noise(x, y)], (x, y) => (inside(x, y, 30, 20, 70, 60) ? [170, 60, 40] : null)));
    expect(cut.kind).toBe('cut');
    expect([cut.pixels.width, cut.pixels.height]).toEqual([42, 42]);
    // and no speck of it is left
    let shows = 0;
    for (let i = 3; i < cut.pixels.data.length; i += 4) if (cut.pixels.data[i]! > 0) shows++;
    expect(shows).toBe(1600);
  });

  it('the edge is soft: half background is half see-through, with the white taken out of its colour', () => {
    // one column half black, half white, on each side of a black box
    const cut = cutOut(draw(60, 60, WHITE, (x, y) => (y < 15 || y >= 45 ? null : x === 19 || x === 40 ? [128, 128, 128] : x >= 20 && x < 40 ? [0, 0, 0] : null)));
    expect(cut.kind).toBe('cut');
    expect(alpha(cut.pixels, 1, 15)).toBeGreaterThan(110);
    expect(alpha(cut.pixels, 1, 15)).toBeLessThan(145);
    expect(Math.max(...colour(cut.pixels, 1, 15))).toBeLessThan(12);
    expect(alpha(cut.pixels, 2, 15)).toBe(255);
  });

  it('a white product on white is left alone: when it is as white as the background, and when only its lines would be left', () => {
    // white on white, a little less white: where it begins is not clear
    expect(cutOut(draw(100, 80, WHITE, (x, y) => (inside(x, y, 25, 15, 75, 65) ? [249, 249, 249] : null))).kind).toBe('photo');
    // the same white: only its grey handle, its lines and its lamp would stay
    const lines = (x: number, y: number): Colour | null => (inside(x, y, 25, 15, 75, 65) && (x < 27 || y >= 63) ? [150, 150, 150] : inside(x, y, 60, 25, 64, 29) ? [0, 160, 60] : null);
    expect(cutOut(draw(100, 80, WHITE, lines)).kind).toBe('photo');
    // pale all around, though it is there: its edge can’t be trusted
    expect(cutOut(draw(100, 80, WHITE, (x, y) => (inside(x, y, 25, 15, 75, 65) ? [238, 238, 238] : null))).kind).toBe('photo');
  });

  it('a white product with an outline is cut: what is white inside the line stays whole', () => {
    const cut = cutOut(draw(100, 80, WHITE, (x, y) => (inside(x, y, 25, 15, 75, 65) ? (inside(x, y, 27, 17, 73, 63) ? WHITE : [120, 120, 120]) : null)));
    expect(cut.kind).toBe('cut');
    expect(alpha(cut.pixels, 25, 25)).toBe(255);
  });

  it('a photo with a real background is left alone, and so is one with no product or nothing but it', () => {
    const room = cutOut(draw(100, 80, (x, y) => [120 + ((x * 5) % 90), 90 + ((y * 7) % 80), 60 + ((x + y) % 60)], (x, y) => (inside(x, y, 30, 20, 70, 60) ? [200, 30, 30] : null)));
    expect(room.kind).toBe('photo');
    expect([room.pixels.width, room.pixels.height]).toEqual([100, 80]);
    // black behind it; a pale blue behind it; half white, half wall
    expect(cutOut(draw(100, 80, [12, 12, 12], (x, y) => (inside(x, y, 30, 20, 70, 60) ? [200, 30, 30] : null))).kind).toBe('photo');
    expect(cutOut(draw(100, 80, [225, 236, 252], (x, y) => (inside(x, y, 30, 20, 70, 60) ? [200, 30, 30] : null))).kind).toBe('photo');
    expect(cutOut(draw(100, 80, (x) => (x < 50 ? WHITE : [180, 150, 120]), (x, y) => (inside(x, y, 30, 20, 70, 60) ? [200, 30, 30] : null))).kind).toBe('photo');
    expect(cutOut(draw(100, 80, WHITE)).kind).toBe('photo');
    expect(cutOut(draw(100, 80, WHITE, (x, y) => (inside(x, y, 50, 40, 53, 42) ? [0, 0, 0] : null))).kind).toBe('photo');
    expect(cutOut(draw(4, 4, WHITE)).kind).toBe('photo');
  });

  it('a product that touches the edge of its picture is still cut', () => {
    const cut = cutOut(draw(100, 80, WHITE, (x, y) => (inside(x, y, 40, 0, 60, 70) ? [30, 90, 60] : null)));
    expect(cut.kind).toBe('cut');
    expect([cut.pixels.width, cut.pixels.height]).toEqual([22, 72]);
  });

  it('keeps a picture’s own transparency, cropped to what shows', () => {
    const cut = cutOut(draw(100, 80, [255, 255, 255, 0], (x, y) => (inside(x, y, 30, 20, 70, 60) ? [250, 250, 250, x === 30 ? 90 : 255] : null)));
    expect(cut.kind).toBe('alpha');
    expect([cut.pixels.width, cut.pixels.height]).toEqual([42, 42]);
    expect(alpha(cut.pixels, 1, 20)).toBe(90);
    expect(colour(cut.pixels, 20, 20)).toEqual([250, 250, 250]);
    expect(cutOut(draw(100, 80, [0, 0, 0, 0])).kind).toBe('photo');
  });

  it('a grey shadow under the product becomes a shadow (the same on white), and one by itself goes', () => {
    const shoe = (x: number, y: number): Colour | null => (inside(x, y, 30, 15, 70, 60) ? [90, 40, 30] : inside(x, y, 20, 60, 80, 66) ? [235, 235, 235] : null);
    const cut = cutOut(draw(100, 80, WHITE, shoe));
    expect(cut.kind).toBe('cut');
    const y = 15 + 45 - 15 + 3;
    expect(colour(cut.pixels, 30, y)).toEqual([0, 0, 0]);
    expect(alpha(cut.pixels, 30, y)).toBe(20);
    const apart = cutOut(draw(100, 80, WHITE, (x, yy) => (inside(x, yy, 30, 15, 70, 50) ? [90, 40, 30] : inside(x, yy, 20, 60, 80, 66) ? [235, 235, 235] : null)));
    expect([apart.pixels.width, apart.pixels.height]).toEqual([42, 37]);
  });

  it('a white sole under a dark shoe stays: a shadow is lighter than that', () => {
    const cut = cutOut(draw(100, 80, WHITE, (x, y) => (inside(x, y, 20, 15, 80, 58) ? [34, 54, 92] : inside(x, y, 18, 58, 82, 66) ? [217, 217, 217] : null)));
    expect(cut.kind).toBe('cut');
    expect([cut.pixels.width, cut.pixels.height]).toEqual([66, 53]);
    expect(colour(cut.pixels, 30, 48)).toEqual([217, 217, 217]);
    expect(alpha(cut.pixels, 30, 48)).toBe(255);
  });

  describe('a pack with a white front is shown as it is, not torn into its coloured parts', () => {
    const NAVY: Colour = [22, 50, 92];
    const GREEN: Colour = [27, 127, 75];
    const BLUE: Colour = [28, 98, 201];
    /** printed letters: upright strokes, a little apart */
    const letters = (x: number, y: number, x0: number, y0: number, n: number, high: number, ink: Colour): Colour | null =>
      (y >= y0 && y < y0 + high && x >= x0 && x < x0 + n * 8 && (x - x0) % 8 < 4 ? ink : null);
    // front 20 to 120, 40 to 100; the pale top and the grey side go back to the right
    const medicine = (front: Colour, side: Colour, name = true) => draw(160, 140, WHITE, (x, y) => {
      if (inside(x, y, 20, 85, 120, 100)) return GREEN;
      if (x >= 120 && x < 130 && y >= 40 - (x - 120) && y < 100 - (x - 120)) return side;
      if (y >= 30 && y < 40 && x >= 20 + (40 - y) && x < 120 + (40 - y)) return [222, 222, 222];
      return inside(x, y, 20, 40, 120, 85) ? (name ? letters(x, y, 28, 52, 9, 12, NAVY) : null) ?? front : null;
    });

    it('a medicine box: white, or nearly white, and with nothing printed on it', () => {
      expect(cutOut(medicine([255, 255, 255], [200, 200, 200])).kind).toBe('photo');
      expect(cutOut(medicine([253, 253, 253], [205, 205, 205])).kind).toBe('photo');
      expect(cutOut(medicine([255, 255, 255], [170, 176, 184], false)).kind).toBe('photo');
      // a thin line around the front keeps the white in: that one is cut, and whole
      const lined = medicine([255, 255, 255], [200, 200, 200]);
      for (let y = 40; y < 85; y++) lined.data.set([150, 150, 150, 255], (y * 160 + 20) * 4);
      const cut = cutOut(lined);
      expect(cut.kind).toBe('cut');
      expect(alpha(cut.pixels, 6, 40)).toBe(255);
    });

    it('a milk pack with a white middle, with its name on it or not', () => {
      const milk = (name: boolean) => draw(100, 160, WHITE, (x, y) => (inside(x, y, 25, 10, 75, 55) || inside(x, y, 25, 105, 75, 150) ? BLUE : name ? letters(x, y, 34, 72, 4, 16, BLUE) : null));
      expect(cutOut(milk(true)).kind).toBe('photo');
      expect(cutOut(milk(false)).kind).toBe('photo');
    });

    it('a white bottle with a white label from side to side', () => {
      const bottle = (body: Colour) => draw(100, 180, WHITE, (x, y) => (inside(x, y, 40, 8, 60, 24) ? BLUE : inside(x, y, 28, 24, 72, 75) || inside(x, y, 28, 140, 72, 170) ? body : null));
      expect(cutOut(bottle([226, 226, 226])).kind).toBe('photo');
      expect(cutOut(bottle([190, 205, 225])).kind).toBe('photo');
    });

    it('a white box with only its name in black', () => {
      const rice = draw(140, 140, WHITE, (x, y) => letters(x, y, 40, 45, 6, 24, [17, 17, 17]) ?? letters(x, y, 48, 78, 4, 20, [17, 17, 17]));
      expect(cutOut(rice).kind).toBe('photo');
    });

    it('but products with a hollow, an arch or legs are cut, and so are two that stand side by side', () => {
      const table = draw(160, 110, WHITE, (x, y) => (inside(x, y, 10, 20, 150, 32) || inside(x, y, 16, 32, 24, 98) || inside(x, y, 136, 32, 144, 98) ? [122, 74, 42] : null));
      const arch = draw(140, 140, WHITE, (x, y) => {
        const r = Math.hypot(x - 70, y - 70);
        const cup = (cx: number) => ((x - cx) / 14) ** 2 + ((y - 90) / 24) ** 2 <= 1;
        return (y <= 72 && r > 42 && r < 52) || cup(23) || cup(117) ? [138, 47, 58] : null;
      });
      const pair = draw(160, 140, WHITE, (x, y) => (inside(x, y, 25, 20, 65, 125) ? [31, 122, 58] : inside(x, y, 95, 20, 135, 125) ? [179, 38, 30] : null));
      for (const [name, p] of Object.entries({ table, arch, pair })) expect(cutOut(p).kind, name).toBe('cut');
    });
  });

  it('a white top the cut went into is made whole again, and its edge is even', () => {
    // a white machine: its sides grow grey downwards, and its top is the white of the paper
    const top = (x: number) => 30 + ((x * 5) % 3);
    const cut = cutOut(draw(140, 120, WHITE, (x, y) => {
      if (!inside(x, y, 20, 24, 120, 90)) return null;
      if (inside(x, y, 40, 45, 100, 62)) return [55, 62, 70];
      if (x < 26 || x >= 114) return [246 - (y - 24) * 2, 246 - (y - 24) * 2, 246 - (y - 24) * 2];
      return y >= 80 ? [90, 130, 190] : y < top(x) ? WHITE : [243, 243, 243];
    }));
    expect(cut.kind).toBe('cut');
    // every column between its two sides starts on the same line: no ears at its corners
    const starts: number[] = [];
    for (let x = 6; x < cut.pixels.width - 6; x++) { let y = 0; while (alpha(cut.pixels, x, y) < 128) y++; starts.push(y); }
    expect(Math.max(...starts) - Math.min(...starts)).toBeLessThanOrEqual(1);
    expect(cut.pixels.height).toBe(66 + 2);
  });

  it('knows a product that would be lost on a dark tile', () => {
    const on = (c: Colour, sole?: Colour) => { const cut = cutOut(draw(100, 80, WHITE, (x, y) => (inside(x, y, 30, 20, 70, 60) ? (sole && y >= 52 ? sole : c) : null))); expect(cut.kind).toBe('cut'); return lostInTheDark(cut.pixels); };
    expect(on([16, 17, 20])).toBe(true);
    expect(on([25, 26, 28])).toBe(true);
    expect(on([43, 53, 80])).toBe(true);
    // most of its outline is dark
    expect(on([16, 17, 20], [215, 60, 60])).toBe(true);
    for (const c of [[200, 40, 40], [122, 74, 42], [140, 150, 160], [47, 125, 91]] as const) expect(on(c), String(c)).toBe(false);
    // the tile it is measured with is the dark theme's own
    const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
    expect(css.slice(css.indexOf(":root[data-theme='dark'] {"))).toMatch(/^[^}]*--surface: #1F242D;/);
    expect(readFileSync(new URL('./picture-cut.ts', import.meta.url), 'utf8')).toContain('const DARK_TILE = [0x1f, 0x24, 0x2d] as const;');
  });

  it('does not change the picture it was given', () => {
    const picture = draw(100, 80, WHITE, (x, y) => (inside(x, y, 30, 20, 70, 60) ? [40, 60, 120] : null));
    const before = [...picture.data];
    cutOut(picture);
    expect([...picture.data]).toEqual(before);
  });
});

describe('a picture made small before it is saved', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  /** a canvas that writes down what is drawn on it; `webp`: whether this browser can write WebP */
  const canvas = (webp: boolean) => {
    const did: string[] = [];
    const ctx = {
      globalCompositeOperation: 'source-over', fillStyle: '',
      drawImage: () => { did.push('picture'); }, fillRect: () => { did.push(`${ctx.fillStyle} ${ctx.globalCompositeOperation}`); }
    };
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1600, height: 800, close: () => {} }));
    vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => ctx, toBlob: (done: (b: Blob) => void, type: string) => { did.push(type); done(new Blob(['x'], { type: type === 'image/webp' && !webp ? 'image/png' : type })); } }) });
    return did;
  };

  it('keeps its transparent background as WebP', async () => {
    const did = canvas(true);
    expect((await shrinkPicture(new Blob(['x']))).type).toBe('image/webp');
    expect(did).toEqual(['picture', 'image/webp']);
  });

  it('gets white behind it where only a JPEG can be made, which has no transparency', async () => {
    const did = canvas(false);
    expect((await shrinkPicture(new Blob(['x']))).type).toBe('image/jpeg');
    expect(did).toEqual(['picture', 'image/webp', '#fff destination-over', 'image/jpeg']);
  });

  it('is shown on white in both themes, as it was before it had none of its own', () => {
    const src = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8');
    expect(src('./ItemImage.tsx').match(/objectFit: 'contain', display: 'block', background: '#fff'/g)).toHaveLength(2);
    expect(src('../pages/PriceCheckerScreen.tsx').match(/objectFit: 'contain', background: '#fff'/g)).toHaveLength(2);
    for (const rule of [/\.pos-img \{ object-fit: contain; background: #fff; \}/, /\.pos-quick-pic img \{[^}]*background: #fff;/, /\.pos-big \.pos-tile \.pos-img \{[^}]*background: #fff;/]) expect(src('../pos.css')).toMatch(rule);
  });

  it('is shown whole wherever it is shown: a tall bottle or a wide box is never cut to a square (2.1)', () => {
    const src = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8');
    for (const file of ['../pos.css', './ItemImage.tsx', './missing-pictures.css', './ProductLookup.tsx', '../pages/PriceCheckerScreen.tsx']) {
      expect(src(file), file).toMatch(/object-?fit: '?contain/i);
      expect(src(file), file).not.toMatch(/object-?fit: '?cover/i);
    }
    // the customer screen's pictures too, in the till's settings
    expect(src('../pos.css')).toMatch(/\.pos-pic-thumb img \{[^}]*object-fit: contain; background: #fff;/);
  });
});

describe('the pictures kept for the visit', () => {
  const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
  const picture = (url: string): StandingPicture => ({ url, cut: true, dark: false, ratio: 1 });
  const setUp = (limit = 3, atOnce = 2) => {
    const made: string[] = [];
    const loads: string[] = [];
    const waiting: (() => void)[] = [];
    const store = new StandingPictures(async (name) => { made.push(name); return picture(name); }, { whenFree: async () => {}, limit, atOnce });
    const want = (name: string, ready: (p: StandingPicture) => void = () => {}, slow = false) =>
      store.want(name, 180, async () => { loads.push(name); if (slow) await new Promise<void>((r) => waiting.push(r)); return name; }, ready);
    return { store, want, made, loads, waiting };
  };
  const done = async () => { for (let i = 0; i < 5; i++) { await settle(); await new Promise((r) => setTimeout(r, 0)); } };

  it('makes one picture once, and gives it at once to whoever asks after', async () => {
    const { want, made, loads } = setUp();
    const got: string[] = [];
    want('ac', (p) => got.push('first ' + p.url));
    want('ac', (p) => got.push('second ' + p.url));
    await done();
    want('ac', (p) => got.push('third ' + p.url));
    expect(got).toEqual(['first ac', 'second ac', 'third ac']);
    expect([made, loads]).toEqual([['ac'], ['ac']]);
  });

  it('asks for a few at a time, and never for one whose tile is gone', async () => {
    const { want, loads, made, waiting, store } = setUp(10, 2);
    want('a', undefined, true);
    const b = want('b', undefined, true);
    const c = want('c', undefined, true);
    want('d', undefined, true);
    await done();
    expect(loads).toEqual(['a', 'b']);
    c();
    b();
    waiting.forEach((go) => go());
    await done();
    waiting.forEach((go) => go());
    await done();
    // c was never asked for; b came, but nobody was there: not cut
    expect(loads).toEqual(['a', 'b', 'd']);
    expect(made).toEqual(['a', 'd']);
    expect(store.size).toBe(2);
  });

  it('keeps a limited number: the ones not seen for longest go, never one that is on a tile', async () => {
    const { want, made, store } = setUp(3);
    const stop = want('a');
    want('b');
    const stopC = want('c');
    await done();
    stop();
    stopC();
    want('d');
    await done();
    expect(store.size).toBe(3);
    // a went (nobody showed it, and it was the oldest); b is on a tile; c is still there
    want('c');
    want('a');
    await done();
    expect(made).toEqual(['a', 'b', 'c', 'd', 'a']);
  });

  it('a picture that could not be had is asked for again the next time', async () => {
    let up = false;
    const store = new StandingPictures(async () => picture('ok'), { whenFree: async () => {} });
    const load = async () => { if (!up) throw new Error('away'); return 'x'; };
    const got: string[] = [];
    store.want('a', 180, load, (p) => got.push(p.url))();
    store.want('b', 180, load, (p) => got.push(p.url));
    await done();
    expect([got, store.size]).toEqual([[], 0]);
    up = true;
    store.want('b', 180, load, (p) => got.push(p.url));
    await done();
    expect(got).toEqual(['ok']);
  });
});

describe('the switch, on this PC', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, m }; };

  it('is on until somebody turns it off, and keeps what was picked', () => {
    const s = store();
    expect(pictures3d(s)).toBe(true);
    setPictures3d(false, s);
    expect(s.m.get(PICTURES_3D_KEY)).toBe('off');
    expect(pictures3d(s)).toBe(false);
    setPictures3d(true, s);
    expect(pictures3d(s)).toBe(true);
    s.m.set(PICTURES_3D_KEY, 'something else');
    expect(pictures3d(s)).toBe(true);
  });

  it('a browser that keeps nothing still does as it is told for the visit', () => {
    const full = { getItem: () => { throw new Error('no'); }, setItem: () => { throw new Error('full'); } };
    expect(pictures3d(full)).toBe(true);
    setPictures3d(false, full);
    expect(pictures3d(full)).toBe(false);
    setPictures3d(true, store());
  });

  it.each([['ar', 'على هذا الحاسوب فقط'], ['en', 'On this PC only'], ['ku', 'تەنها لەسەر ئەم کۆمپیوتەرە']] as const)('%s: stands beside the big pictures, says it is this PC’s, with one of two chosen', (lang, only) => {
    const html = renderToStaticMarkup(<I18nContext.Provider value={makeI18n(lang, 'western', () => {}, () => {})}><Pictures3dSetting /></I18nContext.Provider>);
    expect(html).toContain('data-setting="pos-3d-pictures"');
    expect(html).toContain(only);
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
    expect(html.match(/role="radio"/g)).toHaveLength(2);
    const settings = readFileSync(new URL('../pages/Settings.tsx', import.meta.url), 'utf8');
    expect(settings).toContain('<PosBigPicturesSetting /><Pictures3dSetting />');
    // and in the till's own More menu
    expect(readFileSync(new URL('../pos/Register.tsx', import.meta.url), 'utf8')).toContain('<input type="checkbox" checked={standing} onChange={(e) => setPictures3d(e.target.checked)} />');
  });

  it('leans towards the mouse: not at all in the middle of the tile, no more than 20 degrees at its edges and beyond', () => {
    expect(leanAt(0.5, 0.5)).toEqual({ rx: -0, ry: 0 });
    expect(leanAt(1, 0)).toEqual({ rx: 11, ry: 20 });
    expect(leanAt(-3, 9)).toEqual({ rx: -11, ry: -20 });
  });

  it('moves only where motion is welcome, and shows no address the app’s security policy would refuse', () => {
    const css = readFileSync(new URL('../pos.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const outside = css.replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}/g, '');
    expect(css).toMatch(/\.pos-lean \.pos-tile:is\(:hover, :focus-visible\) \.pos-stand-img \{ transform: perspective\(/);
    expect(outside).not.toContain('perspective(');
    expect(outside).not.toContain('.pos-lean');
    const made = readFileSync(new URL('./standing-pictures.ts', import.meta.url), 'utf8');
    expect(made).not.toContain('createObjectURL');
    const policy = readFileSync(new URL('../../../desktop/src/server-process.ts', import.meta.url), 'utf8');
    expect(policy).toContain("img-src 'self' data:;");
  });
});
