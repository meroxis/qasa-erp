/**
 * Takes the plain white background off a product picture, so the product itself can stand on the till's tile (3D
 * pictures). It works on the numbers of a small copy of the picture, in this browser; the stored picture never changes.
 *
 * The background is what is almost white AND joined to the picture's edges, so the white parts inside a product stay.
 * The picture is left as it is (`photo`) when its edges are not one plain almost-white colour, or when the cut would
 * take the product along: too little or too much would be left, or a white product on white, where nobody can say where
 * one ends and the other begins. A picture that has its own transparency keeps it (`alpha`).
 *
 * Every step goes over the picture a fixed number of times: a few milliseconds for a tile's picture.
 */
export interface Pixels { data: Uint8ClampedArray; width: number; height: number }
export interface Cut {
  /** cut: the background was taken off. alpha: its own transparency. photo: shown as it is */
  kind: 'cut' | 'alpha' | 'photo';
  /** cropped to the product (cut, alpha); the same pixels (photo) */
  pixels: Pixels;
}

/** Almost white: no channel of the background darker than this, and no tint. */
const WHITE = 230;
const TINT = 14;
/** How much of the edge must have the background's colour (a product may touch the edge), and how alike it must be. */
const EDGE_SHARE = 0.8;
const EDGE_ALIKE = 12;
/** The shares of the picture that may be left: less is a product eaten, more is nothing cut. */
const LEFT_MIN = 0.03;
const LEFT_MAX = 0.96;
/** The share of the product's own outline that must be left: a white body eaten away leaves its lines and shadows only. */
const SOLID_MIN = 0.45;
/** How much more a slightly wider cut may take: more means the product is as white as what is behind it. */
const UNSURE_MAX = 0.06;
/** Nearer to the background than this is pale: a shadow, or the white side of a white product. */
const PALE = 40;
/** How much of the product's edge may be pale: more is a white product on white, bitten where nobody can see it. */
const PALE_MAX = 0.6;
/** Less than this share of the picture, standing alone, is dust. */
const DUST = 0.0004;

const KEPT = 0;
const GONE = 1;

export function cutOut(picture: Pixels): Cut {
  const { data, width: w, height: h } = picture;
  const asIs: Cut = { kind: 'photo', pixels: picture };
  if (w < 8 || h < 8) return asIs;
  if (seeThrough(data)) {
    const own = cropped(data, w, h, (i) => data[i * 4 + 3]! > 8);
    return own ? { kind: 'alpha', pixels: own } : asIs;
  }

  const back = backgroundOf(data, w, h);
  if (!back) return asIs;
  // how far each point is from the background
  const away = new Uint8Array(w * h);
  for (let i = 0; i < away.length; i++) away[i] = Math.max(Math.abs(data[i * 4]! - back.r), Math.abs(data[i * 4 + 1]! - back.g), Math.abs(data[i * 4 + 2]! - back.b));

  // from the edges inwards, through what looks like the background; a little less strict would take little more, or it is
  // not clear where the product begins
  const state = new Uint8Array(w * h);
  const gone = spread(state, w, h, away, back.near);
  if (!gone || spread(new Uint8Array(state), w, h, away, back.near + 4) > w * h * UNSURE_MAX) return asIs;
  loosePieces(state, w, h, away);
  tidyEdge(state, w, h, away);
  loosePieces(state, w, h, away);

  let left = 0;
  for (let i = 0; i < state.length; i++) if (state[i] === KEPT) left++;
  const share = left / (w * h);
  if (share < LEFT_MIN || share > LEFT_MAX || left / outline(state, w, h) < SOLID_MIN) return asIs;

  const out = new Uint8ClampedArray(data);
  const drawnShadow = groundShadow(state, data, w, h, away);
  if (softEdge(out, data, state, w, h, back, away) > PALE_MAX) return asIs;
  for (const i of drawnShadow) {
    // the same grey on white, a shadow on any other colour
    out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = 0;
    out[i * 4 + 3] = away[i]!;
  }
  const pixels = cropped(out, w, h, (i) => out[i * 4 + 3]! > 8);
  return pixels ? { kind: 'cut', pixels } : asIs;
}

/** Its own transparency: more than a sliver of it is see-through. */
function seeThrough(data: Uint8ClampedArray): boolean {
  let clear = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i]! < 128) clear++;
  return clear > (data.length / 4) * 0.02;
}

/** The colour of the edges when they are one plain, almost white colour, and how far from it still is background. */
function backgroundOf(data: Uint8ClampedArray, w: number, h: number): { r: number; g: number; b: number; near: number } | null {
  const edge: number[] = [];
  for (let x = 0; x < w; x++) for (const y of [0, 1, h - 2, h - 1]) edge.push(y * w + x);
  for (let y = 2; y < h - 2; y++) for (const x of [0, 1, w - 2, w - 1]) edge.push(y * w + x);
  const middle = (channel: number) => {
    const seen = new Uint32Array(256);
    for (const i of edge) seen[data[i * 4 + channel]!]!++;
    for (let v = 0, n = 0; v < 256; v++) { n += seen[v]!; if (n * 2 >= edge.length) return v; }
    return 255;
  };
  const [r, g, b] = [middle(0), middle(1), middle(2)];
  if (Math.min(r, g, b) < WHITE || Math.max(r, g, b) - Math.min(r, g, b) > TINT) return null;
  // how uneven it is (a scan, a photo in a light box, the marks of the saved file)
  const uneven = new Uint32Array(EDGE_ALIKE + 1);
  let alike = 0;
  for (const i of edge) {
    const d = Math.max(Math.abs(data[i * 4]! - r), Math.abs(data[i * 4 + 1]! - g), Math.abs(data[i * 4 + 2]! - b));
    if (d <= EDGE_ALIKE) { alike++; uneven[d]!++; }
  }
  if (alike < edge.length * EDGE_SHARE) return null;
  let most = 0;
  for (let n = 0; most < EDGE_ALIKE; most++) { n += uneven[most]!; if (n >= alike * 0.97) break; }
  return { r, g, b, near: Math.min(EDGE_ALIKE + 2, most + 3) };
}

/** Marks what is background, from the edges and from what is marked already; answers how many it added. */
function spread(state: Uint8Array, w: number, h: number, away: Uint8Array, near: number): number {
  const next = new Int32Array(w * h);
  let waiting = 0;
  let added = 0;
  const look = (i: number) => { if (state[i] === KEPT && away[i]! <= near) { state[i] = GONE; added++; next[waiting++] = i; } };
  const around = (i: number) => {
    const x = i % w;
    if (x > 0) look(i - 1);
    if (x < w - 1) look(i + 1);
    if (i >= w) look(i - w);
    if (i < w * (h - 1)) look(i + w);
  };
  // (the second time: on from what is marked)
  for (let i = 0; i < state.length; i++) if (state[i] === GONE) around(i);
  for (let x = 0; x < w; x++) { look(x); look((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { look(y * w); look(y * w + w - 1); }
  while (waiting) around(next[--waiting]!);
  return added;
}

/** What the cut left standing alone and is no part of a product goes too: specks, and a shadow that stands by itself. */
function loosePieces(state: Uint8Array, w: number, h: number, away: Uint8Array): void {
  const small = Math.max(4, Math.round(w * h * DUST));
  // the points piece by piece, each piece from `from` to `to`
  const at = new Int32Array(w * h);
  const pieces: { from: number; to: number; dark: number }[] = [];
  const seen = new Uint8Array(state);
  let end = 0;
  let biggest = 0;
  const add = (j: number) => { if (!seen[j]) { seen[j] = 1; at[end++] = j; } };
  for (let start = 0; start < state.length; start++) {
    if (seen[start]) continue;
    const from = end;
    let dark = 0;
    add(start);
    for (let n = from; n < end; n++) {
      const i = at[n]!;
      const x = i % w;
      if (away[i]! > dark) dark = away[i]!;
      if (x > 0) add(i - 1);
      if (x < w - 1) add(i + 1);
      if (i >= w) add(i - w);
      if (i < w * (h - 1)) add(i + w);
    }
    pieces.push({ from, to: end, dark });
    biggest = Math.max(biggest, end - from);
  }
  for (const { from, to, dark } of pieces) if (to - from < small || (dark < PALE && to - from < biggest)) for (let n = from; n < to; n++) state[at[n]!] = GONE;
}

/**
 * The shadow a product stands on in many shop pictures: a pale grey, flat patch at its foot with only the background
 * under it. It is taken out of the product (marked gone) and answered, to be drawn as a real shadow.
 */
function groundShadow(state: Uint8Array, data: Uint8ClampedArray, w: number, h: number, away: Uint8Array): number[] {
  let [top, bottom] = [h, -1];
  for (let i = 0; i < state.length; i++) if (state[i] === KEPT) { const y = (i / w) | 0; if (y < top) top = y; if (y > bottom) bottom = y; }
  const foot = top + (bottom - top) * 0.75;
  const grey = (i: number) => Math.max(data[i * 4]!, data[i * 4 + 1]!, data[i * 4 + 2]!) - Math.min(data[i * 4]!, data[i * 4 + 1]!, data[i * 4 + 2]!) <= 8;
  const pale = (i: number) => state[i] === KEPT && away[i]! < PALE && grey(i);
  const seen = new Uint8Array(w * h);
  const shadow: number[][] = [];
  for (let start = Math.ceil(foot) * w; start < state.length; start++) {
    if (seen[start] || !pale(start)) continue;
    seen[start] = 1;
    const at = [start];
    let [x0, x1, y0, y1, open] = [w, 0, h, 0, true];
    for (let n = 0; n < at.length; n++) {
      const i = at[n]!;
      const x = i % w;
      const y = (i / w) | 0;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      const add = (j: number) => { if (!seen[j] && pale(j)) { seen[j] = 1; at.push(j); } };
      if (x > 0) add(i - 1);
      if (x < w - 1) add(i + 1);
      if (i >= w) add(i - w);
      if (y < h - 1) {
        add(i + w);
        // something of the product under it: it is a part of the product
        if (state[i + w] === KEPT && !pale(i + w)) open = false;
      }
    }
    if (open && y0 >= foot && x1 - x0 >= (y1 - y0) * 2.5) shadow.push(at);
  }
  const all = shadow.flat();
  for (const i of all) state[i] = GONE;
  return all;
}

/** How big the product's outline is: what lies between its first and last point, both along its row and its column. */
function outline(state: Uint8Array, w: number, h: number): number {
  const [left, right, top, bottom] = [new Int32Array(h).fill(w), new Int32Array(h).fill(-1), new Int32Array(w).fill(h), new Int32Array(w).fill(-1)];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (state[y * w + x] !== KEPT) continue;
      if (x < left[y]!) left[y] = x;
      if (x > right[y]!) right[y] = x;
      if (y < top[x]!) top[x] = y;
      if (y > bottom[x]!) bottom[x] = y;
    }
  }
  let n = 0;
  for (let y = 0; y < h; y++) for (let x = left[y]!; x <= right[y]!; x++) if (y >= top[x]! && y <= bottom[x]!) n++;
  return Math.max(1, n);
}

/** The points of the product that touch the background. */
function edgeOf(state: Uint8Array, w: number, h: number): number[] {
  const at: number[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (state[i] === KEPT && (x === 0 || y === 0 || x === w - 1 || y === h - 1 || state[i - 1] || state[i + 1] || state[i - w] || state[i + w])) at.push(i);
    }
  }
  return at;
}

/** The furthest from the background within two points of here: what the product is at this place of its edge. */
function productAt(state: Uint8Array, w: number, h: number, i: number, away: Uint8Array): number {
  const [x, y] = [i % w, (i / w) | 0];
  let full = 0;
  for (let b = Math.max(0, y - 2); b <= Math.min(h - 1, y + 2); b++) for (let a = Math.max(0, x - 2); a <= Math.min(w - 1, x + 2); a++) {
    if (state[b * w + a] === KEPT) full = Math.max(full, away[b * w + a]!);
  }
  return full;
}

/** How many of the nine points in and around this one are the product's. */
function keptAround(state: Uint8Array, w: number, h: number, i: number): number {
  const [x, y] = [i % w, (i / w) | 0];
  let n = 0;
  for (let b = Math.max(0, y - 1); b <= Math.min(h - 1, y + 1); b++) for (let a = Math.max(0, x - 1); a <= Math.min(w - 1, x + 1); a++) if (state[b * w + a] === KEPT) n++;
  return n;
}

/** Takes off the faint halo a saved photo has around a product, and the pale thorns an uneven cut leaves on its edge. */
function tidyEdge(state: Uint8Array, w: number, h: number, away: Uint8Array): void {
  for (let round = 0; round < 2; round++) {
    const off = edgeOf(state, w, h).filter((i) => {
      const from = away[i]!;
      if (from >= PALE * 1.5) return false;
      const full = productAt(state, w, h, i, away);
      return (full >= PALE && from < full * 0.1) || keptAround(state, w, h, i) <= 4;
    });
    for (const i of off) state[i] = GONE;
  }
}

/**
 * The product's edge is half product and half background: it becomes see-through by the background's share of it, and
 * that share's white is taken out of its colour, so no white line stays around a dark product. Where a pale product
 * meets the white there is no share to read; its edge is only made smooth. Answers how much of the edge is so pale.
 */
function softEdge(out: Uint8ClampedArray, data: Uint8ClampedArray, state: Uint8Array, w: number, h: number, back: { r: number; g: number; b: number }, away: Uint8Array): number {
  const base = [back.r, back.g, back.b];
  for (let i = 0; i < state.length; i++) if (state[i] === GONE) out[i * 4 + 3] = 0;
  const line = edgeOf(state, w, h);
  let pale = 0;
  for (const i of line) {
    const full = productAt(state, w, h, i, away);
    if (full < PALE) {
      pale++;
      out[i * 4 + 3] = Math.round(Math.min(1, Math.max(0.15, (keptAround(state, w, h, i) - 2) / 4)) * 255);
      continue;
    }
    const share = Math.min(1, away[i]! / full);
    if (share > 0.95) continue;
    for (let c = 0; c < 3; c++) out[i * 4 + c] = base[c]! + (data[i * 4 + c]! - base[c]!) / Math.max(0.15, share);
    out[i * 4 + 3] = Math.round(share * 255);
  }
  return line.length ? pale / line.length : 1;
}

/** The part of the picture that shows, with one clear point around it; null when nothing shows. */
function cropped(data: Uint8ClampedArray, w: number, h: number, shows: (i: number) => boolean): Pixels | null {
  let [x0, x1, y0, y1] = [w, -1, h, -1];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!shows(y * w + x)) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return null;
  const [width, height] = [x1 - x0 + 3, y1 - y0 + 3];
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = y0; y <= y1; y++) out.set(data.subarray((y * w + x0) * 4, (y * w + x1 + 1) * 4), ((y - y0 + 1) * width + 1) * 4);
  return { data: out, width, height };
}
