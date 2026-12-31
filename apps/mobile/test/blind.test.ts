import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DayClose, DayRegister } from '../src/owner/api';
import { translate, type Key, type Lang } from '../src/i18n';
import { blindShifts } from '../src/owner/dayclose';
import { DayCloseScreen } from '../src/screens/owner/dayclose';
import { InvoicesScreen } from '../src/screens/staff/invoices';

// "Blind close" (an office of 2.0 on): a cashier's sales come from the office as zeros with `blind`. The phone shows a
// dash and why, never the zeros. An office that says nothing of it shows its figures as before.

const now = vi.hoisted(() => ({ lang: 'en', data: null as unknown }));
vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), useState: (first: unknown) => [first, () => {}] }));
vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('../src/use-load', () => ({ useLoad: () => ({ data: now.data, error: null, loading: false, refreshing: false, reload: () => {} }) }));
vi.mock('../src/ui', async () => {
  const { translate: word } = await import('../src/i18n');
  const parts = ['Banner', 'Button', 'Card', 'Chip', 'EmptyState', 'ErrorState', 'Group', 'IconButton', 'ListItem', 'Screen', 'Section', 'Skeleton', 'Txt'];
  return {
    ...Object.fromEntries(parts.map((p) => [p, p])),
    useLook: () => ({ lang: now.lang, t: (k: Key, v?: Record<string, string | number>) => word(now.lang as Lang, k, v) }),
    useApp: () => ({ api: {}, nav: () => {}, go: () => {}, me: { signInRequired: true, user: { id: 'u1', name: 'Raz', roles: ['pos', 'sales'], permissions: ['pos', 'sales'] } }, explain: () => '' })
  };
});

type Node = { type: unknown; props: Record<string, unknown> };
function flatten(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(flatten);
  if (!value || typeof value !== 'object' || !('props' in value)) return [];
  const node = value as Node;
  return [node, ...flatten(node.props.children)];
}
/** The words on the screen: its texts, its rows' values and its notes. */
const words = (screen: unknown) => flatten(screen).flatMap((n) => [n.props.text, n.props.value, n.props.subtitle, n.type === 'Txt' ? n.props.children : null]).filter((s): s is string => typeof s === 'string');
const ZERO = /(?<![\d,])0 /;

beforeEach(() => { now.lang = 'en'; });

describe('the end-of-day close of a cashier who closes blind', () => {
  const register = (extra: Partial<DayRegister> = {}): DayRegister => ({
    shiftId: 's1', number: 'POS-2026-0009', register: 'Counter 1', openedBy: 'Raz', status: 'open', sales: { IQD: 0, USD: 0 }, count: 1, expected: { IQD: 0, USD: 0 }, counted: null, difference: null, ...extra
  });
  const day = (registers: DayRegister[], net = 0): DayClose => ({
    date: '2026-12-28', sales: { gross: net, invoices: net ? 2 : 0, returns: 0, returnsCount: 0, net }, methods: [], registers, debts: { collected: 12_000, added: 0 }, lowStock: { count: 0 }
  });
  const closed = register({ shiftId: 's0', status: 'closed', sales: { IQD: 60_000, USD: 0 }, expected: { IQD: 85_000, USD: 0 }, counted: { IQD: 85_000, USD: 0 }, difference: { IQD: 0, USD: 0 } });

  it('knows whose figures were left out', () => {
    expect([[], [register()], [register({ blind: true })], [closed, register({ blind: true })]].map(blindShifts)).toEqual(['none', 'none', 'all', 'some']);
  });

  it('shows dashes and one note, and no zero, for the open register', () => {
    for (const lang of ['ar', 'en', 'ku'] as const) {
      now.lang = lang;
      now.data = day([register({ blind: true })]);
      const seen = words(DayCloseScreen());
      expect(seen.filter((s) => s === translate(lang, 'dayBlind'))).toHaveLength(1);
      expect(seen).toContain(`${translate(lang, 'dayExpected')}: —`);
      // the day's sales, the register's and the new debts
      expect(seen.filter((s) => s === '—')).toHaveLength(3);
      expect(seen.filter((s) => ZERO.test(s))).toEqual([]);
      expect(seen.join('\n')).toContain('12,000');
    }
  });

  it('keeps the figures of the shift they closed before, and those of an office that hides none', () => {
    now.data = day([closed, register({ blind: true })], 60_000);
    const both = words(DayCloseScreen()).join('\n');
    for (const s of ['60,000', '85,000', translate('en', 'dayBlind')]) expect(both).toContain(s);
    now.data = day([register({ sales: { IQD: 5_000, USD: 0 }, expected: { IQD: 30_000, USD: 0 } })], 5_000);
    const plain = words(DayCloseScreen()).join('\n');
    for (const s of ['5,000', '30,000']) expect(plain).toContain(s);
    expect(plain).not.toContain(translate('en', 'dayBlind'));
  });
});

describe('a customer\'s invoices for someone who closes blind', () => {
  const invoice = (extra: object) => ({ id: 'i1', kind: 'sale', status: 'posted', number: 'INV-1', date: '2026-12-28', partyId: 'p', partyName: 'Las', currency: 'IQD', total: 0, payment: 'credit', ...extra });

  it('have a dash for the total and one note; with the totals sent they are as before', () => {
    now.data = { customer: { name: 'Las' }, invoices: [invoice({ blind: true }), invoice({ id: 'i2', number: 'INV-2', blind: true })] };
    const seen = words(InvoicesScreen({ partyId: 'p' }));
    expect(seen.filter((s) => s === '—')).toHaveLength(2);
    expect(seen.filter((s) => s === translate('en', 'shrBlind'))).toHaveLength(1);
    expect(seen.filter((s) => ZERO.test(s))).toEqual([]);
    now.data = { customer: { name: 'Las' }, invoices: [invoice({ total: 70_000 })] };
    const plain = words(InvoicesScreen({ partyId: 'p' })).join('\n');
    expect(plain).toContain('70,000');
    expect(plain).not.toContain(translate('en', 'shrBlind'));
  });
});
