import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Text that ran out of its box (found by a sweep of every page in Arabic, English and Kurdish at 1280×720, 1366×768
// and 1920×1080, in both densities, with long company, customer and item names): each rule that keeps it inside.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const css = read('./styles.css');
const app = read('./App.tsx');
const rule = (selector: string): string => {
  const at = css.indexOf(`\n${selector} {`);
  expect(at, `${selector} is in styles.css`).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf('}', at));
};

describe('text stays inside its box', () => {
  it('the title band: the search box gives way before the page’s title, and both carry their whole text', () => {
    // at 1280 wide the title ("Purchase invoices", "فاتورة مبيعات جديدة") was cut to "…" while the search box kept its
    // fixed 26% of the window: now the box starts at 150px and grows only into the room left, up to that width
    const search = rule('.search-trigger');
    expect(search).toContain('flex: 3 1 150px; min-inline-size: 150px; max-inline-size: clamp(180px, 26vw, 340px);');
    expect(search).not.toMatch(/(^|[^-])inline-size: clamp/);
    // below 1240 the box is an icon only
    expect(css).toContain('@media (max-width: 1240px) { .search-trigger { flex: 0 0 auto; min-inline-size: 0; max-inline-size: none; }');
    expect(css).toMatch(/\.topbar h1 > span:last-child \{[^}]*min-inline-size: 0; overflow: hidden; text-overflow: ellipsis;/);
    expect(app).toContain('<span title={title}>{title}</span>');
    expect(app).toContain("aria-label={t('searchHint')} title={t('searchHint')} aria-keyshortcuts=\"Control+K\"");
  });

  it('a figure or name too wide for its tile goes on to a second line inside it (Daily brief, a customer’s page)', () => {
    // "179,718,600 IQD + $1,500.00" ran over the next tile; so did a long customer's name on their page
    const value = rule('.tile .value');
    expect(value).not.toContain('white-space: nowrap');
    expect(value).toContain('overflow-wrap: break-word');
    expect(value).toContain('min-inline-size: 0');
    expect(css).toMatch(/\.grid-4 \{[^}]*grid-template-columns: repeat\(4, minmax\(0, 1fr\)\)/);
    // the balance tile on a customer's page: "Owes us 1,600,000 IQD" ran past the tile's edge at 1280 wide
    expect(rule('.owe-tile .owe-line')).toContain('flex-wrap: wrap;');
  });

  it('two amounts in one tile wrap between the amounts, never between a figure and its currency', () => {
    // "179,718,600 د.ع + $1,500.00" broke as "179,718,600" / "د.ع + $1,500.00" in a 1280-wide Arabic window
    // (each amount is a .dual-part that keeps itself whole; amounts-dual.test.tsx renders it)
    expect(css).toContain('.dual-part, .dual-second { white-space: nowrap; }');
    expect(read('./Amount.tsx')).toContain('<span className="dual-part">{wrap(p)}</span>');
  });

  it('the kinds of expense are buttons whose words wrap inside them', () => {
    // "Electricity & generator", "Salaries & wages", "مووچە و هەقدەست" ran under the next button
    expect(rule('.btn.wraps')).toMatch(/white-space: normal; text-align: start; min-inline-size: 0; overflow-wrap: break-word;/);
    const expenses = read('./pages/Expenses.tsx');
    expect(expenses).toContain('aria-checked={category === c} className="btn wraps"');
    expect(expenses).toContain("gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))'");
    // every other button keeps its label on one line
    expect(rule('.btn')).toContain('white-space: nowrap;');
  });

  it('the chart of accounts: the code stays on one line, the names wrap, so the row’s buttons stay inside the card', () => {
    expect(css).toContain('.tree-row td:first-child { white-space: nowrap; }');
    expect(rule('.tree-row .tree-name')).toContain('white-space: normal; min-inline-size: 0;');
    expect(read('./pages/Accounts.tsx')).toContain('<span className="tree-code num">{a.code}</span>\n                      <span className="tree-name">');
  });

  it('the till rules: the form takes the card’s width under its title, and a group of fields may be narrower than its help', () => {
    // "Needs a supervisor's PIN" ran over the card's title and out of its other edge in English and Kurdish: the fields
    // beside the title never shrink (.setting-ctl), and a fieldset is as wide as its longest line of help
    expect(rule('.setting-ctl')).toContain('flex-shrink: 0;');
    expect(rule('.setting.with-form')).toContain('flex-wrap: wrap;');
    expect(rule('.setting.with-form > .setting-ctl')).toContain('flex: 1 1 100%; min-inline-size: 0; align-items: stretch;');
    expect(rule('.setting.with-form fieldset')).toContain('min-inline-size: 0;');
    // after the rule it changes, or that one would win
    expect(css.indexOf('\n.setting.with-form > .setting-ctl {')).toBeGreaterThan(css.indexOf('\n.setting-ctl {'));
    // the till rules' card uses it, and no other card of the page has a group of fields in it. The screen pictures' card
    // too: in a window of 1100 px its title had 25 px left beside the long lines on pairing a screen
    const rules = read('./pos/TillRulesSettings.tsx');
    expect(rules).toContain('data-setting="pos-rules">\n      <div className="setting with-form">');
    expect(rules).toContain('data-setting="pos-screen">\n      <div className="setting with-form">');
    const card = rules.slice(rules.indexOf('\nexport function RulesCard('), rules.indexOf('\nfunction ', rules.indexOf('\nexport function RulesCard(') + 1));
    expect(card.split('<fieldset')).toHaveLength(5);
    expect(rules.split('<fieldset')).toHaveLength(5);
  });

  it('an invoice’s bar at the foot of the window says the total it lies over, and a field reached with Tab stops above it', () => {
    // at 1280×720 "Total due" was behind the bar from the second line on, until the page was scrolled
    const invoices = read('./pages/Invoices.tsx');
    const bar = invoices.slice(invoices.indexOf('<div className="row editor-actions">'), invoices.indexOf('/* ---------- view & print ---------- */'));
    expect(bar).toContain("{t('totalDue')}");
    expect(bar).toContain('<DocAmount value={dueTotal} currency={currency} date={date} inline />');
    // the total under the lines stays
    expect(invoices.split("{t('totalDue')}").length).toBeGreaterThan(2);
    expect(rule('.editor-actions')).toContain('flex-wrap: wrap;');
    expect(rule('.editor-total > strong')).toContain('white-space: nowrap;');
    // the bar stands on the foot of the page: with the page's own bottom padding under it, the lines showed through there
    expect(rule('.content:has(.editor-actions)')).toContain('padding-block-end: 0;');
    expect(rule('.content:has(.editor-actions)')).toContain('scroll-padding-block-end: 80px;');
  });

  it('a setting’s field goes under its name on a phone, never wider than the row', () => {
    // 300 px of field beside the name, in a page of 294 px
    const narrow = /@media screen and \(max-width: 760px\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
    expect(narrow).toContain('.setting { flex-wrap: wrap; row-gap: var(--sp-2); }');
    expect(narrow).toContain('.setting-text { flex: 1 1 180px; }');
    expect(narrow).toContain('.setting-ctl { flex-shrink: 1; flex-wrap: wrap; min-inline-size: 0; max-inline-size: 100%; }');
    expect(narrow).toContain('.setting-ctl.stack { flex: 1 1 100%; }');
    expect(narrow).toContain('.setting-ctl .input { max-inline-size: 100%; }');
    // after the rules it changes, or those would win
    expect(css.indexOf('  .setting { flex-wrap: wrap;')).toBeGreaterThan(css.indexOf('\n.setting-ctl .input {'));
    expect(read('./industry/FeatureAccountsCard.tsx')).toContain("minWidth: 'min(260px, 100%)'");
  });

  it('the footer line’s example is a line of its own under the box, not a placeholder cut short', () => {
    const print = read('./pages/PrintDesign.tsx');
    expect(print).not.toContain("placeholder={t('pp_footerHint')}");
    expect(print).toContain('aria-describedby="pp-footer-hint"');
    expect(print).toContain("<small id=\"pp-footer-hint\" className=\"muted small\">{t('pp_footerHint')}</small>");
  });

  it('a window with lines of goods to type in is wide enough for them (2.1: a price of 823,600 read "8", a unit nothing)', () => {
    const files = ['pages', 'industry', 'pos'].flatMap((dir) => readdirSync(new URL(`./${dir}/`, import.meta.url)).filter((f) => f.endsWith('.tsx') && !f.includes('.test.')).map((f) => `./${dir}/${f}`));
    const windows: string[] = [];
    for (const file of files) {
      const text = read(file);
      for (const part of text.split('<Modal ').slice(1)) {
        const inside = part.slice(0, part.indexOf('</Modal>'));
        const boxes = inside.match(/<td[^>]*>(?:(?!<\/td>)[\s\S])*?<(?:QtyInput|AmountInput|input|select|SearchCombo)\b/g)?.length ?? 0;
        // three boxes in a row, or one beside three columns of figures
        if (boxes >= 3 || (boxes > 0 && (inside.match(/<th\b/g)?.length ?? 0) >= 5)) {
          windows.push(file);
          expect(inside, `${file}: ${inside.slice(0, 60)}`).toMatch(/className=(?:"stack (?:return-modal|lines-form)"|\{kind === 'receipt' \? 'stack lines-form' : 'stack return-modal'\})/);
        }
      }
    }
    expect(windows).toEqual(expect.arrayContaining(['./pages/Consignment.tsx', './pages/Gold.tsx', './pages/Wholesale.tsx', './industry/DeliveryOrderForm.tsx']));
    expect(css).toContain('.modal:has(.lines-form) { inline-size: min(980px, 100%); }');
    expect(css).toContain('.modal .table td .input.amount, .modal .table td select.input { min-inline-size: 88px; }');
  });
});
