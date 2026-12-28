import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { unlessChosen } from '../src/lists';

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
  expect(read('staff/expense.tsx')).toContain('if (typed.current === amount) setCategory(unlessChosen(category, null));');
  expect(read('staff/receive.tsx')).toMatch(/if \(waited\.current && !queued\) \{\s+load\.reload\(\);\s+if \(message\?\.kind === 'info'\) setMessage\(null\);/);
});

it('what the office refused after the next one was begun waits apart, on every page where the next one takes its place', () => {
  expect(readFileSync(join(import.meta.dirname, '../App.tsx'), 'utf8')).toContain('if (!apart?.()) await outbox.remove(item.id);');
  for (const file of ['sell.tsx', 'customers.tsx', 'staff/expense.tsx', 'staff/transfer.tsx']) {
    expect(read(file), file).toMatch(/\(kept = /);
    expect(read(file), file).toMatch(/if \(kept\) (cleared\(\)|lists\.\w+\()/);
    expect(read(file), file).toContain("t('refusedApart', {");
  }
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
