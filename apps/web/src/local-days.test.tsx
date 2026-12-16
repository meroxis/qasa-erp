import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { errorMessages } from './components.tsx';
import { ApiError } from './api.ts';
import { makeI18n } from './i18n.ts';

// 2.0.1: a moment is kept in UTC. Its first ten characters are the UTC day, which in Iraq is yesterday until 3 am: the
// screen shows localDay(moment) instead.

const here = fileURLToPath(new URL('.', import.meta.url));
const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
});

it('never cuts the day out of a moment', () => {
  const cut = files(here).flatMap((path) => readFileSync(path, 'utf8').split('\n')
    .filter((line) => /(\.(\w+At|at|since|lastChecked|lastSent))\.slice\(0, ?10\)/.test(line)).map((line) => `${path.slice(here.length)}: ${line.trim().slice(0, 120)}`));
  expect(cut).toEqual([]);
});

it('names a delivery or wholesale order that holds an item back, in the three languages', () => {
  const error = new ApiError(409, 'item_on_open_document', { drafts: [{ type: 'delivery_order', id: 'a', number: 'DLV-2026-0003', date: '2026-12-16' }, { type: 'ws_order', id: 'b', number: 'SO-2026-00001', date: '2026-12-16' }] });
  const text = (lang: 'ar' | 'en' | 'ku') => errorMessages(error, makeI18n(lang, 'western', () => {}, () => {}))[1]!;
  expect(text('en')).toBe('Open documents: delivery order DLV-2026-0003, wholesale order SO-2026-00001');
  expect(text('ar')).toContain('طلب توصيل DLV-2026-0003');
  expect(text('ar')).toContain('طلبية جملة SO-2026-00001');
  expect(text('ku')).toContain('داواکاریی گەیاندن DLV-2026-0003');
});
