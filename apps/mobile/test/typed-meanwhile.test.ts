import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { unlessChosen } from '../src/lists';

// 1.3: an expense typed while the last one was still on its way was wiped when that one was answered

it('what is typed for the next one stays when the last one is answered', () => {
  expect(unlessChosen('2100', '')('2100')).toBe('');
  expect(unlessChosen('2100', '')('5000')).toBe('5000');
  const read = (file: string) => readFileSync(join(import.meta.dirname, '../src/screens', file), 'utf8');
  for (const [file, fields] of [['staff/expense.tsx', ['amount', 'note', 'photo', 'category']], ['customers.tsx', ['amount', 'note']], ['owner/rate.tsx', ['text', 'source']]] as const) {
    for (const name of fields) expect(read(file), `${file} ${name}`).toMatch(new RegExp(`set${name[0]!.toUpperCase()}${name.slice(1)}\\(unlessChosen\\(${name}, (''|null)\\)\\);`));
  }
});
