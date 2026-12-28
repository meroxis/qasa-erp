import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { featuresOf, needsNewerOffice, BUSINESS_FEATURES, type Me } from '../src/roles';
import { LANGS, translate } from '../src/i18n';
import { OfficeError, refused, stillMaking, waitedOut } from '../src/answers';
import { explainWith } from '../src/explain';
import { LinkError } from '../src/link';
import {
  addDish, areaTitle, dishesBody, forgetPicks, keepPicks, lineState, minutesSince, notSent, picksOf, putPicks, putsUnderWay, setDishCount, settleAll, settlePicks,
  roomWith, stillShown, watchPicks, waiterApi, type DishDraft, type RsFloor, type RsOrder
} from '../src/staff/waiter';

// Phone app 1.3, a restaurant's waiter: the tables, a table's order, dishes sent to the kitchen and what is ready taken
// to the table (an office of Qasa ERP 2.1 offers 'waiter' to restaurants only).

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const me = (roles: string[], permissions: string[], offers?: string[]): Me =>
  ({ signInRequired: true, user: { id: 'u', name: 'Raz', roles, permissions }, ...(offers ? { phoneLink: { v: 2, offers } } : {}) });
const kebab = { id: 'k', name: { ar: 'كباب', en: 'Kebab', ku: 'کەباب' } };
const tea = { id: 't', name: { ar: 'شاي', en: 'Tea', ku: 'چا' } };

describe('who gets the tables', () => {
  it('whoever takes orders at the office, when it offers them (a restaurant)', () => {
    expect(featuresOf(me(['sales'], ['sales'], ['waiter'])).has('waiter')).toBe(true);
    expect(featuresOf(me(['pos'], ['pos'], ['waiter'])).has('waiter')).toBe(true);
    expect(featuresOf(me(['storekeeper'], ['stock'], ['waiter'])).has('waiter')).toBe(false);
    // a shop's office offers none: no tables, and no word of an office update for them
    expect(featuresOf(me(['sales'], ['sales'], ['countAdd'])).has('waiter')).toBe(false);
    expect(BUSINESS_FEATURES).toContain('waiter');
    expect(needsNewerOffice(me(['admin'], ['admin'], ['countAdd']))).not.toContain('waiter');
  });
});

describe('dishes picked at the table', () => {
  it('one more of a dish picked again; one with a note stays its own line', () => {
    let list: DishDraft[] = addDish([], kebab);
    list = addDish(list, tea);
    list = addDish(list, kebab);
    expect(list.map((d) => [d.itemId, d.qtyMilli])).toEqual([['k', 2000], ['t', 1000]]);
    list = list.map((d) => (d.itemId === 'k' ? { ...d, note: 'no onion' } : d));
    list = addDish(list, kebab);
    expect(list.map((d) => [d.itemId, d.qtyMilli, d.note])).toEqual([['k', 2000, 'no onion'], ['t', 1000, ''], ['k', 1000, '']]);
    expect(setDishCount(list, 1, 0).map((d) => d.itemId)).toEqual(['k', 'k']);
    expect(setDishCount(list, 1, 3)[1]!.qtyMilli).toBe(3000);
  });

  it('sends each dish with its note (trimmed, at most 120 characters) and nothing else', () => {
    const body = dishesBody([{ itemId: 'k', name: kebab.name, qtyMilli: 2000, note: '  no onion ' }, { itemId: 't', name: tea.name, qtyMilli: 1000, note: ' ' }, { itemId: 'x', name: tea.name, qtyMilli: 1000, note: 'y'.repeat(200) }]);
    expect(body.lines[0]).toEqual({ itemId: 'k', qtyMilli: 2000, note: 'no onion' });
    expect(body.lines[1]).toEqual({ itemId: 't', qtyMilli: 1000 });
    expect(body.lines[2]!.note).toHaveLength(120);
  });

  it('says where each dish is', () => {
    const l = { voided: null, ticket: null, readyAt: null, servedAt: null };
    expect(lineState(l)).toBe('unsent');
    expect(lineState({ ...l, ticket: 1 })).toBe('cooking');
    expect(lineState({ ...l, ticket: 1, readyAt: 'x' })).toBe('ready');
    expect(lineState({ ...l, ticket: 1, readyAt: 'x', servedAt: 'y' })).toBe('served');
    expect(lineState({ ...l, ticket: 1, voided: { reason: 'r' } })).toBe('cancelled');
    expect(minutesSince('2026-11-26T18:00:00Z', Date.parse('2026-11-26T18:17:59Z'))).toBe(17);
  });
});

describe('dishes on their way to the office', () => {
  const pick = (id: string, qty = 1): DishDraft => ({ itemId: id, name: kebab.name, qtyMilli: qty * 1000, note: '' });
  /** an office that adds each key once, refuses a key with other dishes, and may lose an answer */
  function office() {
    const byKey = new Map<string, string>();
    const added: string[] = [];
    let lose = 0;
    return {
      added, loseNext: () => { lose = 1; },
      add: async (dishes: readonly DishDraft[], key: string) => {
        const body = JSON.stringify(dishesBody(dishes));
        if (byKey.has(key) && byKey.get(key) !== body) throw new OfficeError(409, 'idempotency_key_reused', null);
        if (!byKey.has(key)) { byKey.set(key, body); added.push(...dishes.map((d) => `${d.itemId}${d.qtyMilli / 1000}`)); }
        if (lose) { lose--; throw new Error('link'); }
      }
    };
  }
  let n = 0;
  const key = () => `key-${++n}`;

  it('after a lost answer sends the very same dishes with the same key first, then what was picked since with its own', async () => {
    const o = office();
    keepPicks('t1', { draft: [pick('kebab', 2)], sent: null });
    o.loseNext();
    await expect(putPicks('t1', o.add, key)).rejects.toThrow('link');
    expect(picksOf('t1').draft).toEqual([]);
    expect(picksOf('t1').sent?.dishes).toEqual([pick('kebab', 2)]);
    // one more kebab and a tea picked meanwhile: never mixed into what went out
    keepPicks('t1', { ...picksOf('t1'), draft: [pick('kebab'), pick('tea')] });
    await putPicks('t1', o.add, key);
    expect(o.added).toEqual(['kebab2', 'kebab1', 'tea1']);
    expect(picksOf('t1')).toEqual({ draft: [], sent: null });
  });

  it('gives refused dishes back to change, and keeps picked ones when the table is left', async () => {
    keepPicks('t2', { draft: [pick('tea')], sent: null });
    await expect(putPicks('t2', async () => { throw new OfficeError(400, 'validation', [{ code: 'item_invalid', line: 1 }]); }, key)).rejects.toThrow();
    expect(picksOf('t2')).toEqual({ draft: [pick('tea')], sent: null });
    // an office in trouble may have added them: as a lost answer
    await expect(putPicks('t2', async () => { throw new OfficeError(503, 'busy', null); }, key)).rejects.toThrow();
    expect(picksOf('t2').sent?.dishes).toEqual([pick('tea')]);
    expect(picksOf('t3')).toEqual({ draft: [], sent: null });
  });

  it('waits while the office is still putting them on: they are never picked again, and go on once', async () => {
    const busy = new OfficeError(409, 'in_progress', null);
    keepPicks('t12', { draft: [pick('quzi')], sent: null });
    await expect(putPicks('t12', async () => { throw busy; }, key)).rejects.toBe(busy);
    expect(picksOf('t12')).toEqual({ draft: [], sent: { key: expect.any(String), dishes: [pick('quzi')] } });
    expect(refused(busy)).toBe(false);
    expect(refused(new OfficeError(409, 'rs_order_closed', null))).toBe(true);
    expect(explainWith((k) => translate('en', k), busy)).toBe(translate('en', 'stillMaking'));
    forgetPicks();
    // the office asked again with the same key until it has made it, on the order and for a new order
    const asked: string[] = [];
    let left = 2;
    const link = { request: async (_m: string, path?: string, _b?: unknown, k?: string) => { asked.push(`${path} ${k}`); return left-- > 0 ? { s: 409, b: { error: 'in_progress' } } : { s: 200, b: { id: 'o-1' } }; } };
    const api = waiterApi(link as never, 1);
    expect(await api.rsAdd('o-1', [pick('quzi')], 'k-1')).toEqual({ id: 'o-1' });
    left = 1;
    expect(await api.rsOpen({ kind: 'takeaway' }, 'k-2')).toEqual({ id: 'o-1' });
    expect(asked).toEqual([...Array(3).fill('/api/restaurant/orders/o-1/lines k-1'), ...Array(2).fill('/api/restaurant/orders k-2')]);
    // not for ever, and nothing else is asked twice
    let tries = 0;
    await expect(waitedOut(async () => { tries++; throw busy; }, 1, 3)).rejects.toSatisfy(stillMaking);
    await expect(waitedOut(async () => { tries++; throw new LinkError('closed'); }, 1, 3)).rejects.toThrow('closed');
    expect(tries).toBe(4);
    // and a table or a takeaway tapped again keeps its key
    expect(readFileSync(join(root, 'src/screens/staff/tables.tsx'), 'utf8')).toContain('if (refused(e)) openKey.current = null;');
  });

  it('takes a dish picked while the others are on their way, and is sent by one hand at a time', async () => {
    const o = office();
    keepPicks('t4', { draft: [pick('kebab')], sent: null });
    const first = putPicks('t4', async (d, k) => { if (!o.added.length) keepPicks('t4', { ...picksOf('t4'), draft: [pick('tea')] }); await o.add(d, k); }, key);
    await Promise.all([first, putPicks('t4', o.add, key)]);
    expect(o.added).toEqual(['kebab1', 'tea1']);
  });

  it('leaves a dish that is still being typed for the next tap: half a note never goes to the kitchen', async () => {
    const o = office();
    keepPicks('t13', { draft: [pick('kebab')], sent: null });
    let answer: () => void = () => {};
    const slow = async (d: readonly DishDraft[], k: string) => { if (!o.added.length) await new Promise<void>((resolve) => { answer = resolve; }); await o.add(d, k); };
    const sent = putPicks('t13', slow, key);
    // another dish tapped while the kebab is on its way, "no" of "no onion" typed so far
    const typing: DishDraft = { ...pick('quzi'), note: 'no' };
    keepPicks('t13', { ...picksOf('t13'), draft: [typing] });
    answer();
    await sent;
    expect(o.added).toEqual(['kebab1']);
    expect(picksOf('t13')).toEqual({ draft: [typing], sent: null });
    // typed to its end, and Send tapped again
    keepPicks('t13', { draft: [{ ...typing, note: 'no onion' }], sent: null });
    await putPicks('t13', o.add, key);
    expect(o.added).toEqual(['kebab1', 'quzi1']);
  });

  it('tells the open screen of every change, also by a sending an earlier screen of the table began', async () => {
    const o = office();
    keepPicks('t16', { draft: [pick('kebab'), pick('tea')], sent: null });
    let answer: () => void = () => {};
    // Back: both go. The table is opened again, and a note typed on the tea, before the office answers
    const left = putPicks('t16', async (d, k) => { await new Promise<void>((resolve) => { answer = resolve; }); await o.add(d, k); }, key);
    let drawn = picksOf('t16');
    const leave = watchPicks(() => { drawn = picksOf('t16'); });
    keepPicks('t16', { ...picksOf('t16'), draft: [pick('quzi')] });
    answer();
    await left;
    expect(drawn).toEqual({ draft: [pick('quzi')], sent: null });
    leave();
    forgetPicks();
    keepPicks('t16', { draft: [pick('tea')], sent: null });
    expect(drawn.draft).toEqual([pick('quzi')]);
    forgetPicks();
    expect(readFileSync(join(root, 'src/screens/staff/tables.tsx'), 'utf8')).toContain('useEffect(() => watchPicks(redraw), []);');
  });

  it('changed while a lost answer is asked about, a dish waits too; the table left, all of them go on the order after it', async () => {
    const o = office();
    keepPicks('t14', { draft: [pick('kebab')], sent: null });
    let answer: () => void = () => {};
    const sent = putPicks('t14', async (d, k) => { await new Promise<void>((resolve) => { answer = resolve; }); await o.add(d, k); }, key);
    keepPicks('t14', { ...picksOf('t14'), draft: [pick('tea', 2)] });
    // Back: what is picked by then goes too, after the first ones, and the tables are read after both
    const left = putPicks('t14', o.add, key);
    expect(left).not.toBe(sent);
    const ended = putsUnderWay();
    answer();
    await ended;
    expect(o.added).toEqual(['kebab1', 'tea2']);
    expect(picksOf('t14')).toEqual({ draft: [], sent: null });
    // more than one sending holds goes in several, each with its key
    const many = Array.from({ length: 70 }, (_, i) => pick(`d${i}`));
    keepPicks('t15', { draft: many, sent: null });
    const keys = new Set<string>();
    let added = 0;
    await putPicks('t15', async (d, k) => { keys.add(k); added += d.length; }, key);
    expect([added, keys.size > 1, picksOf('t15').draft]).toEqual([70, true, []]);
  });

  it('counts them as not sent on the tables at once, and says when they are on their order', async () => {
    const o = office();
    expect(putsUnderWay()).toBeNull();
    // nothing picked: nothing to wait for
    await putPicks('t6', o.add, key);
    expect(putsUnderWay()).toBeNull();
    keepPicks('t6', { draft: [pick('kebab'), pick('tea')], sent: null });
    expect(notSent({ id: 't6', unsent: 1 })).toBe(3);
    let answer: () => void = () => {};
    const left = putPicks('t6', async (d, k) => { await new Promise<void>((resolve) => { answer = resolve; }); await o.add(d, k); }, key);
    // the table is left and the room is on the screen: it is read again after this
    const ended = putsUnderWay();
    expect(ended).not.toBeNull();
    expect(notSent({ id: 't6', unsent: 1 })).toBe(3);
    // asked again (the table opened again and sent): it waits for the same dishes, and never goes ahead of them
    expect(putPicks('t6', o.add, key)).toBe(left);
    answer();
    await ended;
    expect(o.added).toEqual(['kebab1', 'tea1']);
    expect(notSent({ id: 't6', unsent: 3 })).toBe(3);
    expect(putsUnderWay()).toBeNull();
    // no link: still ended (never thrown), and the dishes still count as not sent
    keepPicks('t6', { draft: [pick('tea')], sent: null });
    const failed = putPicks('t6', async () => { throw new LinkError('closed'); }, key).catch(() => 'failed');
    await putsUnderWay();
    expect(await failed).toBe('failed');
    expect(notSent({ id: 't6', unsent: 0 })).toBe(1);
    forgetPicks();
  });

  it('keeps picks in the app\'s memory only: never in a file or the outbox, and gone when the phone is unpaired', () => {
    keepPicks('t5', { draft: [pick('tea')], sent: { key: 'key-9', dishes: [pick('kebab')] } });
    forgetPicks();
    expect(picksOf('t5')).toEqual({ draft: [], sent: null });
    expect(readFileSync(join(root, 'src/staff/waiter.ts'), 'utf8')).not.toMatch(/SecureStore|expo-file-system|outbox/i);
    const app = readFileSync(join(root, 'App.tsx'), 'utf8');
    const part = (from: string, to: string) => app.slice(app.indexOf(from), app.indexOf(to, app.indexOf(from)));
    const anew = part('const startAnew = useCallback', '}, []);');
    for (const step of ['forgetOffice()', 'forgetPicks()', 'cleanTemporaryFiles()', 'setMe(null)', "dispatch({ type: 'reset' })"]) expect(anew).toContain(step);
    // every list the screens share is emptied: none is left for whoever the phone is paired for next
    // (the sale's lines, customer and way of paying are one: setSale)
    const lists = part('const lists: Lists = {', '};');
    expect(lists.match(/set(Cart|Customer|SaleAs): \(\w+\) => setSale\(/g)).toHaveLength(3);
    const shared = [...new Set([...lists.replace(/set\w+: /g, '').matchAll(/set[A-Z]\w+/g)].map((m) => m[0]))];
    expect(shared.sort()).toEqual(['setArrival', 'setCount', 'setSale', 'setTransfer', 'setTransferWarehouses', 'setWarehouseId']);
    for (const set of shared) expect(anew, set).toContain(`${set}(`);
    const unpair = part('const unpair = useCallback', '}, [link, outbox, startAnew]);');
    for (const step of ['outbox.wipe()', 'wipePairing()', 'startAnew()']) expect(unpair).toContain(step);
    // the office removed the phone: the same, but what waits to be sent stays (for whoever made it)
    const removed = part("if (detail !== 'unknown_device'", '}, [detail,');
    for (const step of ['outbox.setOwner(null', 'startAnew()', 'forgetMe()']) expect(removed).toContain(step);
    expect(removed).not.toContain('wipe');
  });

  it('asks about a lost answer before the order is read again, and leaves what is still being picked', async () => {
    const o = office();
    keepPicks('t7', { draft: [pick('kebab')], sent: null });
    o.loseNext();
    await expect(putPicks('t7', o.add, key)).rejects.toThrow('link');
    keepPicks('t7', { ...picksOf('t7'), draft: [pick('tea')] });
    // no answer again: they stay out, and the order is not read
    await expect(settlePicks('t7', async () => { throw new LinkError('timeout'); })).rejects.toThrow();
    expect(picksOf('t7').sent?.dishes).toEqual([pick('kebab')]);
    await settlePicks('t7', o.add);
    expect(o.added).toEqual(['kebab1']);
    expect(picksOf('t7')).toEqual({ draft: [pick('tea')], sent: null });
    // nothing out: nothing asked
    await settlePicks('t7', async () => { throw new Error('asked'); });
    forgetPicks();
  });

  it('sent, or left, while a lost answer is being asked about: the other dishes go too, after it', async () => {
    const o = office();
    keepPicks('t10', { draft: [pick('tea')], sent: { key: 'k10', dishes: [pick('kebab')] } });
    let answer: () => void = () => {};
    const settling = settlePicks('t10', async (d, k) => { await new Promise<void>((resolve) => { answer = resolve; }); await o.add(d, k); });
    const put = putPicks('t10', o.add, key);
    // (asked twice, it is one; and the room waits for the whole of it)
    expect(putPicks('t10', o.add, key)).toBe(put);
    const ended = putsUnderWay();
    expect(o.added).toEqual([]);
    answer();
    await Promise.all([settling, put, ended]);
    expect(o.added).toEqual(['kebab1', 'tea1']);
    expect([picksOf('t10'), putsUnderWay()]).toEqual([{ draft: [], sent: null }, null]);
    // refused: nothing more goes by itself, the waiter looks at them first
    keepPicks('t10', { draft: [pick('tea')], sent: { key: 'k11', dishes: [pick('kebab')] } });
    const refusal = settlePicks('t10', async () => { throw new OfficeError(409, 'closed', null); }).catch(() => 'refused');
    await expect(putPicks('t10', o.add, key)).rejects.toThrow('closed');
    expect([await refusal, picksOf('t10').draft.map((d) => d.itemId), o.added.length]).toEqual(['refused', ['kebab', 'tea'], 2]);
    forgetPicks();
  });

  it('keeps the order as the office answered it, also when its screen has gone', () => {
    const tables = readFileSync(join(root, 'src/screens/staff/tables.tsx'), 'utf8');
    const show = tables.slice(tables.indexOf('const show = '), tables.indexOf('const put = '));
    expect(show.indexOf('keepOrder(id, order)')).toBeLessThan(show.indexOf('shown.current'));
    // every answer that is an order is kept: none is asked for and thrown away
    const asked = tables.match(/api\.rs(Add|Send|Served|RemoveLine|ChangeLine)\(/g)!;
    expect(asked).toHaveLength(6);
    expect(tables.match(/\.then\(show\)|show\(order\)|keepOrder\(id, order\)\)/g)).toHaveLength(5);
  });

  it('asks about every order\'s before the tables are read; what the office refuses is picked again', async () => {
    keepPicks('t8', { draft: [], sent: { key: 'k8', dishes: [pick('kebab')] } });
    keepPicks('t9', { draft: [pick('tea')], sent: { key: 'k9', dishes: [pick('kebab')] } });
    const asked: string[] = [];
    await settleAll(async (id, _dishes, k) => { asked.push(`${id} ${k}`); if (id === 't9') throw new OfficeError(409, 'closed', null); });
    expect(asked).toEqual(['t8 k8', 't9 k9']);
    expect(picksOf('t8')).toEqual({ draft: [], sent: null });
    expect(picksOf('t9').sent).toBeNull();
    expect(picksOf('t9').draft.map((d) => d.itemId).sort()).toEqual(['kebab', 'tea']);
    forgetPicks();
    const tables = readFileSync(join(root, 'src/screens/staff/tables.tsx'), 'utf8');
    expect(tables.indexOf('await settleAll(')).toBeLessThan(tables.indexOf('await api.rsFloor()'));
    expect(tables.indexOf('await settlePicks(id')).toBeLessThan(tables.indexOf('await api.rsOrder(id)'));
  });
});

describe('the room as read last, opened without the link', () => {
  const order = (id: string, tableId: string | null, extra: object = {}) =>
    ({ id, number: id, kind: tableId ? 'table' : 'takeaway', tableId, tableName: tableId, guests: 2, status: 'open', total: 18_000, paid: 0, unpaid: 18_000, unsent: 1, ready: 0, openedAt: '2026-12-28T08:00:00Z', billPrintedAt: null, lines: [], ...extra }) as RsOrder;
  const summary = ({ lines: _lines, ...rest }: RsOrder) => rest;
  const table = (id: string, on: RsOrder | null = null) => ({ id, name: id, seats: 4, order: on && summary(on) });
  const room = (tables: ReturnType<typeof table>[], orders: RsOrder[] = []): RsFloor => ({ available: true, areas: [{ id: 'a', name: kebab.name, family: false, tables }], orders: orders.map(summary) });

  it('shows a table opened since, and what went on an order, moved or was paid', () => {
    const [seven, away] = [order('7', 't7'), order('8', null)];
    expect(roomWith(room([table('t6'), table('t7')]), seven)).toEqual(room([table('t6'), table('t7', seven)]));
    const more = order('7', 't7', { total: 36_000 });
    expect(roomWith(room([table('t7', seven)]), more)).toEqual(room([table('t7', more)]));
    expect(roomWith(room([table('t6'), table('t7', seven)]), order('7', 't6'))).toEqual(room([table('t6', order('7', 't6')), table('t7')]));
    expect(roomWith(room([table('t7', seven)]), order('7', 't7', { status: 'closed' }))).toEqual(room([table('t7')]));
    expect(roomWith(room([]), away)).toEqual(room([], [away]));
    expect(roomWith(room([], [away]), order('8', null, { status: 'closed' }))).toEqual(room([]));
  });

  it('is put right with every answer that is an order', () => {
    const tables = readFileSync(join(root, 'src/screens/staff/tables.tsx'), 'utf8');
    expect(tables).toContain('if (whole && room) remember(FLOOR, roomWith(room, whole));');
    expect(tables).toMatch(/await api\.rsOpen\(body, openKey\.current\.key\);[\s\S]{0,60}keepOrder\(order\.id, order\);/);
    expect(tables).toMatch(/await api\.rsOrder\(id\);\s+keepOrder\(id, order\);/);
  });

  it('never calls a table free that another branch\'s guests sit at', () => {
    const tables = readFileSync(join(root, 'src/screens/staff/tables.tsx'), 'utf8');
    expect(tables).toContain('const taken = !o && tb.taken === true;');
    expect(tables).toContain('disabled={taken}');
    for (const lang of LANGS) expect(translate(lang, 'rsElsewhere')).not.toBe(translate(lang, 'rsFree'));
  });
});

describe('what the tables\' screens show', () => {
  const order = { id: 'o', number: '4' };

  it('keep the order that was read when the link drops or the office is in trouble; not when the office says no', () => {
    expect(stillShown({ data: order, error: null })).toBe(order);
    for (const error of [new LinkError('closed'), new LinkError('timeout'), new OfficeError(503, 'busy', null), new OfficeError(429, 'busy', null)]) expect(stillShown({ data: order, error }), String(error)).toBe(order);
    for (const status of [403, 404]) expect(stillShown({ data: order, error: new OfficeError(status, 'no', null) }), String(status)).toBeUndefined();
    // nothing read yet: the error with "Try again"
    expect(stillShown({ data: undefined, error: new LinkError('closed') })).toBeUndefined();
    const source = readFileSync(join(root, 'src/screens/staff/tables.tsx'), 'utf8');
    expect(source).toContain('const data = stillShown(load);');
    expect(source).toContain('const o = stillShown(load);');
    expect(source).not.toMatch(/load\.error \|\|/);
  });

  it('say "Family section" once: not beside a name that says it, as on the PC', () => {
    const area = (name: { ar: string; en: string; ku: string }, family = true) => ({ name, family });
    // the names the office gives a new room's family section are the phone's words for it
    const server = readFileSync(join(root, '../../packages/server/src/restaurant.ts'), 'utf8');
    const [, ar, en, ku] = /name: \{ ar: '([^']+)', en: '([^']+)', ku: '([^']+)' \}, family: true/.exec(server)!;
    for (const lang of LANGS) {
      const own = { ar: ar!, en: en!, ku: ku! };
      expect(areaTitle(lang, area(own))).toBe(own[lang]);
      expect(areaTitle(lang, area({ ar: 'الحديقة', en: 'Garden', ku: 'باخچە' }))).toBe(`${{ ar: 'الحديقة', en: 'Garden', ku: 'باخچە' }[lang]} · ${translate(lang, 'rsFamily')}`);
      expect(areaTitle(lang, area({ ar: 'الصالة', en: 'Hall', ku: 'هۆڵ' }, false))).toBe({ ar: 'الصالة', en: 'Hall', ku: 'هۆڵ' }[lang]);
    }
  });
});

describe('the screens', () => {
  const source = readFileSync(join(root, 'src/screens/staff/tables.tsx'), 'utf8');

  it('ask for the guests at the foot of the screen, in sight from every table, with the word beside the number', () => {
    const footer = source.slice(source.indexOf('footer={!data?.available'), source.indexOf("{load.loading ? <Skeleton rows={6} />"));
    expect(footer).toContain("t('rsOpenTable', { t: opening.name })");
    expect(footer).toContain("<Txt style={{ flex: 1 }}>{t('rsGuests')}</Txt>");
    expect(source.slice(source.indexOf("{load.loading ? <Skeleton rows={6} />"))).not.toContain("t('rsOpenTable'");
  });

  it('show what a search of the menu finds above the order, however long the order is', () => {
    expect(source.indexOf("t('rsSearchMenu')")).toBeGreaterThan(0);
    expect(source.indexOf("t('rsSearchMenu')")).toBeLessThan(source.indexOf("t('rsOnOrder')"));
    expect(source.indexOf('found.map(')).toBeLessThan(source.indexOf("t('rsOnOrder')"));
  });

  it('take "not connected" off the order once the link is back, and read the tables again after dishes left behind', () => {
    // (the tables and the order themselves are read again by useLoad: back-online.test.ts)
    expect(source).toMatch(/if \(state !== 'online'\) return;\s+setError\(\(e: unknown\) => \(e instanceof LinkError \? null : e\)\);\s+\}, \[state\]\);/);
    // what the office answered to dishes added or sent is the order: shown, should the link drop before it is read again
    expect(source).toContain('api.rsAdd(id, dishes, key).then(show)');
    expect(source).toMatch(/api\.rsSend\(o\.id\);\s+show\(order\);/);
    expect(source).toContain('void putsUnderWay()?.then(() => { if (live) load.reload(); });');
  });

  it('give a takeaway\'s number once, in its title', () => {
    expect(source).toContain('o.tableName ? `#${o.number}` : null');
    expect(source).not.toContain('subtitle={`#${o.number}');
  });

  it('say plainly when no PC prints the kitchen\'s tickets, and put picked dishes on the order when left', () => {
    const source = readFileSync(join(root, 'src/screens/staff/tables.tsx'), 'utf8');
    expect(source).toContain("setNoPrinter(printing === 'none')");
    expect(source).toContain("noPrinter ? { kind: 'warn', text: t('rsSentNoPrinter') }");
    expect(source).toMatch(/return \(\) => \{ shown\.current = false; void put\(\)/);
  });

  it('has every text of the tables in Arabic, English and Kurdish', () => {
    const source = readFileSync(join(root, 'src/screens/staff/tables.tsx'), 'utf8');
    const keys = [...new Set([...source.matchAll(/\bt\('(\w+)'/g)].map((m) => m[1]!))];
    expect(keys.length).toBeGreaterThan(20);
    for (const key of keys) for (const lang of LANGS) expect(translate(lang, key as never), `${lang} ${key}`).not.toBe(key);
  });

  it('opens the tables from home, and draws both screens', () => {
    expect(readFileSync(join(root, 'src/screens/home.tsx'), 'utf8')).toContain("{ icon: 'table', label: t('rsTables'), route: { name: 'tables' }, on: can('waiter') }");
    const app = readFileSync(join(root, 'App.tsx'), 'utf8');
    expect(app).toContain("{route.name === 'tables' && <TablesScreen />}");
    expect(app).toContain("{route.name === 'tableOrder' && <TableOrderScreen key={route.id} id={route.id} />}");
  });
});
