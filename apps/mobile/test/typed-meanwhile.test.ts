import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { afterSale, NEW_SALE, newSaleFor, nextBegun, NO_SALE, saleEmptied, takeUp, unlessChosen, type Sale } from '../src/lists';

// 1.3: an expense typed while the last one was still on its way was wiped when that one was answered

const read = (file: string) => readFileSync(join(import.meta.dirname, '../src/screens', file), 'utf8');

it('the keyboard goes with the tap, never while something else is being typed when the answer comes', () => {
  for (const [file, sending] of [['staff/expense.tsx', "await queueFor('expense'"], ['customers.tsx', "await queue('receipt'"], ['owner/rate.tsx', 'await api.setRate(']] as const) {
    const text = read(file);
    expect(text.match(/Keyboard\.dismiss\(\)/g), file).toHaveLength(1);
    expect(text.indexOf('Keyboard.dismiss()'), file).toBeLessThan(text.indexOf(sending));
  }
});

it('an expense of the same kind begun meanwhile keeps its kind, and an arrival that has gone is no longer said to wait', () => {
  expect(read('staff/expense.tsx')).toContain('if (!begun()) setCategory(unlessChosen(category, null));');
  expect(read('staff/receive.tsx')).toMatch(/if \(waited\.current && !queued\) \{\s+load\.reload\(\);\s+if \(message\?\.kind === 'info'\) setMessage\(null\);/);
});

it('what the office refused after the next one was begun waits apart, on every page where the next one takes its place', () => {
  expect(readFileSync(join(import.meta.dirname, '../App.tsx'), 'utf8')).toContain('if (!apart?.()) await outbox.remove(item.id);');
  for (const file of ['sell.tsx', 'customers.tsx', 'staff/expense.tsx', 'staff/transfer.tsx']) {
    expect(read(file), file).toMatch(/\(kept = /);
    expect(read(file), file).toMatch(/if \(kept\) (cleared\(\)|lists\.\w+\()/);
    expect(read(file), file).toContain("t('refusedApart', {");
  }
  // a form goes with its page: left while it was on its way, what was refused is kept too
  for (const file of ['customers.tsx', 'staff/expense.tsx']) expect(read(file), file).toContain('(kept = !shown.current || begun())');
  expect(read('customers.tsx')).toContain('useNextBegun(amount, note, currency)');
  expect(read('staff/expense.tsx')).toContain('useNextBegun(category, amount, note, currency, photo, cash, back)');
});

it('the next sale is begun by another item, customer or way of paying, not by choosing the same ones again', () => {
  const las = { id: 'c-1', name: 'Las' } as unknown as Sale['customer'];
  const sent: Sale = { cart: [], customer: las, saleAs: NEW_SALE };
  expect(nextBegun(sent, sent)).toBe(false);
  expect(nextBegun({ ...sent, customer: { ...las! }, saleAs: { ...NEW_SALE } }, sent)).toBe(false);
  expect(nextBegun({ ...sent, customer: null }, sent)).toBe(true);
  expect(nextBegun({ ...sent, saleAs: { mode: 'sale', payment: 'credit' } }, sent)).toBe(true);
  expect(nextBegun({ ...sent, saleAs: { mode: 'order', payment: 'cash' } }, sent)).toBe(true);
});

it('what is left of a sale in two currencies keeps its customer, and is never put on the next one\'s invoice', () => {
  const who = (id: string, name: string) => ({ id, name } as unknown as NonNullable<Sale['customer']>);
  const line = (id: string, qty = 1) => ({ item: { id }, qty } as unknown as Sale['cart'][number]);
  const [las, raz] = [who('c-1', 'Las'), who('c-2', 'Raz')];
  const credit = { mode: 'sale', payment: 'credit' } as const;
  const [tikka, tray, dolma] = [line('tikka'), line('tray'), line('dolma')];
  const whole = [tray, tikka];
  const gone: Sale = { cart: [tikka], customer: las, saleAs: credit };
  const waits = { cart: [tray], customer: las, saleAs: credit };
  // nothing begun yet: they wait apart all the same. The customer list may be open at that moment, and whoever is tapped
  // next would get them
  const alone = afterSale({ cart: whole, customer: las, saleAs: credit }, gone, whole);
  expect(alone).toMatchObject({ cart: [], customer: null, rest: [waits] });
  expect({ ...alone, customer: raz }).toMatchObject({ cart: [], customer: raz, rest: [waits] });
  // how the next one is paid, tapped meanwhile, isn't theirs
  expect(afterSale({ cart: whole, customer: las, saleAs: { ...NEW_SALE } }, gone, whole).rest).toEqual([waits]);
  const next = afterSale({ cart: [dolma, ...whole], customer: raz, saleAs: credit }, gone, whole);
  expect(next).toEqual({ cart: [dolma], customer: raz, saleAs: credit, rest: [waits] });
  // another of the same item scanned for the next one: one each
  expect(afterSale({ cart: [line('tray', 2), tikka], customer: raz, saleAs: credit }, gone, whole)).toMatchObject({ cart: [{ item: { id: 'tray' }, qty: 1 }], customer: raz, rest: [waits] });
  // only the next customer chosen
  expect(afterSale({ cart: whole, customer: raz, saleAs: credit }, gone, whole)).toEqual({ cart: [], customer: raz, saleAs: credit, rest: [waits] });
  // that one sent, or emptied (the bin tapped twice): what waited still waits
  expect(afterSale(next, { cart: [dolma], customer: raz, saleAs: credit }, next.cart)).toMatchObject({ cart: [], customer: null, rest: [waits] });
  expect(saleEmptied(saleEmptied(next))).toEqual({ ...NO_SALE, rest: [waits] });
  expect(saleEmptied({ cart: [dolma], customer: raz, saleAs: credit })).toEqual(NO_SALE);
  // opened: the other one waits, nothing is lost, and "Open" tapped twice doesn't make two of it
  const opened = takeUp(next, next.rest![0]!);
  expect(opened).toEqual({ ...waits, rest: [{ cart: [dolma], customer: raz, saleAs: credit }] });
  expect(takeUp(opened, next.rest![0]!)).toBe(opened);
  expect(takeUp({ ...NO_SALE, rest: next.rest! }, next.rest![0]!)).toEqual(waits);
  // refused with the Sell page closed (a customer is being chosen for the next one): all of it waits
  const refused = afterSale({ cart: whole, customer: las, saleAs: credit }, { cart: [], customer: las, saleAs: credit }, whole);
  expect(refused).toMatchObject({ cart: [], customer: null, rest: [{ cart: whole, customer: las, saleAs: credit }] });
  expect(afterSale({ cart: [dolma, ...whole], customer: raz, saleAs: credit }, { cart: [], customer: las, saleAs: credit }, whole))
    .toEqual({ cart: [dolma], customer: raz, saleAs: credit, rest: [{ cart: whole, customer: las, saleAs: credit }] });
  expect(read('sell.tsx')).toContain('else if (!shown.current) lists.saleGone({ cart: [], customer, saleAs }, sent.cart);');
  // "New sale" on the page of Raz while Las's isn't sent yet
  expect(newSaleFor({ cart: [tray], customer: las, saleAs: credit }, raz)).toEqual({ cart: [], customer: raz, saleAs: NEW_SALE, rest: [waits] });
  expect(newSaleFor({ cart: [tray], customer: null, saleAs: NEW_SALE }, raz)).toEqual({ cart: [tray], customer: raz, saleAs: NEW_SALE });
  expect(newSaleFor({ cart: [tray], customer: las, saleAs: credit }, { ...las })).toEqual(waits);
  expect(read('customers.tsx')).toContain('if (onItsWay) lists.setCustomer(c); else lists.newSaleFor(c);');
  // while the last of them is on its way a third is begun: all three stay apart
  expect(afterSale({ ...next, cart: [line('tea'), dolma], customer: null }, { cart: [dolma], customer: raz, saleAs: credit }, [dolma])).toEqual({ cart: [line('tea')], customer: null, saleAs: credit, rest: [waits] });
  // not while a sale is on its way: it would be waiting and sent
  expect(read('sell.tsx')).toContain("action={busy ? undefined : { label: t('rsOpen')");
});

it('nothing is taken off a list on its way: picked anew for the next one, it would be taken for what was sent', () => {
  expect(read('sell.tsx')).toContain("right={lists.cart.length && !busy ? <IconButton icon=\"trash\"");
  expect(read('sell.tsx')).toContain('{!busy && <IconButton icon="trash"');
  expect(read('items.tsx')).toContain('right={busy ? undefined : <IconButton icon="trash"');
  expect(read('staff/transfer.tsx')).toContain('fixed={busy}');
});

it('what is typed for the next one stays when the last one is answered', () => {
  expect(unlessChosen('2100', '')('2100')).toBe('');
  expect(unlessChosen('2100', '')('5000')).toBe('5000');
  for (const [file, fields] of [['staff/expense.tsx', ['amount', 'note', 'photo', 'category']], ['customers.tsx', ['amount', 'note']], ['owner/rate.tsx', ['text', 'source']]] as const) {
    for (const name of fields) expect(read(file), `${file} ${name}`).toMatch(new RegExp(`set${name[0]!.toUpperCase()}${name.slice(1)}\\(unlessChosen\\(${name}, (''|null)\\)\\);`));
  }
});
