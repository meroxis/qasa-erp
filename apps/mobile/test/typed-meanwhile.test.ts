import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { NEW_SALE, nextBegun, unlessChosen, type Sale } from '../src/lists';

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
