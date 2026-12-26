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
  /** false: the item is switched off, so it is not one of those counted here */
  active: boolean;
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
 * A number at the end of a box meant for words, six digits or more: perhaps a barcode a scanner typed there (one too
 * slow for ScanBurst, or one pasted). `sure`: as long as a printed barcode, or a manufacturer's with its check digit.
 * One that is not sure (a phone number, a model) is a scan only when an item has it. Null: the words are words.
 */
export function numberAtEnd(text: string): { code: string; sure: boolean } | null {
  const m = /[0-9٠-٩۰-۹]{6,64}\s*$/.exec(text);
  if (!m) return null;
  const code = western(m[0].trim());
  return { code, sure: /^\d{12,14}$/.test(code) || publicBarcode(code) !== null };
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
  /** the picture Enter would take now (null: none), and since when it is on the screen */
  private seen: { picture: string | null; since: number } = { picture: null, since: 0 };
  /** items scanned here that are switched off: a picture for one of them changes no number */
  private readonly off = new Set<string>();
  private readonly api: DeskApi;
  private readonly onSaved: (item: PictureItem, saved: SavedPicture) => void;
  private readonly now: () => number;

  constructor(api: DeskApi, onSaved: (item: PictureItem, saved: SavedPicture) => void = () => {}, now: () => number = () => performance.now()) {
    this.api = api;
    this.onSaved = onSaved;
    this.now = now;
  }

  readonly get = (): Desk => this.state;
  readonly subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private set(patch: Partial<Desk>): void {
    this.state = { ...this.state, ...patch };
    const picture = this.ready() ? `${this.turn} ${this.state.chosen!.selected}` : null;
    if (picture !== this.seen.picture) this.seen = { picture, since: this.now() };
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
      this.showScanned(answer.item, code);
    } else if (looksLikeBarcode(code)) {
      this.set({ scanning: null, unknown: code });
    } else {
      // words, not a barcode: the list is searched for them
      this.set({ scanning: null });
      await this.load(typed.trim());
    }
  }

  /**
   * Enter in the list's search box. `scanned`: the code, when a scanner typed it there (ScanBurst). A scan opens its
   * item, as from the scan box, and the list is whole again; a number written by hand does so only when an item has it.
   */
  async enterInList(text: string, scanned: string | null): Promise<void> {
    const number = numberAtEnd(text);
    const code = scanned ?? (number?.sure ? number.code : null);
    if (code) { void this.load(''); await this.scan(code); return; }
    if (!number) return;
    const turn = this.turn;
    const answer = await this.api.scan(number.code).catch(() => null);
    if (turn !== this.turn || !answer?.found || !answer.item) return;
    void this.load('');
    this.openScanned(answer.item, number.code);
  }

  /** One from the list. */
  choose(item: PictureItem): void {
    this.turn++;
    this.set({ lost: null, error: null });
    this.show(item, null, this.state.marks[item.id] === 'added', true);
  }

  private showScanned({ hasPicture, active, ...item }: NonNullable<ScannedItem['item']>, code: string): void {
    this.show(item, code, hasPicture, active);
  }
  /** The same for a code that was looked for before it was known to be a scan. */
  private openScanned(item: NonNullable<ScannedItem['item']>, code: string): void {
    this.turn++;
    this.set({ lost: null, error: null });
    this.showScanned(item, code);
  }

  private show(item: PictureItem, code: string | null, hasPicture: boolean, active: boolean): void {
    if (active) this.off.delete(item.id); else this.off.add(item.id);
    const known = this.rows().some((i) => i.id === item.id);
    this.set({
      scanning: null, unknown: null,
      extra: known || hasPicture || !active ? this.state.extra : [item, ...this.state.extra],
      chosen: {
        item, code, hasPicture, active, replacing: false, pictures: [], previews: {}, selected: null, looking: null, why: null, asked: null,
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

  /**
   * The words as they stand in the box, sent because the person pressed the button. Unless they end in a barcode: then
   * the next item was scanned while the cursor was here. That item is opened, and nothing is sent.
   */
  async search(library: LibrarySource): Promise<void> {
    const chosen = this.state.chosen;
    if (!chosen || !this.state.can.name) return;
    const number = numberAtEnd(chosen.words);
    if (number?.sure) { await this.scan(number.code); return; }
    if (number) {
      const turn = this.turn;
      const ask = ++this.ask;
      this.setChosen({ looking: library, asked: library, why: null, error: null });
      let answer: ScannedItem;
      try {
        answer = await this.api.scan(number.code);
      } catch (error) {
        // it can't be said whose number it is: not sent
        if (turn === this.turn && ask === this.ask) this.setChosen({ looking: null, error });
        return;
      }
      if (turn !== this.turn || ask !== this.ask) return;
      if (answer.found && answer.item && answer.item.id !== chosen.item.id) { this.openScanned(answer.item, number.code); return; }
    }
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

  /** How long that picture is on the screen (ms), so that nothing confirms one nobody has looked at; 0: there is none. */
  seenFor(): number { return this.seen.picture === null ? 0 : this.now() - this.seen.since; }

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
      ...(replaced || this.off.has(item.id) ? {} : { added: this.state.added + 1, total: this.state.total === null ? null : Math.max(0, this.state.total - 1) })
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
