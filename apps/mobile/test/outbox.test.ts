import { describe, expect, it } from 'vitest';
import { OfficeError, officeApi } from '../src/api';
import { LinkError, OfficeLink } from '../src/link';
import {
  belongs, Outbox as PhoneOutbox, OUTBOX_MAX, PHOTOS_MAX, RESULTS_MAX, openBlob, openOutbox, outcomeOf, retryDelay, sealOutbox,
  type OutboxItem, type OutboxStorage, type Owner
} from '../src/outbox';
import { fromB64, generateKeyPair } from '../src/protocol';
import { sendItem } from '../src/send';
import { UUID_V4 } from '../src/uuid';
import { fakeOffice, waitFor } from './fake-office';

/** The phone's storage in the test: a file and a secure-storage key, in memory (what store.ts keeps on the phone). */
function memory(): OutboxStorage & { file: string | null; key: string | null } {
  const m = {
    file: null as string | null,
    key: null as string | null,
    read: async () => m.file,
    write: async (text: string) => { m.file = text; },
    remove: async () => { m.file = null; },
    readKey: async () => m.key,
    writeKey: async (k: string) => { m.key = k; },
    removeKey: async () => { m.key = null; }
  };
  return m;
}

const summary = { title: 'Las', amount: 10_000, currency: 'IQD' as const };

/** An outbox on a phone that is paired, as it always is when something is made on it. */
const LAS: Owner = { office: 'key-1|Co', company: 'tag-co', user: 'u-las', name: 'Co · Las' };
class Outbox extends PhoneOutbox {
  constructor(...a: ConstructorParameters<typeof PhoneOutbox>) {
    super(...a);
    void this.setOwner(LAS);
  }
}

describe('the outbox on the phone', () => {
  it('is written encrypted before anything is sent, and read back after the app starts again', async () => {
    const disk = memory();
    const box = new Outbox(disk);
    await box.load();
    const item = await box.add('sale', { kind: 'sale', notes: 'Mer' }, { title: 'Mer — كابل — کێبڵ', amount: 5000, currency: 'IQD' });
    expect(item.id).toMatch(UUID_V4);
    expect(disk.file).toMatch(/^qasa-outbox:1:/);
    // nothing readable on the disk: not the customer, not the body
    expect(disk.file).not.toContain('Mer');
    expect(disk.key).toBeTruthy();

    const again = new Outbox(disk);
    const list = await again.load();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: item.id, kind: 'sale', body: { kind: 'sale', notes: 'Mer' }, summary: { title: 'Mer — كابل — کێبڵ' }, attempts: 0 });
  });

  it('can\'t be read with another key or after a change to the file', async () => {
    const key = new Uint8Array(32).fill(1);
    const items: OutboxItem[] = [{ id: '6f1c2b8e-3d4a-4b5c-9d6e-7f8091a2b3c4', kind: 'receipt', body: {}, summary, createdAt: '2026-11-11T10:00:00Z', attempts: 0 }];
    const sealed = sealOutbox(items, key);
    expect(openOutbox(sealed, key)).toEqual(items);
    expect(openOutbox(sealed, new Uint8Array(32).fill(2))).toBeNull();
    // change the very letter that is replaced (were it already an A, putting an A there changes nothing: 1 run in 64)
    const altered = sealed.slice(0, -3) + (sealed.at(-3) === 'A' ? 'B' : 'A') + sealed.slice(-2);
    expect(openOutbox(altered, key)).toBeNull();
    expect(openOutbox('{"plain":true}', key)).toBeNull();
    // a file that can't be read: a new, empty outbox (nothing crashes)
    const disk = memory();
    disk.key = 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE';
    disk.file = altered;
    expect(await new Outbox(disk).load()).toEqual([]);
  });

  it('counts the office\'s answers: away or busy waits, a refusal is kept with its reason', () => {
    expect(outcomeOf(new LinkError('closed'))).toBe('wait');
    expect(outcomeOf(new LinkError('timeout'))).toBe('wait');
    expect(outcomeOf(new OfficeError(503, 'error', null))).toBe('wait');
    expect(outcomeOf(new OfficeError(429, 'too_many_attempts', null))).toBe('wait');
    expect(outcomeOf(new OfficeError(409, 'in_progress', null))).toBe('wait');
    expect(outcomeOf(new OfficeError(409, 'period_locked', null))).toEqual({ refused: 'period_locked' });
    expect(outcomeOf(new OfficeError(403, 'forbidden', null))).toEqual({ refused: 'forbidden' });
    expect(outcomeOf(new OfficeError(400, 'validation', null))).toEqual({ refused: 'validation' });
  });

  it('sends oldest first, stops at the first that must wait, keeps refusals aside, and retries them when asked', async () => {
    const disk = memory();
    const changes: string[] = [];
    const box = new Outbox(disk, (items) => changes.push(items.map((i) => i.kind).join(',')));
    await box.load();
    const a = await box.add('sale', { n: 1 }, summary);
    const b = await box.add('receipt', { n: 2 }, summary);
    const c = await box.add('count', { n: 3 }, summary);
    const tried: string[] = [];
    // a is refused, b can't go now: c waits behind b
    const result = await box.replay(async (item) => {
      tried.push(item.id);
      if (item.id === a.id) throw new OfficeError(403, 'forbidden', null);
      if (item.id === b.id) throw new LinkError('closed');
    });
    expect(result).toEqual({ sent: 0, refused: 1, receipts: [], expenses: [] });
    expect(tried).toEqual([a.id, b.id]);
    expect(box.list().map((i) => [i.kind, i.error ?? null, i.attempts])).toEqual([['sale', 'forbidden', 1], ['receipt', null, 1], ['count', null, 0]]);
    expect(box.waiting()).toBe(2);

    // the office is back: b and c go (the receipt stays listed with what the office made of it), a stays until asked
    const back = await box.replay(async () => ({ id: 'e1', status: 'draft' }));
    expect(back).toMatchObject({ sent: 2, refused: 0, receipts: [{ id: b.id, result: 'waiting' }] });
    expect(box.list().map((i) => i.id)).toEqual([a.id, b.id]);
    expect(box.waiting()).toBe(0);
    await box.retry(a.id);
    expect(await box.replay(async () => ({}))).toEqual({ sent: 1, refused: 0, receipts: [], expenses: [] });
    expect(box.list().map((i) => i.id)).toEqual([b.id]);
    await box.remove(b.id);
    expect(box.list()).toEqual([]);
    expect(changes.length).toBeGreaterThan(3);
  });

  it('a receipt sent later from the waiting list keeps what the office made of it: posted, or waiting for approval', async () => {
    const disk = memory();
    const box = new Outbox(disk);
    await box.load();
    const posted = await box.add('receipt', { amount: 1 }, { title: 'Las', amount: 25_000, currency: 'IQD' });
    const waits = await box.add('receipt', { amount: 2 }, { title: 'Raz', amount: 50_000, currency: 'IQD' });
    const sale = await box.add('sale', { n: 1 }, summary);
    const answers: Record<string, unknown> = { [posted.id]: { id: 'e1', number: 'RV-1', status: 'approved' }, [waits.id]: { id: 'e2', status: 'draft' }, [sale.id]: { id: 'i1' } };
    const run = await box.replay(async (item) => answers[item.id]);
    expect(run.sent).toBe(3);
    expect(run.receipts.map((r) => [r.summary.title, r.result])).toEqual([['Las', 'posted'], ['Raz', 'waiting']]);
    // listed until cleared, without what was sent, and never sent again
    const kept = box.list();
    expect(kept.map((i) => [i.id, i.result])).toEqual([[posted.id, 'posted'], [waits.id, 'waiting']]);
    expect(kept.every((i) => i.body === null && typeof i.sentAt === 'string')).toBe(true);
    expect(box.waiting()).toBe(0);
    let again = 0;
    await box.replay(async () => { again++; });
    expect(again).toBe(0);
    // kept on the phone (encrypted) across a restart
    const reopened = new Outbox(disk);
    expect((await reopened.load()).map((i) => i.result)).toEqual(['posted', 'waiting']);
    // one sent from its own screen is told there, not kept
    const now = await box.add('receipt', {}, summary);
    expect(await box.sendOne(now.id, async () => ({ status: 'approved' }))).toBe('sent');
    expect(box.list().some((i) => i.id === now.id)).toBe(false);
  });

  it('keeps at most RESULTS_MAX sent receipts\' results, the oldest going first', async () => {
    const box = new Outbox(memory());
    await box.load();
    const ids: string[] = [];
    for (let i = 0; i < RESULTS_MAX + 3; i++) ids.push((await box.add('receipt', {}, summary)).id);
    await box.replay(async () => ({ status: 'draft' }));
    expect(box.list().map((i) => i.id)).toEqual(ids.slice(3));
  });

  it('keeps one run at a time, and a full outbox refuses more', async () => {
    const box = new Outbox(memory());
    await box.load();
    await box.add('sale', {}, summary);
    let running = 0;
    let most = 0;
    const send = async () => { running++; most = Math.max(most, running); await new Promise((r) => setTimeout(r, 10)); running--; };
    await Promise.all([box.replay(send), box.replay(send), box.replay(send)]);
    expect(most).toBe(1);

    const full = new Outbox(memory());
    await full.load();
    for (let i = 0; i < OUTBOX_MAX; i++) await full.add('count', {}, summary);
    await expect(full.add('count', {}, summary)).rejects.toThrow(/outbox_full/);
  });

  it('is wiped with its key when the phone is unpaired', async () => {
    const disk = memory();
    const box = new Outbox(disk);
    await box.load();
    await box.add('sale', {}, summary);
    await box.wipe();
    expect(disk.file).toBeNull();
    expect(disk.key).toBeNull();
    expect(box.list()).toEqual([]);
  });

  it('a sale whose answer was lost is sent again with the same key, so the office makes it once', async () => {
    const made = new Map<string, number>();
    let loseNext = true;
    const o = fakeOffice({
      reply: (m) => {
        const k = String(m.k);
        if (!made.has(k)) made.set(k, made.size + 1);
        // the first answer never comes back (the Wi-Fi dropped right after the office made the sale)
        if (loseNext) { loseNext = false; return null; }
        return { s: 201, b: { id: `inv-${made.get(k)}` } };
      }
    });
    const link = new OfficeLink({ office: o.office, phone: generateKeyPair(), name: 'Raz', socket: o.socket, reconnectMs: [10] });
    const api = officeApi(link);
    const box = new Outbox(memory());
    await box.load();
    const item = await box.add('sale', { kind: 'sale' }, summary);
    const send = async (i: OutboxItem) => { await api.draftSale(i.body, i.id); };

    // first try: no answer within the time → the link is closed and the sale waits (shortened here by dropping it)
    const first = box.sendOne(item.id, send);
    await waitFor(() => o.seen.some((m) => m.k === item.id));
    for (const s of o.sockets) s.close();
    expect(await first).toBe('wait');
    expect(box.waiting()).toBe(1);

    await waitFor(() => link.state === 'online');
    expect(await box.replay(send)).toEqual({ sent: 1, refused: 0, receipts: [], expenses: [] });
    const tries = o.seen.filter((m) => m.m === 'POST');
    expect(tries).toHaveLength(2);
    expect(tries.every((m) => m.k === item.id)).toBe(true);
    expect(made.size).toBe(1);
    link.close();
  });
});

// ——— 1.1: an expense's photo kept beside it, and what the office said with a refusal ———

/** The phone's storage with room for photos (store.ts keeps each in a file of its own). */
function withBlobs(): ReturnType<typeof memory> & { blobs: Map<string, string> } {
  const blobs = new Map<string, string>();
  return Object.assign(memory(), {
    blobs,
    readBlob: async (id: string) => blobs.get(id) ?? null,
    writeBlob: async (id: string, text: string) => { blobs.set(id, text); },
    removeBlob: async (id: string) => { blobs.delete(id); },
    listBlobs: async () => [...blobs.keys()],
    removeBlobs: async () => { blobs.clear(); }
  });
}

const PHOTO = Buffer.alloc(15_000, 7).toString('base64');

describe('a photo kept with a change in the outbox', () => {
  it('is sealed beside its item, bound to it, sent with it, and gone once the office has it', async () => {
    const disk = withBlobs();
    const box = new Outbox(disk);
    await box.load();
    const item = await box.add('expense', { category: 'fuel', amount: 75_000 }, { title: 'Fuel', amount: 75_000, currency: 'IQD' }, undefined, PHOTO);
    expect(item.blob).toBe(true);
    const sealed = disk.blobs.get(item.id)!;
    expect(sealed).toMatch(/^qasa-outbox-blob:1:/);
    expect(sealed).not.toContain(PHOTO);
    // nothing of the photo in the outbox's own file
    expect(disk.file!.length).toBeLessThan(sealed.length);
    expect(openBlob(item.id, sealed, fromB64(disk.key!))).toBe(PHOTO);
    // another item's photo can't be passed off as this one's (a file swapped on the phone)
    expect(openBlob('6f1c2b8e-3d4a-4b5c-9d6e-7f8091a2b3c4', sealed, fromB64(disk.key!))).toBeNull();
    expect(openBlob(item.id, sealed, new Uint8Array(32).fill(9))).toBeNull();
    // the sender reads it; the office has it: the photo goes, the result stays (as for receipts)
    let sentPhoto: string | null = null;
    const run = await box.replay(async (_i, blob) => { sentPhoto = await blob(); return { id: 'e1', status: 'approved' }; });
    expect(sentPhoto).toBe(PHOTO);
    expect(run.expenses.map((e) => [e.id, e.result])).toEqual([[item.id, 'posted']]);
    expect(disk.blobs.size).toBe(0);
    expect(box.list()).toEqual([expect.objectContaining({ id: item.id, result: 'posted', body: null })]);
    expect(box.list()[0]!.blob).toBeUndefined();
  });

  it('is removed with its item, wiped with the outbox, and swept when its item is gone', async () => {
    const disk = withBlobs();
    const box = new Outbox(disk);
    await box.load();
    const a = await box.add('expense', {}, summary, undefined, PHOTO);
    const b = await box.add('expense', {}, summary, undefined, PHOTO);
    await box.remove(a.id);
    expect([...disk.blobs.keys()]).toEqual([b.id]);
    // a photo whose item never made it into the file (the app stopped between the two writes)
    disk.blobs.set('11111111-2222-4333-8444-555555555555', 'qasa-outbox-blob:1:AAAA');
    const again = new Outbox(disk);
    await again.load();
    expect([...disk.blobs.keys()]).toEqual([b.id]);
    expect(await again.blobOf(again.list()[0]!)).toBe(PHOTO);
    await again.wipe();
    expect(disk.blobs.size).toBe(0);
  });

  it('keeps at most PHOTOS_MAX photos waiting, and storage without room for photos takes none', async () => {
    const box = new Outbox(withBlobs());
    await box.load();
    for (let i = 0; i < PHOTOS_MAX; i++) await box.add('expense', {}, summary, undefined, PHOTO);
    await expect(box.add('expense', {}, summary, undefined, PHOTO)).rejects.toThrow(/outbox_photos_full/);
    // without a photo it still goes in
    expect((await box.add('expense', {}, summary)).blob).toBeUndefined();
    const plain = new Outbox(memory());
    await plain.load();
    await expect(plain.add('expense', {}, summary, undefined, PHOTO)).rejects.toThrow(/outbox_blobs_unsupported/);
    expect(plain.list()).toEqual([]);
  });

  it('keeps what the office said with a refusal (the days an expense may be back, a line), for the words that explain it', async () => {
    expect(outcomeOf(new OfficeError(400, 'validation', [{ code: 'expense_date_too_old', days: 62 }]))).toEqual({ refused: 'expense_date_too_old', detail: { days: 62 } });
    expect(outcomeOf(new OfficeError(400, 'validation', [{ code: 'stock_insufficient', line: 1, available: 2000, path: { x: 1 } }])))
      .toEqual({ refused: 'stock_insufficient', detail: { line: 1, available: 2000 } });
    expect(outcomeOf(new OfficeError(400, 'validation', [{ code: 'bad code!' }]))).toEqual({ refused: 'validation' });
    const box = new Outbox(withBlobs());
    await box.load();
    const item = await box.add('expense', {}, summary, undefined, PHOTO);
    await box.replay(async () => { throw new OfficeError(400, 'validation', [{ code: 'expense_date_too_old', days: 62 }]); });
    expect(box.list()[0]).toMatchObject({ id: item.id, error: 'expense_date_too_old', errorDetail: { days: 62 } });
    // asked to try again: the refusal and its words go; the photo stays with it until it is sent
    await box.retry(item.id);
    expect(box.list()[0]!.errorDetail).toBeUndefined();
    expect(await box.blobOf(box.list()[0]!)).toBe(PHOTO);
  });

  it('sends the staff\'s changes with their keys, the expense with its photo (src/send.ts)', async () => {
    const asked: { m: string; p?: string; k?: string; b?: unknown }[] = [];
    const o = fakeOffice({ reply: (m) => { asked.push(m as never); return { s: 201, b: { id: 'x1', status: 'draft' } }; } });
    const link = new OfficeLink({ office: o.office, phone: generateKeyPair(), name: 'Las', socket: o.socket });
    const api = officeApi(link);
    const box = new Outbox(withBlobs());
    await box.load();
    const expense = await box.add('expense', { category: 'fuel', amount: 1000, currency: 'IQD', cashAccountCode: '1811', date: '2026-11-15', lang: 'en' }, summary, undefined, PHOTO);
    const transfer = await box.add('transfer', { kind: 'transfer', lines: [] }, summary);
    const arrival = await box.add('arrival', { lines: [] }, summary, 'po-1');
    await box.replay((item, blob) => sendItem(api, item, blob));
    const posts = asked.filter((m) => m.m === 'POST');
    expect(posts.map((m) => [m.p, m.k])).toEqual([['/api/expenses', expense.id], ['/api/stock-docs', transfer.id], ['/api/purchase-orders/po-1/arrivals', arrival.id]]);
    expect(posts[0]!.b).toMatchObject({ category: 'fuel', photo: PHOTO });
    expect(box.list().map((i) => i.kind)).toEqual(['expense']);
    link.close();
  });

  it('keeps the post of a transfer when its answer was lost, and sends it again with the same key after the app starts again', async () => {
    const disk = memory();
    const box = new Outbox(disk);
    await box.load();
    // the draft is there (d-7); its post is kept before it is first sent, then the link drops before the answer
    const post = await box.add('transferPost', {}, { title: 'Main → Shop' }, 'd-7');
    expect(await box.sendOne(post.id, async () => { throw new LinkError('timeout'); })).toBe('wait');
    expect(disk.file).toMatch(/^qasa-outbox:1:/);
    expect(disk.file).not.toContain('d-7');
    // the app is closed and opened again: the post is still there, with its draft and its key
    const asked: { m: string; p?: string; k?: string; b?: unknown }[] = [];
    const o = fakeOffice({ reply: (m) => { asked.push(m as never); return { s: 200, b: { id: 'd-7', number: 'TR-2026-0003', status: 'posted' } }; } });
    const link = new OfficeLink({ office: o.office, phone: generateKeyPair(), name: 'Las', socket: o.socket });
    const again = new Outbox(disk);
    expect((await again.load()).map((i) => [i.kind, i.target, i.id])).toEqual([['transferPost', 'd-7', post.id]]);
    // online: it goes by itself, to the draft's post, with the key it had the first time
    expect(await again.replay((item, blob) => sendItem(officeApi(link), item, blob))).toMatchObject({ sent: 1, refused: 0 });
    expect(asked.filter((m) => m.m === 'POST').map((m) => [m.p, m.k, m.b])).toEqual([['/api/stock-docs/d-7/post', post.id, {}]]);
    expect(again.list()).toEqual([]);
    link.close();
  });

  it('wipes the waiting post of a transfer on unpairing, with everything else', async () => {
    const disk = memory();
    const box = new Outbox(disk);
    await box.load();
    await box.add('transferPost', {}, { title: 'Main → Shop' }, 'd-7');
    await box.wipe();
    expect(disk.file).toBeNull();
    expect(await new Outbox(disk).load()).toEqual([]);
  });
});

describe('whose a waiting change is', () => {
  const kept = async (disk: OutboxStorage, owner: Owner | null, last?: Owner | null) => {
    const box = new PhoneOutbox(disk);
    await box.load();
    await box.setOwner(owner, last);
    return box;
  };
  const sentBy = async (box: PhoneOutbox) => {
    const bodies: unknown[] = [];
    await box.replay(async (item) => { bodies.push(item.body); return {}; });
    return bodies;
  };
  const OTHER: Owner = { office: 'key-1|Shop', company: 'tag-shop', user: 'u-1', name: 'Shop · Mer' };

  it('goes only to the company it was made for, after the phone was removed there and paired with another on the same PC', async () => {
    const disk = memory();
    const box = await kept(disk, LAS);
    await box.add('sale', { n: 1 }, summary);
    // the office removed the phone: nothing goes, nothing is counted
    await box.setOwner(null, LAS);
    expect([await sentBy(box), box.waiting()]).toEqual([[], 0]);
    // paired with another company: still not, and what is made for that one goes
    const later = await kept(disk, OTHER);
    await later.add('receipt', { n: 2 }, summary);
    expect(later.waiting()).toBe(1);
    expect(await sentBy(later)).toEqual([{ n: 2 }]);
    // paired with the first again, its books on a new PC and the company renamed: it goes
    const back = await kept(disk, { ...LAS, office: 'key-2|New name' });
    expect(back.waiting()).toBe(1);
    expect(await sentBy(back)).toEqual([{ n: 1 }]);
  });

  it('goes only in the name of who made it; the owner of an office without sign-in is anyone there', async () => {
    const item = { owner: LAS };
    expect(belongs(item, LAS)).toBe(true);
    expect(belongs(item, { ...LAS, user: 'u-raz' })).toBe(false);
    expect(belongs(item, { ...LAS, user: '' })).toBe(true);
    expect(belongs({ owner: { ...LAS, user: '' } }, LAS)).toBe(true);
    // not known yet who the phone acts as, not paired, or whose it is: nothing goes
    expect(belongs(item, { ...LAS, user: null })).toBe(false);
    expect(belongs(item, null)).toBe(false);
    expect(belongs({}, LAS)).toBe(false);
    // an office from before 2.1 sends no tag: its PC's key and the company's name
    const { company: _, ...old } = LAS;
    expect(belongs(item, old)).toBe(true);
    expect(belongs(item, { ...old, office: 'key-1|Shop' })).toBe(false);
  });

  it('kept by an app from before 1.3 is for the company the phone was paired with then', async () => {
    const disk = memory();
    const old = new PhoneOutbox(disk);
    await old.load();
    await old.add('sale', { n: 1 }, summary);
    expect(old.list()[0]!.owner).toBeUndefined();
    // updated while the office had already removed the phone
    const box = await kept(disk, null, { ...LAS, company: undefined, user: null });
    await box.setOwner(OTHER);
    expect(await sentBy(box)).toEqual([]);
    await box.setOwner(LAS);
    expect(await sentBy(box)).toEqual([{ n: 1 }]);
  });

  it('can be deleted when it can\'t go from here: what was shown, and nothing else although the phone was removed meanwhile', async () => {
    const box = await kept(memory(), OTHER);
    const theirs = await box.add('sale', { n: 1 }, summary);
    await box.setOwner(LAS);
    await box.add('sale', { n: 2 }, summary);
    await box.setOwner(null, LAS);
    await box.removeAll([theirs.id]);
    expect(box.list().map((i) => i.body)).toEqual([{ n: 2 }]);
  });

  it('is whoever\'s screen made it, although the phone answers for someone else by then, and isn\'t sent for them', async () => {
    const box = await kept(memory(), LAS);
    await box.setOwner(OTHER);
    const late = await box.add('transfer', { n: 1 }, summary, undefined, undefined, LAS);
    expect(await box.sendOne(late.id, async () => { throw new Error('sent'); })).toBe('wait');
    expect(await sentBy(box)).toEqual([]);
    await box.setOwner(null, OTHER);
    await box.setOwner(OTHER);
    expect(await sentBy(box)).toEqual([]);
    await box.setOwner(LAS);
    expect(await sentBy(box)).toEqual([{ n: 1 }]);
  });
});

describe('trying again', () => {
  it('sends one change once at a time: a second try waits for the first one\'s answer', async () => {
    const box = new Outbox(memory());
    await box.load();
    const item = await box.add('sale', { n: 1 }, summary);
    let tries = 0;
    let answer: () => void = () => {};
    const send = async () => { tries++; await new Promise<void>((done) => { answer = done; }); return {}; };
    const fromScreen = box.sendOne(item.id, send);
    const fromList = box.replay(send);
    await waitFor(() => tries > 0);
    answer();
    expect([await fromScreen, (await fromList).sent, tries]).toEqual(['sent', 1, 1]);
  });

  it('waits longer each time, a minute at most', () => {
    expect([0, 1, 2, 3, 6, 50].map(retryDelay)).toEqual([3_000, 3_000, 6_000, 12_000, 60_000, 60_000]);
  });

  it('sends the same body each time once what it lacked was filled in', async () => {
    const disk = memory();
    const box = new Outbox(disk);
    await box.load();
    const { id } = await box.add('sale', { cashAccountCode: '' }, summary);
    await box.replay(async (item) => { await box.fill(item.id, { cashAccountCode: '1812' }); throw new LinkError('timeout'); });
    expect(box.list()[0]).toMatchObject({ body: { cashAccountCode: '1812' }, attempts: 1 });
    // refused, and asked again with another body
    await box.replay(async () => { throw new OfficeError(403, 'branch_forbidden', null); });
    await box.retry(id, { cashAccountCode: '' });
    expect(box.list()[0]).toMatchObject({ body: { cashAccountCode: '' } });
    expect(box.list()[0]!.error).toBeUndefined();
  });
});
