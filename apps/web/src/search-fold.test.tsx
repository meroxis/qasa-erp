import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { normalizeForSearch } from '@qasa/core';

// 2.0.2: every search on screen (items, customers and suppliers, accounts, the command search, the till's item search, the
// stock count sheet) folds letters with normalizeForSearch from @qasa/core, so ه, ە and ھ are one letter there too. A
// screen with a fold of its own (a lower case and a few letters) would miss them again.
const root = fileURLToPath(new URL('.', import.meta.url));
const sources = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
  const path = join(dir, f);
  if (statSync(path).isDirectory()) return f === 'node_modules' ? [] : sources(path);
  return /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) ? [path] : [];
});

// matching a bank statement's column headings, not a search
const OWN_FOLD_ALLOWED = ['bank-statement.ts'];

it('searches with the one shared fold on every screen', () => {
  const own: string[] = [];
  for (const file of sources(root)) {
    if (OWN_FOLD_ALLOWED.some((f) => file.endsWith(f))) continue;
    readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, i) => {
      // a hand-made fold of the yeh or kaf forms, or a search kept to a lower case only
      if (/replace\(\/\[[^\]]*[ىيك]/.test(line) || /\.toLowerCase\(\)\.includes\(q\)/.test(line)) own.push(`${file.slice(root.length)}:${i + 1}`);
    });
  }
  expect(own).toEqual([]);
  for (const file of ['industry/CommandPalette.tsx', 'pages/StockAdjustments.tsx', 'pos/Register.tsx', 'pages/Accounts.tsx']) {
    expect(readFileSync(join(root, file), 'utf8'), file).toContain('normalizeForSearch');
  }
  // what the command search and the count sheet now find
  expect(normalizeForSearch('ھەولێر کۆگا').includes(normalizeForSearch('هەولير'))).toBe(true);
});
