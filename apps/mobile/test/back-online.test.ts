import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// 1.3: a page opened while the link was down went on saying "Not connected" after it was back, until "Try again".

/** Just enough of React to draw a hook again: its cells in order, and its effects after the drawing. */
const h = vi.hoisted(() => ({ cells: [] as unknown[], at: 0, effects: [] as (() => void)[], state: 'online' }));
vi.mock('react', () => ({
  useRef: (first: unknown) => { const i = h.at++; h.cells[i] ??= { current: first }; return h.cells[i]; },
  useState: (first: unknown) => {
    const i = h.at++;
    if (!(i in h.cells)) h.cells[i] = first;
    return [h.cells[i], (v: unknown) => { h.cells[i] = typeof v === 'function' ? (v as (now: unknown) => unknown)(h.cells[i]) : v; }];
  },
  useEffect: (run: () => void, deps: unknown[]) => {
    const i = h.at++;
    const before = h.cells[i] as unknown[] | undefined;
    if (!before || deps.some((d, n) => !Object.is(d, before[n]))) h.effects.push(run);
    h.cells[i] = deps;
  }
}));
vi.mock('../src/ui', () => ({ useApp: () => ({ state: h.state }) }));
const { useLoad } = await import('../src/use-load');
const { LinkError } = await import('../src/link');

/** The screen drawn until nothing changes any more, with what it asked for answered. */
async function draw<T>(load: () => Promise<T>) {
  let drawn = useLoad(load, []);
  for (let i = 0; i < 5; i++) {
    for (const run of h.effects.splice(0)) run();
    await new Promise((done) => setTimeout(done, 0));
    h.at = 0;
    drawn = useLoad(load, []);
  }
  return drawn;
}
beforeEach(() => { Object.assign(h, { cells: [], at: 0, effects: [], state: 'online' }); });

it('a page that reads itself again every ten seconds stays in sight, also with the reload of its first drawing', async () => {
  // (the tables turned into the grey loading page every ten seconds, with whatever was being typed)
  const load = async () => 'the tables';
  const first = useLoad(load, []);
  h.at = 0;
  await draw(load);
  first.reload();
  h.at = 0;
  expect(useLoad(load, [])).toMatchObject({ data: 'the tables', loading: false, refreshing: true });
});

describe('a page opened without the link', () => {
  it('reads what it couldn\'t as soon as the link is back, once', async () => {
    let asked = 0;
    const load = async () => { asked++; if (h.state !== 'online') throw new Error('closed'); return 'the safes'; };
    h.state = 'offline';
    expect(await draw(load)).toMatchObject({ data: undefined, loading: false, error: new Error('closed') });
    h.state = 'connecting'; h.at = 0;
    await draw(load);
    expect(asked).toBe(1);
    h.state = 'online'; h.at = 0;
    expect(await draw(load)).toMatchObject({ data: 'the safes', error: null, refreshing: false });
    expect(asked).toBe(2);
  });

  it('leaves alone what was read, and what the office itself refuses', async () => {
    let asked = 0;
    let refuse = false;
    const load = async () => { asked++; if (refuse) throw new Error('forbidden'); return 'read'; };
    await draw(load);
    for (const state of ['offline', 'online']) { h.state = state; h.at = 0; await draw(load); }
    expect(asked).toBe(1);
    Object.assign(h, { cells: [], at: 0, effects: [] });
    refuse = true;
    expect((await draw(load)).error).toEqual(new Error('forbidden'));
    // once at first, and once for every time the link comes back: never on and on
    expect(asked).toBe(2);
    for (const state of ['offline', 'online']) { h.state = state; h.at = 0; await draw(load); }
    expect(asked).toBe(3);
  });

  it('asks twice, not for ever, for what takes longer than the link waits (each time the link itself is cut)', async () => {
    let asked = 0;
    const load = async () => { asked++; throw new LinkError('timeout'); };
    const cut = async () => { for (const state of ['offline', 'online']) { h.state = state; h.at = 0; await draw(load); } };
    await draw(load);
    for (let i = 0; i < 4; i++) await cut();
    expect(asked).toBe(2);
    // "Try again" is a new start
    h.at = 0;
    useLoad(load, []).reload();
    h.at = 0;
    // (and seen to be asked for: "Try again" that shows nothing is tapped again and again)
    expect(useLoad(load, [])).toMatchObject({ loading: true, refreshing: false });
    h.at = 0;
    await draw(load);
    for (let i = 0; i < 4; i++) await cut();
    expect(asked).toBe(4);
    // the office not found from another network is no slow answer
    Object.assign(h, { cells: [], at: 0, effects: [], state: 'offline' });
    asked = 0;
    await draw(load);
    for (let i = 0; i < 4; i++) await cut();
    expect(asked).toBe(3);
    expect(readFileSync(join(import.meta.dirname, '../src/screens/owner/approvals.tsx'), 'utf8')).toContain("<ErrorState text={t('aprPhotoFailed')} onRetry={photo.reload} />");
  });

  it('is no exception: a search that got no answer is made again too', () => {
    const screens = join(import.meta.dirname, '../src/screens');
    const files = readdirSync(screens, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx'));
    // every page that searches the office by itself while something is typed
    const searching = files.filter((f) => /api\.(items|customers)\((q|text)/.test(readFileSync(join(screens, f), 'utf8')));
    expect(searching.length).toBeGreaterThanOrEqual(3);
    for (const file of searching) expect(readFileSync(join(screens, file), 'utf8'), file).toMatch(/const again = useBackOnline\([\s\S]*, again\]\);/);
  });
});
