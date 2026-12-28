import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Two taps a few milliseconds apart send once (1.3: they made two draft sales, and counted a piece twice): one hook,
// used by every screen that sends something to the office.

/** Just enough of React to draw a hook again: its cells in order, and its effects after the drawing. */
const h = vi.hoisted(() => ({ cells: [] as unknown[], at: 0, effects: [] as (() => void)[] }));
vi.mock('react', () => ({
  useRef: (first: unknown) => { const i = h.at++; h.cells[i] ??= { current: first }; return h.cells[i]; },
  useState: (first: unknown) => { const i = h.at++; if (!(i in h.cells)) h.cells[i] = first; return [h.cells[i], (v: unknown) => { h.cells[i] = v; }]; },
  useEffect: (run: () => void, deps: unknown[]) => {
    const i = h.at++;
    const before = h.cells[i] as unknown[] | undefined;
    if (!before || deps.some((d, n) => !Object.is(d, before[n]))) h.effects.push(run);
    h.cells[i] = deps;
  }
}));
const { useSending } = await import('../src/use-sending');

/** The screen drawn (again): what its buttons hold until the next drawing. */
function draw<W extends string = 'send'>() {
  h.at = 0;
  const drawn = useSending<W>();
  for (const run of h.effects.splice(0)) run();
  return drawn;
}
beforeEach(() => { h.cells = []; h.effects = []; });

describe('one sending at a time', () => {
  /** an office that answers when told to, and the keys it was sent */
  function office() {
    const keys: string[] = [];
    let answer: () => void = () => {};
    let n = 0;
    return { keys, answer: () => answer(), send: () => { keys.push(`key-${++n}`); return new Promise<void>((resolve) => { answer = resolve; }); } };
  }

  it('sends once for two taps before the screen is drawn again, each of which would have had its own key', async () => {
    const o = office();
    const screen = draw();
    const first = screen.sending(o.send);
    const second = screen.sending(o.send);
    expect(o.keys).toEqual(['key-1']);
    expect(draw().busy).toBe(true);
    await second;
    // and while it is on its way
    await draw().sending(o.send);
    expect(o.keys).toEqual(['key-1']);
    o.answer();
    await first;
    expect(draw().busy).toBe(false);
  });

  it('opens again only when the screen is drawn with what was sent gone (the emptied list), never before', async () => {
    const o = office();
    const screen = draw();
    const first = screen.sending(o.send);
    o.answer();
    await first;
    // a tap on the old drawing: it still holds the list just sent
    await screen.sending(o.send);
    expect(o.keys).toEqual(['key-1']);
    void draw().sending(o.send);
    expect(o.keys).toEqual(['key-1', 'key-2']);
  });

  it('opens again after a failure and after a tap that had nothing to send', async () => {
    let tries = 0;
    await expect(draw().sending(async () => { tries++; throw new Error('link'); })).rejects.toThrow('link');
    await draw().sending(async () => { tries++; });
    await draw().sending(async () => { tries++; });
    expect(tries).toBe(3);
    expect(draw().busy).toBe(false);
  });

  it('says which of a screen\'s buttons is sending', async () => {
    const o = office();
    const pdf = draw<'pdf' | 'chat'>().sending(o.send, 'pdf');
    expect(draw<'pdf' | 'chat'>()).toMatchObject({ busy: true, doing: 'pdf' });
    await draw<'pdf' | 'chat'>().sending(o.send, 'chat');
    expect(o.keys).toHaveLength(1);
    o.answer();
    await pdf;
    expect(draw<'pdf' | 'chat'>()).toMatchObject({ busy: false, doing: null });
  });

  it('keeps a list on its way busy for the screen opened again, and opens for the next one', async () => {
    const o = office();
    const cart = () => { h.at = 0; const drawn = useSending('cart'); for (const run of h.effects.splice(0)) run(); return drawn; };
    const leave = () => { h.cells = []; h.effects = []; };
    const first = cart().sending(o.send);
    leave();
    expect(cart().busy).toBe(true);
    await cart().sending(o.send);
    expect(o.keys).toEqual(['key-1']);
    o.answer();
    await first;
    expect(cart().busy).toBe(false);
    void cart().sending(o.send);
    expect(o.keys).toEqual(['key-1', 'key-2']);
    // done while no screen of it was open: open again on the next visit
    leave();
    o.answer();
    await Promise.resolve().then(() => {}).then(() => {}).then(() => {});
    cart();
    void cart().sending(o.send);
    expect(o.keys).toEqual(['key-1', 'key-2', 'key-3']);
    // a screen without a list has a way of its own
    leave();
    expect(draw().busy).toBe(false);
  });
});

describe('every screen that sends', () => {
  const dir = join(__dirname, '..', 'src', 'screens');
  const files = readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.tsx'));
  /** what changes something at the office, or makes a file to share */
  const SENDS = /\b(?:queue|queueFor|sendAction|sharePdf)\(|\bapi\.(?:createItem|setImage|setRate|rsOpen|rsSend|rsServed|rsChangeLine|rsRemoveLine)\(/;
  const parts = files.flatMap((f) => readFileSync(join(dir, f), 'utf8').split(/^(?=(?:export )?(?:async )?function )/m)
    .map((text) => ({ name: /^(?:export )?(?:async )?function (\w+)/.exec(text)?.[1] ?? f, text })))
    .filter((p) => SENDS.test(p.text));

  it('sends through the one hook, not through a busy state of its own', () => {
    expect(parts.map((p) => p.name).sort()).toEqual([
      'ApprovalScreen', 'CartScreen', 'CollectScreen', 'CountScreen', 'ExpenseScreen', 'NewItemScreen', 'RateScreen', 'ReceiveOrderScreen',
      'ShareScreen', 'TableOrderScreen', 'TablesScreen', 'TransferScreen'
    ]);
    for (const { name, text } of parts) {
      expect(text, name).toMatch(/\bsending \} = useSending/);
      expect(text, name).toContain('=> sending(async () => {');
      expect(text, name).not.toMatch(/\bsetBusy\b/);
    }
  });

  it('holds a list that outlives its screen by name, and takes off it only what was sent', () => {
    const text = (name: string) => parts.find((p) => p.name === name)!.text;
    expect(text('CartScreen')).toContain("useSending('cart')");
    expect(text('CountScreen')).toContain("useSending('count')");
    expect(text('TransferScreen')).toContain("useSending('transfer')");
    expect(text('CartScreen')).toContain('lists.saleGone({ cart: lines, customer, saleAs }, sent.cart);');
    expect(text('CountScreen')).toContain('lists.setCount((now) => leftAfter(now, lines));');
    expect(text('TransferScreen')).toContain('lists.setTransfer((now) => stockLeftAfter(now, lines));');
  });

  it('keeps the key of a try that got no answer for the next one', () => {
    const text = (name: string) => parts.find((p) => p.name === name)!.text;
    // a new item saved again (no answer, or its picture failed) stays one item
    expect(text('NewItemScreen')).toContain('if (made.current?.what !== what) made.current = { what, key: uuidV4(), id: null };');
    expect(text('NewItemScreen')).toContain('item.id ??= (await api.createItem(input, item.key)).id;');
    expect(text('TablesScreen')).toMatch(/if \(openKey\.current\?\.what !== what\) openKey\.current = \{ what, key: uuidV4\(\) \}/);
    expect(text('RateScreen')).toContain('pending && pending.rate === rate ? pending.key : uuidV4()');
    expect(text('ApprovalScreen')).toContain('sendAction(api, keys, e, b.action, reason.trim())');
  });
});
