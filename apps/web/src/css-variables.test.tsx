import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Every colour, size or font variable the app reads is one it defines. A variable that is never defined makes the
// whole declaration void: a background becomes see-through (the business type screen over the dashboard,
// 2.0.0-beta.4: var(--bg)), a colour falls back to the parent's. With a fallback the fallback always shows, in the dark
// theme too (the price checker's light page under light text, 2.0.1): it is a mistake as well, unless listed here.
const FALLBACK_ONLY: readonly string[] = [];

// a path Windows reads too (URL.pathname gives /D:/... there)
const here = fileURLToPath(new URL('.', import.meta.url));
const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : files(path);
  return /\.(css|tsx?)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
});

describe('CSS variables', () => {
  it('reads none that is never defined, with or without a fallback', () => {
    const all = files(here).map((path) => ({ path, text: readFileSync(path, 'utf8') }));
    const defined = new Set<string>();
    for (const { text } of all) {
      for (const m of text.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)) defined.add(m[1]!);
      for (const m of text.matchAll(/setProperty\(\s*'(--[a-zA-Z0-9-]+)'/g)) defined.add(m[1]!);
      for (const m of text.matchAll(/'(--[a-zA-Z0-9-]+)'\s*:/g)) defined.add(m[1]!);
    }
    const missing: string[] = [];
    for (const { path, text } of all) {
      for (const m of text.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)\s*[,)]/g)) {
        if (!defined.has(m[1]!) && !FALLBACK_ONLY.includes(m[1]!)) missing.push(`${m[1]} in ${path.slice(here.length)}:${text.slice(0, m.index).split('\n').length}`);
      }
    }
    expect(missing).toEqual([]);
    // the first screen of a new company covers what is under it
    expect(readFileSync(join(here, 'styles.css'), 'utf8')).toContain('.biz-screen { position: fixed; inset: 0; z-index: 90; overflow: auto; background: var(--mica); background-color: var(--mica-base);');
  });
});

// "pad" on a line or a block is the card's padding, given by one rule for what stands directly in a card: before 2.1 only
// the card itself had one, and "no visits yet" and the like stood against the card's edge.
describe('the padding of what stands in a card', () => {
  const lines = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n').split('\n');
  const css = readFileSync(join(here, 'styles.css'), 'utf8').replace(/\r\n/g, '\n');

  it('is one rule, which a card\u2019s head and a card in a card do not take, and paper prints without it', () => {
    const rule = '.card > .pad:not(.card, .card-head)';
    expect(css).toContain(`\n${rule} { padding: var(--sp-3) var(--card-pad-x) var(--card-pad-y); }`);
    const print = /\n@media print \{\n {2}@page \{ size: A4;([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
    // the same selector: a shorter one would lose to the rule above
    expect(print).toContain(`  ${rule} { padding: 0; }`);
    expect(css.indexOf(`  ${rule} { padding: 0; }`)).toBeGreaterThan(css.indexOf(`\n${rule} {`));
  });

  it('is asked for only directly in a card', () => {
    // drawn by a component of its own, which its page puts in a card
    const DRAWN_IN_A_CARD = ['pages/Solar.tsx: if (!visits.length) return <div className="pad muted small">\u2014</div>;'];
    const asks = (text: string) => [...text.matchAll(/className="([^"]*)"/g)].find((m) => {
      const names = m[1]!.split(' ');
      return names.includes('pad') && !names.includes('card') && !names.includes('card-head');
    });
    const indent = (text: string) => text.length - text.trimStart().length;
    const loose: string[] = [];
    let found = 0;
    for (const path of files(here).filter((p) => p.endsWith('.tsx'))) {
      const all = lines(path);
      all.forEach((line, i) => {
        const at = asks(line);
        if (!at) return;
        found++;
        // the element it stands in: one still open earlier on the line, or the nearest line above that is indented less and opens one
        let holder = line.slice(0, at.index).split('<').slice(0, -1).join('<').replace(/<\w+[^<]*\/>/g, '');
        let level = indent(line);
        for (let j = i - 1; !/<\w/.test(holder) && j >= 0 && level > 0; j--) {
          if (!all[j]!.trim() || indent(all[j]!) >= level) continue;
          level = indent(all[j]!);
          holder = all[j]!;
        }
        const says = `${path.slice(here.length).replace(/\\/g, '/')}: ${line.trim()}`;
        if (!/<\w+ className="card[ "]/.test(holder) && !DRAWN_IN_A_CARD.includes(says)) loose.push(says);
      });
    }
    expect(loose).toEqual([]);
    expect(found).toBeGreaterThanOrEqual(19);
    expect(readFileSync(join(here, 'pages/Solar.tsx'), 'utf8')).toMatch(/<div className="card">(?:(?!<\/div>)[\s\S])*<VisitsTable /);
  });
});
