import { cutOut, lostInTheDark } from './picture-cut.ts';

/**
 * The till's 3D pictures: each product cut out of its picture (picture-cut.ts), made once for the visit and kept, a
 * limited number of them, by item, picture date and size. A tile asks for its picture while it is on screen and lets go
 * of it after: what nobody waits for any more is never made. A few pictures are fetched at a time, and one is cut at a
 * time, when the browser has nothing better to do, so typing, scanning and scrolling never wait for a picture.
 */
export interface StandingPicture {
  /** an address for <img>. A data: one: the app's security policy shows no blob: pictures, and there is nothing to give back */
  url: string;
  /** the product alone, or (false) the picture as it is, shown as a card */
  cut: boolean;
  /** a cut-out one too dark to be seen on the dark theme's tile */
  dark: boolean;
  /** its width for a height of 1 */
  ratio: number;
}

/** `picture` is a data: address, as the stored pictures are shown everywhere. */
export type Make = (picture: string, side: number) => Promise<StandingPicture | null>;
type Ready = (picture: StandingPicture) => void;
interface Kept { key: string; load: () => Promise<string | null>; side: number; made: StandingPicture | null; started: boolean; waiting: Set<Ready>; users: number }

export class StandingPictures {
  /** by key, the one asked for last at the end */
  private kept = new Map<string, Kept>();
  private queue: Kept[] = [];
  private busy = 0;
  private turn: Promise<unknown> = Promise.resolve();
  private make: Make;
  private whenFree: () => Promise<void>;
  private limit: number;
  private atOnce: number;

  constructor(make: Make, { whenFree = browserFree, limit = 240, atOnce = 4 }: { whenFree?: () => Promise<void>; limit?: number; atOnce?: number } = {}) {
    this.make = make;
    this.whenFree = whenFree;
    this.limit = limit;
    this.atOnce = atOnce;
  }

  get size(): number { return this.kept.size; }

  /** Asks for a picture: `ready` gets it, at once when it is kept. Call what it answers when the tile no longer shows it. */
  want(key: string, side: number, load: () => Promise<string | null>, ready: Ready): () => void {
    let one = this.kept.get(key);
    if (one) {
      this.kept.delete(key);
      this.kept.set(key, one);
    } else {
      one = { key, load, side, made: null, started: false, waiting: new Set(), users: 0 };
      this.kept.set(key, one);
      this.queue.push(one);
    }
    const it = one;
    const mine: Ready = (picture) => ready(picture);
    it.users++;
    if (it.made) ready(it.made);
    else { it.waiting.add(mine); this.next(); }
    let done = false;
    return () => {
      if (done) return;
      done = true;
      it.users--;
      it.waiting.delete(mine);
      if (!it.users && !it.started) { this.queue = this.queue.filter((x) => x !== it); this.forget(it); }
      this.trim();
    };
  }

  private next(): void {
    while (this.busy < this.atOnce && this.queue.length) {
      const one = this.queue.shift()!;
      one.started = true;
      this.busy++;
      void this.work(one).catch(() => null).then((made) => {
        this.busy--;
        // it could not be had (the server is away, not a picture): asked for again the next time its tile is seen
        if (!made) this.forget(one);
        else {
          one.made = made;
          for (const ready of one.waiting) ready(made);
        }
        one.waiting.clear();
        this.trim();
        this.next();
      });
    }
  }

  private async work(one: Kept): Promise<StandingPicture | null> {
    const picture = await one.load();
    if (!picture) return null;
    // one at a time, each when the browser is free
    const mine = this.turn.then(async () => {
      await this.whenFree();
      return one.users ? this.make(picture, one.side) : null;
    });
    this.turn = mine.catch(() => null);
    return mine;
  }

  private forget(one: Kept): void {
    if (this.kept.get(one.key) === one) this.kept.delete(one.key);
  }

  /** Over the limit, the ones not seen for longest go, but never one on a tile. */
  private trim(): void {
    if (this.kept.size <= this.limit) return;
    for (const one of [...this.kept.values()]) {
      if (this.kept.size <= this.limit) return;
      if (one.made && !one.users) this.kept.delete(one.key);
    }
  }
}

const browserFree = () => new Promise<void>((resolve) => {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: 400 });
  else setTimeout(resolve, 16);
});

/* ---------- the making, in the browser ---------- */

const dataUrl = (canvas: HTMLCanvasElement): Promise<string | null> => new Promise((resolve) => canvas.toBlob((blob) => {
  if (!blob) { resolve(null); return; }
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => resolve(null);
  reader.readAsDataURL(blob);
}, 'image/webp', 0.9));

/** Room around a cut-out product for its shadow, for a picture of `side` points. */
const shadowOf = (side: number) => ({ blur: Math.round(side * 0.03), down: Math.round(side * 0.025) });

/**
 * One picture made ready: a small copy (at most `side` points), its background cut away, with a soft shadow under the
 * product drawn into it, so the browser draws one plain picture and no effect. An uncut one is the small copy itself.
 */
export async function makeStanding(picture: string, side: number): Promise<StandingPicture | null> {
  // (the browser reads and opens it beside the page's own work)
  const image = new Image();
  image.src = picture;
  await image.decode();
  const scale = Math.min(1, side / Math.max(image.naturalWidth, image.naturalHeight));
  const [w, h] = [Math.max(1, Math.round(image.naturalWidth * scale)), Math.max(1, Math.round(image.naturalHeight * scale))];
  const small = canvasOf(w, h);
  const ctx = small.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.imageSmoothingQuality = 'medium';
  ctx.drawImage(image, 0, 0, w, h);
  const cut = cutOut(ctx.getImageData(0, 0, w, h));
  if (cut.kind === 'photo') {
    const url = await dataUrl(small);
    return url ? { url, cut: false, dark: false, ratio: w / h } : null;
  }
  const { data, width, height } = cut.pixels;
  const dark = lostInTheDark(cut.pixels);
  small.width = width;
  small.height = height;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0);
  const { blur, down } = shadowOf(Math.max(width, height));
  const out = canvasOf(width + blur * 2, height + blur + down);
  // (kept in memory, not on the graphics card: reading it back from there holds the page up)
  const on = out.getContext('2d', { willReadFrequently: true });
  if (!on) return null;
  on.shadowColor = 'rgba(0, 0, 0, .34)';
  on.shadowBlur = blur;
  on.shadowOffsetY = down * 0.6;
  on.drawImage(small, blur, Math.round(blur / 2));
  const url = await dataUrl(out);
  return url ? { url, cut: true, dark, ratio: out.width / out.height } : null;
}

function canvasOf(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}
