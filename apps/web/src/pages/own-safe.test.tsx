import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import type { ItemDetail } from '../api.ts';
import type { ReDepositView, ReProjectDetail, ReUnitView } from '../industry/real-estate-api.ts';
import type { RepairView } from '../industry/mobile-api.ts';
import type { RunView } from '../industry/payroll-api.ts';
import type { JobView } from '../industry/works-api.ts';
import { RefundModal, TakeModal } from '../industry/RealEstateDeposits.tsx';
import { StockCorrection } from '../industry/StockCorrection.tsx';
import { OpenShift } from '../pos/OpenShift.tsx';
import { PurchaseLabels } from './Clothing.tsx';
import { Handovers } from './Delivery.tsx';
import { DepositModal } from './EngineeringWorks.tsx';
import { Expenses } from './Expenses.tsx';
import { Collect } from './Generators.tsx';
import { BuyForm } from './Gold.tsx';
import { Recipes } from './Kitchen.tsx';
import { DeliverModal, TradeInModal } from './MobileShop.tsx';
import { AdvanceModal, PayForm } from './Payroll.tsx';
import { SellModal } from './RealEstate.tsx';
import { SellModal as SellSystem, VisitModal } from './Solar.tsx';
import { HelloResetCard } from './Users.tsx';

// What a form opens with and what it says, run without a browser: the forms' own state and buttons, with the server's
// answers played here.

const fixture = vi.hoisted(() => ({
  states: [] as unknown[], cursor: 0, effects: [] as (() => void)[],
  accounts: [] as { code: string; postable: boolean; name: { ar: string; en: string; ku: string } }[],
  settings: { defaultRateX100: 142_000, postingAccounts: { cash: '1811' } },
  // what each page's requests answered, in the order it asks
  loads: [] as unknown[], asked: 0,
  sent: [] as { name: string; args: unknown[] }[], answers: {} as Record<string, unknown>
}));
vi.mock('react', async (original) => {
  const same = (a: unknown[] | undefined, b: unknown[] | undefined) => !!a && !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  const slot = <T,>(first: () => T) => {
    const i = fixture.cursor++;
    if (!(i in fixture.states)) fixture.states[i] = first();
    return i;
  };
  return {
    ...(await original<typeof import('react')>()),
    useState<T>(initial: T | (() => T)) {
      const i = slot(() => (typeof initial === 'function' ? (initial as () => T)() : initial));
      return [fixture.states[i], (value: T | ((old: T) => T)) => {
        fixture.states[i] = typeof value === 'function' ? (value as (old: T) => T)(fixture.states[i] as T) : value;
      }];
    },
    useEffect(fn: () => void, deps?: unknown[]) {
      const i = fixture.cursor++;
      if (same(fixture.states[i] as unknown[] | undefined, deps)) return;
      fixture.states[i] = deps;
      fixture.effects.push(fn);
    },
    useMemo<T>(fn: () => T, deps?: unknown[]) {
      const i = fixture.cursor++;
      const kept = fixture.states[i] as { deps: unknown[] | undefined; value: T } | undefined;
      if (kept && same(kept.deps, deps)) return kept.value;
      const value = fn();
      fixture.states[i] = { deps, value };
      return value;
    },
    useCallback: <T,>(fn: T) => fn,
    useRef: <T,>(initial: T) => fixture.states[slot(() => ({ current: initial }))]
  };
});
/** An API of which every call is written down and answers what the test set (or never). */
const played = vi.hoisted(() => () => new Proxy({}, {
  get: (_, name: string) => (...args: unknown[]) => {
    fixture.sent.push({ name, args });
    return name in fixture.answers ? Promise.resolve(fixture.answers[name]) : new Promise(() => {});
  }
}));
vi.mock('../api.ts', async (original) => ({ ...(await original<typeof import('../api.ts')>()), api: played() }));
vi.mock('../industry/clothing-api.ts', async (original) => ({ ...(await original<typeof import('../industry/clothing-api.ts')>()), clothingApi: played() }));
vi.mock('../industry/pos-api.ts', async (original) => ({ ...(await original<typeof import('../industry/pos-api.ts')>()), posApi: played(), tillsApi: played() }));
vi.mock('../industry/restaurant-api.ts', async (original) => ({ ...(await original<typeof import('../industry/restaurant-api.ts')>()), restaurantApi: played() }));
vi.mock('../components.tsx', async (original) => ({
  ...(await original<typeof import('../components.tsx')>()),
  AccountCombo: 'AccountCombo', AmountInput: 'AmountInput', ErrorBox: 'ErrorBox', Icon: 'Icon', Modal: 'Modal', SearchCombo: 'SearchCombo',
  useData: () => ({ accounts: fixture.accounts, settings: fixture.settings, permissions: ['admin'] }),
  useLoad: () => ({ data: fixture.loads[fixture.asked++] ?? null, error: null, loading: false, reload: () => {} }),
  useMay: () => () => true, usePageNav: () => {}, useToast: () => () => {}
}));
vi.mock('../i18n.ts', async (original) => {
  const real = await original<typeof import('../i18n.ts')>();
  return { ...real, useI18n: () => real.makeI18n('en', 'western', () => {}, () => {}) };
});

type Node = ReactElement<Record<string, unknown>>;
function flatten(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(flatten);
  if (!value || typeof value !== 'object' || !('props' in value)) return [];
  const node = value as Node;
  return [node, ...flatten(node.props.children)];
}
/** The form drawn until its effects have nothing more to do. */
function draw(form: () => unknown): Node[] {
  for (let times = 0; times < 20; times++) {
    fixture.cursor = 0;
    fixture.asked = 0;
    const nodes = flatten(form());
    const effects = fixture.effects.splice(0);
    if (!effects.length) return nodes;
    for (const fn of effects) fn();
  }
  throw new Error('the form never settles');
}
const invoke = (handler: unknown, ...args: unknown[]) => (handler as (...values: unknown[]) => unknown)(...args);
const settled = () => new Promise((done) => setTimeout(done, 0));
const safe = (nodes: Node[]) => nodes.find((n) => n.type === 'AccountCombo')?.props.value;
const account = (code: string) => ({ code, postable: code.length > 3, name: { ar: code, en: `Account ${code}`, ku: code } });

beforeEach(() => {
  fixture.states = []; fixture.effects = []; fixture.loads = []; fixture.sent = []; fixture.answers = {};
  fixture.accounts = [];
  vi.stubGlobal('window', { setTimeout: () => 0, clearTimeout: () => {}, addEventListener: () => {}, removeEventListener: () => {} });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
});

const nothing = () => {};
const unit = { id: 'u1', number: '1', building: '', party: null, price: 100_000, status: 'available' } as unknown as ReUnitView;
const forms: Record<string, () => unknown> = {
  'a deposit on a unit': () => TakeModal({ unit, currency: 'IQD', onClose: nothing, onDone: nothing }),
  'a deposit given back': () => RefundModal({ unit, deposit: { id: 'd1', amount: 1_000, currency: 'IQD', party: { id: 'p1', name: 'Las' } } as unknown as ReDepositView, onClose: nothing, onDone: nothing }),
  'a unit sold': () => SellModal({ unit, project: { currency: 'IQD', name: 'P' } as unknown as ReProjectDetail, onClose: nothing, onDone: nothing }),
  'a deposit on a job': () => DepositModal({ job: { id: 'j1', number: 'J-1', currency: 'IQD', remaining: 1_000 } as unknown as JobView, onClose: nothing, onDone: nothing }),
  'a phone taken in': () => TradeInModal({ onClose: nothing, onDone: nothing }),
  'a repair handed over': () => DeliverModal({ repair: { id: 'r1', number: 'R-1', currency: 'IQD', estimate: 5_000, warranty: null } as unknown as RepairView, onClose: nothing, onDone: nothing }),
  'salaries paid': () => PayForm({ run: { date: '2026-12-01', currency: 'IQD', totals: { net: 1_000 } } as unknown as RunView, busy: false, error: null, onPay: nothing, onCancel: nothing }),
  'an advance': () => AdvanceModal({ onClose: nothing, onDone: nothing }),
  'old gold bought': () => BuyForm({ onClose: nothing, onDone: nothing }),
  'a solar system sold': () => SellSystem({ system: { job: { id: 'j2', number: 'J-2', currency: 'IQD', customer: { name: 'Las' }, party: null, price: 1_000, deposits: 0, remaining: 1_000 } } as unknown as Parameters<typeof SellSystem>[0]['system'], onClose: nothing, onDone: nothing }),
  'a paid visit': () => VisitModal({ plan: { id: 'm1', price: 25_000, currency: 'IQD', party: { id: 'p1', name: 'Las' } } as unknown as NonNullable<Parameters<typeof VisitModal>[0]['plan']>, onClose: nothing, onDone: nothing }),
  'a new shift': () => OpenShift({ onOpened: nothing }),
  'an expense': () => Expenses()
};

describe('the safe a form opens with', () => {
  it('is the company\'s for everyone who may use it, whatever other safes there are', () => {
    for (const [name, form] of Object.entries(forms)) {
      fixture.states = [];
      // (a branch's safe that comes before the company's in the list changes nothing)
      fixture.accounts = ['181', '1810', '1811', '1812', '1831'].map(account);
      expect(safe(draw(form)), name).toBe('1811');
    }
  });

  it('is their own for someone limited to a branch, never a bank', () => {
    for (const [name, form] of Object.entries(forms)) {
      fixture.states = [];
      fixture.accounts = ['181', '1831', '1812', '1813'].map(account);
      expect(safe(draw(form)), name).toBe('1812');
    }
  });

  it('is found on a page opened before the accounts are there, and a safe chosen since stays', () => {
    for (const name of ['a new shift', 'an expense']) {
      fixture.states = [];
      fixture.accounts = [];
      draw(forms[name]!);
      fixture.accounts = ['1812', '1813'].map(account);
      const nodes = draw(forms[name]!);
      expect(safe(nodes), name).toBe('1812');
      invoke(nodes.find((n) => n.type === 'AccountCombo')!.props.onChange, '1813');
      fixture.accounts = [...fixture.accounts];
      expect(safe(draw(forms[name]!)), name).toBe('1813');
    }
  });

  it('is their own for the collector of a generator, also when the page opened first or the last one used is not theirs', () => {
    const form = () => Collect({ summary: null, onChange: nothing });
    for (const [codes, code] of [[['1811', '1812'], '1811'], [['1831', '1812'], '1812']] as const) {
      fixture.states = [];
      fixture.accounts = [];
      draw(form);
      fixture.accounts = codes.map(account);
      draw(form);
      expect(fixture.states).toContain(code);
      expect(fixture.states.includes('1811')).toBe(code === '1811');
    }
  });

  it('is their own for what a driver hands over, never the driver\'s', () => {
    const driver = { id: 'dr', name: 'Raz', phone: '', active: true, cashAccount: '1812', holding: 9_000 };
    const form = () => Handovers({ available: true });
    for (const [codes, code] of [[['1811', '1812', '1813'], '1811'], [['1831', '1812', '1813'], '1813']] as const) {
      fixture.states = [];
      fixture.accounts = codes.map(account);
      fixture.loads = [[driver], []];
      invoke(draw(form).find((n) => n.type === 'button' && String(n.props.className).includes('primary'))!.props.onClick);
      expect(safe(draw(form))).toBe(code);
    }
  });

  it('is the one shown when an expense has only one to come from', () => {
    fixture.accounts = [account('1812')];
    expect(safe(draw(forms['an expense']!))).toBeUndefined();
    expect(fixture.states).toContain('1812');
    // only a bank: it is chosen, not taken
    fixture.states = [];
    fixture.accounts = [account('1831')];
    expect(safe(draw(forms['an expense']!))).toBe('');
  });

  it('is asked for by a new shift when there is none to use', () => {
    fixture.accounts = [account('1831')];
    fixture.loads = [[{ id: 'w1', code: 'W1', name: { ar: 'م', en: 'M', ku: 'م' }, active: true }]];
    const open = (nodes: Node[]) => nodes.find((n) => n.type === 'button' && String(n.props.className).includes('primary'))!.props.disabled;
    const nodes = draw(forms['a new shift']!);
    expect([safe(nodes), open(nodes)]).toEqual(['', true]);
    invoke(nodes.find((n) => n.type === 'AccountCombo')!.props.onChange, '1831');
    expect(open(draw(forms['a new shift']!))).toBe(false);
  });

  it('is their own for goods bought before and paid in cash, in a stock correction', () => {
    const item = { id: 'i1', code: 'C1', name: { ar: 'ق', en: 'Cable', ku: 'ک' }, unit: 'piece', units: [], stock: [], purchasePrice: 500, purchaseCurrency: 'IQD', trackBatches: false } as unknown as ItemDetail;
    const form = () => StockCorrection({ item, initialReason: 'purchase_missing', onClose: nothing, onDone: nothing });
    for (const [codes, code] of [[['1811', '1812'], '1811'], [['1831', '1812'], '1812']] as const) {
      fixture.states = [];
      fixture.accounts = codes.map(account);
      draw(form);
      expect(fixture.states).toContain(code);
    }
  });
});

describe('a page\'s own words', () => {
  const alerts = (nodes: Node[]) => nodes.filter((n) => n.props.role === 'alert').map((n) => n.props.children);
  const errors = (nodes: Node[]) => nodes.filter((n) => n.type === 'ErrorBox').map((n) => n.props.error).filter(Boolean);

  it('say that a purchase has no such number, or no colours and sizes, when its labels are asked for', async () => {
    const page = () => PurchaseLabels();
    const ask = async () => {
      invoke(draw(page).find((n) => n.type === 'button')!.props.onClick);
      invoke(draw(page).find((n) => n.type === 'input')!.props.onChange, { target: { value: 'PI-2026-0007' } });
      invoke(draw(page).find((n) => n.type === 'button' && n.props.className === 'btn primary')!.props.onClick);
      await settled(); await settled();
      return draw(page);
    };
    fixture.answers = { invoices: [] };
    let nodes = await ask();
    expect([alerts(nodes), errors(nodes)]).toEqual([['No posted purchase invoice has this number.'], []]);
    fixture.states = [];
    fixture.answers = { invoices: [{ id: 'p1', number: 'PI-2026-0007' }], invoiceVariants: { lines: [] } };
    nodes = await ask();
    expect([alerts(nodes), errors(nodes)]).toEqual([['This invoice has no clothing from the models.'], []]);
  });

  it('say which quantity of a recipe is wrong, until it is right', async () => {
    const name = (n: string) => ({ ar: n, en: n, ku: n });
    fixture.loads = [
      [{ id: 'd1', code: 'D1', name: name('Kebab'), unit: 'piece', trackStock: false, salePrice: 5_000, saleCurrency: 'IQD' }, { id: 'i1', code: 'I1', name: name('Meat'), unit: 'kg', trackStock: true, trackBatches: false }],
      [{ itemId: 'd1', parts: [{ ingredientId: 'i1', qtyMilli: 200, stockMilli: 1_000, unit: 'kg', name: name('Meat') }] }]
    ];
    fixture.answers = { saveRecipe: null };
    const page = () => Recipes({ who: { admin: true, stock: true } as never });
    const quantity = (nodes: Node[]) => nodes.find((n) => n.type === 'input' && n.props.inputMode === 'decimal')!.props;
    const save = (nodes: Node[]) => nodes.find((n) => n.type === 'button' && n.props.className === 'btn primary')!.props;
    invoke(draw(page).find((n) => 'onOpen' in n.props)!.props.onOpen);
    invoke(quantity(draw(page)).onChange, { target: { value: '0' } });
    invoke(save(draw(page)).onClick);
    await settled();
    let nodes = draw(page);
    expect([alerts(nodes), errors(nodes)]).toEqual([['The quantity on line 1 is not right.'], []]);
    expect(fixture.sent).toEqual([]);
    invoke(quantity(nodes).onChange, { target: { value: '0.25' } });
    invoke(save(draw(page)).onClick);
    await settled();
    nodes = draw(page);
    expect(alerts(nodes)).toEqual([]);
    expect(fixture.sent).toEqual([{ name: 'saveRecipe', args: ['d1', [{ ingredientId: 'i1', qtyMilli: 250 }]] }]);
  });

  it('say that the Windows account could not be read', async () => {
    fixture.loads = [{ bound: false }];
    vi.stubGlobal('window', { qasaDesktop: { windowsAccount: async () => null } });
    const page = () => HelloResetCard();
    invoke(draw(page).filter((n) => n.type === 'button').at(0)!.props.onClick);
    await settled();
    const nodes = draw(page);
    expect([alerts(nodes), errors(nodes)]).toEqual([['The Windows account on this PC could not be read'], []]);
  });
});
