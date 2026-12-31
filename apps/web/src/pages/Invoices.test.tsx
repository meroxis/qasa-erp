import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import type { CurrencyCode } from '@qasa/core';
import { InvoiceDetail, InvoiceEditor, LicenceChip, licenceNote } from './Invoices.tsx';
import { api, ApiError, type ControlledAtPost } from '../api.ts';
import { pricesApi } from '../industry/prices-api.ts';
import { printDocument, whenQuiet } from '../industry/printing.ts';
import { go } from '../router.ts';

// Exercise the editor's actual selection and save callbacks without a browser or company database.
const fixture = vi.hoisted(() => ({
  states: [] as unknown[], cursor: 0, first: true, effects: [] as (() => void)[],
  item: { id: 'sample', code: 'I1', name: { ar: 'meroxis', en: 'meroxis', ku: 'meroxis' }, unit: 'service', saleCurrency: 'USD' as CurrencyCode, salePrice: 1000, trackStock: false, qtyMilli: 0, value: 0 },
  // what the signed-in person may change (undefined: not known, as before these tests)
  permissions: undefined as string[] | undefined,
  steps: [] as string[],
  // how often what was typed about the patient was kept for the next try, and dropped after the sale
  kept: 0, forgotten: 0,
  toasts: [] as string[],
  reloads: 0,
  // each wait for the paper to be ready (its design, barcode and balance loaded): how many steps had been taken by then
  waits: [] as number[],
  // a pharmacy's controlled-medicine question: the sales this page asked about itself, the sales left for the page
  // that opens next, and the sale each page was opened to ask about
  checked: [] as string[],
  askOnOpen: [] as string[],
  promptFor: [] as (string | undefined)[],
  // the lines whose quantity got the cursor after an item was added from the item box
  focused: [] as number[],
  // 2.1: what the page asked before posting a sale with controlled medicines, and the answer it gets (null: closed)
  asked: [] as { lines: { lineNo: number; itemId: string; rxSeen?: boolean }[]; partyLicenceNo: string | null }[],
  answer: [] as ControlledAtPost[] | null,
  // how many steps had been taken when it was asked
  askedAfter: [] as number[],
  parties: [] as object[],
  // the accounts as the server sends them: for someone limited to a branch, without the safes of the others
  accounts: [{ code: '1811', postable: true }],
  licencePolicy: 'off',
  rx: new Set<string>(),
  // a draft saved earlier, as the server gives it to the editor
  draft: {
    id: 'd1', kind: 'sale', status: 'draft', actions: ['edit', 'delete', 'post'], date: '2026-11-13', partyId: null, warehouseId: 'w', currency: 'IQD',
    rateX100: 100, payment: 'cash', cashAccountCode: '1811', discount: 0, notes: '',
    lines: [{ itemId: 'sample', qtyMilli: 1000, unitPrice: 14200, description: '', lineUnit: null, unitQtyMilli: null, batchNo: null, expiry: null, batchId: null }]
  }
}));
vi.mock('react', () => ({
  useState<T>(initial: T | (() => T)) {
    const i = fixture.cursor++;
    if (!(i in fixture.states)) fixture.states[i] = typeof initial === 'function' ? (initial as () => T)() : initial;
    return [fixture.states[i], (value: T | ((old: T) => T)) => {
      fixture.states[i] = typeof value === 'function' ? (value as (old: T) => T)(fixture.states[i] as T) : value;
    }];
  },
  useEffect(fn: () => void) { if (fixture.first) fixture.effects.push(fn); },
  useMemo<T>(fn: () => T) { return fn(); },
  useCallback<T>(fn: T) { return fn; },
  useRef<T>(initial: T) {
    const i = fixture.cursor++;
    if (!(i in fixture.states)) fixture.states[i] = { current: initial };
    return fixture.states[i];
  }
}));
// the price list answer never arrives here, so the catalog price is what gets saved
vi.mock('../industry/categories-api.ts', () => ({ categoriesApi: { list: () => [] }, inCategory: () => true }));
vi.mock('../industry/CatalogPickers.tsx', () => ({ CategoryOptions: 'CategoryOptions' }));
vi.mock('../industry/prices-api.ts', () => ({ pricesApi: { priceFor: vi.fn(() => new Promise(() => {})) } }));
vi.mock('../industry/PartyPicker.tsx', () => ({ PartyPicker: 'PartyPicker' }));
// the item box (1.4.2: it can add an item); a page's list with the items added there
vi.mock('../industry/QuickItemForm.tsx', () => ({ ItemPicker: 'ItemPicker', withAdded: (list: unknown[] | null, added: unknown[]) => [...(list ?? []), ...added], focusLineQty: (key: number) => { fixture.focused.push(key); } }));
vi.mock('../industry/PharmacyPrompts.tsx', () => ({
  RxTick: 'RxTick', usePharmacyOn: () => false, useRxItems: () => fixture.rx,
  useControlledBefore: () => ({ dialog: null, ask: async (sale: (typeof fixture.asked)[number]) => { fixture.asked.push(sale); fixture.askedAfter.push(fixture.steps.length); return fixture.answer; }, refresh: () => {}, refused: () => { fixture.kept += 1; }, forget: () => { fixture.forgotten += 1; } }),
  askControlledOnOpen: (id: string) => { fixture.askOnOpen.push(id); },
  useControlledPrompt: (openedId?: string) => { fixture.promptFor.push(openedId); return { dialog: null, check: (id: string) => { fixture.checked.push(id); } }; }
}));
vi.mock('../industry/PrintDocument.tsx', () => ({ DesignedPrint: 'DesignedPrint' }));
vi.mock('../industry/print-model.ts', async (original) => ({
  lineBatches: (await original<typeof import('../industry/print-model.ts')>()).lineBatches,
  invoiceModel: (v: { id: string }) => ({ doc: 'sale', id: v.id })
}));
vi.mock('../industry/printing.ts', () => ({
  afterPaint: async () => {}, whenQuiet: vi.fn(async () => { fixture.waits.push(fixture.steps.length); return true; }),
  printDocument: vi.fn(async () => { fixture.steps.push('print'); return 'printed'; })
}));
/** A draft as the server answers it: its lines numbered from 1, in the order they were sent. */
const savedLines = vi.hoisted(() => (body: { lines: { unit?: string; unitQtyMilli?: number }[] }) => body.lines.map((l, i) => (
  { description: '', batchNo: null, expiry: null, batchId: null, ...l, unit: 'piece', lineUnit: l.unit ?? null, unitQtyMilli: l.unitQtyMilli ?? null, lineNo: i + 1, itemName: fixture.item.name })));
vi.mock('../api.ts', () => ({
  ApiError: class extends Error {
    status: number; code: string; details: unknown;
    constructor(status: number, code: string, details: unknown) { super(code); this.status = status; this.code = code; this.details = details; }
  },
  pendingRequests: () => 0,
  api: {
    parties: () => fixture.parties, medicineSettings: () => ({ licencePolicy: fixture.licencePolicy, controlledPolicy: 'warn' }), warehouses: () => [{ id: 'w', active: true, name: fixture.item.name }], items: () => [fixture.item],
    invoice: vi.fn(async () => fixture.draft),
    createInvoice: vi.fn(async (body: Parameters<typeof savedLines>[0]) => { fixture.steps.push('create'); return { id: 'draft', actions: ['edit', 'delete', 'post'], lines: savedLines(body), partyLicenceNo: null }; }),
    updateInvoice: vi.fn(async (id: string, body: Parameters<typeof savedLines>[0]) => { fixture.steps.push('update'); return { id, actions: ['edit', 'delete', 'post'], lines: savedLines(body), partyLicenceNo: null }; }),
    postInvoice: vi.fn(async (id: string) => {
      fixture.steps.push('post');
      return { id, kind: 'sale', status: 'posted', number: 'INV-2026-0007', date: '2026-11-13', partyId: null, partyName: null, total: 14200, currency: 'IQD', actions: ['cancel'] };
    })
  }
}));
vi.mock('../components.tsx', () => ({
  AccountCombo: 'AccountCombo', AmountInput: 'AmountInput', ErrorBox: 'ErrorBox', Icon: 'Icon', InvoiceStatusChip: 'InvoiceStatusChip',
  Modal: 'Modal', QtyInput: 'QtyInput', SearchCombo: 'SearchCombo', SplitButton: 'SplitButton',
  useData: () => ({ accounts: fixture.accounts, settings: { companyName: fixture.item.name, defaultRateX100: 142000, postingAccounts: { cash: '1811' } }, reloadAccounts: async () => {}, permissions: fixture.permissions, userKey: 'name:Mer' }),
  useLoad: (fn: () => unknown) => ({ data: fn(), reload: () => { fixture.reloads++; } }), usePageNav: () => {}, useLandHome: () => false,
  useToast: () => (m: string) => { fixture.toasts.push(m); }
}));
vi.mock('../i18n.ts', () => ({ useI18n: () => ({
  t: (s: string) => s, name: (n: { en: string }) => n.en, int: String, money: String, date: String, digitsOf: String, lang: 'en'
}) }));
vi.mock('../router.ts', () => ({ go: vi.fn(), href: (s: string) => s }));
// (the dinar-and-dollar amounts need React's context: here the totals are plain elements like the rest)
vi.mock('../Amount.tsx', () => ({ Amount: 'Amount', DocAmount: 'DocAmount', DualRateHint: 'DualRateHint' }));
vi.mock('./Parties.tsx', () => ({ InvoicesTable: 'InvoicesTable' }));
vi.mock('./Items.tsx', () => ({ averageCost: () => 0, qtyText: (_: unknown, milli: number) => String(milli / 1000), unitName: (_: unknown, unit: string) => unit }));

type Node = ReactElement<Record<string, unknown>>;
function flatten(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(flatten);
  if (!value || typeof value !== 'object' || !('props' in value)) return [];
  const node = value as Node;
  return [node, ...flatten(node.props.children)];
}
function render(kind: 'sale' | 'purchase' = 'sale') { fixture.cursor = 0; return flatten(InvoiceEditor({ kind })); }
function invoke(handler: unknown, ...args: unknown[]) { return (handler as (...values: unknown[]) => unknown)(...args); }
/** The first render, with its effects run (the defaults a new invoice starts with). */
function open(kind: 'sale' | 'purchase' = 'sale') { render(kind); fixture.effects.forEach((fn) => fn()); fixture.first = false; }
const saveButton = (kind: 'sale' | 'purchase' = 'sale') => render(kind).find((n) => n.type === 'SplitButton')!;
const choiceKeys = (button: Node) => (button.props.choices as { key: string }[]).map((c) => c.key);
const savedBar = (nodes: Node[]) => nodes.find((n) => n.type === 'div' && String(n.props.className).includes('saved-strip'));
const lineItems = (nodes: Node[]) => nodes.filter((n) => n.type === 'ItemPicker' && n.props.ariaLabel === 'item').map((n) => n.props.value);
function pickSample(kind: 'sale' | 'purchase' = 'sale') {
  invoke(render(kind).find((n) => n.type === 'ItemPicker' && n.props.ariaLabel === 'item')!.props.onChange, fixture.item.id);
}

/** The editor opened on a draft saved earlier (the edit-invoice page). */
function renderDraft() { fixture.cursor = 0; return flatten(InvoiceEditor({ id: fixture.draft.id })); }
/** Forgets the page that was open: the next render is another page, opening. */
function leavePage() { fixture.states = []; fixture.first = true; fixture.effects = []; fixture.promptFor = []; }

beforeEach(() => {
  fixture.states = []; fixture.cursor = 0; fixture.first = true; fixture.effects = [];
  fixture.permissions = undefined; fixture.steps = []; fixture.kept = 0; fixture.forgotten = 0; fixture.toasts = []; fixture.reloads = 0;
  fixture.checked = []; fixture.askOnOpen = []; fixture.promptFor = []; fixture.waits = []; fixture.focused = [];
  fixture.asked = []; fixture.askedAfter = []; fixture.answer = []; fixture.parties = []; fixture.accounts = [{ code: '1811', postable: true }]; fixture.licencePolicy = 'off'; fixture.rx = new Set();
  vi.clearAllMocks();
});
afterEach(() => { vi.unstubAllGlobals(); });

/** A window that answers the Post question and keeps the editor's key listener, as the browser would. */
function stubWindow(confirm = true) {
  const keys: ((e: unknown) => void)[] = [];
  vi.stubGlobal('window', {
    confirm: () => { fixture.steps.push('confirm'); return confirm; },
    setTimeout: (fn: () => void) => { fn(); return 0; },
    addEventListener: (type: string, fn: (e: unknown) => void) => { if (type === 'keydown') keys.push(fn); },
    removeEventListener: () => {}
  });
  vi.stubGlobal('document', { querySelector: () => null });
  return keys;
}

it('puts an item added from the item box straight on the line, priced, with a new empty line after it (1.4.2)', async () => {
  open();
  const made = { ...fixture.item, id: 'made', code: 'I-0099', salePrice: 1750, saleCurrency: 'IQD' };
  invoke(render().find((n) => n.type === 'ItemPicker' && n.props.ariaLabel === 'item')!.props.onCreated, made);
  const nodes = render();
  expect(lineItems(nodes)).toEqual(['made', '']);
  expect(nodes.find((n) => n.type === 'AmountInput' && n.props.ariaLabel === 'unitPrice')!.props.value).toBe(1750);
  // the box offers it from now on, and a sale says a new item has no stock yet
  const box = nodes.find((n) => n.type === 'ItemPicker')!;
  expect((box.props.options as { id: string }[]).some((o) => o.id === 'made')).toBe(true);
  expect(box.props.sale).toBe(true);
  // it sells from the invoice's warehouse (the form can enter what is on the shelf there), and the cursor goes on to its quantity
  expect(box.props.warehouseId).toBe('w');
  expect(box.props.stockOnly).toBe(false);
  expect(fixture.focused).toEqual([expect.any(Number)]);
  await invoke(nodes.find((n) => n.type === 'SplitButton')!.props.onRun, 'draft');
  expect(api.createInvoice).toHaveBeenCalledWith(expect.objectContaining({ lines: [{ itemId: 'made', qtyMilli: 1000, unitPrice: 1750 }] }));
});

it("puts a weighed item added from a scale's label on the line with the label's weight, in its base unit (1.4.2 review)", async () => {
  open();
  // made from label 2100017 01250 3 (or one already there chosen for it), even one that sells by a box of 5 kg
  const tomato = {
    ...fixture.item, id: 'tomato', code: 'I-0100', barcode: '2100017', unit: 'kg', salePrice: 1500, saleCurrency: 'IQD',
    saleUnit: 'box', units: [{ unit: 'box', factorMilli: 5_000, barcode: '', salePrice: null }]
  };
  invoke(render().find((n) => n.type === 'ItemPicker' && n.props.ariaLabel === 'item')!.props.onCreated, tomato, 1250);
  const nodes = render();
  expect(lineItems(nodes)).toEqual(['tomato', '']);
  expect(nodes.find((n) => n.type === 'QtyInput' && n.props.ariaLabel === 'qty')!.props.value).toBe(1250);
  expect(nodes.find((n) => n.type === 'AmountInput' && n.props.ariaLabel === 'unitPrice')!.props.value).toBe(1500);
  await invoke(nodes.find((n) => n.type === 'SplitButton')!.props.onRun, 'draft');
  expect(api.createInvoice).toHaveBeenCalledWith(expect.objectContaining({ lines: [{ itemId: 'tomato', qtyMilli: 1250, unitPrice: 1500 }] }));
});

it.each([
  ['USD', 'IQD', 1000, 14200],
  ['IQD', 'USD', 14200, 1000],
  ['USD', 'USD', 1000, 1000],
  ['IQD', 'IQD', 14200, 14200]
] as const)('selects and saves a %s catalog price on a %s invoice correctly', async (from, to, amount, expected) => {
  fixture.item.saleCurrency = from; fixture.item.salePrice = amount;
  open();
  const currency = render().find((n) => n.type === 'button' && n.props.children === (to === 'USD' ? 'usdName' : 'iqdName'))!;
  invoke(currency.props.onClick);
  pickSample();
  const nodes = render();
  expect(nodes.find((n) => n.type === 'AmountInput' && n.props.ariaLabel === 'unitPrice')!.props.value).toBe(expected);
  // "Save as draft" is one of the save button's ways
  await invoke(nodes.find((n) => n.type === 'SplitButton')!.props.onRun, 'draft');
  expect(api.createInvoice).toHaveBeenCalledWith(expect.objectContaining({
    currency: to, rateX100: to === 'IQD' ? 100 : 142000,
    lines: [{ itemId: 'sample', qtyMilli: 1000, unitPrice: expected }]
  }));
  // a draft is not posted, and its own page opens as before
  expect(api.postInvoice).not.toHaveBeenCalled();
  expect(go).toHaveBeenCalledWith('invoice/draft');
});

it('asks for the customer price at the invoice\'s own rate when the item is priced in the other currency', () => {
  fixture.item.saleCurrency = 'IQD'; fixture.item.salePrice = 15000;
  open();
  invoke(render().find((n) => n.type === 'button' && n.props.children === 'usdName')!.props.onClick);
  invoke(render().find((n) => n.type === 'input' && n.props['aria-label'] === 'rate')!.props.onChange, { target: { value: '1500' } });
  invoke(render().find((n) => n.type === 'ItemPicker' && n.props.ariaLabel === 'item')!.props.onChange, fixture.item.id);
  expect(pricesApi.priceFor).toHaveBeenLastCalledWith('sample', null, 'USD', 150000);
  // the same currency needs no conversion, so no rate is sent
  invoke(render().find((n) => n.type === 'button' && n.props.children === 'iqdName')!.props.onClick);
  invoke(render().find((n) => n.type === 'ItemPicker' && n.props.ariaLabel === 'item')!.props.onChange, fixture.item.id);
  expect(pricesApi.priceFor).toHaveBeenLastCalledWith('sample', null, 'IQD', null);
});

describe('the customer box', () => {
  it('is a picker that can add a customer on a sale and a supplier on a purchase', () => {
    open();
    const sale = render().find((n) => n.type === 'PartyPicker')!;
    expect(sale.props).toMatchObject({ type: 'customer', emptyLabel: 'walkIn', placeholder: 'chooseCustomer' });
    // a party added in the picker is chosen, and the page loads its list again
    invoke(sale.props.onCreated, { id: 'p9' });
    expect(fixture.reloads).toBe(1);
    fixture.states = []; fixture.first = true; fixture.effects = [];
    open('purchase');
    const purchase = render('purchase').find((n) => n.type === 'PartyPicker')!;
    expect(purchase.props).toMatchObject({ type: 'supplier', placeholder: 'chooseSupplier' });
    expect(purchase.props.emptyLabel).toBeUndefined();
  });
});

describe('the one save button', () => {
  it('offers "Save, print and next" first on a sale and "Save and next" first on a purchase, with F9', () => {
    open();
    const sale = saveButton();
    expect(choiceKeys(sale)).toEqual(['print_next', 'print', 'next', 'whatsapp', 'post', 'draft']);
    expect(sale.props).toMatchObject({ current: 'print_next', shortcut: 'F9' });
    expect((sale.props.choices as { key: string; label: string }[])[0]).toMatchObject({ label: 'sv_print_next', hint: 'sv_hint_print_next' });
    fixture.states = []; fixture.first = true; fixture.effects = [];
    open('purchase');
    const purchase = saveButton('purchase');
    expect(choiceKeys(purchase)).toEqual(['next', 'print_next', 'print', 'post', 'draft']);
    expect(purchase.props.current).toBe('next');
  });

  it('posts, prints and opens a fresh invoice, in that order, and names the one saved last', async () => {
    stubWindow();
    open();
    invoke(render().find((n) => n.type === 'PartyPicker')!.props.onChange, 'p1');
    pickSample();
    await invoke(saveButton().props.onRun, 'print_next');
    expect(fixture.steps).toEqual(['confirm', 'create', 'post', 'print']);
    expect(printDocument).toHaveBeenCalledWith('invoice');
    // the page stays: no other page opens, and the invoice starts empty again
    expect(go).not.toHaveBeenCalled();
    const nodes = render();
    expect(nodes.find((n) => n.type === 'PartyPicker')!.props.value).toBe('');
    expect(lineItems(nodes)).toEqual(['']);
    // the stock and the balances are read again
    expect(fixture.reloads).toBe(2);
    expect(savedBar(nodes)!.props.className).toContain('ok');
    expect(nodes.some((n) => n.type === 'DesignedPrint')).toBe(true);
    expect(nodes.some((n) => n.type === 'a' && n.props.href === 'invoice/draft')).toBe(true);
    // the next invoice is a new one, not a change to the one just posted
    pickSample();
    await invoke(saveButton().props.onRun, 'next');
    expect(api.createInvoice).toHaveBeenCalledTimes(2);
    expect(api.updateInvoice).not.toHaveBeenCalled();
  });

  it('remembers the way used last as the main button, and F9 presses it', async () => {
    const keys = stubWindow();
    open();
    pickSample();
    await invoke(saveButton().props.onRun, 'next');
    expect(saveButton().props.current).toBe('next');
    expect(fixture.steps).toEqual(['confirm', 'create', 'post']);
    // F9 anywhere on the page
    expect(keys).toHaveLength(1);
    pickSample();
    fixture.steps = [];
    render();
    keys[0]!({ key: 'F9', preventDefault: () => {} });
    await vi.waitFor(() => expect(fixture.steps).toEqual(['confirm', 'create', 'post']));
    // a held-down key or Ctrl+F9 does nothing
    fixture.steps = [];
    keys[0]!({ key: 'F9', repeat: true, preventDefault: () => {} });
    keys[0]!({ key: 'F9', ctrlKey: true, preventDefault: () => {} });
    expect(fixture.steps).toEqual([]);
  });

  it('prints nothing and keeps the invoice open with the reason when posting is refused', async () => {
    stubWindow();
    open();
    pickSample();
    const refusal = new Error('stock_insufficient');
    vi.mocked(api.postInvoice).mockRejectedValueOnce(refusal);
    await invoke(saveButton().props.onRun, 'print_next');
    expect(fixture.steps).toEqual(['confirm', 'create']);
    expect(printDocument).not.toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();
    const nodes = render();
    expect(nodes.find((n) => n.type === 'ErrorBox')!.props.error).toBe(refusal);
    // the line is still there, and no "saved" bar is shown
    expect(lineItems(nodes)).toEqual(['sample', '']);
    expect(savedBar(nodes)).toBeUndefined();
    // trying again changes the draft already saved instead of making a second one
    fixture.steps = [];
    await invoke(saveButton().props.onRun, 'print_next');
    expect(fixture.steps).toEqual(['confirm', 'update', 'post', 'print']);
    expect(api.createInvoice).toHaveBeenCalledTimes(1);
  });

  it('keeps the invoice posted and says so when the paper does not print', async () => {
    stubWindow();
    open();
    pickSample();
    vi.mocked(printDocument).mockResolvedValueOnce('failed');
    await invoke(saveButton().props.onRun, 'print_next');
    expect(api.postInvoice).toHaveBeenCalledTimes(1);
    expect(fixture.toasts).toEqual(['sv_notPrinted']);
    const nodes = render();
    expect(savedBar(nodes)!.props.className).toContain('warn');
    // "Print" in the bar tries again, and the bar follows
    await invoke(nodes.find((n) => n.type === 'button' && flatten(n.props.children).some((c) => c.type === 'Icon' && c.props.name === 'printer'))!.props.onClick);
    expect(printDocument).toHaveBeenCalledTimes(2);
    expect(savedBar(render())!.props.className).toContain('ok');
  });

  it('does nothing when the Post question is answered No', async () => {
    stubWindow(false);
    open();
    pickSample();
    await invoke(saveButton().props.onRun, 'print_next');
    expect(fixture.steps).toEqual(['confirm']);
    expect(api.createInvoice).not.toHaveBeenCalled();
  });

  it('"Save and print" posts, prints and opens the invoice\'s own page', async () => {
    stubWindow();
    open();
    pickSample();
    await invoke(saveButton().props.onRun, 'print');
    expect(fixture.steps).toEqual(['confirm', 'create', 'post', 'print']);
    expect(go).toHaveBeenCalledWith('invoice/draft');
  });

  it('still posts the way the Post button did: the same question, no paper, then the invoice\'s own page', async () => {
    stubWindow();
    open();
    pickSample();
    const post = (saveButton().props.choices as { key: string; label: string }[]).find((c) => c.key === 'post')!;
    expect(post.label).toBe('actPost');
    await invoke(saveButton().props.onRun, 'post');
    expect(fixture.steps).toEqual(['confirm', 'create', 'post']);
    expect(printDocument).not.toHaveBeenCalled();
    expect(go).toHaveBeenCalledWith('invoice/draft');
  });

  it('reads "Save and next" and keeps a draft for someone who may only prepare', async () => {
    stubWindow();
    // a storekeeper: may not post sales
    fixture.permissions = ['stock'];
    open();
    const button = saveButton();
    expect(choiceKeys(button)).toEqual(['next', 'draft']);
    expect((button.props.choices as { key: string; label: string; hint: string }[])[0]).toMatchObject({ label: 'sv_next', hint: 'sv_hint_next_draft' });
    pickSample();
    await invoke(button.props.onRun, 'next');
    // no Post question, nothing posted or printed: a draft, then the next invoice
    expect(fixture.steps).toEqual(['create']);
    expect(api.postInvoice).not.toHaveBeenCalled();
    expect(printDocument).not.toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();
    // a way that isn't offered is not run, whoever asks for it
    fixture.steps = [];
    pickSample();
    await invoke(saveButton().props.onRun, 'print_next');
    expect(fixture.steps).toEqual([]);
  });

  it('keeps a draft when the server\'s answer does not list "post" among what this person may do', async () => {
    stubWindow();
    open();
    pickSample();
    vi.mocked(api.createInvoice).mockResolvedValueOnce({ id: 'draft', actions: ['edit', 'delete'] } as never);
    await invoke(saveButton().props.onRun, 'print_next');
    expect(api.postInvoice).not.toHaveBeenCalled();
    expect(printDocument).not.toHaveBeenCalled();
    expect(fixture.toasts).toEqual(['sv_onlyDraft']);
  });

  it('posts once when the button is pressed twice, or F9 comes while the first press is still at work', async () => {
    const keys = stubWindow();
    open();
    pickSample();
    const button = saveButton();
    const first = invoke(button.props.onRun, 'next');
    // the page has not drawn "saving" yet: the same button again, another way from the list, and F9
    const second = invoke(button.props.onRun, 'next');
    const third = invoke(button.props.onRun, 'print_next');
    keys[0]!({ key: 'F9', preventDefault: () => {} });
    await Promise.all([first, second, third]);
    expect(fixture.steps).toEqual(['confirm', 'create', 'post']);
    expect(api.postInvoice).toHaveBeenCalledTimes(1);
  });
});

describe('Print in the bar of the invoice saved last', () => {
  const printButton = () => flatten(savedBar(render())).find((n) => n.type === 'button' && n.props.onClick && flatten(n).some((c) => c.type === 'Icon' && c.props.name === 'printer'))!;

  it('waits for the paper to be ready before it prints, as the save\'s own print does', async () => {
    stubWindow();
    open();
    pickSample();
    // saved without printing: the paper came on the page with the fresh invoice, and nothing has waited for it yet
    await invoke(saveButton().props.onRun, 'next');
    expect(fixture.steps).toEqual(['confirm', 'create', 'post']);
    expect(whenQuiet).not.toHaveBeenCalled();
    await invoke(printButton().props.onClick);
    expect(fixture.steps).toEqual(['confirm', 'create', 'post', 'print']);
    // the wait came first: the print step had not been taken when it was asked
    expect(fixture.waits).toEqual([3]);
    expect(savedBar(render())!.props.className).toContain('ok');
  });

  it('prints once when it is pressed again while the first press still waits', async () => {
    stubWindow();
    open();
    pickSample();
    await invoke(saveButton().props.onRun, 'next');
    const button = printButton();
    await Promise.all([invoke(button.props.onClick), invoke(button.props.onClick)]);
    expect(printDocument).toHaveBeenCalledTimes(1);
    // and again once that one is done
    await invoke(printButton().props.onClick);
    expect(printDocument).toHaveBeenCalledTimes(2);
  });
});

describe('the controlled medicines of a pharmacy\'s sale', () => {
  it('are asked for on this page when "… and next" keeps it open', async () => {
    stubWindow();
    open();
    expect(fixture.promptFor.at(-1)).toBeUndefined();
    pickSample();
    await invoke(saveButton().props.onRun, 'next');
    expect(fixture.checked).toEqual(['draft']);
    expect(fixture.askOnOpen).toEqual([]);
  });

  it('are left for the invoice\'s own page when that page opens next', async () => {
    stubWindow();
    open();
    pickSample();
    await invoke(saveButton().props.onRun, 'post');
    expect(fixture.askOnOpen).toEqual(['draft']);
    expect(fixture.checked).toEqual([]);
  });
});

const qtyBoxes = (nodes: Node[], label: string) => nodes.filter((n) => n.type === 'QtyInput' && n.props.ariaLabel === label);
const amounts = (nodes: Node[]) => nodes.filter((n) => n.type === 'DocAmount').map((n) => n.props.value);

describe('a bonus: goods given or received free with a line (2.1)', () => {
  /** A new invoice with one line: 10 paid for, 2 free. */
  function tenPlusTwo(kind: 'sale' | 'purchase' = 'sale') {
    open(kind);
    pickSample(kind);
    invoke(qtyBoxes(render(kind), 'qty')[0]!.props.onChange, 10_000);
    invoke(render(kind).find((n) => n.type === 'AmountInput' && n.props.ariaLabel === 'unitPrice')!.props.onChange, 1_500);
    invoke(qtyBoxes(render(kind), 'bns_freeQty')[0]!.props.onChange, 2_000);
  }

  it('is saved as a second line right after the paid one, at price 0, and leaves the amount and the total alone', async () => {
    tenPlusTwo();
    // the row's amount, the totals: 10 at 1,500 and nothing more
    const nodes = render();
    expect(nodes.filter((n) => n.type === 'td' && n.props.className === 'amount').map((n) => n.props.children)).toEqual(['15000', '']);
    expect(amounts(nodes)).toEqual([15_000, 15_000]);
    await invoke(saveButton().props.onRun, 'draft');
    expect(vi.mocked(api.createInvoice).mock.calls[0]![0].lines).toEqual([
      { itemId: 'sample', qtyMilli: 10_000, unitPrice: 1_500 }, { itemId: 'sample', qtyMilli: 2_000, unitPrice: 0 }
    ]);
  });

  it('left empty or at 0, is no line', async () => {
    open();
    pickSample();
    invoke(qtyBoxes(render(), 'bns_freeQty')[0]!.props.onChange, 0);
    await invoke(saveButton().props.onRun, 'draft');
    expect(vi.mocked(api.createInvoice).mock.calls[0]![0].lines).toHaveLength(1);
  });

  it('of a purchase brings the same batch number and expiry date; the note stays on the paid line', async () => {
    Object.assign(fixture.item, { trackStock: true, trackBatches: true, trackExpiry: true });
    try {
      tenPlusTwo('purchase');
      const batch = render('purchase').find((n) => typeof n.type === 'function' && (n.type as { name: string }).name === 'BatchInFields')!;
      invoke(batch.props.onChange, { batchNo: ' B-7 ', expiry: '2028-01-31' });
      invoke(render('purchase').find((n) => n.type === 'input' && n.props['aria-label'] === 'lineNote')!.props.onChange, { target: { value: 'cold' } });
      invoke(render('purchase').find((n) => n.type === 'PartyPicker')!.props.onChange, 's1');
      await invoke(saveButton('purchase').props.onRun, 'draft');
      expect(vi.mocked(api.createInvoice).mock.calls[0]![0].lines).toEqual([
        { itemId: 'sample', qtyMilli: 10_000, unitPrice: 1_500, batchNo: 'B-7', expiry: '2028-01-31', description: 'cold' },
        { itemId: 'sample', qtyMilli: 2_000, unitPrice: 0, batchNo: 'B-7', expiry: '2028-01-31' }
      ]);
    } finally {
      Object.assign(fixture.item, { trackStock: false, trackBatches: undefined, trackExpiry: undefined });
    }
  });

  it('of a sale comes out of the batch the line is pinned to, never one on hold; what is short counts the free goods too', async () => {
    Object.assign(fixture.item, { trackStock: true, trackBatches: true, qtyMilli: 11_000 });
    try {
      tenPlusTwo();
      const batch = render().find((n) => typeof n.type === 'function' && (n.type as { name: string }).name === 'BatchPick')!;
      expect(batch.props.heldUsable).toBe(false);
      invoke(batch.props.onChange, 'batch-1');
      // 12 leave the shelf, 11 are there
      expect(render().some((n) => n.type === 'div' && [n.props.children].flat().includes('available'))).toBe(true);
      await invoke(saveButton().props.onRun, 'draft');
      expect(vi.mocked(api.createInvoice).mock.calls[0]![0].lines.map((l) => l.batchId)).toEqual(['batch-1', 'batch-1']);
    } finally {
      Object.assign(fixture.item, { trackStock: false, trackBatches: undefined, qtyMilli: 0 });
    }
  });

  it('in the line\'s own unit is saved in it', async () => {
    Object.assign(fixture.item, { units: [{ unit: 'box', factorMilli: 12_000, barcode: '', salePrice: null }] });
    try {
      tenPlusTwo();
      invoke(render().find((n) => n.type === 'select' && n.props['aria-label'] === 'unit')!.props.onChange, { target: { value: 'box' } });
      await invoke(saveButton().props.onRun, 'draft');
      expect(vi.mocked(api.createInvoice).mock.calls[0]![0].lines).toEqual([
        expect.objectContaining({ unit: 'box', unitQtyMilli: 10_000, qtyMilli: 120_000 }),
        { itemId: 'sample', unit: 'box', unitQtyMilli: 2_000, qtyMilli: 24_000, unitPrice: 0 }
      ]);
    } finally {
      Object.assign(fixture.item, { units: undefined });
    }
  });

  it('a refusal names the row as the page numbers it: the two lines of a bonus are one row', async () => {
    stubWindow();
    tenPlusTwo();
    invoke(render().filter((n) => n.type === 'ItemPicker')[1]!.props.onChange, 'sample');
    // the third line of the invoice is the second row
    vi.mocked(api.postInvoice).mockRejectedValueOnce(new ApiError(400, 'validation', [{ code: 'stock_insufficient', line: 3 }, { code: 'date_invalid' }]));
    await invoke(saveButton().props.onRun, 'post');
    expect(render().find((n) => n.type === 'ErrorBox')!.props.error).toMatchObject({ status: 400, code: 'validation', details: [{ code: 'stock_insufficient', line: 2 }, { code: 'date_invalid' }] });
  });

  describe('of an invoice opened again', () => {
    const line = (extra: object) => ({ itemId: 'sample', itemCode: 'I1', itemName: fixture.item.name, unit: 'piece', qtyMilli: 10_000, unitPrice: 1_500, amount: 15_000, description: '', lineUnit: null, unitQtyMilli: null, batchNo: null, expiry: null, batchId: null, returnedQtyMilli: 0, returnedAmount: 0, ...extra });
    async function openLines(lines: object[]) {
      vi.mocked(api.invoice).mockResolvedValueOnce({ ...fixture.draft, lines } as never);
      renderDraft();
      fixture.effects.forEach((fn) => fn());
      fixture.first = false;
      await vi.waitFor(() => expect(renderDraft().some((n) => n.type === 'SplitButton')).toBe(true));
      return [qtyBoxes(renderDraft(), 'qty').map((n) => n.props.value), qtyBoxes(renderDraft(), 'bns_freeQty').map((n) => n.props.value)];
    }

    it('is one row with its free quantity, and the total counts the paid line only', async () => {
      expect(await openLines([line({}), line({ qtyMilli: 2_000, unitPrice: 0, amount: 0 })])).toEqual([[10_000], [2_000]]);
      expect(amounts(renderDraft())).toEqual([15_000, 15_000]);
      // saved as it was
      await invoke(renderDraft().find((n) => n.type === 'SplitButton')!.props.onRun, 'draft');
      expect(vi.mocked(api.updateInvoice).mock.calls[0]![1].lines).toEqual([{ itemId: 'sample', qtyMilli: 10_000, unitPrice: 1_500 }, { itemId: 'sample', qtyMilli: 2_000, unitPrice: 0 }]);
    });

    it('stays a row of its own when joining would lose something: another batch, a note, another unit, a free line on its own', async () => {
      const free = { qtyMilli: 2_000, unitPrice: 0, amount: 0 };
      for (const lines of [
        [line({ batchId: 'b1' }), line({ ...free, batchId: 'b2' })],
        [line({ batchNo: 'A' }), line({ ...free, batchNo: 'B' })],
        [line({}), line({ ...free, description: 'for the display' })],
        [line({}), line({ ...free, lineUnit: 'box', unitQtyMilli: 2_000, qtyMilli: 24_000 })],
        [line({ ...free, qtyMilli: 10_000 }), line(free)]
      ]) {
        leavePage();
        expect(await openLines(lines), JSON.stringify(lines)).toEqual([[10_000, 2_000], [null, null]]);
      }
    });
  });

  it('is asked about before a sale is posted, once for the two lines, and both get the answer', async () => {
    stubWindow();
    fixture.rx = new Set(['sample']);
    tenPlusTwo();
    invoke(render().find((n) => n.type === 'RxTick')!.props.onChange, true);
    fixture.answer = [{ lineNo: 1, patient: 'Mer', rxSeen: true }];
    await invoke(saveButton().props.onRun, 'post');
    expect(fixture.asked).toEqual([{ lines: [{ lineNo: 1, itemId: 'sample', itemName: fixture.item.name, rxSeen: true }], partyLicenceNo: null }]);
    // after it was saved, before it was posted
    expect(fixture.askedAfter).toEqual([2]);
    expect(api.postInvoice).toHaveBeenCalledWith('draft', { controlled: [{ lineNo: 1, patient: 'Mer', rxSeen: true }, { lineNo: 2, patient: 'Mer', rxSeen: true }] });
  });

  it('with that question closed the sale is not posted: it stays open as the draft it is', async () => {
    stubWindow();
    tenPlusTwo();
    fixture.answer = null;
    await invoke(saveButton().props.onRun, 'print_next');
    expect(fixture.steps).toEqual(['confirm', 'create']);
    expect(api.postInvoice).not.toHaveBeenCalled();
    expect(fixture.toasts).toEqual(['bns_notPosted']);
    const nodes = render();
    expect(nodes.find((n) => n.type === 'ErrorBox')!.props.error).toBeNull();
    expect(lineItems(nodes)).toEqual(['sample', '']);
    // the next try changes that draft
    fixture.answer = [];
    await invoke(saveButton().props.onRun, 'post');
    expect(fixture.steps).toEqual(['confirm', 'create', 'confirm', 'update', 'post']);
    // nothing to send along: nothing is
    expect(api.postInvoice).toHaveBeenCalledWith('draft', {});
  });

  it('a purchase is posted without that question', async () => {
    stubWindow();
    Object.assign(fixture.item, { trackStock: true });
    tenPlusTwo('purchase');
    invoke(render('purchase').find((n) => n.type === 'PartyPicker')!.props.onChange, 's1');
    await invoke(saveButton('purchase').props.onRun, 'post');
    Object.assign(fixture.item, { trackStock: false });
    expect(fixture.asked).toEqual([]);
    expect(api.postInvoice).toHaveBeenCalledTimes(1);
  });
});

describe('the safe a cash invoice starts with', () => {
  const safeIn = (nodes: Node[]) => nodes.find((n) => n.type === 'AccountCombo')!.props.value;

  it('is the company\'s own for someone who has it', () => {
    open();
    expect(safeIn(render())).toBe('1811');
  });

  it('is their branch\'s for someone who is not sent the company\'s, and is what the invoice is saved with', async () => {
    fixture.accounts = [{ code: '18', postable: false }, { code: '1812', postable: true }, { code: '1831', postable: true }];
    open();
    expect(safeIn(render())).toBe('1812');
    pickSample();
    await invoke(saveButton().props.onRun, 'draft');
    expect(api.createInvoice).toHaveBeenCalledWith(expect.objectContaining({ payment: 'cash', cashAccountCode: '1812' }));
  });

  it('waits for the accounts to arrive, instead of taking a safe that may not be theirs', () => {
    fixture.accounts = [];
    open();
    expect(safeIn(render())).toBe('');
  });
});

describe('the invoice\'s own page', () => {
  const line = (lineNo: number, extra: object) => ({ lineNo, itemId: 'sample', itemCode: 'I1', itemName: fixture.item.name, unit: 'piece', trackStock: true, qtyMilli: 10_000, unitPrice: 1_500, amount: 15_000, description: '', sourceLine: null, lineUnit: null, unitFactorMilli: null, unitQtyMilli: null, batchNo: null, expiry: null, batchId: null, returnedQtyMilli: 0, returnedAmount: 0, ...extra });
  const view = (extra: object = {}) => ({
    id: 'i1', kind: 'sale', status: 'posted', number: 'INV-1', date: '2026-11-13', partyId: 'p1', partyCode: 'C1', partyName: 'Mer', partyPhone: null, partyAddress: null, partyLicenceNo: null, partyLicenceExpiry: null,
    warehouseId: 'w', warehouseName: fixture.item.name, currency: 'IQD', rateX100: 100, payment: 'credit', cashAccountName: null, discount: 0, subtotal: 16_500, total: 16_500, baseTotal: 16_500, notes: '',
    entryId: null, cancelEntryId: null, createdBy: 'Mer', returns: [], actions: ['cancel', 'return'],
    lines: [line(1, { batches: [{ number: 'A', expiry: null, qtyMilli: 10_000 }] }), line(2, { qtyMilli: 2_000, unitPrice: 0, amount: 0, batches: [{ number: 'B', expiry: null, qtyMilli: 2_000 }], returnedQtyMilli: 1_000 }), line(3, { qtyMilli: 1_000, amount: 1_500 })], ...extra
  });
  function page(v: object, openReturn?: boolean) {
    vi.mocked(api.invoice).mockReturnValueOnce(v as never);
    fixture.cursor = 0;
    return flatten(InvoiceDetail({ id: 'i1', ...(openReturn ? { openReturn } : {}) }));
  }
  const text = (value: unknown): string => (Array.isArray(value) ? value.map(text).join('') : value && typeof value === 'object' && 'props' in value ? text((value as Node).props.children) : typeof value === 'string' || typeof value === 'number' ? String(value) : '');
  const cells = (nodes: Node[]) => nodes.filter((n) => n.type === 'tr').map((r) => flatten(r.props.children).filter((n) => n.type === 'td').map((n) => text(n))).filter((r) => r.length === 6);

  it('shows a line and its bonus as "10 + 2" with one amount, and what came back of both', () => {
    const rows = cells(page(view()));
    expect(rows).toHaveLength(2);
    // (both batches it came out of, with how much of each; here an amount is the plain number)
    expect(rows[0]!.map((c) => c.replace(/\s+/g, ' ').trim())).toEqual(['1', 'I1', 'meroxisex_batch: A (10 piece)ex_batch: B (2 piece)', '10 + 2 piecereturnedQty: 1', '1500', '15000']);
    expect(rows[1]![0]).toBe('2');
  });

  it('without its prices (a purchase, for someone who does not read the books) shows the lines as they are', () => {
    const lines = view().lines.map(({ unitPrice: _p, amount: _a, ...l }) => l);
    const nodes = page(view({ kind: 'purchase', total: undefined, subtotal: undefined, lines }));
    expect(nodes.filter((n) => n.type === 'tr' && flatten(n.props.children).some((c) => c.type === 'td'))).toHaveLength(3);
    expect(nodes.some((n) => text(n).includes(' + '))).toBe(false);
  });

  it('opens the return window at once when the address asks for it, for an invoice that can still be returned', () => {
    const modal = (nodes: Node[]) => nodes.find((n) => typeof n.type === 'function' && (n.type as { name: string }).name === 'ReturnModal');
    expect(modal(page(view()))).toBeUndefined();
    leavePage();
    expect(modal(page(view(), true))).toBeDefined();
    leavePage();
    expect(modal(page(view({ actions: [] }), true))).toBeUndefined();
    // the window has the lines as the books do, with a word under the free one
    leavePage();
    const opened = modal(page(view(), true))!;
    fixture.cursor = 100;
    const inside = flatten((opened.type as (p: unknown) => unknown)(opened.props));
    expect(inside.filter((n) => n.type === 'QtyInput')).toHaveLength(3);
    expect(inside.filter((n) => text(n.props.children) === 'bns_freeLine' && n.type === 'div')).toHaveLength(1);
  });

  it('offers the batch of what comes back when the line took more than one, and only what is still out of each', () => {
    const two = view({ lines: [
      line(1, { returnedQtyMilli: 4_000, batches: [{ id: 'a', number: 'A', expiry: null, qtyMilli: 6_000, backMilli: 4_000, held: true }, { id: 'b', number: 'B', expiry: null, qtyMilli: 4_000, backMilli: 0, held: false }] }),
      line(2, { batches: [{ id: 'a', number: 'A', expiry: null, qtyMilli: 10_000 }] })
    ] });
    const modal = page(two, true).find((n) => typeof n.type === 'function' && (n.type as { name: string }).name === 'ReturnModal')!;
    fixture.cursor = 100;
    const inside = flatten((modal.type as (p: unknown) => unknown)(modal.props));
    const picks = inside.filter((n) => n.type === 'select' && n.props['aria-label'] === 'ex_batch');
    expect(picks).toHaveLength(1); // (the second line took one batch: nothing to choose)
    expect(picks[0]!.props.value).toBe('');
    const options = flatten(picks[0]!.props.children).filter((n) => n.type === 'option');
    expect(options.map((o) => [o.props.value, text(o)])).toEqual([['', 'ex_backAuto'], ['a', 'A · 2 piece · ex_held'], ['b', 'B · 4 piece']]);
  });

  it('gives cash back from the safe the sale went into, or the person\'s own when that one is not theirs', () => {
    const safe = (v: object) => {
      leavePage();
      const modal = page(v, true).find((n) => typeof n.type === 'function' && (n.type as { name: string }).name === 'ReturnModal')!;
      fixture.cursor = 100;
      return flatten((modal.type as (p: unknown) => unknown)(modal.props)).find((n) => n.type === 'AccountCombo')!.props.value;
    };
    const walkIn = { partyId: null, payment: 'cash', cashAccountCode: '1813' };
    fixture.accounts = [{ code: '1811', postable: true }, { code: '1813', postable: true }];
    expect(safe(view(walkIn))).toBe('1813');
    fixture.accounts = [{ code: '1812', postable: true }];
    expect(safe(view(walkIn))).toBe('1812');
  });

  it('asks about a draft\'s controlled medicines before posting it, and stops when the question is closed', async () => {
    stubWindow();
    const draft = view({ status: 'draft', number: null, actions: ['edit', 'delete', 'post'], partyLicenceNo: 'L-1' });
    const press = () => invoke(page(draft).find((n) => n.type === 'button' && text(n).includes('actPost'))!.props.onClick);
    fixture.answer = null;
    press();
    await vi.waitFor(() => expect(fixture.asked).toHaveLength(1));
    await Promise.resolve();
    expect(fixture.asked[0]).toMatchObject({ partyLicenceNo: 'L-1', lines: [{ lineNo: 1 }, { lineNo: 3 }] });
    expect(api.postInvoice).not.toHaveBeenCalled();
    fixture.answer = [{ lineNo: 3, patient: 'Raz' }];
    press();
    await vi.waitFor(() => expect(api.postInvoice).toHaveBeenCalledWith('i1', { controlled: [{ lineNo: 3, patient: 'Raz' }] }));
  });

  it('shows the customer\'s licence when it is recorded', () => {
    const licence = (nodes: Node[]) => nodes.filter((n) => n.type === 'div' && n.props.className === 'small').map(text).filter((s) => s.includes('bns_licencePaper'));
    expect(licence(page(view()))).toEqual([]);
    expect(licence(page(view({ partyLicenceNo: 'L-1', partyLicenceExpiry: '2027-01-01' })))).toEqual(['bns_licencePaper: L-1 · bns_licenceEnds']);
  });
});

describe('the customer\'s licence on a sale', () => {
  const card = (licenceNo: string | null | undefined, licenceExpiry: string | null = null) => ({ licenceNo, licenceExpiry });

  it('is said when it is missing or its date has passed, and only when the company looks at it', () => {
    expect(licenceNote('off', card(null), '2026-11-13')).toBeNull();
    expect(licenceNote('warn', card(null), '2026-11-13')).toBe('missing');
    expect(licenceNote('warn', card('  '), '2026-11-13')).toBe('missing');
    expect(licenceNote('block', card('L-1', '2026-11-12'), '2026-11-13')).toBe('ended');
    // it counts through its last day; a number with no date counts
    expect(licenceNote('block', card('L-1', '2026-11-13'), '2026-11-13')).toBeNull();
    expect(licenceNote('warn', card('L-1'), '2026-11-13')).toBeNull();
    // an office server from before says nothing of licences: nothing is said here either
    expect(licenceNote('warn', card(undefined), '2026-11-13')).toBeNull();
  });

  it('shows as a chip under the customer picked, yellow for a warning and red when the sale will be refused', () => {
    fixture.parties = [{ id: 'p1', code: 'C1', name: 'Mer', phone: '', balance: 0, licenceNo: null, licenceExpiry: null }];
    open();
    const chipOf = (nodes: Node[]) => nodes.find((n) => n.type === LicenceChip);
    expect(chipOf(render())).toBeUndefined();
    invoke(render().find((n) => n.type === 'PartyPicker')!.props.onChange, 'p1');
    const chip = chipOf(render())!;
    const drawn = () => { fixture.cursor = 200; return flatten(LicenceChip(chip.props as never)); };
    expect(drawn()).toEqual([]);
    fixture.licencePolicy = 'warn';
    expect(drawn().find((n) => n.type === 'span')!.props).toMatchObject({ className: 'chip warn', children: 'bns_licenceMissing' });
    fixture.licencePolicy = 'block';
    expect(drawn().map((n) => n.props.children)).toContain('bns_licenceBlock');
    expect(drawn().find((n) => n.type === 'span')!.props.className).toBe('chip bad');
  });
});

describe('a draft opened for editing', () => {
  /** Opens the edit-invoice page and waits for the draft to arrive. */
  async function openDraft() {
    renderDraft();
    fixture.effects.forEach((fn) => fn());
    fixture.first = false;
    await vi.waitFor(() => expect(renderDraft().some((n) => n.type === 'SplitButton')).toBe(true));
  }
  const draftButton = () => renderDraft().find((n) => n.type === 'SplitButton')!;

  it('goes to the new-invoice page on "… and next", which shows the invoice saved last', async () => {
    stubWindow();
    await openDraft();
    await invoke(draftButton().props.onRun, 'next');
    expect(fixture.steps).toEqual(['confirm', 'update', 'post']);
    expect(api.updateInvoice).toHaveBeenCalledWith('d1', expect.objectContaining({ lines: [expect.objectContaining({ itemId: 'sample', unitPrice: 14200 })] }));
    expect(go).toHaveBeenCalledWith('new-invoice/sale');
    leavePage();
    open();
    expect(savedBar(render())).toBeDefined();
    // read once: the next visit to the new-invoice page starts clean
    leavePage();
    open();
    expect(savedBar(render())).toBeUndefined();
  });

  it('hands a pharmacy\'s controlled-medicine question on to the new-invoice page, which asks it', async () => {
    stubWindow();
    await openDraft();
    await invoke(draftButton().props.onRun, 'next');
    // the edit page is leaving: a question asked there would be lost with it
    expect(fixture.checked).toEqual([]);
    expect(fixture.askOnOpen).toEqual(['d1']);
    leavePage();
    open();
    expect(fixture.promptFor.at(-1)).toBe('d1');
    // a new-invoice page opened any other way has nothing to ask
    leavePage();
    open();
    expect(fixture.promptFor.at(-1)).toBeUndefined();
  });

  it('does nothing on F9 while the draft is still on its way from the server', async () => {
    const keys = stubWindow();
    vi.mocked(api.invoice).mockReturnValueOnce(new Promise(() => {}) as never);
    renderDraft();
    fixture.effects.forEach((fn) => fn());
    fixture.first = false;
    expect(renderDraft()).toEqual([]);
    keys[0]!({ key: 'F9', preventDefault: () => {} });
    await Promise.resolve();
    // no question about posting a page that shows nothing, and no empty invoice sent over the saved draft
    expect(fixture.steps).toEqual([]);
    expect(api.updateInvoice).not.toHaveBeenCalled();
  });
});
