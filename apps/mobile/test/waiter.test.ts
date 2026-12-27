import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { featuresOf, needsNewerOffice, BUSINESS_FEATURES, type Me } from '../src/roles';
import { LANGS, translate } from '../src/i18n';
import { OfficeError } from '../src/answers';
import { addDish, dishesBody, forgetPicks, keepPicks, lineState, minutesSince, picksOf, putPicks, setDishCount, type DishDraft } from '../src/staff/waiter';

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

  it('takes a dish picked while the others are on their way, and is sent by one hand at a time', async () => {
    const o = office();
    keepPicks('t4', { draft: [pick('kebab')], sent: null });
    const first = putPicks('t4', async (d, k) => { if (!o.added.length) keepPicks('t4', { ...picksOf('t4'), draft: [pick('tea')] }); await o.add(d, k); }, key);
    await Promise.all([first, putPicks('t4', o.add, key)]);
    expect(o.added).toEqual(['kebab1', 'tea1']);
  });

  it('keeps picks in the app\'s memory only: never in a file or the outbox, and gone when the phone is unpaired', () => {
    keepPicks('t5', { draft: [pick('tea')], sent: { key: 'key-9', dishes: [pick('kebab')] } });
    forgetPicks();
    expect(picksOf('t5')).toEqual({ draft: [], sent: null });
    expect(readFileSync(join(root, 'src/staff/waiter.ts'), 'utf8')).not.toMatch(/SecureStore|expo-file-system|outbox/i);
    const app = readFileSync(join(root, 'App.tsx'), 'utf8');
    const unpair = app.slice(app.indexOf('const unpair = useCallback'), app.indexOf('}, [link, outbox]);'));
    for (const step of ['outbox.wipe()', 'forgetOffice()', 'forgetPicks()', 'cleanTemporaryFiles()', 'wipePairing()']) expect(unpair).toContain(step);
  });
});

describe('the screens', () => {
  it('say plainly when no PC prints the kitchen\'s tickets, and put picked dishes on the order when left', () => {
    const source = readFileSync(join(root, 'src/screens/staff/tables.tsx'), 'utf8');
    expect(source).toContain("setNoPrinter(printing === 'none')");
    expect(source).toContain("<Banner kind=\"warn\" text={t('rsSentNoPrinter')} />");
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
