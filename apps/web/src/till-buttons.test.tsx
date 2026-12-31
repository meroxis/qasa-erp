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
import { Users } from './pages/Users.tsx';
import { SupervisorPinModal } from './pos/SupervisorPin.tsx';
import { PinCard, ScreenAddress } from './pos/TillRulesSettings.tsx';

// 2.0.3: buttons and texts of the till, the Offers page and the till's settings.

const loaded = vi.hoisted(() => ({ data: null as unknown }));
vi.mock('./components.tsx', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./components.tsx')>()),
  useLoad: () => ({ data: loaded.data, error: null, loading: false, reload: () => {} })
}));
vi.mock('./pos.css', () => ({}));

const LANGS = ['ar', 'en', 'ku'] as const;
const render = (node: ReactNode, role: Role = 'admin', lang: (typeof LANGS)[number] = 'en', feature = 'clothingShop', userKey?: string) => renderToStaticMarkup(
  <I18nContext.Provider value={makeI18n(lang, 'western', () => {}, () => {})}>
    <DataContext.Provider value={{ accounts: [], settings: { businessTypes: ['clothingShop'] }, plan: { features: [feature], limits: { users: null } }, permissions: permissionsOf([role]), userKey } as never}>{node}</DataContext.Provider>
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

  it('asks for a new PIN, hidden while it is typed, and names no other person; with sign-in on for the account password too (2.1)', () => {
    for (const lang of LANGS) {
      const { t } = makeI18n(lang, 'western', () => {}, () => {});
      // sign-in off: every PC is the owner, no password exists to ask for
      const off = render(<SupervisorPinModal askPassword={false} onClose={() => {}} />, 'supervisor', lang);
      expect(off).toContain(t('tu_newPin'));
      expect(off.match(/<input/g)).toHaveLength(1);
      expect(off).toMatch(/<input[^>]*type="password"/);
      expect(off).not.toContain(t('currentPassword'));
      expect(off).not.toContain('current-password');
      // sign-in on: the PIN and the person's own password, both hidden, and Save waits for both
      const on = render(<SupervisorPinModal askPassword onClose={() => {}} />, 'supervisor', lang);
      expect(on).toContain(t('tu_newPin'));
      expect(on).toContain(t('currentPassword'));
      const inputs = on.match(/<input[^>]*>/g)!;
      expect(inputs).toHaveLength(2);
      for (const input of inputs) expect(input).toContain('type="password"');
      expect(inputs[0]).toContain('autoComplete="off"');
      expect(inputs[1]).toContain('autoComplete="current-password"');
      expect(on).toMatch(/<button type="submit"[^>]*disabled=""/);
    }
  });

  it('is set in Settings the same way: the password field shows only with sign-in on (2.1)', () => {
    for (const lang of LANGS) {
      const { t } = makeI18n(lang, 'western', () => {}, () => {});
      const off = render(<PinCard has={false} short={false} onSaved={() => {}} />, 'admin', lang, 'clothingShop', 'name:Mer');
      expect(off.match(/<input/g)).toHaveLength(1);
      expect(off).not.toContain('current-password');
      const on = render(<PinCard has short={false} onSaved={() => {}} />, 'admin', lang, 'clothingShop', 'user:u1');
      const inputs = on.match(/<input[^>]*>/g)!;
      expect(inputs).toHaveLength(2);
      expect(inputs[0]).toContain(`aria-label="${t('tu_newPin')}"`);
      expect(inputs[1]).toContain('autoComplete="current-password"');
      expect(inputs[1]).toContain(`aria-label="${t('currentPassword')}"`);
      for (const input of inputs) expect(input).toContain('type="password"');
    }
    // both screens send the password in the request's body, and only when it was asked for
    expect(source('./pos/rules-api.ts')).toContain("request<{ ok: true }>('PUT', '/api/pos/pin', { pin, ...(password ? { password } : {}) })");
    expect(source('./pos/SupervisorPin.tsx')).toContain('tillRulesApi.setPin(pin, askPassword ? password : undefined)');
    expect(source('./pos/TillRulesSettings.tsx')).toContain('tillRulesApi.setPin(pin, askPassword ? password : undefined)');
    expect(source('./App.tsx')).toContain('<SupervisorPinModal askPassword={me.signInRequired} onClose={() => setSettingPin(false)} />');
  });

  it('is removed by an admin in Users, only for someone who has one, after a question that names them (2.1)', () => {
    const person = { roles: ['supervisor'], active: true, hasPassword: true, createdAt: '2026-12-01T08:00:00.000Z', lastLoginAt: null, overLimit: false };
    const me = { signInRequired: true, separateDuties: false, demo: false, user: { id: 'u1', name: 'Mer', username: 'mer', roles: ['admin'], permissions: permissionsOf(['admin']) } };
    const texts = new Set<string>();
    try {
      for (const lang of LANGS) {
        const { t } = makeI18n(lang, 'western', () => {}, () => {});
        loaded.data = [{ ...person, id: 'u1', username: 'mer', name: 'Mer', roles: ['admin'], hasPin: false }, { ...person, id: 'u2', username: 'las', name: 'Las', hasPin: true },
          // (a server from before 2.1 says nothing of PINs: no button)
          { ...person, id: 'u3', username: 'raz', name: 'Raz' }];
        const html = render(<Users me={me as never} onMeChanged={() => {}} />, 'admin', lang, 'roles', 'user:u1');
        const rows = html.slice(html.indexOf('<tbody>'), html.indexOf('</tbody>')).split('</tr>').filter((r) => r.includes('<td'));
        expect(rows).toHaveLength(3);
        expect(rows.map((r) => r.includes('data-action="remove-pin"')), lang).toEqual([false, true, false]);
        expect(rows[1]).toContain(`>${t('tu_pinRemove')}</button>`);
        // the question names the person and says what follows; no text is left in another language or with its gap unfilled
        const asked = t('tu_pinRemoveQ', { name: 'Las' });
        expect(asked).toContain('Las');
        expect(asked).not.toContain('{name}');
        for (const key of ['tu_pinRemove', 'tu_pinRemoveQ', 'tu_pinRemoved', 'a_remove_pin'] as const) { expect(t(key).trim(), key).not.toBe(''); texts.add(`${key}:${t(key)}`); }
      }
    } finally { loaded.data = null; }
    expect(texts.size).toBe(12);
    const users = source('./pages/Users.tsx');
    expect(users).toContain("if (window.confirm(t('tu_pinRemoveQ', { name: u.name }))) void run(() => tillRulesApi.removePin(u.id), t('tu_pinRemoved'));");
    expect(source('./pos/rules-api.ts')).toContain("request<{ ok: true }>('DELETE', `/api/users/${encodeURIComponent(userId)}/pos-pin`)");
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
    const rows = [{
      partyId: 'p1', name: 'Mer', basisKarat: 21, basisMg: 0, fineMg: 0, value: 0,
      id: 'd1', kind: 'delivery', number: null, date: '2026-12-25', status: 'draft', partyName: 'Mer', customerName: null,
      currency: 'IQD', karat: 21, weightMg: 1000, amount: 0, lines: []
    }];
    // the suppliers' list, and the documents with whether there are more of them
    loaded.data = Object.assign(rows, { rows, more: false });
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
