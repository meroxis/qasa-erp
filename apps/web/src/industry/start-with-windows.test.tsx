import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nContext, makeI18n, type Key } from '../i18n.ts';
import { StartWithWindowsView, startupBridge, startupOf } from './StartWithWindows.tsx';

const render = (node: ReactNode, lang: 'ar' | 'en' | 'ku' = 'en') => renderToStaticMarkup(<I18nContext.Provider value={makeI18n(lang, 'western', () => {}, () => {})}>{node}</I18nContext.Provider>);
const noop = () => {};

describe('Start Qasa with Windows, in Settings → Office network', () => {
  it('reads only a real answer from the Windows app', () => {
    expect(startupOf({ store: true, on: null })).toEqual({ store: true });
    expect(startupOf({ store: false, on: true })).toEqual({ store: false, on: true });
    for (const bad of [null, undefined, 'on', { store: false }, { store: false, on: 'yes' }, { on: true }]) expect(startupOf(bad)).toBeNull();
    // a browser has no Windows app to ask
    expect(startupBridge()).toBeNull();
  });

  it('is a switch in the installer\'s app, and in the Store app a button to Windows\' startup settings with what to do there', () => {
    const switchHtml = render(<StartWithWindowsView view={{ store: false, on: true }} busy={false} onChange={noop} onOpen={noop} />);
    expect(switchHtml).toContain('type="checkbox"');
    expect(switchHtml).toContain('Start Qasa with Windows');
    const store = render(<StartWithWindowsView view={{ store: true }} busy={false} onChange={noop} onOpen={noop} />);
    expect(store).not.toContain('type="checkbox"');
    expect(store).toContain('Windows asks you to switch this on yourself');
    expect(store).toContain('Open Windows’ startup settings');
  });

  it('has its words in Arabic, English and Kurdish', () => {
    for (const key of ['sw_title', 'sw_help', 'sw_store', 'sw_openSettings', 'sw_notOpened'] as Key[]) {
      const texts = (['ar', 'en', 'ku'] as const).map((l) => makeI18n(l, 'western', () => {}, () => {}).t(key));
      expect(new Set(texts).size, key).toBe(3);
    }
  });

  it('shows on the office server PC only: inside the office network card while the network is on', () => {
    const settings = readFileSync(new URL('../pages/Settings.tsx', import.meta.url), 'utf8');
    const card = settings.slice(settings.indexOf('function OfficeNetworkCard'), settings.indexOf('function OfficeNetworkCard') + 6000);
    expect(card.indexOf('<StartWithWindows />')).toBeGreaterThan(card.indexOf('{status?.on && ('));
  });
});
