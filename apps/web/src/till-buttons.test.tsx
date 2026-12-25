import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { permissionsOf, ROLES, type Role } from '../../../packages/server/src/auth.ts';
import { DataContext } from './components.tsx';
import { I18nContext, makeI18n } from './i18n.ts';
import { TillClothingButtons } from './industry/ClothingTools.tsx';
import { may } from './may.ts';
import { Gold } from './pages/Gold.tsx';
import { Offers } from './pages/Offers.tsx';
import { SupervisorPinModal } from './pos/SupervisorPin.tsx';
import { ScreenAddress } from './pos/TillRulesSettings.tsx';

// 2.0.3: buttons and texts of the till, the Offers page and the till's settings.

const loaded = vi.hoisted(() => ({ data: null as unknown }));
vi.mock('./components.tsx', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./components.tsx')>()),
  useLoad: () => ({ data: loaded.data, error: null, loading: false, reload: () => {} })
}));
vi.mock('./pos.css', () => ({}));

const LANGS = ['ar', 'en', 'ku'] as const;
const render = (node: ReactNode, role: Role = 'admin', lang: (typeof LANGS)[number] = 'en', feature = 'clothingShop') => renderToStaticMarkup(
  <I18nContext.Provider value={makeI18n(lang, 'western', () => {}, () => {})}>
    <DataContext.Provider value={{ accounts: [], settings: { businessTypes: ['clothingShop'] }, plan: { features: [feature] }, permissions: permissionsOf([role]) } as never}>{node}</DataContext.Provider>
  </I18nContext.Provider>
);
const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('the exchange button at the till', () => {
  it('shows only to those whose exchange the server accepts; picking by size stays for every cashier', () => {
    for (const role of ROLES) {
      const html = render(<TillClothingButtons shiftId="s1" currency="IQD" items={[]} onPick={() => {}} onExchanged={() => {}} />, role);
      expect(html, role).toContain('By size');
      expect(html.includes('Exchange'), role).toBe(may(permissionsOf([role]), 'tillExchange'));
    }
    expect(may(permissionsOf(['pos']), 'tillExchange')).toBe(false);
    expect(may(permissionsOf(['pos', 'sales']), 'tillExchange')).toBe(true);
  });
});

describe('a supervisor’s own PIN', () => {
  it('is reached from the menu under their name by whoever the server lets set one, an admin keeping it in Settings', () => {
    const app = source('./App.tsx');
    expect(app).toContain("onSetPin={!isAdmin && may(me.user?.permissions, 'ownPin') ? () => setSettingPin(true) : undefined}");
    expect(app).toContain('{signInRequired && onSetPin && <button');
    expect(may(permissionsOf(['supervisor']), 'ownPin')).toBe(true);
    expect(may(permissionsOf(['pos']), 'ownPin')).toBe(false);
  });

  it('asks for a new PIN only, hidden while it is typed, and names no other person', () => {
    for (const lang of LANGS) {
      const { t } = makeI18n(lang, 'western', () => {}, () => {});
      const html = render(<SupervisorPinModal onClose={() => {}} />, 'supervisor', lang);
      expect(html).toContain(t('tu_newPin'));
      expect(html.match(/<input/g)).toHaveLength(1);
      expect(html).toMatch(/<input[^>]*type="password"/);
    }
  });
});

describe('the customer screen’s address', () => {
  it('is shown with a copy button, and the office network’s pairing code never is', () => {
    vi.stubGlobal('location', { origin: 'http://127.0.0.1:47411', pathname: '/', hostname: '127.0.0.1' });
    try {
      loaded.data = { on: true, port: 47420, addresses: ['192.168.1.20'], code: 'SECRET-CODE' };
      const html = render(<ScreenAddress />);
      expect(html).toContain('value="https://192.168.1.20:47420/#/customer-display"');
      expect(html).toContain('Copy');
      expect(html).not.toContain('SECRET-CODE');
      loaded.data = { on: false, port: 47420, addresses: ['192.168.1.20'], code: null };
      const off = render(<ScreenAddress />);
      expect(off).not.toContain('<input');
      expect(off).toContain('office network');
    } finally {
      vi.unstubAllGlobals();
      loaded.data = null;
    }
  });
});

describe('the till’s notes', () => {
  it('name the sale button as it is written on it, in the three languages', () => {
    const register = source('./pos/Register.tsx');
    expect(register).toContain("{t('pos_unsure', { b: t('tu_sale') })}");
    for (const lang of LANGS) {
      const { t } = makeI18n(lang, 'western', () => {}, () => {});
      for (const text of [t('pos_unsure', { b: t('tu_sale') }), t('pos_cartShort', { i: 'TEA', b: t('tu_sale') })]) {
        expect(text, lang).toContain(lang === 'en' ? `ress ${t('tu_sale')}` : `«${t('tu_sale')}»`);
        expect(text, lang).not.toContain('{b}');
        expect(text, lang).not.toContain(`«${t('pos_pay')}»`);
      }
    }
  });
});

describe('the Offers page', () => {
  it('names every button of a row', () => {
    loaded.data = { available: true, offers: [{
      id: 'o1', code: 'A1', names: { ar: 'عرض', en: 'Offer', ku: 'ئۆفەر' }, kind: 'price', price: null, percentOff: 10, active: true, used: 0,
      startsOn: null, endsOn: null, weekdays: null, fromTime: null, toTime: null
    }] };
    try {
      for (const lang of LANGS) {
        const html = render(<Offers admin tab="list" />, 'admin', lang, 'promotions');
        const row = html.slice(html.indexOf('<tbody>'), html.indexOf('</tbody>'));
        const names = [...row.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, '').trim());
        expect(names).toHaveLength(3);
        expect(names.every(Boolean), names.join('|')).toBe(true);
        expect(names[2]).toBe(makeI18n(lang, 'western', () => {}, () => {}).t('actDelete'));
      }
    } finally { loaded.data = null; }
  });
});

describe('the gold shop’s documents', () => {
  it('name the Delete button of a draft, and of a piece on a new receipt', () => {
    loaded.data = [{
      partyId: 'p1', name: 'Mer', basisKarat: 21, basisMg: 0, fineMg: 0, value: 0,
      id: 'd1', kind: 'delivery', number: null, date: '2026-12-25', status: 'draft', partyName: 'Mer', customerName: null,
      currency: 'IQD', karat: 21, weightMg: 1000, amount: 0, lines: []
    }];
    try {
      for (const lang of LANGS) {
        const { t } = makeI18n(lang, 'western', () => {}, () => {});
        const html = render(<Gold tab="suppliers" />, 'admin', lang, 'goldShop');
        const drafts = html.slice(html.lastIndexOf('<tbody>'));
        const names = [...drafts.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, '').trim());
        expect(names, lang).toEqual([t('gd_post'), t('actDelete')]);
      }
    } finally { loaded.data = null; }
    // the receipt's pieces are picked in its form, so this row is read from the source
    expect(source('./pages/Gold.tsx')).toContain("setLines(lines.filter((_, j) => j !== i))}>{t('actDelete')}</button>");
  });
});
