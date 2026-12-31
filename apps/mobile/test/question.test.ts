import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Asker, type Question } from '../src/question';

// 1.3: the app's own question box (confirm.tsx) in place of Android's, which followed the phone's language and theme
const Q = (title: string): Question => ({ title, text: 'text', yes: 'Yes', no: 'No', tone: 'plain' });
function hosted() {
  const asker = new Asker();
  const box: { shown: Question | null } = { shown: null };
  const leave = asker.host((q) => { box.shown = q; });
  return { asker, box, leave };
}

describe('a question to the person', () => {
  it('is shown, answered once, and taken away', async () => {
    const { asker, box } = hosted();
    for (const yes of [true, false]) {
      const q = Q('delete');
      const answer = asker.ask(q);
      expect(box.shown).toBe(q);
      asker.answer(q, yes);
      expect(box.shown).toBeNull();
      // the second of two quick taps, whichever button
      asker.answer(q, !yes);
      expect(await answer).toBe(yes);
    }
  });

  it('its place takes the second of two quick taps: nothing under the box is tapped with it', () => {
    const host = readFileSync(join(__dirname, '../src/confirm.tsx'), 'utf8');
    expect(Number(/const SETTLE_MS = (\d+);/.exec(host)![1])).toBeGreaterThanOrEqual(350);
    expect(host).toContain('if (!q) timer.current = setTimeout(() => setSettling(false), SETTLE_MS);');
    expect(host).toMatch(/if \(!question\) return settling \? <Modal visible transparent animationType="none"/);
    // and a list on its way isn't changed any more
    expect(readFileSync(join(__dirname, '../src/screens/staff/transfer.tsx'), 'utf8')).toContain('<StockLineRow key={l.item.id} line={l} fixed={busy}');
  });

  it('is one at a time: asked while another is open it is a no, and the open one stays', async () => {
    const { asker, box } = hosted();
    const first = Q('first');
    const answer = asker.ask(first);
    expect(await asker.ask(Q('second'))).toBe(false);
    expect(box.shown).toBe(first);
    asker.answer(first, true);
    expect(await answer).toBe(true);
  });

  it('a late tap on an answered question doesn\'t answer the next one', async () => {
    const { asker, box } = hosted();
    const first = Q('first');
    void asker.ask(first);
    asker.answer(first, false);
    const second = Q('second');
    const answer = asker.ask(second);
    asker.answer(first, true);
    expect(box.shown).toBe(second);
    asker.answer(second, false);
    expect(await answer).toBe(false);
  });

  it('is a no when what it was about is gone (the phone answers for another company)', async () => {
    const { asker, box } = hosted();
    asker.drop();
    const answer = asker.ask(Q('move the stock'));
    asker.drop();
    expect([await answer, box.shown]).toEqual([false, null]);
    const next = Q('next');
    const later = asker.ask(next);
    asker.answer(next, true);
    expect(await later).toBe(true);
    const app = readFileSync(join(__dirname, '../App.tsx'), 'utf8');
    expect(app.slice(app.indexOf('const startAnew = '), app.indexOf('}, []);', app.indexOf('const startAnew = ')))).toContain('dropQuestion()');
  });

  it('is a no when nobody can show it, or its box is taken away while it is open', async () => {
    expect(await new Asker().ask(Q('no host'))).toBe(false);
    const { asker, box, leave } = hosted();
    const answer = asker.ask(Q('open'));
    leave();
    expect(await answer).toBe(false);
    expect(box.shown).toBeNull();
    expect(await asker.ask(Q('after'))).toBe(false);
  });

  it('goes to the newest box, and the old one leaving doesn\'t take that away', async () => {
    const { asker, box, leave } = hosted();
    const old = asker.ask(Q('old'));
    let shown: Question | null = null;
    asker.host((q) => { shown = q; });
    expect(await old).toBe(false);
    leave();
    const q = Q('new');
    const answer = asker.ask(q);
    expect(shown).toBe(q);
    expect(box.shown).toBeNull();
    asker.answer(q, true);
    expect(await answer).toBe(true);
  });
});

describe('the question box', () => {
  const src = join(__dirname, '../src');
  const box = readFileSync(join(src, 'confirm.tsx'), 'utf8');
  it('takes Back, a tap beside it and Cancel as a no, and follows the app\'s direction', () => {
    expect(box).toContain('onRequestClose={() => say(false)}');
    expect(box).toMatch(/<Pressable onPress=\{\(\) => say\(false\)\}/);
    expect(box).toMatch(/label=\{question\.no\} onPress=\{\(\) => say\(false\)\}/);
    expect(box.match(/say\(true\)/g)).toHaveLength(1);
    expect(box).toContain("direction: rtl ? 'rtl' : 'ltr'");
    expect(box).toMatch(/accessibilityViewIsModal/);
  });
  it('is what the lock screen and the owner\'s screens ask with', () => {
    const files = ['screens/lock.tsx', ...readdirSync(join(src, 'screens/owner')).map((f) => `screens/owner/${f}`)];
    for (const f of files) {
      const text = readFileSync(join(src, f), 'utf8');
      expect(text, f).not.toMatch(/\bAlert\b/);
      if (/\bconfirm\(/.test(text)) expect(text, f).toMatch(/import \{ confirm \} from '(\.\.\/)+confirm';/);
    }
  });
});
