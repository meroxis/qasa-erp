import { publicBarcode, type LibrarySource } from '@qasa/core';
import { ApiError } from '../api.ts';
import type { FoundPicture, MissingPage, NoPictureReason, PictureAnswer, PictureCan, PictureItem, SavedPicture, ScannedItem } from './item-pictures-api.ts';
import { looksLikeBarcode, western } from './item-quick-add.ts';

/**
 * What the window "Items without a picture" is doing (2.0.3), apart from how it is drawn (MissingPictures.tsx).
 *
 * The one thing that must never happen: a picture on the wrong item. A person with a scanner is faster than the
 * internet, so every question carries the number of the item it was asked for (`turn`), and an answer whose number is
 * no longer the present one changes nothing on the screen. A scan puts the item before away at once, before anything is
 * known of the new one, so an Enter that comes then confirms nothing. The server keeps its own check: a found picture
 * can only be saved for the item it was looked for.
 */

export interface DeskApi {
  missing(q: string, after?: string | null): Promise<MissingPage>;
  scan(code: string): Promise<ScannedItem>;
  look(itemId: string, code?: string | null): Promise<PictureAnswer>;
  search(itemId: string, words: string, library: LibrarySource): Promise<PictureAnswer>;
  found(id: string): Promise<{ mime: string; data: string }>;
  use(itemId: string, pictureId: string, replace: boolean): Promise<SavedPicture>;
  /** the person's own photo or file, already made small */
  saveOwn(itemId: string, data: string, replace: boolean): Promise<SavedPicture>;
}

export type Asked = 'barcode' | LibrarySource;
export interface Chosen {
  item: PictureItem;
  /** the code it was scanned by; null: chosen from the list */
  code: string | null;
  hasPicture: boolean;
  /** the person pressed "Replace the picture" */
  replacing: boolean;
  pictures: readonly FoundPicture[];
  /** each picture as an address for <img>, once it has arrived */
  previews: Readonly<Record<string, string>>;
  selected: string | null;
  /** what is being asked just now */
  looking: Asked | null;
  /** why the last question brought nothing, and which question it was */
  why: NoPictureReason | null;
  asked: Asked | null;
  words: string;
  /** Openverse searches left today, when it said so */
  left: number | null;
  saving: boolean;
  error: unknown;
}
export interface Desk {
  can: PictureCan;
  /** items without a picture now (the server's count, less what was added here); null: not known yet */
  total: number | null;
  /** pictures added in this sitting */
  added: number;
  q: string;
  items: readonly PictureItem[];
  /** scanned ones the list above does not show (yet) */
  extra: readonly PictureItem[];
  next: string | null;
  loading: boolean;
  marks: Readonly<Record<string, 'added' | 'skipped'>>;
  found: Readonly<Record<string, number>>;
  scanning: string | null;
  /** a barcode no item has */
  unknown: string | null;
  chosen: Chosen | null;
  /** a picture that could not be saved for an item that is no longer the one on the screen */
  lost: { item: PictureItem; error: unknown } | null;
  error: unknown;
}

/** The words the search box starts with: the item's English name when it has one (the libraries know more of it), else its own. */
export const firstWords = (item: PictureItem): string => item.name.en || item.name.ar || item.name.ku;

/**
 * A scanner that typed into the words box: its barcode (a manufacturer's, so a number written by hand is not taken for
 * one) at the end of what stood there. Null: the words are words.
 */
export function scannedInto(text: string): { words: string; code: string } | null {
  const m = /^(.*?)([0-9٠-٩۰-۹]{8,14})\s*$/s.exec(text);
  const code = m ? western(m[2]!) : '';
  return m && publicBarcode(code) ? { words: m[1]!.trim(), code } : null;
}

const START: Desk = {
  can: { barcode: false, name: false, sample: false }, total: null, added: 0, q: '', items: [], extra: [], next: null, loading: false,
  marks: {}, found: {}, scanning: null, unknown: null, chosen: null, lost: null, error: null
};

export class PictureDesk {
  private state: Desk = START;
  private readonly listeners = new Set<() => void>();
  /** the item on the screen: goes up with every scan and every choice */
  private turn = 0;
  /** the question about that item: goes up with every search */
  private ask = 0;
  private list = 0;
  private readonly api: DeskApi;
  private readonly onSaved: (item: PictureItem, saved: SavedPicture) => void;

  constructor(api: DeskApi, onSaved: (item: PictureItem, saved: SavedPicture) => void = () => {}) {
    this.api = api;
    this.onSaved = onSaved;
  }

  readonly get = (): Desk => this.state;
  readonly subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private set(patch: Partial<Desk>): void {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }
  private setChosen(patch: Partial<Chosen>): void {
    if (this.state.chosen) this.set({ chosen: { ...this.state.chosen, ...patch } });
  }

  /** The items as the list shows them: the ones scanned first, then the list's own. */
  rows(): readonly PictureItem[] { return [...this.state.extra, ...this.state.items]; }

  /* ---------- the list ---------- */

  async open(): Promise<void> {
    const turn = this.turn;
    await this.load('');
    // nothing scanned meanwhile: the first one is there to begin with
    if (turn === this.turn && !this.state.chosen) this.nextInList(null);
  }

  async load(q: string): Promise<void> {
    const list = ++this.list;
    this.set({ q, loading: true, error: null });
    try {
      const page = await this.api.missing(q);
      if (list !== this.list) return;
      const shown = new Set(page.items.map((i) => i.id));
      this.set({ can: page.can, total: page.total, items: page.items, next: page.next, extra: this.state.extra.filter((i) => !shown.has(i.id)), loading: false });
    } catch (error) {
      if (list === this.list) this.set({ loading: false, error });
    }
  }

  async more(): Promise<void> {
    const { next, q, loading } = this.state;
    if (!next || loading) return;
    const list = ++this.list;
    this.set({ loading: true });
    try {
      const page = await this.api.missing(q, next);
      if (list !== this.list) return;
      const shown = new Set(page.items.map((i) => i.id));
      this.set({ total: page.total, items: [...this.state.items.filter((i) => !shown.has(i.id)), ...page.items], next: page.next, extra: this.state.extra.filter((i) => !shown.has(i.id)), loading: false });
    } catch (error) {
      if (list === this.list) this.set({ loading: false, error });
    }
  }

  /* ---------- one item ---------- */

  /** A code from the scan box: finds its item, then its picture. */
  async scan(typed: string): Promise<void> {
    const code = western(typed.trim());
    if (!code) return;
    const turn = ++this.turn;
    this.set({ scanning: code, unknown: null, chosen: null, lost: null, error: null });
    let answer: ScannedItem;
    try {
      answer = await this.api.scan(code);
    } catch (error) {
      if (turn === this.turn) this.set({ scanning: null, error });
      return;
    }
    if (turn !== this.turn) return;
    if (answer.found && answer.item) {
      const { hasPicture, ...item } = answer.item;
      this.show(item, code, hasPicture);
    } else if (looksLikeBarcode(code)) {
      this.set({ scanning: null, unknown: code });
    } else {
      // words, not a barcode: the list is searched for them
      this.set({ scanning: null });
      await this.load(typed.trim());
    }
  }

  /** One from the list. */
  choose(item: PictureItem): void {
    this.turn++;
    this.set({ lost: null, error: null });
    this.show(item, null, this.state.marks[item.id] === 'added');
  }

  private show(item: PictureItem, code: string | null, hasPicture: boolean): void {
    const known = this.rows().some((i) => i.id === item.id);
    this.set({
      scanning: null, unknown: null,
      extra: known || hasPicture ? this.state.extra : [item, ...this.state.extra],
      chosen: {
        item, code, hasPicture, replacing: false, pictures: [], previews: {}, selected: null, looking: null, why: null, asked: null,
        words: firstWords(item), left: null, saving: false, error: null
      }
    });
    if (!hasPicture) void this.lookByBarcode();
  }

  /** "Replace the picture": only now is another one looked for. */
  replace(): void {
    if (!this.state.chosen?.hasPicture) return;
    this.setChosen({ replacing: true, error: null });
    void this.lookByBarcode();
  }

  private async lookByBarcode(): Promise<void> {
    const chosen = this.state.chosen;
    if (!chosen) return;
    if (!this.state.can.barcode) { this.setChosen({ asked: 'barcode', why: 'off' }); return; }
    if (!chosen.item.publicBarcode) { this.setChosen({ asked: 'barcode', why: chosen.item.barcode ? 'own' : 'no_barcode' }); return; }
    await this.question('barcode', () => this.api.look(chosen.item.id, chosen.code));
  }

  /** An admin has just switched one of the searches on: what is possible is read again (and the item's barcode looked up). */
  async switchedOn(byBarcode: boolean): Promise<void> {
    const turn = this.turn;
    await this.load(this.state.q);
    if (byBarcode && turn === this.turn && this.state.chosen?.why === 'off') await this.lookByBarcode();
  }

  setWords(words: string): void { this.setChosen({ words }); }

  /** The words as they stand in the box, sent because the person pressed the button. */
  async search(library: LibrarySource): Promise<void> {
    const chosen = this.state.chosen;
    if (!chosen || !this.state.can.name) return;
    await this.question(library, () => this.api.search(chosen.item.id, chosen.words, library));
  }

  private async question(asked: Asked, send: () => Promise<PictureAnswer>): Promise<void> {
    const turn = this.turn;
    const ask = ++this.ask;
    this.setChosen({ looking: asked, why: null, asked, error: null });
    let answer: PictureAnswer | null = null;
    let error: unknown = null;
    try { answer = await send(); } catch (e) { error = e; }
    // another item was scanned meanwhile, or another search was sent for this one: this answer is late
    const chosen = this.state.chosen;
    if (turn !== this.turn || ask !== this.ask || !chosen || (answer && answer.itemId !== chosen.item.id)) return;
    if (!answer) { this.setChosen({ looking: null, error }); return; }
    // a new search by name takes the place of the one before; "more pictures" adds to it
    const kept = asked === 'openverse' ? chosen.pictures : asked === 'commons' ? chosen.pictures.filter((p) => p.by === 'barcode') : [];
    const fresh = answer.pictures.filter((p) => !p.page || !kept.some((k) => k.page === p.page));
    const pictures = [...kept, ...fresh];
    this.set({ found: { ...this.state.found, [chosen.item.id]: pictures.length } });
    this.setChosen({
      looking: null, pictures, selected: fresh[0]?.id ?? chosen.selected ?? pictures[0]?.id ?? null, why: fresh.length ? null : answer.reason ?? 'not_found',
      left: answer.left ?? chosen.left
    });
    for (const p of fresh) void this.preview(p.id, turn);
  }

  private async preview(id: string, turn: number): Promise<void> {
    let url: string | null = null;
    try { const p = await this.api.found(id); url = `data:${p.mime};base64,${p.data}`; } catch { /* too big, not there any more: the card goes */ }
    const chosen = this.state.chosen;
    if (turn !== this.turn || !chosen || !chosen.pictures.some((p) => p.id === id)) return;
    if (url) { this.setChosen({ previews: { ...chosen.previews, [id]: url } }); return; }
    const pictures = chosen.pictures.filter((p) => p.id !== id);
    this.set({ found: { ...this.state.found, [chosen.item.id]: pictures.length } });
    this.setChosen({ pictures, selected: chosen.selected === id ? pictures[0]?.id ?? null : chosen.selected, why: pictures.length ? chosen.why : 'not_found' });
  }

  select(id: string): void {
    if (this.state.chosen?.pictures.some((p) => p.id === id)) this.setChosen({ selected: id });
  }

  /** Whether "Use this picture" (and Enter in the empty scan box) has a picture to save: one the person can see. */
  ready(): boolean {
    const c = this.state.chosen;
    return !!c && !c.saving && !!c.selected && !!c.previews[c.selected] && (!c.hasPicture || c.replacing);
  }

  async use(): Promise<void> {
    const c = this.state.chosen;
    if (!c || !this.ready()) return;
    await this.save(c.item, c.replacing, () => this.api.use(c.item.id, c.selected!, c.replacing));
  }

  /** A photo or a file for the item it was chosen for, whichever item is on the screen by now. */
  async useOwn(item: PictureItem, data: string, replace: boolean): Promise<void> {
    await this.save(item, replace, () => this.api.saveOwn(item.id, data, replace));
  }

  private async save(item: PictureItem, replaced: boolean, send: () => Promise<SavedPicture>): Promise<void> {
    const turn = this.turn;
    const here = () => turn === this.turn && this.state.chosen?.item.id === item.id;
    if (here()) this.setChosen({ saving: true, error: null });
    let saved: SavedPicture;
    try {
      saved = await send();
    } catch (error) {
      const there = error instanceof ApiError && error.code === 'picture_there';
      if (here()) this.setChosen({ saving: false, error, ...(there ? { hasPicture: true, replacing: false, pictures: [], selected: null, why: null } : {}) });
      else this.set({ lost: { item, error } });
      return;
    }
    this.set({
      marks: { ...this.state.marks, [item.id]: 'added' },
      ...(replaced ? {} : { added: this.state.added + 1, total: this.state.total === null ? null : Math.max(0, this.state.total - 1) })
    });
    this.onSaved(item, saved);
    if (here()) this.goOn(item);
  }

  skip(): void {
    const c = this.state.chosen;
    if (!c) return;
    if (!c.hasPicture) this.set({ marks: { ...this.state.marks, [c.item.id]: 'skipped' } });
    this.goOn(c.item);
  }

  /** After one is done: with a scanner in hand the next one is scanned; from the list the next in it is shown. */
  private goOn(item: PictureItem): void {
    const scanned = this.state.chosen?.code !== null;
    this.turn++;
    this.set({ chosen: null });
    if (!scanned) this.nextInList(item.id);
  }

  private nextInList(afterId: string | null): void {
    const rows = this.rows();
    const at = afterId === null ? -1 : rows.findIndex((i) => i.id === afterId);
    const left = (i: PictureItem) => !this.state.marks[i.id];
    const next = rows.slice(at + 1).find(left) ?? rows.slice(0, Math.max(0, at)).find(left);
    if (next) { this.choose(next); return; }
    if (!this.state.next) return;
    // the page is done: the next one, unless something was scanned while it came
    const turn = this.turn;
    void this.more().then(() => { if (turn === this.turn && this.rows().some(left)) this.nextInList(afterId); });
  }

  /** The window closes: nothing that still arrives changes anything. */
  close(): void { this.turn++; this.ask++; this.list++; }
}
