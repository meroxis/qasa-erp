import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { todayIso } from '@qasa/core';
import type { DealView } from '../industry/pipeline-api.ts';
import { OwnerPhoneModal } from './Brief.tsx';
import { LineVoucher } from './Banking.tsx';
import { InstallmentEditor } from './Installments.tsx';
import { DealModal } from './Pipeline.tsx';

// What a form opens with and what it sends, run without a browser: the forms' own callbacks, with the server's answers
// played here.

const fixture = vi.hoisted(() => ({
  states: [] as unknown[], cursor: 0, effects: [] as (() => void)[],
  accounts: [] as { code: string; postable: boolean }[],
  // what each call was sent, and its answer
  sent: [] as { name: string; args: unknown[] }[],
  answers: {} as Record<string, unknown>,
  settings: { defaultRateX100: 142_000, postingAccounts: { cash: '1811' } }
}));
vi.mock('react', () => {
  const same = (a: unknown[] | undefined, b: unknown[] | undefined) => !!a && !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  return {
    useState<T>(initial: T | (() => T)) {
      const i = fixture.cursor++;
      if (!(i in fixture.states)) fixture.states[i] = typeof initial === 'function' ? (initial as () => T)() : initial;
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
    useCallback<T>(fn: T) { return fn; },
    useRef<T>(initial: T) {
      const i = fixture.cursor++;
      if (!(i in fixture.states)) fixture.states[i] = { current: initial };
      return fixture.states[i];
    },
    createContext: () => ({}), useContext: () => null
  };
});
/** An API of which every call is written down and answers what the test set (or never). */
const played = vi.hoisted(() => () => new Proxy({}, {
  get: (_, name: string) => (...args: unknown[]) => {
    fixture.sent.push({ name, args });
    if (!(name in fixture.answers)) return new Promise(() => {});
    const answer = fixture.answers[name];
    return typeof answer === 'function' ? (answer as (...a: unknown[]) => unknown)(...args) : Promise.resolve(answer);
  }
}));
vi.mock('../api.ts', () => ({ api: played(), ApiError: class extends Error {}, qs: () => '', request: () => new Promise(() => {}) }));
vi.mock('../industry/brief-api.ts', () => ({ briefApi: played() }));
vi.mock('../industry/banking-api.ts', () => ({ bankingApi: played() }));
vi.mock('../industry/pipeline-api.ts', () => ({ pipelineApi: played(), OPEN_STAGES: [], STAGES: [] }));
vi.mock('../industry/quotes-api.ts', () => ({ quotesApi: played() }));
vi.mock('../industry/PartyPicker.tsx', () => ({ PartyPicker: 'PartyPicker' }));
vi.mock('../industry/ReceiptApproval.tsx', () => ({ ReceiptApproval: 'ReceiptApproval', receiptDoneText: () => '' }));
vi.mock('../industry/ChequesAhead.tsx', () => ({ chequeBriefLines: () => [], ChequesBriefSection: 'ChequesBriefSection' }));
vi.mock('../industry/PrintDocument.tsx', () => ({ CompanyLine: 'CompanyLine', CompanyPrintFooter: 'CompanyPrintFooter', PaperLetterhead: 'PaperLetterhead', useLetterhead: () => null }));
vi.mock('../industry/printing.ts', () => ({ printDocument: () => {} }));
vi.mock('../plan-note.tsx', () => ({ PlanNote: 'PlanNote' }));
vi.mock('../Amount.tsx', () => ({ Amount: 'Amount', DocAmount: 'DocAmount', DualNote: 'DualNote', DualRateHint: 'DualRateHint', OwedTotal: 'OwedTotal', DINAR_ONLY: {}, amountTextOf: () => () => '', useAmountText: () => () => '' }));
vi.mock('../router.ts', () => ({ go: () => {}, href: (s: string) => s }));
vi.mock('../components.tsx', () => ({
  AccountCombo: 'AccountCombo', AmountInput: 'AmountInput', EmptyState: 'EmptyState', ErrorBox: 'ErrorBox', Icon: 'Icon', Modal: 'Modal', SearchCombo: 'SearchCombo', downloadCsv: () => {},
  useData: () => ({ accounts: fixture.accounts, settings: fixture.settings, permissions: ['sales'] }), useLoad: () => ({ data: [], error: null, reload: () => {} }), useMay: () => () => true,
  usePageNav: () => {}, useToast: () => () => {}
}));
vi.mock('../i18n.ts', () => ({ useI18n: () => ({ t: (s: string) => s, name: (n: { en: string }) => n.en, int: String, money: (n: number) => `money ${n}`, date: String, digitsOf: String, lang: 'en' }) }));

type Node = ReactElement<Record<string, unknown>>;
function flatten(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(flatten);
  if (!value || typeof value !== 'object' || !('props' in value)) return [];
  const node = value as Node;
  return [node, ...flatten(node.props.children)];
}
const invoke = (handler: unknown, ...args: unknown[]) => (handler as (...values: unknown[]) => unknown)(...args);
const sent = (name: string) => fixture.sent.filter((c) => c.name === name).map((c) => c.args);
/** The page drawn until nothing more is waiting: its effects run, and what they asked for answered. */
async function draw(page: () => unknown): Promise<Node[]> {
  for (;;) {
    fixture.cursor = 0;
    const nodes = flatten(page());
    const effects = fixture.effects.splice(0);
    if (!effects.length) return nodes;
    for (const fn of effects) fn();
    await new Promise((done) => setTimeout(done, 0));
  }
}
const button = (nodes: Node[], label: string) => nodes.find((n) => n.type === 'button' && [n.props.children].flat().includes(label))!;

beforeEach(() => {
  fixture.states = []; fixture.cursor = 0; fixture.effects = []; fixture.sent = []; fixture.answers = {};
  fixture.accounts = [{ code: '1811', postable: true }];
  vi.stubGlobal('window', { setTimeout: () => 0, clearTimeout: () => {} });
});

describe('a new installment contract from one of the customer\'s sales', () => {
  const sale = (id: string, extra: object) => ({ id, kind: 'sale', number: id, date: '2026-12-01', payment: 'credit', currency: 'IQD', total: 0, ...extra });
  const full = (id: string, total: number) => ({ id, total, lines: [{ itemName: { en: `Goods of ${id}` } }] });
  const page = () => InstallmentEditor({});
  const total = (nodes: Node[]) => nodes.find((n) => n.type === 'AmountInput' && n.props.ariaLabel === 'contractTotal')!.props;
  const picker = (nodes: Node[]) => nodes.find((n) => n.type === 'SearchCombo' && n.props.placeholder === 'chooseInvoice')!.props;
  async function chooseCustomer() {
    invoke((await draw(page)).find((n) => n.type === 'PartyPicker')!.props.onChange, 'p1');
    return draw(page);
  }

  it('takes the total of the invoice itself when the list came without totals (blind close), and shows no zero in the list', async () => {
    fixture.answers = { invoices: [sale('INV-1', { blind: true }), sale('INV-2', { blind: true })], invoice: (id: string) => Promise.resolve(full(id, id === 'INV-1' ? 70_000 : 90_000)) };
    const nodes = await chooseCustomer();
    expect((picker(nodes).options as { hint?: string }[]).map((o) => o.hint)).toEqual([undefined, undefined]);
    invoke(picker(nodes).onChange, 'INV-1');
    // until it is read: no total, never zero
    expect(total(await draw(page)).value).toBeNull();
    await Promise.resolve();
    expect(total(await draw(page)).value).toBe(70_000);
  });

  it('forgets the answer about a sale chosen before the one chosen now, and keeps an amount typed meanwhile', async () => {
    const waiting: Record<string, (v: unknown) => void> = {};
    fixture.answers = { invoices: [sale('INV-1', { blind: true }), sale('INV-2', { blind: true })], invoice: (id: string) => new Promise((done) => { waiting[id] = done; }) };
    const nodes = await chooseCustomer();
    invoke(picker(nodes).onChange, 'INV-1');
    invoke(picker(await draw(page)).onChange, 'INV-2');
    await draw(page);
    waiting['INV-1']!(full('INV-1', 70_000));
    await Promise.resolve();
    expect(total(await draw(page)).value).toBeNull();
    invoke(total(await draw(page)).onChange, 85_000);
    waiting['INV-2']!(full('INV-2', 90_000));
    await Promise.resolve();
    expect(total(await draw(page)).value).toBe(85_000);
  });

  it('is as before with the totals in the list', async () => {
    fixture.answers = { invoices: [sale('INV-1', { total: 70_000 })], invoice: new Promise(() => {}) };
    const nodes = await chooseCustomer();
    expect((picker(nodes).options as { hint?: string }[]).map((o) => o.hint)).toEqual(['money 70000']);
    invoke(picker(nodes).onChange, 'INV-1');
    expect(total(await draw(page)).value).toBe(70_000);
  });

  it('puts the first payment in the person\'s own safe when they are not sent the company\'s', async () => {
    fixture.accounts = [{ code: '1812', postable: true }];
    const nodes = await draw(page);
    invoke(nodes.find((n) => n.type === 'AmountInput' && n.props.ariaLabel === 'downPayment')!.props.onChange, 10_000);
    expect((await draw(page)).find((n) => n.type === 'AccountCombo')!.props.value).toBe('1812');
  });
});

describe('the owner\'s WhatsApp number', () => {
  /** What the server takes (packages/server/src/brief.ts, ownerPhone). */
  const SERVER = /^[0-9+ ()-]*$/;
  const save = async (typed: string) => {
    fixture.states = []; fixture.sent = [];
    const page = () => OwnerPhoneModal({ current: '', onClose() {}, onSaved() {} });
    invoke((await draw(page)).find((n) => n.type === 'input')!.props.onChange, { target: { value: typed } });
    const go = button(await draw(page), 'br_saveAndSend');
    expect(go.props.disabled, typed).toBe(false);
    invoke(go.props.onClick);
    return (sent('saveSettings')[0]![0] as { ownerPhone: string }).ownerPhone;
  };

  it('is sent as it will be dialled, however it was typed or pasted', async () => {
    for (const typed of ['٠٧٥٠ ١٢٣ ٤٥٦٧', '۰۷۵۰۱۲۳۴۵۶۷', '0750.123.4567', '0750/123/4567', '\u202a0750 123 4567\u202c', '0750 123 4567', '+964 750 123 4567']) {
      const number = await save(typed);
      expect(number, typed).toBe('+964 750 123 4567');
      expect(number).toMatch(SERVER);
    }
    for (const typed of ['+905321234567', '\u202a+905321234567\u202c']) expect(await save(typed), typed).toBe('+905321234567');
    // emptied: no number any more
    expect(await save('')).toBe('');
  });
});

describe('a deal opened to be changed', () => {
  const deal = (extra: Partial<DealView> = {}): DealView => ({
    id: 'd1', title: 'Shelves', party: { id: 'p1', code: 'C1', name: 'Las', phone: '0750 123 4567' }, name: 'Las', contactName: '', phone: '0770 555 1212', source: '', stage: 'lead', currency: 'IQD',
    value: 0, expectedDate: null, nextStep: '', nextDate: null, late: false, owner: '', quote: null, lostReason: '', notes: '', createdBy: 'Mer', createdAt: '', updatedAt: '', closedAt: null, actions: ['edit'], ...extra
  });
  /** Opens the deal, changes only the next step, and saves: what is sent. */
  async function saveNextStep(d: DealView | null) {
    fixture.states = []; fixture.sent = [];
    const page = () => DealModal({ deal: d, onClose() {}, onDone() {}, onCloseDeal() {} });
    invoke((await draw(page)).find((n) => n.type === 'input' && n.props.placeholder === 'pl_nextStepHint')!.props.onChange, { target: { value: 'Call' } });
    invoke(button(await draw(page), 'save').props.onClick);
    return (d ? sent('update')[0]![1] : sent('create')[0]![0]) as { phone: string; nextDate: string | null; nextStep: string };
  }

  it('keeps its own phone number, and stays without a next date when it had none', async () => {
    expect(await saveNextStep(deal())).toMatchObject({ phone: '0770 555 1212', nextDate: null, nextStep: 'Call' });
    expect(await saveNextStep(deal({ nextDate: '2026-12-30' }))).toMatchObject({ nextDate: '2026-12-30' });
    // the customer's number, sent because the deal has none of its own, is not made the deal's
    expect(await saveNextStep(deal({ phone: '0750 123 4567' }))).toMatchObject({ phone: '' });
    expect(await saveNextStep(deal({ party: null, name: 'Raz', contactName: 'Raz' }))).toMatchObject({ phone: '0770 555 1212' });
    // a new deal is followed up today, unless another day is chosen
    expect(await saveNextStep(null)).toMatchObject({ phone: '', nextDate: todayIso() });
  });
});

describe('the voucher made from a bank statement\'s line', () => {
  it('has no more of the bank\'s text than a voucher takes (300), also when the box is emptied', async () => {
    const line = { seq: 3, date: '2026-12-01', amount: -5_000, description: 'x'.repeat(400) };
    const page = () => LineVoucher({ statement: { id: 's1', currency: 'IQD' } as never, line: line as never, onClose() {}, onDone() {} });
    const text = (nodes: Node[]) => nodes.find((n) => n.type === 'input' && n.props.maxLength === 300)!.props;
    const nodes = await draw(page);
    expect(String(text(nodes).value)).toHaveLength(300);
    invoke(button(nodes, 'save').props.onClick);
    invoke(text(nodes).onChange, { target: { value: ' ' } });
    invoke(button(await draw(page), 'save').props.onClick);
    expect(sent('voucherFromLine').map((a) => (a[2] as { description: string }).description.length)).toEqual([300, 300]);
  });
});
