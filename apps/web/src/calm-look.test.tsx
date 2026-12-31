import { readdirSync, readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Icon, ICON_NAMES } from './components.tsx';
import { NAV, pageTone, pathTone } from './nav.ts';
import { pressOnEnter, PRESS_MS } from './press.ts';
import { GROUP_TONES, groupTone, ICON_TONES, type Tone } from './tones.ts';

// The calm look: quiet grey buttons, one green main action, icons in a soft tone by what they mean, and an answer to
// every press.
const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const TONES: Tone[] = ['green', 'blue', 'teal', 'red', 'amber', 'orange', 'violet', 'rose', 'grey'];

describe('the tone of an icon', () => {
  it('every icon has one, but for the arrows that only point', () => {
    const quiet = new Set(['chevron', 'chevronDown']);
    expect(ICON_NAMES.filter((n) => !ICON_TONES[n] && !quiet.has(n))).toEqual([]);
    expect(Object.keys(ICON_TONES).filter((n) => !ICON_NAMES.includes(n))).toEqual([]);
    for (const tone of Object.values(ICON_TONES)) expect(TONES).toContain(tone);
  });

  it('says what the button does: add and confirm, change, take out, remove and return, pay, set', () => {
    expect([ICON_TONES.plus, ICON_TONES.check]).toEqual(['green', 'green']);
    expect(ICON_TONES.edit).toBe('blue');
    expect([ICON_TONES.printer, ICON_TONES.download, ICON_TONES.upload]).toEqual(['teal', 'teal', 'teal']);
    expect(ICON_TONES.wallet).toBe('amber');
    expect([ICON_TONES.rows, ICON_TONES.sliders, ICON_TONES.gear]).toEqual(['violet', 'violet', 'violet']);
    // red is for removing and returning, and for nothing else
    expect(Object.keys(ICON_TONES).filter((n) => ICON_TONES[n] === 'red').sort()).toEqual(['trash', 'undo', 'x']);
  });

  it('is on the icon itself, and a button may say another one', () => {
    expect(renderToStaticMarkup(<Icon name="plus" />)).toContain('data-tone="green"');
    expect(renderToStaticMarkup(<Icon name="plus" tone="amber" />)).toContain('data-tone="amber"');
    expect(renderToStaticMarkup(<Icon name="chevron" />)).not.toContain('data-tone');
  });

  it('is the menu group’s in the menu, on Home and in the search', () => {
    // every group of the menu has its tone, and no group is red
    for (const g of NAV) expect(Object.keys(GROUP_TONES), g.group).toContain(g.group);
    expect(Object.values(GROUP_TONES)).not.toContain('red');
    expect([groupTone('gSales'), groupTone('gPurchases'), groupTone('gStock'), groupTone('gAccounting'), groupTone('gPeople'), groupTone('gReports'), groupTone('gSystem'), groupTone('gOverview')])
      .toEqual(['green', 'orange', 'amber', 'violet', 'rose', 'teal', 'grey', 'blue']);
    expect(pageTone('customers')).toBe('green');
    expect(pageTone('suppliers')).toBe('orange');
    expect(pageTone('no such page')).toBe('grey');
    expect(pathTone('items')).toBe('amber');
    expect(pathTone('no-such-page')).toBeUndefined();
    // the figures at the top of Home
    const home = readFileSync(new URL('./pages/Home.tsx', import.meta.url), 'utf8');
    expect(home).toContain('<span className="ico" data-tone={tile.tone}><Icon name={tile.icon} size={18} tone={tile.tone} /></span>');
    expect(home).toContain('data-tone={groupTone(s.group)}');
  });
});

/* ---------- colours ---------- */
type Rgb = [number, number, number];
const hex = (v: string): Rgb => { const n = Number.parseInt(v.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
/** a% of one colour over another: what color-mix(in srgb, a N%, b) gives for two solid colours */
const mix = (a: Rgb, share: number, b: Rgb): Rgb => [0, 1, 2].map((i) => a[i]! * share + b[i]! * (1 - share)) as Rgb;
const lum = (c: Rgb) => { const [r, g, b] = c.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }) as Rgb; return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a: Rgb, b: Rgb) => { const [x, y] = [lum(a), lum(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

const block = (from: string) => { const at = css.indexOf(from); return css.slice(at, at + css.slice(at + 1).search(/\n *\}/)); };
const light = block('\n:root, .cd {\n  color-scheme: light;');
const dark = [block(":root[data-theme='dark'] {"), block(":root:not([data-theme='light']) {")];
const token = (from: string, name: string) => new RegExp(`--${name}: (#[0-9A-Fa-f]{6});`).exec(from)?.[1] ?? '';

describe('the colours', () => {
  const names = ['btn-bg', 'btn-stroke', 'badge', 'on-badge', 'go', 'go-hover', 'go-press', 'go-edge', 'on-go', ...TONES.map((t) => `tone-${t}`)];

  it('are set for light and for both ways to dark, and the two dark ones are the same', () => {
    for (const n of names) {
      expect(token(light, n), `light --${n}`).toMatch(/^#/);
      expect(token(dark[0]!, n), `dark --${n}`).toMatch(/^#/);
      expect(token(dark[1]!, n), `dark by the system --${n}`).toBe(token(dark[0]!, n));
    }
  });

  it.each([['light', light], ['dark', dark[0]!]])('%s: text reads at 4.5:1 and icons at 3:1, at rest, pointed at and pressed', (_, from) => {
    const c = (n: string) => hex(token(from, n));
    const [button, surface, ink] = [c('btn-bg'), c('surface'), c('ink')];
    for (const state of ['go', 'go-hover', 'go-press']) expect(contrast(c('on-go'), c(state)), state).toBeGreaterThanOrEqual(4.5);
    expect(contrast(ink, button)).toBeGreaterThanOrEqual(7);
    // the count on a till tile; the till's total box and an item's initials (5% and 7% of the text's colour)
    expect(contrast(c('on-badge'), c('badge'))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c('ink-2'), mix(ink, 0.05, surface))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c('ink-2'), mix(ink, 0.07, surface))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c('accent-soft-ink'), c('accent-soft'))).toBeGreaterThanOrEqual(4.5);
    for (const t of TONES) {
      const tone = c(`tone-${t}`);
      // on a button: at rest, with 12% of its tone under the pointer, 20% while pressed (styles.css .btn)
      expect(contrast(tone, button), `${t} at rest`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tone, mix(tone, 0.12, button)), `${t} hover`).toBeGreaterThanOrEqual(3);
      expect(contrast(tone, mix(tone, 0.2, button)), `${t} press`).toBeGreaterThanOrEqual(3);
      expect(contrast(ink, mix(tone, 0.2, button)), `text on ${t} press`).toBeGreaterThanOrEqual(4.5);
      // on its own 14% tint (a tile's or a figure's icon)
      expect(contrast(tone, mix(tone, 0.14, surface)), `${t} on its tint`).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('the customer screen', () => {
  it('is white on every PC, so it has the light colours in the dark theme too', () => {
    expect(css).toMatch(/\n\.cd \{[^}]*background: #fff; color: #111;/);
    // (what it writes in colour: the company's name and the change, what an offer saves)
    for (const n of ['accent', 'ok']) expect(contrast(hex(token(light, n)), [255, 255, 255]), n).toBeGreaterThanOrEqual(4.5);
  });
});

describe('the till', () => {
  const pos = readFileSync(new URL('./pos.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const panel = readFileSync(new URL('./pos/PaymentPanel.tsx', import.meta.url), 'utf8');

  it('has one strong button, Sale: the total, Sale & print and the categories are quiet', () => {
    expect(panel.match(/btn primary/g)).toHaveLength(1);
    expect(panel).toContain('className="btn primary pos-touch pos-pay-btn"');
    expect(pos).toMatch(/\.pos-total-box \{[^}]*background: color-mix\(in srgb, var\(--ink\) 5%, var\(--surface\)\); color: var\(--ink\);/);
    // a chosen category is chosen as everything is: no colour of its own here
    expect(pos).not.toMatch(/\.pos-cats \.btn\[aria-pressed=.true.\] \{/);
  });

  it('an item out of stock is quieter, but what its tile says still reads', () => {
    expect(pos).not.toMatch(/\.pos-tile\.out \{/);
    expect(pos).toContain('.pos-tile.out .pos-picture { opacity: .5; }');
    expect(pos).toContain('.pos-tile.out :is(.pos-tile-name, .pos-tile-price) { color: var(--ink-2); }');
    for (const from of [light, dark[0]!]) for (const n of ['ink-2', 'bad']) expect(contrast(hex(token(from, n)), hex(token(from, 'surface'))), n).toBeGreaterThanOrEqual(4.5);
  });

  it('a dark product stands before a lighter panel in the dark theme, on which black and white both show', () => {
    expect(light).toContain('--stand-back: transparent;');
    const panel = hex(token(dark[0]!, 'stand-back'));
    expect(token(dark[1]!, 'stand-back')).toBe(token(dark[0]!, 'stand-back'));
    for (const c of [[16, 17, 20], [43, 53, 80], [255, 255, 255]] as Rgb[]) expect(contrast(c, panel), String(c)).toBeGreaterThanOrEqual(3);
    expect(pos).toMatch(/\.pos-stand\.cut\.dark > \.pos-stand-img \{[^}]*background: var\(--stand-back\);/);
  });
});

describe('the buttons', () => {
  it('a chosen button is never the green main one as well: its white text would stand on the quiet colour of a choice', () => {
    const src = new URL('.', import.meta.url);
    const both = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((name) => /(?<!\.test)\.tsx$/.test(name)).flatMap((name) =>
      readFileSync(new URL(name.replaceAll('\\', '/'), src), 'utf8').split('\n').filter((line) =>
        /<button[^>]*aria-(?:pressed|selected|checked)=[^>]*\bprimary\b|<button[^>]*\bprimary\b[^>]*aria-(?:pressed|selected|checked)=/.test(line)
      ).map((line) => `${name}: ${line.trim().slice(0, 120)}`));
    expect(both).toEqual([]);
    // the till's categories, and a restaurant's rooms, stations and menu: the chosen one keeps its colour
    expect(readFileSync(new URL('./pos.css', import.meta.url), 'utf8')).toContain(".pos-cats .btn:not([aria-pressed='true'], [aria-selected='true'], :hover, :active) {");
  });

  it('the main action is green, every other one quiet grey, a chosen one the accent', () => {
    expect(css).toMatch(/\n\.btn\.primary \{ --tone: var\(--go\); background: var\(--go\);[^}]*color: var\(--on-go\);/);
    expect(css).toMatch(/\n\.btn \{[^}]*background: var\(--btn-bg\); color: var\(--ink\);/);
    expect(css).toMatch(/\.btn:is\(\[aria-pressed='true'\], \[aria-checked='true'\], \[aria-selected='true'\]\):not\(\.nav-toggle\) \{\n  --tone: var\(--accent\); background: var\(--accent-soft\);/);
    for (const t of TONES) expect(css, t).toContain(`[data-tone='${t}'], :where(`);
  });

  it('what throws something away or puts older data in its place is red, not green', () => {
    const settings = readFileSync(new URL('./pages/Settings.tsx', import.meta.url), 'utf8');
    expect(settings.match(/className="btn danger"[^>]*>\{t\('bk(Plain)?Restore'\)\}/g)).toHaveLength(3);
    expect(settings).not.toMatch(/className="btn primary"[^>]*>\{t\('bk(Plain)?Restore'\)\}/);
    expect(readFileSync(new URL('./pages/RealEstate.tsx', import.meta.url), 'utf8')).toContain("className={'btn ' + (u.status === 'sold' ? 'danger' : 'primary')}");
  });

  it('a key named on the green button reads as clearly as its text', () => {
    expect(css).toMatch(/\n\.split-btn \.split-main kbd \{[^}]*\}/);
    expect(/\n\.split-btn \.split-main kbd \{([^}]*)\}/.exec(css)![1]).not.toContain('opacity');
  });

  it('nothing moves under the pointer where less motion was asked for', () => {
    const still = css.replace(/@media \(prefers-reduced-motion: no-preference\) \{(?:[^{}]*\{[^{}]*\})*\s*\}/g, '');
    expect(css).toContain('.launch-tile > a:hover { transform: translateY(-1px); }');
    expect(still.split('\n').filter((l) => /:hover[^{]*\{[^}]*transform/.test(l))).toEqual([]);
  });

  it('answer a press with a ring, move only when motion is welcome, and do nothing while they are disabled', () => {
    const press = css.slice(css.indexOf('/* ---------- press feedback'), css.indexOf('/* ---------- forms'));
    for (const what of ['.btn', '.nav-item', '.nav-group-btn', '.menu-item', '.launch-tile > a', '.settings-tile', '.pos-tile', 'button.pos-quick-btn',
      'button.card', 'a.card', 'a.alert', '.pd-card', '.launch-pin', '.settings-back', 'a.fx-chip', 'a.step', '.guide-link']) expect(press, what).toContain(what);
    const rules = press.split('\n').filter((l) => l.includes(':is(:active'));
    expect(rules.length).toBe(3);
    for (const r of rules) expect(r).toContain(":is(:active, [data-pressed]):not(:disabled, [aria-disabled='true'])");
    const still = press.replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}/, '');
    expect(press).toContain('transform: scale(');
    expect(still).not.toContain('transform');
    expect(still).toContain('box-shadow: 0 0 0 3px');
  });

  it('a report on paper keeps its colours: what tints its icons is for the screen', () => {
    const tinted = css.indexOf('.card-head h2 > svg[data-tone]');
    expect(css.lastIndexOf('@media screen {', tinted)).toBeGreaterThan(css.lastIndexOf('\n}\n', tinted));
    // and the few buttons a page prints (the brief's links) are white with a line, as they were
    const paper = css.slice(css.indexOf('@media print {\n  @page'), css.indexOf('/* Windows contrast themes:'));
    expect(paper).toContain('--btn-bg: var(--ctl-bg); --btn-stroke: var(--ctl-stroke); --go: var(--accent); --go-hover: #2E6AD6; --go-press: #1A54B8;');
    expect(paper).toContain('.btn:not(.primary) svg[data-tone] { color: inherit; }');
  });

  it('Enter answers like a click, for a moment, on what has the keyboard only', () => {
    vi.useFakeTimers();
    class El { attrs = new Set<string>(); constructor(public tag: string) {} matches() { return this.tag !== 'input'; } setAttribute(n: string) { this.attrs.add(n); } removeAttribute(n: string) { this.attrs.delete(n); } }
    vi.stubGlobal('Element', El);
    try {
      let down: (e: object) => void = () => undefined;
      pressOnEnter({ addEventListener: ((_: string, f: (e: object) => void) => { down = f; }) as never });
      const button = new El('button');
      down({ key: 'Enter', target: button });
      expect([...button.attrs]).toEqual(['data-pressed']);
      vi.advanceTimersByTime(PRESS_MS);
      expect([...button.attrs]).toEqual([]);
      down({ key: 'Enter', repeat: true, target: button });
      down({ key: 'a', target: button });
      expect([...button.attrs]).toEqual([]);
      const field = new El('input');
      down({ key: 'Enter', target: field });
      expect([...field.attrs]).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});
