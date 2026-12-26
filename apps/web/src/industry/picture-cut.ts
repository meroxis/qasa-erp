/**
 * Takes the plain white background off a product picture, so the product itself can stand on the till's tile (3D
 * pictures). It works on the numbers of a small copy of the picture, in this browser; the stored picture never changes.
 *
 * The background is what is almost white AND joined to the picture's edges, so the white parts inside a product stay.
 * The picture is left as it is (`photo`) when its edges are not one plain almost-white colour, or when the cut would
 * take the product along: too little or too much would be left, a white product on white, where nobody can say where
 * one ends and the other begins, or a box with a white front, of which only the coloured parts and the printed name
 * would stay (tornApart). A picture that has its own transparency keeps it (`alpha`).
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
/** A shadow on the ground is this light on the whole: a darker flat patch is a part of the product, a white sole say. */
const SHADOW = 26;
/** How much of the product's edge may be pale: more is a white product on white, bitten where nobody can see it. */
const PALE_MAX = 0.6;
/** Less than this share of the picture, standing alone, is dust. */
const DUST = 0.0004;
/** A pale piece the cut left alone, bigger than this share of the picture and no flat shadow, is a part of the product. */
const PALE_PART = 0.01;
/** How deep a bite in a pale product's side may be and still be filled, by the product's longer side. */
const BITE = 0.1;
/** Points this little further from the background than the background itself is uneven: the product fades into it. */
const FADES = 8;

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
  if (loosePieces(state, w, h, away)) return asIs;
  tidyEdge(state, w, h, away);
  if (loosePieces(state, w, h, away)) return asIs;

  let left = 0;
  for (let i = 0; i < state.length; i++) if (state[i] === KEPT) left++;
  const share = left / (w * h);
  if (share < LEFT_MIN || share > LEFT_MAX || left / outline(state, w, h) < SOLID_MIN) return asIs;

  const out = new Uint8ClampedArray(data);
  const drawnShadow = groundShadow(state, data, w, h, away);
  const hull = hullOf(state, w, h);
  if (paleEdge(state, w, h, away) > PALE_MAX || tornApart(state, w, h, hull)) return asIs;
  fillBites(state, w, h, away, back.near, hull);
  smoothPale(state, w, h, away);
  softEdge(out, data, state, w, h, back, away);
  for (const i of drawnShadow) {
    // the same grey on white, a shadow on any other colour
    out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = 0;
    out[i * 4 + 3] = away[i]!;
  }
  const pixels = cropped(out, w, h, (i) => out[i * 4 + 3]! > 8);
  return pixels ? { kind: 'cut', pixels } : asIs;
}

/** The dark theme's tile (styles.css --surface), and the contrast with it under which an outline can hardly be seen. */
const DARK_TILE = [0x1f, 0x24, 0x2d] as const;
const SEEN = 1.6;

/**
 * Whether a cut-out product would be lost on the dark theme's tile: most of its outline (a black phone, a tyre) is
 * nearly as dark as the tile. The style sheet gives such a product a lighter panel to stand before there.
 */
export function lostInTheDark({ data, width: w, height: h }: Pixels): boolean {
  const lum = (r: number, g: number, b: number) => {
    const at = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * at(r) + 0.7152 * at(g) + 0.0722 * at(b) + 0.05;
  };
  const tile = lum(...DARK_TILE);
  const shows = (i: number) => data[i * 4 + 3]! >= 128;
  let [line, lost] = [0, 0];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (!shows(i) || (shows(i - 1) && shows(i + 1) && shows(i - w) && shows(i + w))) continue;
      line++;
      const c = lum(data[i * 4]!, data[i * 4 + 1]!, data[i * 4 + 2]!);
      if (Math.max(c, tile) / Math.min(c, tile) < SEEN) lost++;
    }
  }
  return lost * 2 > line;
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

interface Piece { from: number; to: number; x0: number; x1: number; y0: number; y1: number }

/** What is left, piece by piece: the points of a piece are `at` from its `from` to its `to`. */
function piecesOf(state: Uint8Array, w: number, h: number): { at: Int32Array; pieces: Piece[] } {
  const at = new Int32Array(w * h);
  const pieces: Piece[] = [];
  const seen = new Uint8Array(state);
  let end = 0;
  const add = (j: number) => { if (!seen[j]) { seen[j] = 1; at[end++] = j; } };
  for (let start = 0; start < state.length; start++) {
    if (seen[start]) continue;
    const piece: Piece = { from: end, to: 0, x0: w, x1: 0, y0: h, y1: 0 };
    add(start);
    for (let n = piece.from; n < end; n++) {
      const i = at[n]!;
      const x = i % w;
      const y = (i / w) | 0;
      if (x < piece.x0) piece.x0 = x;
      if (x > piece.x1) piece.x1 = x;
      if (y < piece.y0) piece.y0 = y;
      if (y > piece.y1) piece.y1 = y;
      if (x > 0) add(i - 1);
      if (x < w - 1) add(i + 1);
      if (y > 0) add(i - w);
      if (y < h - 1) add(i + w);
    }
    piece.to = end;
    pieces.push(piece);
  }
  return { at, pieces };
}
const sizeOf = (p: Piece) => p.to - p.from;

/**
 * What the cut left standing alone and is no part of a product goes too: specks, and a shadow that stands by itself.
 * Answers whether a pale piece too big and too tall for a shadow went with them: the product's own pale side.
 */
function loosePieces(state: Uint8Array, w: number, h: number, away: Uint8Array): boolean {
  const small = Math.max(4, Math.round(w * h * DUST));
  const { at, pieces } = piecesOf(state, w, h);
  const biggest = Math.max(0, ...pieces.map(sizeOf));
  let part = false;
  for (const p of pieces) {
    let dark = 0;
    for (let n = p.from; n < p.to; n++) dark = Math.max(dark, away[at[n]!]!);
    const pale = dark < PALE && sizeOf(p) < biggest;
    if (sizeOf(p) >= small && !pale) continue;
    if (pale && sizeOf(p) > w * h * PALE_PART && p.x1 - p.x0 < (p.y1 - p.y0) * 2.5) part = true;
    for (let n = p.from; n < p.to; n++) state[at[n]!] = GONE;
  }
  return part;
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
    let [x0, x1, y0, y1, feet, covered, dark] = [w, 0, h, 0, 0, 0, 0];
    for (let n = 0; n < at.length; n++) {
      const i = at[n]!;
      const x = i % w;
      const y = (i / w) | 0;
      dark += away[i]!;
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
        // something of the product under it here and there: it is a part of the product
        if (!pale(i + w)) { feet++; if (state[i + w] === KEPT) covered++; }
      }
    }
    if (covered * 4 < feet && y0 >= foot && x1 - x0 >= (y1 - y0) * 1.2 && dark < at.length * SHADOW) shadow.push(at);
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

type Point = readonly [x: number, y: number];

/** The band around what is left, as a rubber band would lie: its corners, once around. */
function hullOf(state: Uint8Array, w: number, h: number): Point[] {
  const ends: Point[] = [];
  for (let y = 0; y < h; y++) {
    let [first, last] = [-1, -1];
    for (let x = 0; x < w; x++) if (state[y * w + x] === KEPT) { if (first < 0) first = x; last = x; }
    if (first >= 0) { ends.push([first, y]); if (last > first) ends.push([last, y]); }
  }
  const half = (points: Point[]) => {
    const line: Point[] = [];
    for (const p of points) {
      while (line.length > 1) {
        const [a, b] = [line.at(-2)!, line.at(-1)!];
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
        line.pop();
      }
      line.push(p);
    }
    return line.slice(0, -1);
  };
  return ends.length < 3 ? ends : [...half(ends), ...half(ends.reverse())];
}

/**
 * One straight stretch of the band, step by step: how many points inwards the product begins (`deep` when it is
 * further). `beyond`: so many steps past both of its ends too.
 */
function depths(state: Uint8Array, w: number, h: number, a: Point, b: Point, deep: number, beyond = 0): { at: number[]; point(step: number, inwards: number): number } {
  const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const [dx, dy] = [(b[0] - a[0]) / long, (b[1] - a[1]) / long];
  const point = (step: number, inwards: number) => {
    const x = Math.round(a[0] + dx * (step - beyond) - dy * inwards);
    const y = Math.round(a[1] + dy * (step - beyond) + dx * inwards);
    return x < 0 || y < 0 || x >= w || y >= h ? -1 : y * w + x;
  };
  const at: number[] = [];
  for (let step = 0; step <= long + beyond * 2; step++) {
    let n = 0;
    while (n < deep) { const i = point(step, n); if (i >= 0 && state[i] === KEPT) break; n++; }
    at.push(n);
  }
  return { at, point };
}

/**
 * Whether the cut went into the product through a white side of it (a medicine box, a milk pack, a bag of rice), so that
 * only its coloured parts and its printed name are left. What is left then does not look like one thing that stands:
 * a part hangs over nothing, letters float inside it, it is all small pieces, or one of its straight sides stops at a
 * square corner and goes on below. Real products that look like this (a set, a machine with an open side) are shown as
 * a card too: never wrong, only plainer.
 */
function tornApart(state: Uint8Array, w: number, h: number, hull: Point[]): boolean {
  if (hull.length < 3) return true;
  const { at, pieces } = piecesOf(state, w, h);
  const [x0, x1] = [Math.min(...pieces.map((p) => p.x0)), Math.max(...pieces.map((p) => p.x1))];
  const [y0, y1] = [Math.min(...pieces.map((p) => p.y0)), Math.max(...pieces.map((p) => p.y1))];
  const [wide, tall] = [x1 - x0 + 1, y1 - y0 + 1];
  const all = pieces.reduce((n, p) => n + sizeOf(p), 0);
  const biggest = pieces.reduce((a, p) => (sizeOf(p) > sizeOf(a) ? p : a));

  if (pieces.length > 1) {
    // nothing at all between an upper and a lower part
    let down = -1;
    for (const p of [...pieces].sort((a, b) => a.y0 - b.y0)) {
      if (down >= 0 && p.y0 - down > tall * 0.03) return true;
      down = Math.max(down, p.y1);
    }
    if (pieces.length > 2 && sizeOf(biggest) < all * 0.6) return true;
    // letters: pieces inside the others, that do not reach the band around them all
    const sides = hull.map((a, i) => { const b = hull[(i + 1) % hull.length]!; const long = Math.hypot(b[0] - a[0], b[1] - a[1]); return { a, dx: (b[0] - a[0]) / long, dy: (b[1] - a[1]) / long }; });
    let floating = 0;
    for (const p of pieces) {
      if (p === biggest) continue;
      let reaches = false;
      for (let n = p.from; n < p.to && !reaches; n++) {
        const [x, y] = [at[n]! % w, (at[n]! / w) | 0];
        reaches = sides.some(({ a, dx, dy }) => dx * (y - a[1]) - dy * (x - a[0]) < 2);
      }
      if (!reaches) floating += sizeOf(p);
    }
    if (floating > all * 0.005) return true;
  }

  // an upright side of it that runs straight, stops at a square corner far from the band, and comes back to it further on
  // (letters stand on lines: only upright sides, for two things side by side on a table look the same lying down)
  const deep = Math.max(4, Math.round(wide * 0.08));
  const [straight, corner, open, beyond] = [Math.max(4, tall * 0.18), Math.max(2, tall * 0.02), Math.max(5, tall * 0.12), Math.round(tall * 0.25)];
  const stops = (along: number[]) => {
    let [on, slope, off] = [0, 0, 0];
    for (const [step, d] of along.entries()) {
      if (d <= 1) { [on, slope, off] = [slope || off ? 1 : on + 1, 0, 0]; continue; }
      if (d < deep) { slope++; off = 0; continue; }
      if (on < straight || slope > corner || step < beyond || step >= along.length - beyond) { on = 0; continue; }
      if (++off >= open) return true;
    }
    return false;
  };
  return hull.some((a, i) => {
    const b = hull[(i + 1) % hull.length]!;
    if (Math.abs(b[1] - a[1]) < tall * 0.2 || Math.abs(b[0] - a[0]) > Math.abs(b[1] - a[1]) * 0.7) return false;
    const along = depths(state, w, h, a, b, deep, beyond).at;
    return stops(along) || stops(along.reverse());
  });
}

/**
 * A white product on white has a torn edge: here and there the cut went into it. Along the band, a bite is filled again
 * when the product fades into the white at both its ends and is pale at its bottom too: the white top of a white thing,
 * the thin white frame of a panel. A hollow of a dark product, or one with a line around it, is its own shape and stays.
 */
function fillBites(state: Uint8Array, w: number, h: number, away: Uint8Array, near: number, hull: Point[]): void {
  const span = (n: 0 | 1) => Math.max(...hull.map((p) => p[n])) - Math.min(...hull.map((p) => p[n]));
  const deep = Math.max(4, Math.round(Math.max(span(0), span(1)) * BITE)) + 1;
  hull.forEach((a, side) => {
    const b = hull[(side + 1) % hull.length]!;
    const { at, point } = depths(state, w, h, a, b, deep);
    const under = at.map((d, step) => (d < deep ? away[point(step, d)]! : 255));
    for (let from = 0; from < at.length; from++) {
      if (at[from]! < 1) continue;
      let to = from;
      while (to < at.length && at[to]! >= 1) to++;
      const [most, bottom] = [Math.max(...at.slice(from, to)), under.slice(from, to).sort((x, y) => x - y)];
      const ends = Math.max(under[from - 1] ?? 0, under[to] ?? 0);
      if (most < deep && ends <= near + FADES && bottom[bottom.length >> 1]! < PALE) {
        // (half a point at a time, so no point between is missed)
        for (let step = from; step < to; step += 0.5) for (let n = 0; n < at[step | 0]!; n += 0.5) { const j = point(step, n); if (j >= 0) state[j] = KEPT; }
      }
      from = to;
    }
  });
}

/** The edge of a pale product, made even: a point is the product's when most of the 25 in and around it are. */
function smoothPale(state: Uint8Array, w: number, h: number, away: Uint8Array): void {
  for (let round = 0; round < 2; round++) {
    const was = new Uint8Array(state);
    for (const i of edgeOf(was, w, h)) {
      if (productAt(was, w, h, i, away) >= PALE) continue;
      const [cx, cy] = [i % w, (i / w) | 0];
      for (let y = Math.max(0, cy - 1); y <= Math.min(h - 1, cy + 1); y++) for (let x = Math.max(0, cx - 1); x <= Math.min(w - 1, cx + 1); x++) {
        let n = 0;
        for (let q = y - 2; q <= y + 2; q++) for (let p = x - 2; p <= x + 2; p++) if (p >= 0 && q >= 0 && p < w && q < h && was[q * w + p] === KEPT) n++;
        state[y * w + x] = n > 12 ? KEPT : GONE;
      }
    }
  }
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

/** How much of the product's edge is pale: where it can't be told from the white behind it. */
function paleEdge(state: Uint8Array, w: number, h: number, away: Uint8Array): number {
  const line = edgeOf(state, w, h);
  return line.length ? line.filter((i) => productAt(state, w, h, i, away) < PALE).length / line.length : 1;
}

/**
 * The product's edge is half product and half background: it becomes see-through by the background's share of it, and
 * that share's white is taken out of its colour, so no white line stays around a dark product. Where a pale product
 * meets the white there is no share to read; its edge is only made smooth.
 */
function softEdge(out: Uint8ClampedArray, data: Uint8ClampedArray, state: Uint8Array, w: number, h: number, back: { r: number; g: number; b: number }, away: Uint8Array): void {
  const base = [back.r, back.g, back.b];
  for (let i = 0; i < state.length; i++) if (state[i] === GONE) out[i * 4 + 3] = 0;
  for (const i of edgeOf(state, w, h)) {
    const full = productAt(state, w, h, i, away);
    if (full < PALE) {
      out[i * 4 + 3] = Math.round(Math.min(1, Math.max(0.15, (keptAround(state, w, h, i) - 2) / 4)) * 255);
      continue;
    }
    const share = Math.min(1, away[i]! / full);
    if (share > 0.95) continue;
    for (let c = 0; c < 3; c++) out[i * 4 + c] = base[c]! + (data[i * 4 + c]! - base[c]!) / Math.max(0.15, share);
    out[i * 4 + 3] = Math.round(share * 255);
  }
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
