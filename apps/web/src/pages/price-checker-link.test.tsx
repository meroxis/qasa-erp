import { expect, it, vi } from 'vitest';
vi.mock('../components.tsx', () => ({}));
vi.mock('../industry/market-extras-api.ts', () => ({}));
vi.mock('../industry/LockedFeature.tsx', () => ({}));
vi.mock('../api.ts', () => ({ api: {} }));
vi.mock('../i18n.ts', () => ({}));
import { customerScreenLinks, deviceBases, deviceLink } from './PriceCheckers.tsx';

// 2.0.0: in the Windows app the page is 127.0.0.1, which a tablet can't open: the office network's addresses instead
it('builds the tablet link with the office network address when the page is this PC only', () => {
  const here = { origin: 'http://127.0.0.1:47411', pathname: '/', hostname: '127.0.0.1' };
  expect(deviceBases(here, { on: true, port: 47420, addresses: ['192.168.1.20'] })).toEqual(['https://192.168.1.20:47420/']);
  expect(deviceBases(here, { on: false, port: 47420, addresses: ['192.168.1.20'] })).toEqual(['http://127.0.0.1:47411/']);
  expect(deviceBases({ origin: 'https://192.168.1.20:47420', pathname: '/', hostname: '192.168.1.20' }, null)).toEqual(['https://192.168.1.20:47420/']);
  expect(deviceLink('abc', 'https://192.168.1.20:47420/')).toBe('https://192.168.1.20:47420/#/price-checker?token=abc');
});

// 2.0.3: the customer screen's address for a tablet, without the pairing code
it('gives the customer screen address a tablet can open, or none while the office network is off', () => {
  const here = { origin: 'http://127.0.0.1:47411', pathname: '/', hostname: '127.0.0.1' };
  const on = { on: true, port: 47420, addresses: ['192.168.1.20'], code: '1234-5678' };
  expect(customerScreenLinks(here, on)).toEqual({ links: ['https://192.168.1.20:47420/#/customer-display'], office: true });
  expect(customerScreenLinks(here, { ...on, on: false })).toEqual({ links: [], office: false });
  expect(customerScreenLinks(here, { ...on, addresses: [] })).toEqual({ links: [], office: false });
  expect(customerScreenLinks(here, null)).toEqual({ links: [], office: false });
  expect(customerScreenLinks({ origin: 'https://192.168.1.20:47420', pathname: '/', hostname: '192.168.1.20' }, null))
    .toEqual({ links: ['https://192.168.1.20:47420/#/customer-display'], office: false });
});
