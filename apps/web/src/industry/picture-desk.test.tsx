import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api.ts';
import type { FoundPicture, MissingPage, PictureAnswer, PictureItem, ScannedItem } from './item-pictures-api.ts';
import { firstWords, numberAtEnd, PictureDesk, type DeskApi } from './picture-desk.ts';
import { ScanBurst } from './scan-burst.ts';

// The window "Items without a picture" as it works, without the page: every answer comes when the test lets it, so a
// slow internet and a fast scanner can be played in any order. The one rule above all: never a picture on another item.

const item = (id: string, more: Partial<PictureItem> = {}): PictureItem => ({ id, code: id.toUpperCase(), name: { ar: `${id} ar`, en: `${id} en`, ku: `${id} ku` }, barcode: `bar-${id}`, publicBarcode: true, ...more });
const picture = (id: string, by: 'barcode' | 'name' = 'barcode', page: string | null = `https://commons.wikimedia.org/wiki/File:${id}.jpg`): FoundPicture =>
  ({ id, by, title: id, source: 'commons', licence: 'CC BY 4.0', author: 'Mer', page, credit: 'Mer, CC BY 4.0 (Wikimedia Commons)' });

interface Asked { what: string; args: unknown[]; answer(value: unknown): Promise<void>; fail(error: unknown): Promise<void> }
/** Lets everything that waits for an answer go on. */
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
function office(page: Partial<MissingPage> = {}) {
  const asked: Asked[] = [];
  const call = (what: string) => (...args: unknown[]) => new Promise<never>((resolve, reject) => {
    asked.push({ what, args, answer: async (v) => { resolve(v as never); await settle(); }, fail: async (e) => { reject(e as Error); await settle(); } });
  });
  const api = Object.fromEntries(['missing', 'scan', 'look', 'search', 'found', 'use', 'saveOwn'].map((k) => [k, call(k)])) as unknown as DeskApi;
  const saved: string[] = [];
  /** the clock the desk reads, moved by the test */
  const clock = { ms: 1_000 };
  const desk = new PictureDesk(api, (i) => saved.push(i.id), () => clock.ms);
  /** the oldest unanswered question of this kind */
  const next = (what: string): Asked => {
    const at = asked.findIndex((a) => a.what === what);
    if (at < 0) throw new Error(`${what} was not asked`);
    return asked.splice(at, 1)[0]!;
  };
  const list: MissingPage = { total: 3, items: [item('tea'), item('rice'), item('salt')], next: null, can: { barcode: true, name: true, sample: false }, ...page };
  return { desk, asked, next, saved, list, clock, waiting: (what: string) => asked.filter((a) => a.what === what).length };
}
const bytes = (id: string) => ({ mime: 'image/jpeg', data: `data-of-${id}` });
const answer = (itemId: string, ...pictures: FoundPicture[]): PictureAnswer => ({ itemId, pictures, ...(pictures.length ? {} : { reason: 'not_found' as const }) });
const scanned = (i: PictureItem, hasPicture = false, active = true): ScannedItem => ({ found: true, code: i.barcode ?? '', item: { ...i, hasPicture, active } });

/** The window open, the first item of the list with its picture on the screen. */
async function opened(page: Partial<MissingPage> = {}) {
  const o = office(page);
  void o.desk.open();
  await o.next('missing').answer(o.list);
  return o;
}

describe('going through the items', () => {
  it('scan, see its picture, use it, scan the next: the count goes up and the next one is waited for', async () => {
    const { desk, next, saved } = await opened();
    expect(desk.get()).toMatchObject({ total: 3, added: 0, chosen: { item: { id: 'tea' }, looking: 'barcode', code: null } });
    await next('look').answer(answer('tea', picture('p1')));
    expect(desk.ready()).toBe(false); // found, but the person can't see it yet
    await next('found').answer(bytes('p1'));
    expect(desk.get().chosen).toMatchObject({ selected: 'p1', previews: { p1: 'data:image/jpeg;base64,data-of-p1' } });
    expect(desk.ready()).toBe(true);

    void desk.scan('٥٤٤٩٠٠٠٠٠٠٩٩٦');
    // the item before is put away at once: an Enter now confirms nothing
    expect(desk.get()).toMatchObject({ scanning: '5449000000996', chosen: null });
    expect(desk.ready()).toBe(false);
    const scan = next('scan');
    expect(scan.args).toEqual(['5449000000996']);
    await scan.answer(scanned(item('cola')));
    const look = next('look');
    expect(look.args).toEqual(['cola', '5449000000996']);
    await look.answer(answer('cola', picture('p2')));
    await next('found').answer(bytes('p2'));
    // it is not in the list's first page: it stands on top of it
    expect(desk.rows().map((i) => i.id)).toEqual(['cola', 'tea', 'rice', 'salt']);
    expect(desk.get().found).toMatchObject({ cola: 1 });

    void desk.use();
    const use = next('use');
    expect(use.args).toEqual(['cola', 'p2', false]);
    expect(desk.ready()).toBe(false); // a second Enter while it is saved does nothing
    await use.answer({ itemId: 'cola', updatedAt: 'x' });
    expect(desk.get()).toMatchObject({ chosen: null, added: 1, total: 2, marks: { cola: 'added' } });
    expect(saved).toEqual(['cola']);
  });

  it('from the list: after "use" or "skip" the next one that is not done comes by itself, the skipped ones last of all', async () => {
    const { desk, next } = await opened();
    await next('look').answer(answer('tea'));
    expect(desk.get().chosen).toMatchObject({ why: 'not_found', asked: 'barcode' });
    desk.skip();
    expect(desk.get()).toMatchObject({ marks: { tea: 'skipped' }, chosen: { item: { id: 'rice' } } });
    await next('look').answer(answer('rice', picture('p1')));
    await next('found').answer(bytes('p1'));
    void desk.use();
    await next('use').answer({ itemId: 'rice', updatedAt: 'x' });
    expect(desk.get().chosen!.item.id).toBe('salt');
    desk.skip();
    expect(desk.get().chosen).toBeNull();
    expect(desk.get()).toMatchObject({ added: 1, total: 2 });
    // one that was skipped can be chosen again
    desk.choose(item('tea'));
    expect(desk.get().chosen).toMatchObject({ item: { id: 'tea' }, hasPicture: false });
  });

  it('a picture is known to be on the screen only since it is there: each item’s, and each chosen one, from the beginning', async () => {
    const { desk, next, clock } = await opened();
    clock.ms += 5_000;
    expect(desk.seenFor()).toBe(0);
    await next('look').answer(answer('tea', picture('p1'), picture('p2')));
    clock.ms += 5_000;
    expect(desk.seenFor()).toBe(0); // found, not here yet
    await next('found').answer(bytes('p1'));
    expect(desk.seenFor()).toBe(0);
    clock.ms += 700;
    expect(desk.seenFor()).toBe(700);
    await next('found').answer(bytes('p2'));
    expect(desk.seenFor()).toBe(700); // another card beside it changes nothing
    desk.select('p2');
    expect(desk.seenFor()).toBe(0);
    clock.ms += 600;
    // saved, and the next item of the list is there with its picture a moment later: that one counts from now
    void desk.use();
    expect(desk.seenFor()).toBe(0);
    await next('use').answer({ itemId: 'tea', updatedAt: 'x' });
    await next('look').answer(answer('rice', picture('p3')));
    await next('found').answer(bytes('p3'));
    clock.ms += 60;
    expect(desk.ready()).toBe(true);
    expect(desk.seenFor()).toBe(60);
  });

  it('an item that is switched off opens from a scan, is not put into the list, and changes no number', async () => {
    const { desk, next } = await opened();
    void desk.scan('777777');
    await next('scan').answer(scanned(item('old'), false, false));
    expect(desk.get().chosen).toMatchObject({ item: { id: 'old' }, active: false });
    expect(desk.rows().map((i) => i.id)).toEqual(['tea', 'rice', 'salt']);
    next('look');
    await next('look').answer(answer('old', picture('p1')));
    await next('found').answer(bytes('p1'));
    void desk.use();
    await next('use').answer({ itemId: 'old', updatedAt: 'x' });
    expect(desk.get()).toMatchObject({ added: 0, total: 3, marks: { old: 'added' } });
    // its own photo, saved after the next item was scanned: no number either
    void desk.useOwn(item('old'), 'photo', false);
    await next('saveOwn').answer({ itemId: 'old', updatedAt: 'x' });
    expect(desk.get()).toMatchObject({ added: 0, total: 3 });
    // switched on again meanwhile: counted like any other
    void desk.scan('777777');
    await next('scan').answer(scanned(item('old')));
    void desk.useOwn(item('old'), 'photo', false);
    await next('saveOwn').answer({ itemId: 'old', updatedAt: 'x' });
    expect(desk.get()).toMatchObject({ added: 1, total: 2 });
  });

  it('the next page is asked for when this one is done', async () => {
    const { desk, next } = await opened({ items: [item('tea')], next: 'tea' });
    desk.skip();
    const more = next('missing');
    expect(more.args).toEqual(['', 'tea']);
    await more.answer({ total: 3, items: [item('rice'), item('salt')], next: null, can: { barcode: true, name: true, sample: false } });
    expect(desk.get().chosen!.item.id).toBe('rice');
  });

  it('nothing is asked by itself while the setting is off, for a shop’s own barcode, or for an item without one', async () => {
    const off = await opened({ can: { barcode: false, name: false, sample: false } });
    expect(off.desk.get().chosen).toMatchObject({ why: 'off', asked: 'barcode' });
    expect(off.waiting('look')).toBe(0);
    await off.desk.search('commons');
    expect(off.waiting('search')).toBe(0);
    const own = await opened({ items: [item('cheese', { publicBarcode: false }), item('service', { barcode: null, publicBarcode: false })] });
    expect(own.desk.get().chosen!.why).toBe('own');
    own.desk.skip();
    expect(own.desk.get().chosen!.why).toBe('no_barcode');
    expect(own.waiting('look')).toBe(0);
    // switched on in the window: this item is looked up then
    void off.desk.switchedOn(true);
    await off.next('missing').answer({ ...off.list, can: { barcode: true, name: false, sample: false } });
    expect(off.next('look').args[0]).toBe('tea');
  });
});

describe('a late answer never lands on another item', () => {
  it('two scans, one after the other: the first one’s item, picture and preview all come too late', async () => {
    const { desk, next } = await opened();
    const late = next('look');
    void desk.scan('111111');
    const first = next('scan');
    void desk.scan('222222');
    await next('scan').answer(scanned(item('rice')));
    await first.answer(scanned(item('sugar')));
    expect(desk.get().chosen!.item.id).toBe('rice');
    await late.answer(answer('tea', picture('of-tea')));
    expect(desk.get().chosen).toMatchObject({ item: { id: 'rice' }, pictures: [], looking: 'barcode' });
    await next('look').answer(answer('rice', picture('of-rice')));
    const preview = next('found');
    desk.choose(item('salt'));
    await preview.answer(bytes('of-rice'));
    expect(desk.get().chosen).toMatchObject({ item: { id: 'salt' }, previews: {}, pictures: [] });
    expect(desk.ready()).toBe(false);
  });

  it('the same item scanned again starts over; the first answer is not mixed in', async () => {
    const { desk, next } = await opened();
    const first = next('look');
    void desk.scan('333333');
    await next('scan').answer(scanned(item('tea')));
    await first.answer(answer('tea', picture('old')));
    expect(desk.get().chosen!.pictures).toEqual([]);
    await next('look').answer(answer('tea', picture('new')));
    expect(desk.get().chosen!.pictures.map((p) => p.id)).toEqual(['new']);
  });

  it('an answer for another item than the one asked about is thrown away', async () => {
    const { desk, next } = await opened();
    await next('look').answer(answer('rice', picture('of-rice')));
    expect(desk.get().chosen!.pictures).toEqual([]);
    expect(desk.ready()).toBe(false);
  });

  it('a scan while a picture is saved: it is saved for its own item, and the new one stays on the screen', async () => {
    const { desk, next, saved } = await opened();
    await next('look').answer(answer('tea', picture('p1')));
    await next('found').answer(bytes('p1'));
    void desk.use();
    void desk.scan('222222');
    await next('scan').answer(scanned(item('rice')));
    const use = next('use');
    expect(use.args).toEqual(['tea', 'p1', false]);
    await use.answer({ itemId: 'tea', updatedAt: 'x' });
    expect(desk.get()).toMatchObject({ chosen: { item: { id: 'rice' }, saving: false }, marks: { tea: 'added' }, added: 1 });
    expect(saved).toEqual(['tea']);
  });

  it('it could not be saved, and another item is on the screen by now: it is said which one', async () => {
    const { desk, next } = await opened();
    void desk.useOwn(item('tea'), 'photo', false);
    void desk.scan('222222');
    await next('scan').answer(scanned(item('rice')));
    const own = next('saveOwn');
    expect(own.args).toEqual(['tea', 'photo', false]);
    await own.fail(new Error('offline'));
    expect(desk.get()).toMatchObject({ lost: { item: { id: 'tea' } }, chosen: { item: { id: 'rice' }, error: null }, added: 0 });
    // the next scan puts the message away
    void desk.scan('444444');
    expect(desk.get().lost).toBeNull();
  });

  it('a photo is for the item it was taken for, whichever is on the screen when it is ready', async () => {
    const { desk, next } = await opened();
    desk.choose(item('rice'));
    void desk.useOwn(item('tea'), 'photo', false);
    await next('saveOwn').answer({ itemId: 'tea', updatedAt: 'x' });
    expect(desk.get()).toMatchObject({ marks: { tea: 'added' }, chosen: { item: { id: 'rice' } } });
  });
});

describe('an item that has a picture, and a barcode no item has', () => {
  it('shows it, and looks for another only after "Replace the picture"', async () => {
    const { desk, next, waiting } = await opened();
    next('look');
    void desk.scan('555555');
    await next('scan').answer(scanned(item('cola'), true));
    expect(desk.get().chosen).toMatchObject({ item: { id: 'cola' }, hasPicture: true, replacing: false, looking: null });
    expect(waiting('look')).toBe(0);
    expect(desk.ready()).toBe(false);
    // it is not one of the items without a picture
    expect(desk.rows().map((i) => i.id)).toEqual(['tea', 'rice', 'salt']);
    desk.replace();
    await next('look').answer(answer('cola', picture('p1')));
    await next('found').answer(bytes('p1'));
    void desk.use();
    const use = next('use');
    expect(use.args).toEqual(['cola', 'p1', true]);
    await use.answer({ itemId: 'cola', updatedAt: 'x' });
    // a replaced picture is no item less
    expect(desk.get()).toMatchObject({ added: 0, total: 3, marks: { cola: 'added' } });
  });

  it('someone else gave it a picture meanwhile: nothing is replaced, the picture is shown and replacing is offered', async () => {
    const { desk, next } = await opened();
    await next('look').answer(answer('tea', picture('p1')));
    await next('found').answer(bytes('p1'));
    void desk.use();
    await next('use').fail(new ApiError(409, 'picture_there', null));
    expect(desk.get().chosen).toMatchObject({ item: { id: 'tea' }, hasPicture: true, replacing: false, saving: false, error: { code: 'picture_there' } });
    expect(desk.ready()).toBe(false);
  });

  it('a barcode no item has is said with its number; words go to the list’s search; no internet is said', async () => {
    const { desk, next } = await opened();
    void desk.scan('٦٢٦٠٠٠٠٠٠٠١١٨');
    await next('scan').answer({ found: false, code: '6260000000118' });
    expect(desk.get()).toMatchObject({ unknown: '6260000000118', scanning: null, chosen: null });
    void desk.scan('green tea');
    expect(desk.get().unknown).toBeNull();
    await next('scan').answer({ found: false, code: 'green tea' });
    expect(next('missing').args).toEqual(['green tea']);
    void desk.scan('222222');
    await next('scan').fail(new Error('offline'));
    expect(desk.get()).toMatchObject({ scanning: null, error: expect.any(Error) });
    await desk.scan('   ');
    expect(() => next('scan')).toThrow();
  });
});

describe('searching by name', () => {
  it('asks only when told to, with the words as they stand in the box, and offers the new ones beside the one by barcode', async () => {
    const { desk, next, waiting } = await opened();
    await next('look').answer(answer('tea', picture('b1')));
    expect(desk.get().chosen!.words).toBe('tea en');
    desk.setWords('green tea');
    expect(waiting('search')).toBe(0);
    void desk.search('commons');
    const ask = next('search');
    expect(ask.args).toEqual(['tea', 'green tea', 'commons']);
    await ask.answer(answer('tea', picture('n1', 'name'), picture('n2', 'name')));
    expect(desk.get().chosen).toMatchObject({ selected: 'n1' });
    expect(desk.get().chosen!.pictures.map((p) => p.id)).toEqual(['b1', 'n1', 'n2']);
    // more pictures: added to them, none twice
    void desk.search('openverse');
    await next('search').answer({ ...answer('tea', picture('o1', 'name', 'https://www.flickr.com/1'), picture('n2-again', 'name', 'https://commons.wikimedia.org/wiki/File:n2.jpg')), left: 7 });
    expect(desk.get().chosen!.pictures.map((p) => p.id)).toEqual(['b1', 'n1', 'n2', 'o1']);
    expect(desk.get().chosen!.left).toBe(7);
    // other words: the ones of the search before go
    void desk.search('commons');
    await next('search').answer(answer('tea', picture('m1', 'name')));
    expect(desk.get().chosen!.pictures.map((p) => p.id)).toEqual(['b1', 'm1']);
    // nothing found: said, and what is there stays
    void desk.search('commons');
    await next('search').answer({ itemId: 'tea', pictures: [], reason: 'used_up' });
    expect(desk.get().chosen).toMatchObject({ why: 'used_up', selected: 'm1' });
  });

  it('two searches for one item: only the last one counts', async () => {
    const { desk, next } = await opened();
    void desk.search('commons');
    const first = next('search');
    void desk.search('commons');
    await next('search').answer(answer('tea', picture('second', 'name')));
    await first.answer(answer('tea', picture('first', 'name')));
    expect(desk.get().chosen!.pictures.map((p) => p.id)).toEqual(['second']);
  });

  it('a picture that can’t be fetched goes; the next one is chosen, and none left is said', async () => {
    const { desk, next } = await opened();
    await next('look').answer(answer('tea', picture('p1'), picture('p2')));
    await next('found').fail(new ApiError(409, 'picture_gone', null));
    expect(desk.get().chosen).toMatchObject({ selected: 'p2', pictures: [{ id: 'p2' }] });
    await next('found').fail(new ApiError(409, 'picture_gone', null));
    expect(desk.get().chosen).toMatchObject({ selected: null, pictures: [], why: 'not_found' });
    expect(desk.get().found.tea).toBe(0);
  });

  it('starts with the English name, which the libraries know more of; else the item’s own', () => {
    expect(firstWords(item('x', { name: { ar: 'شاي', en: 'Tea', ku: 'چا' } }))).toBe('Tea');
    expect(firstWords(item('x', { name: { ar: 'شاي', en: '', ku: 'چا' } }))).toBe('شاي');
  });

  it('a number at the end of the words: a barcode’s length or a true check digit is surely a scan, six digits perhaps, a size never', () => {
    expect(numberAtEnd('Green tea5449000000996')).toEqual({ code: '5449000000996', sure: true });
    expect(numberAtEnd('٥٤٤٩٠٠٠٠٠٠٩٩٦')).toEqual({ code: '5449000000996', sure: true });
    // the shop's own, with no manufacturer's number in it
    expect(numberAtEnd('Tea2000000000015 ')).toEqual({ code: '2000000000015', sure: true });
    expect(numberAtEnd('Tea 96385074')).toEqual({ code: '96385074', sure: true });
    for (const [text, code] of [['Paper 07501234567', '07501234567'], ['Filter 123456', '123456'], ['Tea2100017', '2100017']] as const) expect(numberAtEnd(text), text).toEqual({ code, sure: false });
    for (const text of ['Green tea', 'Tea 500', 'Power bank 20000', 'Tea 5449000000996 box', '']) expect(numberAtEnd(text), text).toBeNull();
  });

  it('the next item scanned into the words: it is opened, and nothing is sent; the shop’s own barcode too', async () => {
    const { desk, next, waiting } = await opened();
    next('look');
    desk.setWords('Tea2000000000015');
    void desk.search('commons');
    // the item before is put away at once: no picture can land on it any more
    expect(desk.get()).toMatchObject({ scanning: '2000000000015', chosen: null });
    await next('scan').answer(scanned(item('bread')));
    expect(desk.get().chosen!.item.id).toBe('bread');
    expect(waiting('search')).toBe(0);
    // a shorter number: only the office can say whether it is a barcode of the shop's
    desk.setWords('Bread2100017');
    void desk.search('openverse');
    expect(waiting('search')).toBe(0);
    const ask = next('scan');
    expect(ask.args).toEqual(['2100017']);
    await ask.answer(scanned(item('cheese')));
    expect(desk.get().chosen).toMatchObject({ item: { id: 'cheese' }, code: '2100017' });
    expect(waiting('search')).toBe(0);
  });

  it('a number no item has is part of the words, and so is this item’s own; without an answer nothing is sent', async () => {
    const { desk, next, waiting } = await opened();
    desk.setWords('Filter 123456');
    void desk.search('commons');
    await next('scan').answer({ found: false, code: '123456' });
    const ask = next('search');
    expect(ask.args).toEqual(['tea', 'Filter 123456', 'commons']);
    await ask.answer(answer('tea', picture('n1', 'name')));
    void desk.search('commons');
    await next('scan').answer(scanned(item('tea')));
    expect(next('search').args[1]).toBe('Filter 123456');
    void desk.search('commons');
    await next('scan').fail(new Error('offline'));
    expect(desk.get().chosen).toMatchObject({ looking: null, error: expect.any(Error) });
    expect(waiting('search')).toBe(0);
    // another item was scanned before the office said it: the words stay unsent
    void desk.search('commons');
    const late = next('scan');
    void desk.scan('222222');
    await next('scan').answer(scanned(item('rice')));
    await late.answer({ found: false, code: '123456' });
    expect(waiting('search')).toBe(0);
    expect(desk.get().chosen!.item.id).toBe('rice');
  });

  it('while the first library is slow the other one can be asked; the first one’s answer, late, is not mixed in', async () => {
    const { desk, next } = await opened();
    void desk.search('commons');
    const slow = next('search');
    void desk.search('openverse');
    await next('search').answer(answer('tea', picture('o1', 'name')));
    await slow.answer({ itemId: 'tea', pictures: [], reason: 'library_busy' });
    expect(desk.get().chosen).toMatchObject({ looking: null, why: null, selected: 'o1' });
  });
});

describe('a scanner in a box meant for words', () => {
  /** The keys as they come, `gap` ms apart, Enter last. */
  const type = (text: string, gap: number, burst = new ScanBurst(), from = 1_000) => {
    let at = from;
    for (const key of text) { expect(burst.key({ key, timeStamp: at })).toBeNull(); at += gap; }
    return burst.key({ key: 'Enter', timeStamp: at });
  };

  it('keys in a run with Enter behind them are a scan, whatever the code is', () => {
    for (const code of ['5449000000996', '2000000000015', '4711', 'ABC-12', '٤٧١١٠']) for (const gap of [1, 12, 35]) expect(type(code, gap), `${code} ${gap}`).toBe(code);
  });

  it('what a person typed before it is not part of the code, and what a person types is no scan', () => {
    const burst = new ScanBurst();
    let at = 0;
    for (const key of 'tea') burst.key({ key, timeStamp: at += 140 });
    expect(type('2000000000015', 8, burst, at + 900)).toBe('2000000000015');
    for (const gap of [70, 120, 400]) expect(type('123456', gap), String(gap)).toBeNull();
    // typed fast by hand, Enter after a moment
    const hand = new ScanBurst();
    for (const [i, key] of [...'the'].entries()) hand.key({ key, timeStamp: i * 40 });
    expect(hand.key({ key: 'Enter', timeStamp: 400 })).toBeNull();
  });

  it('a held key, a shortcut or an arrow between ends the run; the Shift of a capital letter does not', () => {
    const run = (...keys: { key: string; repeat?: boolean; ctrlKey?: boolean }[]) => { const burst = new ScanBurst(); return keys.map((k, i) => burst.key({ ...k, timeStamp: i * 5 })).at(-1); };
    const [a, b, c, enter] = [{ key: 'a' }, { key: 'b' }, { key: 'c' }, { key: 'Enter' }];
    expect(run({ key: 'Shift' }, a!, { key: 'Shift' }, b!, c!, enter!)).toBe('abc');
    expect(run(a!, b!, c!, { key: 'c', repeat: true }, enter!)).toBeNull();
    expect(run(a!, b!, c!, { key: 'v', ctrlKey: true }, enter!)).toBeNull();
    expect(run(a!, b!, c!, { key: 'Backspace' }, enter!)).toBeNull();
    expect(run(a!, b!, c!, { key: 'Enter', repeat: true })).toBeNull();
    expect(run(a!, b!, enter!)).toBeNull();
  });
});

describe('the list and its search', () => {
  it('a scan that went into the list’s search opens its item, and the list is whole again', async () => {
    const { desk, next, waiting } = await opened();
    next('look');
    void desk.load('mi6260000000028');
    await next('missing').answer({ total: 3, items: [], next: null, can: { barcode: true, name: true, sample: false } });
    void desk.enterInList('mi6260000000028', null);
    // the item before is gone from the screen at once: no photo can go to it
    expect(desk.get()).toMatchObject({ q: '', scanning: '6260000000028', chosen: null });
    await next('missing').answer({ total: 3, items: [item('tea'), item('rice')], next: null, can: { barcode: true, name: true, sample: false } });
    await next('scan').answer(scanned(item('milk')));
    expect(desk.get().chosen!.item.id).toBe('milk');
    // a scanner's run is a scan whatever its code is, one no item has too
    void desk.enterInList('mi4711', '4711');
    expect(next('missing').args[0]).toBe('');
    await next('scan').answer({ found: false, code: '4711' });
    expect(desk.get()).toMatchObject({ unknown: '4711', chosen: null });
    expect(waiting('scan')).toBe(0);
  });

  it('words and Enter stay a search; a number by hand opens an item only when one has it', async () => {
    const { desk, next, waiting } = await opened();
    await desk.enterInList('milk', null);
    await desk.enterInList('626', null);
    expect(waiting('scan')).toBe(0);
    expect(desk.get().chosen!.item.id).toBe('tea');
    void desk.enterInList('626000', null);
    await next('scan').answer({ found: false, code: '626000' });
    expect(desk.get()).toMatchObject({ unknown: null, chosen: { item: { id: 'tea' } } });
    void desk.enterInList('626000', null);
    await next('scan').fail(new Error('offline'));
    expect(desk.get().chosen!.item.id).toBe('tea');
    void desk.enterInList('626000', null);
    await next('scan').answer(scanned(item('rice')));
    expect(desk.get()).toMatchObject({ q: '', chosen: { item: { id: 'rice' }, code: '626000' } });
  });

  it('an older answer never replaces a newer one, and a closed window changes nothing', async () => {
    const { desk, next } = await opened();
    void desk.load('t');
    const slow = next('missing');
    void desk.load('te');
    await next('missing').answer({ total: 3, items: [item('tea')], next: null, can: { barcode: true, name: true, sample: false } });
    await slow.answer({ total: 3, items: [item('salt')], next: null, can: { barcode: true, name: true, sample: false } });
    expect(desk.rows().map((i) => i.id)).toEqual(['tea']);
    const look = next('look');
    const heard = vi.fn();
    desk.close();
    desk.subscribe(heard);
    await look.answer(answer('tea', picture('p1')));
    expect(heard).not.toHaveBeenCalled();
  });
});
