import { z } from 'zod';
import { BUILT_IN_FEATURES } from './features.ts';
import { checkBranchRequest, filterBranchResult, isBranchLimited, userBranchLists } from './branches.ts';
import { AMOUNTS_SHOW, APP_VERSION, BUSINESS_TYPES, MAX_BATCH_NO, MAX_ITEM_UNITS, MAX_UNIT_FACTOR_MILLI, POS_BIG_PICTURES, POS_QUICK_MAX, POS_USE, UNIT_CODES } from '@qasa/core';
import { schemaVersion, SCHEMA_VERSION, transaction, type Db } from './db.ts';
import { AppError, conflict, invalid } from './errors.ts';
import {
  changeOwnPassword, createUser, hasRecoveryCode, issueRecoveryCode, listUsers, login, logout, ownerActor, ROLES, separateDuties, SESSION_COOKIE, sessionActor, sessionCookie,
  seesBooks, seesCost, setPassword, setSeparateDuties, setSignInRequired, signInRequired, updateUser, type Actor, type Permission
, adminResetNotice, helloResetAccount, setHelloResetAccount
} from './auth.ts';
import { checkCostRequest, hideCost, ownVouchersOnly } from './cost-view.ts';
import { createAccount, deleteAccount, listAccounts, renameAccount } from './accounts.ts';
import {
  approveEntry, checkEntry, createJournalEntry, createVoucher, deleteEntry, getEntry, isOwnVoucher, listEntries,
  returnEntry, reverseEntry, updateJournalEntry, updateVoucher
} from './journal.ts';
import { finalAccountsReport, statementReport, trialBalanceReport } from './reports.ts';
import { reorderList } from './reorder.ts';
import { getSettings, lockPeriod, lockedPeriods, unlockPeriod, updateSettings, writeSetting } from './settings.ts';
import { audit, listAudit } from './audit.ts';
import { assertRefundApproved, blindAnswer } from './till-settings.ts';
import { createParty, deleteParty, getParty, isForeignKeyFailure, listParties, partyStatement, partyTotals, updateParty } from './parties.ts';
import {
  createItem, createWarehouse, deleteItem, findByBarcode, getItem, itemMoves, itemStock, listItems, listWarehouses, removeItem, restoreItem, updateItem, updateWarehouse
} from './items.ts';
import { usedUnits } from './item-units.ts';
import { activateLicense, planStatus, removeLicense, startTrial } from './license.ts';
import { cancelInvoice, createInvoice, deleteInvoice, getInvoice, listInvoices, postInvoice, updateInvoice } from './invoices.ts';
import { closeYear, reopenYear, yearStatuses } from './closing.ts';
import { createReturn } from './returns.ts';
import { cancelStockDoc, createStockDoc, deleteStockDoc, getStockDoc, listStockDocs, postStockDoc, updateStockDoc } from './stock-docs.ts';
import { onceOnly } from './idempotency.ts';
import { controlledAtPostSchema } from './medicine-rules.ts';
import { BOOKS_HEADER, booksId } from './outbox.ts';
import { seenBody, whenSeen } from './entry-seen.ts';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const period = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const names = z.object({ ar: z.string().max(200), en: z.string().max(200), ku: z.string().max(200) });
const amount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const currency = z.enum(['IQD', 'USD']);

const lineSchema = z.object({
  accountCode: z.string().min(1).max(12),
  debit: amount,
  credit: amount,
  description: z.string().max(500).optional(),
  partyId: z.string().max(64).optional()
});

const journalSchema = z.object({
  date: isoDate,
  description: z.string().max(500),
  party: z.string().max(200).optional(),
  currency,
  rateX100: z.number().int().positive(),
  lines: z.array(lineSchema).max(500)
});

const voucherSchema = z.object({
  kind: z.enum(['receipt', 'payment']),
  date: isoDate,
  cashAccountCode: z.string().min(1).max(12),
  party: z.string().max(200).optional(),
  description: z.string().max(500),
  currency,
  rateX100: z.number().int().positive(),
  items: z.array(z.object({ accountCode: z.string().min(1).max(12), amount, description: z.string().max(500).optional(), partyId: z.string().max(64).optional() })).max(200)
});

const entryFilters = z.object({
  type: z.enum(['journal', 'receipt', 'payment', 'reversal', 'sale', 'purchase', 'sale_return', 'purchase_return', 'opening_stock', 'transfer', 'closing']).optional(),
  status: z.enum(['draft', 'checked', 'approved']).optional(),
  approval: z.enum(['waiting', 'rejected']).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  q: z.string().max(100).optional()
});

const partySchema = z.object({
  name: z.string().max(200),
  phone: z.string().max(50).optional(),
  address: z.string().max(300).optional(),
  accountCode: z.string().max(12).optional(),
  creditLimit: amount.nullable().optional(),
  notes: z.string().max(1000).optional(),
  active: z.boolean().optional(),
  // 1.2: the language their WhatsApp messages are written in (null: the app's)
  lang: z.enum(['ar', 'en', 'ku']).nullable().optional(),
  // 2.1: a customer's licence number and its last day (null or '': none). The length and the date are judged where the
  // party is saved (licence_no_invalid, licence_expiry_invalid), so the screen can say which field is wrong
  licenceNo: z.string().max(200).nullable().optional(),
  licenceExpiry: z.string().max(40).nullable().optional()
});

// one list of units (core UNITS), never a second one written here
const unitCode = z.enum(UNIT_CODES);

const itemSchema = z.object({
  code: z.string().max(24).optional(),
  barcode: z.string().max(64).optional(),
  name: names,
  unit: unitCode,
  salePrice: amount,
  saleCurrency: currency,
  trackStock: z.boolean().optional(),
  active: z.boolean().optional(),
  // 1.1: the other units (boxes, strips …), each with how many base units it holds (thousandths), a barcode and a price
  units: z.array(z.object({
    unit: unitCode,
    factorMilli: z.number().int().positive().max(MAX_UNIT_FACTOR_MILLI),
    barcode: z.string().max(64).optional(),
    salePrice: amount.nullable().optional()
  })).max(MAX_ITEM_UNITS).optional(),
  saleUnit: unitCode.nullable().optional(),
  purchaseUnit: unitCode.nullable().optional(),
  trackBatches: z.boolean().optional(),
  trackExpiry: z.boolean().optional(),
  categoryId: z.string().min(1).max(64).nullable().optional(),
  brandId: z.string().min(1).max(64).nullable().optional(),
  reorderMilli: z.number().int().min(0).max(1e15).nullable().optional(),
  // 1.4: what the item is bought for, and the currency of that price
  purchasePrice: amount.nullable().optional(),
  purchaseCurrency: currency.nullable().optional()
});

/**
 * Batches (1.1): what a line brings in (a number of up to 40 characters and an expiry date), or the batch it is pinned to.
 * The typed number may be longer before its spaces are collapsed (twice the limit at most); the kept form is checked
 * against the 40 on the line, with its own message, and is never cut short.
 */
const lineBatch = { batchNo: z.string().max(MAX_BATCH_NO * 2).optional(), expiry: isoDate.optional(), batchId: z.string().min(1).max(64).optional() };

/** A document line's quantity: a base quantity (as before 1.1), or one of the item's units and the quantity typed in it. */
const lineQty = { qtyMilli: z.number().int().optional(), unit: unitCode.optional(), unitQtyMilli: z.number().int().positive().max(1e12).optional() };

const invoiceSchema = z.object({
  kind: z.enum(['sale', 'purchase']),
  date: isoDate,
  partyId: z.string().max(64).optional(),
  warehouseId: z.string().min(1).max(64),
  currency,
  rateX100: z.number().int().positive(),
  payment: z.enum(['cash', 'credit']),
  cashAccountCode: z.string().max(12).optional(),
  discount: amount,
  notes: z.string().max(1000).optional(),
  lines: z.array(z.object({
    itemId: z.string().min(1).max(64),
    ...lineQty,
    ...lineBatch,
    unitPrice: z.number().int(),
    description: z.string().max(500).optional()
  })).max(500)
});

const returnSchema = z.object({
  date: isoDate,
  /** 2.0: a till supervisor's approvals, when the till's rules ask one for refunds (till-settings.ts) */
  approvals: z.array(z.string().max(64)).max(4).optional(),
  payment: z.enum(['cash', 'credit']),
  cashAccountCode: z.string().max(12).optional(),
  notes: z.string().max(1000).optional(),
  lines: z.array(z.object({ lineNo: z.number().int().positive(), qtyMilli: z.number().int(), batchId: z.string().min(1).max(64).optional() })).max(500)
});

const stockDocSchema = z.object({
  kind: z.enum(['opening', 'transfer']),
  date: isoDate,
  warehouseId: z.string().min(1).max(64),
  toWarehouseId: z.string().max(64).optional(),
  counterAccountCode: z.string().max(12).optional(),
  notes: z.string().max(1000).optional(),
  lines: z.array(z.object({ itemId: z.string().min(1).max(64), ...lineQty, ...lineBatch, unitCost: z.number().int().optional() })).max(1000)
});

const idParam = z.object({ id: z.string().min(1).max(64) });

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw invalid(result.error.issues.map((i) => ({ code: 'schema', path: i.path.join('.'), message: i.message })));
  return result.data;
}

function header(req: ApiRequest, name: string): string | undefined {
  const raw = req.headers[name];
  return Array.isArray(raw) ? raw[0] : raw;
}

/** Without sign-in, the name typed on this PC (URL-encoded, so Arabic/Kurdish names work) is printed on vouchers. */
function typedName(req: ApiRequest): string | undefined {
  const value = header(req, 'x-qasa-user');
  if (!value) return undefined;
  try {
    return decodeURIComponent(value).trim().slice(0, 100) || undefined;
  } catch {
    return undefined;
  }
}

function cookie(req: ApiRequest, name: string): string | undefined {
  for (const part of (header(req, 'cookie') ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return undefined;
}

/**
 * Who is asking, for routes added outside apiRoutes (the Pro module's): the owner without sign-in, otherwise the
 * user of the session cookie, or null.
 */
export function requestActor(db: Db, headers: ApiRequest['headers']): Actor | null {
  const req = { params: {}, query: {}, body: undefined, headers, secure: false } as ApiRequest;
  if (!signInRequired(db)) return ownerActor(db, typedName(req));
  const token = cookie(req, SESSION_COOKIE);
  return token ? sessionActor(db, token) : null;
}

/** The signed-in user (or, without sign-in, the owner). Set on every request by apiRoutes. */
function actorOf(req: ApiRequest): Actor {
  const actor = (req as ApiRequest & { actor?: Actor }).actor;
  if (!actor) throw new AppError(401, 'unauthorized');
  return actor;
}

function userOf(req: ApiRequest): string {
  return actorOf(req).name;
}

function withoutUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

/** What a route sees of a request — the same shape under Fastify and in the in-browser demo. */
export interface ApiRequest {
  params: unknown;
  query: unknown;
  body: unknown;
  headers: Record<string, string | string[] | undefined>;
  /** true when the request came over https */
  secure?: boolean;
  /**
   * Where the request comes from, set by the server, never by the request: 'local:<address>' on this PC's own server,
   * 'net:<address>' on the office network (a PC or phone through Qasa Relay by its own address). Sign-in failures
   * are counted per account and per source (auth.ts).
   */
  source?: string;
}

/** Lets a route choose its status code (201, 204); otherwise the returned value is sent with 200. */
export class ApiReply {
  statusCode = 200;
  payload: unknown = undefined;
  sent = false;
  headers: Record<string, string> = {};

  header(name: string, value: string): this {
    this.headers[name] = value;
    return this;
  }

  status(code: number): this {
    this.statusCode = code;
    return this;
  }

  send(payload?: unknown): this {
    this.payload = payload;
    this.sent = true;
    return this;
  }
}

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface Route {
  method: HttpMethod;
  path: string;
  handler(req: ApiRequest, reply: ApiReply): Promise<unknown>;
}

/** Maps an error to the API's JSON error body. Unknown errors become 500 "internal". */
export function errorResponse(error: unknown): { status: number; body: { error: string; details: unknown } } {
  if (error instanceof AppError) return { status: error.status, body: { error: error.code, details: error.details ?? null } };
  const message = error instanceof Error ? error.message : String(error);
  for (const code of ['posted_entry_is_permanent', 'posted_invoice_is_permanent', 'posted_document_is_permanent', 'stock_moves_are_permanent', 'installment_contract_is_permanent', 'loyalty_moves_are_permanent',
    'entry_image_is_permanent']) {
    if (message.includes(code)) return { status: 409, body: { error: code, details: null } };
  }
  // a delete the database refused because other records still point at the row: nothing changed, say so plainly
  if (isForeignKeyFailure(error)) return { status: 409, body: { error: 'in_use', details: null } };
  return { status: 500, body: { error: 'internal', details: null } };
}

/**
 * Routes a module adds to the API (the Pro module's installments …). They are served next to the app's own, on this
 * PC and on the office network, behind the same sign-in, permission and same-site checks: `rules` says which
 * permission each change needs ("POST /api/…": 'sales'); a change not listed needs an admin, as the app's own do.
 */
export interface ApiExtension {
  rules?: Record<string, Permission | null>;
  /**
   * Routes ("GET /api/…") that check who is asking themselves, with an API key in the Authorization header: no
   * session and no same-site check (no cookie is involved, so a page on another site can't ride on one).
   */
  public?: readonly string[];
  routes(db: Db, helpers: { actorOf(req: ApiRequest): Actor }): Route[];
}

/** Every API route. Fastify serves them on the PC and network editions; the demo website runs them in the browser. */
export function apiRoutes(db: Db, options: { demo?: boolean; extensions?: readonly ApiExtension[]; modules?: () => readonly string[] } = {}): Route[] {
  const routes: Route[] = [];

  function authenticate(req: ApiRequest): Actor | null {
    if (!signInRequired(db)) return ownerActor(db, typedName(req));
    const token = cookie(req, SESSION_COOKIE);
    return token ? sessionActor(db, token) : null;
  }

  const kindOf = (id: unknown) => (db.prepare('SELECT kind FROM invoices WHERE id = ?').get(String(id)) as { kind: string } | undefined)?.kind;
  const invoicePermission = (kind: unknown): Permission => (kind === 'purchase' || kind === 'purchase_return' ? 'purchases' : 'sales');
  const partyPermission = (type: unknown): Permission => (type === 'supplier' ? 'purchases' : 'sales');
  const idOf = (req: ApiRequest) => (req.params as { id?: string }).id;

  /** What each change needs. Anything not listed: reading is open to every signed-in user, changing needs admin. */
  const RULES: Record<string, Permission | null | ((req: ApiRequest) => Permission)> = {
    'POST /api/auth/password': null,
    'POST /api/entries': 'entries.prepare', 'PUT /api/entries/:id': 'entries.prepare', 'DELETE /api/entries/:id': 'entries.prepare',
    'POST /api/vouchers': 'entries.prepare', 'PUT /api/vouchers/:id': 'entries.prepare',
    'POST /api/entries/:id/check': 'entries.check', 'POST /api/entries/:id/return': 'entries.check',
    'POST /api/entries/:id/approve': 'entries.approve', 'POST /api/entries/:id/reverse': 'entries.approve',
    'POST /api/parties': (req) => partyPermission((req.body as { type?: string } | undefined)?.type),
    'PUT /api/parties/:id': (req) => partyPermission((db.prepare('SELECT type FROM parties WHERE id = ?').get(String(idOf(req))) as { type: string } | undefined)?.type),
    'DELETE /api/parties/:id': (req) => partyPermission((db.prepare('SELECT type FROM parties WHERE id = ?').get(String(idOf(req))) as { type: string } | undefined)?.type),
    'POST /api/items': 'stock', 'PUT /api/items/:id': 'stock', 'DELETE /api/items/:id': 'stock',
    'POST /api/invoices': (req) => invoicePermission((req.body as { kind?: string } | undefined)?.kind),
    'PUT /api/invoices/:id': (req) => invoicePermission(kindOf(idOf(req))),
    'DELETE /api/invoices/:id': (req) => invoicePermission(kindOf(idOf(req))),
    'POST /api/invoices/:id/post': (req) => invoicePermission(kindOf(idOf(req))),
    'POST /api/invoices/:id/cancel': (req) => invoicePermission(kindOf(idOf(req))),
    'POST /api/invoices/:id/returns': (req) => invoicePermission(kindOf(idOf(req))),
    'POST /api/stock-docs': 'stock', 'PUT /api/stock-docs/:id': 'stock', 'DELETE /api/stock-docs/:id': 'stock',
    'POST /api/stock-docs/:id/post': 'stock', 'POST /api/stock-docs/:id/cancel': 'stock', 'GET /api/warehouses/destinations': 'stock',
    'GET /api/audit': 'admin', 'GET /api/users': 'admin', 'GET /api/auth/recovery-code': 'admin', 'GET /api/auth/hello-reset': 'admin'
  };
  for (const extension of [...BUILT_IN_FEATURES, ...(options.extensions ?? [])]) Object.assign(RULES, extension.rules ?? {});
  const PUBLIC = new Set(['GET /api/health', 'GET /api/auth/me', 'POST /api/auth/login', 'POST /api/auth/logout']);
  for (const extension of [...BUILT_IN_FEATURES, ...(options.extensions ?? [])]) for (const route of extension.public ?? []) PUBLIC.add(route);

  /** Hides the buttons a user may not use: the server refuses those actions anyway. */
  const ENTRY_ACTION: Record<string, Permission> = {
    edit: 'entries.prepare', delete: 'entries.prepare', check: 'entries.check', return: 'entries.check', approve: 'entries.approve', reverse: 'entries.approve',
    approve_waiting: 'entries.approve', reject: 'entries.approve'
  };
  function forActor(path: string, value: unknown, actor: Actor | null): unknown {
    if (!actor || !value || typeof value !== 'object' || !Array.isArray((value as { actions?: unknown }).actions)) return value;
    const v = value as { actions: string[]; kind?: string };
    const need = (action: string): Permission | undefined => path.startsWith('/api/invoices') ? invoicePermission(v.kind)
      : path.startsWith('/api/stock-docs') ? 'stock'
      : path.startsWith('/api/entries') || path.startsWith('/api/vouchers') ? ENTRY_ACTION[action] : undefined;
    return { ...v, actions: v.actions.filter((a) => { const p = need(a); return !p || actor.permissions.includes(p); }) };
  }

  const add = (method: HttpMethod) => (path: string, handler: Route['handler']) => {
    const key = `${method} ${path}`;
    routes.push({
      method, path,
      handler: async (req, reply) => {
        const actor = authenticate(req);
        if (!PUBLIC.has(key)) {
          if (!actor) throw new AppError(401, 'unauthorized');
          // with sign-in (a cookie session), changes must come from the app itself, not from another site
          if (method !== 'GET' && signInRequired(db) && header(req, 'x-qasa-client') !== '1') throw new AppError(403, 'forbidden');
          const rule = key in RULES ? RULES[key] : method === 'GET' ? null : 'admin';
          const need = typeof rule === 'function' ? rule(req) : rule;
          if (need && !actor.permissions.includes(need)) throw new AppError(403, 'forbidden', { need });
        }
        (req as ApiRequest & { actor?: Actor | null }).actor = actor;
        // a change a PC kept for later names the books it was made for: never into other books (outbox.ts)
        const books = header(req, BOOKS_HEADER);
        if (books !== undefined && method !== 'GET' && books !== booksId(db)) throw conflict('other_books');
        // a user limited to some branches works only with their warehouses and safes (branches.ts)
        checkBranchRequest(db, actor, method, path, req);
        // cost, stock value and profit are for those who may see them (cost-view.ts): the books are refused, the fields left out
        checkCostRequest(actor, method, path);
        const result = await handler(req, reply);
        if (reply.sent) reply.payload = forActor(path, hideCost(actor, path, reply.payload), actor);
        // (and, for a cashier who closes blind, without the day's takings: till-settings.ts blindAnswer)
        return blindAnswer(db, actor, method, path, forActor(path, hideCost(actor, path, filterBranchResult(db, actor, method, path, result)), actor));
      }
    });
  };
  const app = { get: add('GET'), post: add('POST'), put: add('PUT'), patch: add('PATCH'), delete: add('DELETE') };
  /**
   * A document a client may send again with the same key (x-qasa-idempotency): made once, then answered from the key
   * (idempotency.ts). The route names the pattern, so a key is good for one kind of request only.
   */
  const once = <T extends { id: string }>(req: ApiRequest, reply: ApiReply, route: string, make: () => T, again: (id: string) => T): T =>
    onceOnly(db, req, reply, actorOf(req), route, () => { const result = make(); return { id: result.id, result }; }, again);
  const notInDemo = () => { if (options.demo) throw conflict('demo_unavailable'); };

  app.get('/api/health', async () => ({ ok: true, app: 'qasa-erp', version: APP_VERSION }));
  // Settings → About → Remote support, "Copy support details": the company file's schema version (signed-in users only)
  app.get('/api/support', async () => ({ schema: schemaVersion(db), app: SCHEMA_VERSION }));

  // settings & periods
  app.get('/api/settings', async () => getSettings(db));
  app.put('/api/settings', async (req) => {
    const body = parse(z.object({
      companyName: names.optional(),
      defaultRateX100: z.number().int().positive().optional(),
      fiscalYearStart: z.string().regex(/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/).optional(),
      postingAccounts: z.object({
        customers: z.string().max(12), suppliers: z.string().max(12), sales: z.string().max(12), costOfSales: z.string().max(12), cash: z.string().max(12),
        yearResult: z.string().max(12).optional()
      }).optional(),
      businessTypes: z.array(z.enum(BUSINESS_TYPES)).min(1).max(BUSINESS_TYPES.length).optional(),
      // 1.7: one main type and what the company also does (settings.ts checks the extras against what it had)
      businessType: z.enum(BUSINESS_TYPES).optional(),
      businessTypesExtra: z.array(z.enum(BUSINESS_TYPES)).max(BUSINESS_TYPES.length).optional(),
      amountsShow: z.enum(AMOUNTS_SHOW).optional(),
      posUse: z.enum(POS_USE).optional(),
      // the till's quick buttons (an admin's, as every change here): item ids, then checked against the items on sale
      posQuickItems: z.array(z.string().min(1).max(64)).max(POS_QUICK_MAX).optional(),
      posBigPictures: z.enum(POS_BIG_PICTURES).optional()
    }), req.body);
    const { postingAccounts, ...rest } = withoutUndefined(body);
    // the old list and the 1.7 fields are two ways to say the same thing: one at a time
    if (body.businessTypes && (body.businessType || body.businessTypesExtra)) throw invalid([{ code: 'business_type_one_way', field: 'businessTypes' }]);
    return updateSettings(db, { ...rest, ...(postingAccounts ? { postingAccounts: { ...getSettings(db).postingAccounts, ...withoutUndefined(postingAccounts) } } : {}) }, userOf(req));
  });
  // year-end closing: every year's state; closing and reopening need an admin (the default for changes)
  const yearParam = z.object({ year: z.coerce.number().int().min(1900).max(2999) });
  app.get('/api/year-end', async () => ({ fiscalYearStart: getSettings(db).fiscalYearStart, years: yearStatuses(db) }));
  app.post('/api/year-end/:year/close', async (req) => {
    notInDemo();
    return closeYear(db, parse(yearParam, req.params).year, actorOf(req));
  });
  app.post('/api/year-end/:year/reopen', async (req) => {
    notInDemo();
    return reopenYear(db, parse(yearParam, req.params).year, actorOf(req));
  });

  app.get('/api/periods', async () => lockedPeriods(db));
  app.post('/api/periods/:period/lock', async (req) => {
    const { period: p } = parse(z.object({ period }), req.params);
    lockPeriod(db, p, userOf(req));
    return lockedPeriods(db);
  });
  app.delete('/api/periods/:period/lock', async (req) => {
    const { period: p } = parse(z.object({ period }), req.params);
    unlockPeriod(db, p, userOf(req));
    return lockedPeriods(db);
  });

  // chart of accounts
  app.get('/api/accounts', async (req) => listAccounts(db, userBranchLists(db, actorOf(req))));
  app.post('/api/accounts', async (req, reply) => {
    const body = parse(z.object({ parentCode: z.string().min(1).max(12), code: z.string().min(1).max(12), name: names }), req.body);
    return reply.status(201).send(createAccount(db, body, userOf(req)));
  });
  app.patch('/api/accounts/:code', async (req) => {
    const { code } = parse(z.object({ code: z.string().min(1).max(12) }), req.params);
    const body = parse(z.object({ name: names }), req.body);
    return renameAccount(db, code, body.name, userOf(req));
  });
  app.delete('/api/accounts/:code', async (req, reply) => {
    const { code } = parse(z.object({ code: z.string().min(1).max(12) }), req.params);
    deleteAccount(db, code, userOf(req));
    return reply.status(204).send();
  });

  // entries & vouchers
  // (who prepares: with "Vouchers need approval" on, a voucher waits unless its preparer may approve vouchers)
  const preparer = (req: ApiRequest) => { const a = actorOf(req); return { id: a.id, name: a.name, mayApprove: a.permissions.includes('entries.approve') }; };
  // 1.4: someone who does not keep the books reads the vouchers they prepared themselves, and no other entry (cost-view.ts)
  app.get('/api/entries', async (req) => {
    const mine = ownVouchersOnly(actorOf(req));
    return listEntries(db, { ...parse(entryFilters, req.query), ...(mine ? { ownVouchersOf: mine } : {}), branch: branchOfUser(req) });
  });
  app.get('/api/entries/:id', async (req) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    const mine = ownVouchersOnly(actorOf(req));
    // (the same answer for another person's entry and for one that does not exist)
    if (mine && !isOwnVoucher(db, id, mine)) throw new AppError(403, 'forbidden');
    return getEntry(db, id);
  });
  app.post('/api/entries', async (req, reply) => {
    const body = parse(journalSchema, req.body);
    return reply.status(201).send(createJournalEntry(db, withoutUndefined(body), userOf(req), actorOf(req).id, preparer(req)));
  });
  app.put('/api/entries/:id', async (req) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    return updateJournalEntry(db, id, withoutUndefined(parse(journalSchema, req.body)), userOf(req), actorOf(req).id, preparer(req));
  });
  app.post('/api/vouchers', async (req, reply) => {
    const body = parse(voucherSchema, req.body);
    return reply.status(201).send(once(req, reply, 'POST /api/vouchers', () => createVoucher(db, withoutUndefined(body), userOf(req), actorOf(req).id, preparer(req)), (id) => getEntry(db, id)));
  });
  app.put('/api/vouchers/:id', async (req) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    return updateVoucher(db, id, withoutUndefined(parse(voucherSchema, req.body)), userOf(req), actorOf(req).id, preparer(req));
  });
  app.delete('/api/entries/:id', async (req, reply) => {
    deleteEntry(db, parse(z.object({ id: z.string() }), req.params).id, userOf(req));
    return reply.status(204).send();
  });
  // `seen` (phone app 1.1): the entry as the asker saw it; changed since, nothing is done (entry-seen.ts)
  app.post('/api/entries/:id/check', async (req) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    return whenSeen(db, id, parse(seenBody, req.body ?? {}).seen, () => checkEntry(db, id, userOf(req), actorOf(req).id));
  });
  app.post('/api/entries/:id/return', async (req) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    return whenSeen(db, id, parse(seenBody, req.body ?? {}).seen, () => returnEntry(db, id, userOf(req)));
  });
  app.post('/api/entries/:id/approve', async (req) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    return whenSeen(db, id, parse(seenBody, req.body ?? {}).seen, () => approveEntry(db, id, userOf(req), actorOf(req).id));
  });
  app.post('/api/entries/:id/reverse', async (req) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    const body = parse(z.object({ date: isoDate.optional() }), req.body ?? {});
    return reverseEntry(db, id, userOf(req), body.date);
  });

  // reports
  app.get('/api/reports/trial-balance', async (req) => {
    const q = parse(z.object({ from: isoDate.optional(), to: isoDate.optional() }), req.query);
    return trialBalanceReport(db, q);
  });
  app.get('/api/reports/final-accounts', async (req) => {
    const q = parse(z.object({ from: isoDate, to: isoDate }), req.query);
    if (q.from > q.to) throw invalid([{ code: 'date_invalid' }]);
    return finalAccountsReport(db, q);
  });
  app.get('/api/reports/statement', async (req) => {
    const q = parse(z.object({ account: z.string().min(1).max(12), from: isoDate.optional(), to: isoDate.optional(), currency: currency.optional() }), req.query);
    return statementReport(db, q.account, q);
  });

  // customers & suppliers
  const partyFilters = z.object({
    type: z.enum(['customer', 'supplier']).optional(), q: z.string().max(100).optional(), active: z.enum(['true', 'false']).optional(),
    owing: z.enum(['true', 'false']).optional(), sort: z.enum(['code', 'debt']).optional(),
    // 2.0.0: at most this many (a phone's search: its link carries a megabyte at most)
    limit: z.string().regex(/^[1-9]\d{0,3}$/).optional()
  });
  // a user limited to branches sees balances and statements made of their branches' entries only (as in the aging)
  const branchOfUser = (req: ApiRequest) => userBranchLists(db, actorOf(req));
  app.get('/api/parties', async (req) => {
    const q = parse(partyFilters, req.query);
    return listParties(db, { type: q.type, q: q.q, active: q.active === undefined ? undefined : q.active === 'true', owing: q.owing === 'true', sort: q.sort, limit: q.limit === undefined ? undefined : Number(q.limit) }, branchOfUser(req));
  });
  // 1.4: what the customers owe (or the suppliers are owed) in all, per currency; "totals" is never taken for an id
  app.get('/api/parties/totals', async (req) => partyTotals(db, parse(z.object({ type: z.enum(['customer', 'supplier']) }), req.query).type, branchOfUser(req)));
  app.get('/api/parties/:id', async (req) => getParty(db, parse(idParam, req.params).id, branchOfUser(req)));
  app.post('/api/parties', async (req, reply) => {
    const { type, ...input } = parse(partySchema.extend({ type: z.enum(['customer', 'supplier']) }), req.body);
    // the quick add in a picker sends a key: a try whose answer was lost and is sent again makes the party once
    return reply.status(201).send(once(req, reply, 'POST /api/parties',
      () => createParty(db, type, withoutUndefined(input), userOf(req)), (id) => getParty(db, id, branchOfUser(req))));
  });
  app.put('/api/parties/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    updateParty(db, id, withoutUndefined(parse(partySchema, req.body)), userOf(req));
    return getParty(db, id, branchOfUser(req));
  });
  app.delete('/api/parties/:id', async (req, reply) => {
    deleteParty(db, parse(idParam, req.params).id, userOf(req));
    return reply.status(204).send();
  });
  app.get('/api/parties/:id/statement', async (req) => {
    // currency (1.1): that currency's lines only, with a running balance in it
    const q = parse(z.object({ from: isoDate.optional(), to: isoDate.optional(), currency: currency.optional() }), req.query);
    const statement = partyStatement(db, parse(idParam, req.params).id, q, branchOfUser(req));
    // 1.4: a supplier's statement lists what each purchase cost. Someone who may not read the books gets the supplier and
    // the balance owed, as in the list of suppliers, without the lines and their totals (a customer's is for everyone)
    if (statement.party.type === 'supplier' && !seesBooks(actorOf(req))) {
      const { opening: _opening, totalDebit: _debit, totalCredit: _credit, ...rest } = statement;
      return { ...rest, lines: [] };
    }
    return statement;
  });

  // warehouses, items & stock
  const warehousesOfUser = (req: ApiRequest) => branchOfUser(req)?.warehouses ?? null;
  app.get('/api/warehouses', async () => listWarehouses(db));
  // 2.1: where a transfer may go: any active warehouse, also for a user limited to branches, whose own list above has
  // only theirs (branches.ts checkBranchRequest). By name alone: no stock account and no value
  app.get('/api/warehouses/destinations', async () => listWarehouses(db).filter((w) => w.active).map(({ id, code, name }) => ({ id, code, name })));
  app.post('/api/warehouses', async (req, reply) => {
    const body = parse(z.object({ code: z.string().max(12), name: names }), req.body);
    return reply.status(201).send(createWarehouse(db, body, userOf(req)));
  });
  app.put('/api/warehouses/:id', async (req) => {
    const body = parse(z.object({ name: names, active: z.boolean().optional() }), req.body);
    return updateWarehouse(db, parse(idParam, req.params).id, body, userOf(req));
  });
  // 1.4: an item's purchase price, average cost and stock value are for those who buy or keep the stock; a cashier's
  // copy of the item has none of them (left out of every answer by the router, see cost-view.ts)
  // the units the company's items use already: the item form lists them whatever the business type offers
  app.get('/api/item-units/used', async () => usedUnits(db));
  app.get('/api/items', async (req) => {
    const q = parse(z.object({
      q: z.string().max(100).optional(), warehouseId: z.string().max(64).optional(), active: z.enum(['true', 'false']).optional(),
      barcode: z.string().min(1).max(64).optional(), categoryId: z.string().min(1).max(64).optional(),
      brandId: z.string().min(1).max(64).optional(),
      // 2.0.0: some items by id, comma separated (a printed document's lines), up to 500
      ids: z.string().max(500 * 65).optional(),
      // 2.0.0: at most this many (a phone's search: its link carries a megabyte at most)
      limit: z.string().regex(/^[1-9]\d{0,3}$/).optional(),
      // 2.0.0: the items an admin removed (the items list's "Removed items")
      removed: z.enum(['true', 'false']).optional()
    }), req.query);
    const ids = q.ids === undefined ? undefined : [...new Set(q.ids.split(',').filter(Boolean))];
    if (ids && (ids.length > 500 || ids.some((id) => id.length > 64))) throw invalid([{ code: 'schema', path: 'ids' }]);
    // a scan at the counter: the item and the unit the barcode belongs to (an item's own barcode: its base unit)
    if (q.barcode) {
      return findByBarcode(db, q.barcode, q.warehouseId ? [q.warehouseId] : warehousesOfUser(req));
    }
    // without a warehouse, a user limited to branches gets the stock of their branches' warehouses (null: every one)
    return listItems(db, { q: q.q, warehouseId: q.warehouseId, active: q.active === undefined ? undefined : q.active === 'true', categoryId: q.categoryId, brandId: q.brandId, ids, limit: q.limit === undefined ? undefined : Number(q.limit), removed: q.removed === 'true' }, warehousesOfUser(req));
  });
  // 1.1: items at or below their minimum quantity (their own, or their category's), in a warehouse or the user's
  app.get('/api/stock/reorder', async (req) => {
    const q = parse(z.object({ warehouseId: z.string().min(1).max(64).optional() }), req.query);
    return reorderList(db, { warehouseId: q.warehouseId }, warehousesOfUser(req));
  });
  app.get('/api/items/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const warehouses = warehousesOfUser(req);
    return { ...getItem(db, id, warehouses), stock: itemStock(db, id, warehouses), moves: itemMoves(db, id, warehouses) };
  });
  // the quick add in an item picker (an invoice, a quotation, an order, the till) sends a key: a try whose answer was
  // lost and is sent again makes the item once (as a customer added from the customer box)
  app.post('/api/items', async (req, reply) => {
    const body = withoutUndefined(parse(itemSchema, req.body));
    return reply.status(201).send(once(req, reply, 'POST /api/items', () => createItem(db, body, userOf(req)), (id) => getItem(db, id, warehousesOfUser(req))));
  });
  app.put('/api/items/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    updateItem(db, id, withoutUndefined(parse(itemSchema, req.body)), userOf(req));
    return getItem(db, id, warehousesOfUser(req));
  });
  app.delete('/api/items/:id', async (req, reply) => {
    deleteItem(db, parse(idParam, req.params).id, userOf(req));
    return reply.status(204).send();
  });
  // 2.0.0: an item that can't be deleted is removed (hidden from new work, kept in the books) and restored: an admin's
  // (no rule here: a change no rule names needs an admin)
  app.post('/api/items/:id/remove', async (req) => {
    const { id } = parse(idParam, req.params);
    removeItem(db, id, userOf(req));
    return getItem(db, id, warehousesOfUser(req));
  });
  app.post('/api/items/:id/restore', async (req) => {
    const { id } = parse(idParam, req.params);
    restoreItem(db, id, userOf(req));
    return getItem(db, id, warehousesOfUser(req));
  });

  // invoices
  app.get('/api/invoices', async (req) => {
    const q = parse(z.object({
      kind: z.enum(['sale', 'purchase', 'sale_return', 'purchase_return']).optional(), status: z.enum(['draft', 'posted', 'cancelled']).optional(),
      partyId: z.string().max(64).optional(), from: isoDate.optional(), to: isoDate.optional(), q: z.string().max(100).optional()
    }), req.query);
    return listInvoices(db, { ...q, warehouses: warehousesOfUser(req) });
  });
  app.get('/api/invoices/:id', async (req) => getInvoice(db, parse(idParam, req.params).id, branchOfUser(req)));
  app.post('/api/invoices', async (req, reply) => {
    const body = withoutUndefined(parse(invoiceSchema, req.body));
    // 1.7: a sale made on the invoice screen gets the offers that are on (offers.ts). 2.0: not a phone's draft (the
    // phone link marks its requests, pro/src/phone/phone.ts): the released phone app shows its customer the total it
    // worked out itself and reads only the draft's id back, so the office keeps that total, at posting too (the draft
    // carries no offers, invoices.ts refreshOffers). Whoever opens the draft on a PC and saves it gets the offers,
    // and sees the new total.
    const fromPhone = req.headers['x-qasa-phone'] === '1';
    return reply.status(201).send(once(req, reply, 'POST /api/invoices', () => createInvoice(db, body, userOf(req), fromPhone ? {} : { offersAt: new Date() }), (id) => getInvoice(db, id, branchOfUser(req))));
  });
  app.put('/api/invoices/:id', async (req) => updateInvoice(db, parse(idParam, req.params).id, withoutUndefined(parse(invoiceSchema, req.body)), userOf(req), { offersAt: new Date() }));
  app.delete('/api/invoices/:id', async (req, reply) => {
    deleteInvoice(db, parse(idParam, req.params).id, userOf(req));
    return reply.status(204).send();
  });
  app.post('/api/invoices/:id/post', async (req, reply) => {
    // allowExpired: the user confirmed selling stock past its expiry date (only the 'warn' policy allows it)
    // loyaltyPoints (1.2, Pro): points the customer uses on a sale
    // controlled (2.1): who each controlled medicine on the sale goes to, asked before it is posted (medicine-rules.ts)
    const body = parse(z.object({
      allowExpired: z.boolean().optional(), loyaltyPoints: z.number().int().positive().max(100_000_000).optional(), controlled: controlledAtPostSchema.optional()
    }), req.body ?? {});
    const { id } = parse(idParam, req.params);
    // the records are no part of what must match when the request is sent again: a name typed again after a lost answer
    // never makes the posting stick, and the invoice is posted once whatever they say (the first records stand)
    const { controlled: _records, ...sameEachTime } = (req.body ?? {}) as Record<string, unknown>;
    return onceOnly(db, req, reply, actorOf(req), 'POST /api/invoices/:id/post', () => {
      // (read again for the person who asked: what is open on it is theirs to read from their own branches)
      // counter: false — a document of the invoice screen: one that names no customer is held to the licence rule too
      const result = getInvoice(db, postInvoice(db, id, userOf(req), {
        allowExpired: body.allowExpired === true, ...(body.loyaltyPoints ? { loyaltyPoints: body.loyaltyPoints } : {}),
        ...(body.controlled?.length ? { controlled: body.controlled } : {}), counter: false
      }).id, branchOfUser(req));
      return { id: result.id, result };
    }, (doc) => getInvoice(db, doc, branchOfUser(req)), { fingerprint: sameEachTime });
  });
  app.post('/api/invoices/:id/cancel', async (req) => {
    const body = parse(z.object({ date: isoDate.optional(), approvals: z.array(z.string().max(64)).max(4).optional() }), req.body ?? {});
    const id = parse(idParam, req.params).id;
    return transaction(db, () => {
      assertRefundApproved(db, id, actorOf(req), body.approvals, { cancel: true });
      return cancelInvoice(db, id, userOf(req), body.date, actorOf(req));
    });
  });

  // returns (مردودات), made from a posted invoice
  app.post('/api/invoices/:id/returns', async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const { approvals, ...body } = withoutUndefined(parse(returnSchema, req.body));
    return reply.status(201).send(once(req, reply, 'POST /api/invoices/:id/returns', () => transaction(db, () => {
      assertRefundApproved(db, id, actorOf(req), approvals, { cashAccount: body.payment === 'cash' ? body.cashAccountCode : null, lines: body.lines });
      return createReturn(db, id, body, userOf(req), actorOf(req));
    }), (doc) => getInvoice(db, doc, branchOfUser(req))));
  });

  // stock documents: opening stock and transfers between warehouses
  app.get('/api/stock-docs', async (req) => {
    const q = parse(z.object({ kind: z.enum(['opening', 'transfer']).optional(), status: z.enum(['draft', 'posted', 'cancelled']).optional() }), req.query);
    return listStockDocs(db, { ...q, warehouses: warehousesOfUser(req) });
  });
  app.get('/api/stock-docs/:id', async (req) => getStockDoc(db, parse(idParam, req.params).id));
  app.post('/api/stock-docs', async (req, reply) => {
    const body = withoutUndefined(parse(stockDocSchema, req.body));
    return reply.status(201).send(once(req, reply, 'POST /api/stock-docs', () => createStockDoc(db, body, userOf(req)), (id) => getStockDoc(db, id)));
  });
  app.put('/api/stock-docs/:id', async (req) => updateStockDoc(db, parse(idParam, req.params).id, withoutUndefined(parse(stockDocSchema, req.body)), userOf(req)));
  app.delete('/api/stock-docs/:id', async (req, reply) => {
    deleteStockDoc(db, parse(idParam, req.params).id, userOf(req));
    return reply.status(204).send();
  });
  app.post('/api/stock-docs/:id/post', async (req, reply) => {
    const { id } = parse(idParam, req.params);
    return once(req, reply, 'POST /api/stock-docs/:id/post', () => postStockDoc(db, id, userOf(req), actorOf(req)), (doc) => getStockDoc(db, doc));
  });
  app.post('/api/stock-docs/:id/cancel', async (req) => {
    const body = parse(z.object({ date: isoDate.optional() }), req.body ?? {});
    return cancelStockDoc(db, parse(idParam, req.params).id, userOf(req), body.date);
  });

  // sign-in and users
  const roleSchema = z.enum(ROLES as [string, ...string[]]).transform((r) => r as (typeof ROLES)[number]);
  const userSchema = z.object({ username: z.string().max(32), name: z.string().max(100), roles: z.array(roleSchema).max(ROLES.length) });
  const me = (actor: Actor | null) => ({
    signInRequired: signInRequired(db), separateDuties: separateDuties(db), demo: !!options.demo,
    // what this build serves beside the app's own routes (app.ts MODULE_ROUTES): the app asks only for what is there
    modules: [...(options.modules?.() ?? [])],
    user: actor ? {
      id: actor.id, name: actor.name, username: actor.username, roles: actor.roles, permissions: actor.permissions,
      // limited to some branches: the company's own books (trial balance, final accounts, statements…) are not for them
      branchLimited: isBranchLimited(db, actor),
      // 1.4: whether cost (purchase prices, stock value, a sale's cost) and the books and their reports are for them
      seesCost: seesCost(actor), seesBooks: seesBooks(actor),
      // 2.0: an admin's password was reset with Windows Hello since an admin last looked
      ...(actor.permissions.includes('admin') ? { resetNotice: adminResetNotice(db) } : {})
    } : null
  });
  // 2.0: the Windows account the Windows Hello password reset is bound to (an admin's, set from the Windows app)
  app.get('/api/auth/hello-reset', async () => { const a = helloResetAccount(db); return a ? { bound: true, account: a.account, at: a.at } : { bound: false }; });
  app.put('/api/auth/hello-reset', async (req) => {
    notInDemo();
    const body = parse(z.object({ sid: z.string().max(200), account: z.string().max(100) }), req.body);
    setHelloResetAccount(db, body, actorOf(req).name);
    return { bound: true, account: body.account };
  });
  app.delete('/api/auth/hello-reset', async (req) => { notInDemo(); setHelloResetAccount(db, null, actorOf(req).name); return { bound: false }; });
  app.delete('/api/auth/reset-notice', async (req) => { writeSetting(db, 'admin_reset_notice', ''); audit(db, actorOf(req).name, 'seen', 'admin_reset_notice', null, {}); return { ok: true }; });
  app.get('/api/auth/me', async (req) => me((req as ApiRequest & { actor?: Actor | null }).actor ?? null));
  app.post('/api/auth/login', async (req, reply) => {
    notInDemo();
    const body = parse(z.object({ username: z.string().min(1).max(64), password: z.string().min(1).max(200) }), req.body);
    const { token, actor } = await login(db, body.username, body.password, header(req, 'user-agent'), req.source);
    reply.header('set-cookie', sessionCookie(token, !!req.secure));
    return me(actor);
  });
  app.post('/api/auth/logout', async (req, reply) => {
    const token = cookie(req, SESSION_COOKIE);
    if (token) logout(db, token);
    reply.header('set-cookie', sessionCookie('', !!req.secure, 0));
    return { ok: true };
  });
  app.post('/api/auth/password', async (req) => {
    notInDemo();
    const body = parse(z.object({ current: z.string().max(200).optional(), password: z.string().max(200) }), req.body);
    await changeOwnPassword(db, actorOf(req), body.current, body.password, cookie(req, SESSION_COOKIE), req.source);
    return { ok: true };
  });
  app.put('/api/auth/signin', async (req) => {
    notInDemo();
    const on = parse(z.object({ on: z.boolean() }), req.body).on;
    const wasOn = signInRequired(db);
    const actor = actorOf(req);
    setSignInRequired(db, on, actor);
    // switched on: the admin's recovery code, shown this once (only its hash is kept)
    const recoveryCode = on && !wasOn ? await issueRecoveryCode(db, actor.name) : undefined;
    return { ...me(signInRequired(db) ? null : ownerActor(db, typedName(req))), ...(recoveryCode ? { recoveryCode } : {}) };
  });
  // a new admin recovery code (the one before stops working); using one is only possible in the Windows app itself
  app.get('/api/auth/recovery-code', async () => ({ set: hasRecoveryCode(db) }));
  app.post('/api/auth/recovery-code', async (req) => {
    notInDemo();
    if (!signInRequired(db)) throw conflict('signin_off');
    return { recoveryCode: await issueRecoveryCode(db, userOf(req)) };
  });
  app.put('/api/auth/separate-duties', async (req) => {
    setSeparateDuties(db, parse(z.object({ on: z.boolean() }), req.body).on, actorOf(req));
    return me(actorOf(req));
  });
  app.get('/api/users', async () => listUsers(db));
  app.post('/api/users', async (req, reply) => {
    const body = parse(userSchema.extend({ password: z.string().max(200).optional() }), req.body);
    if (body.password !== undefined) notInDemo();
    return reply.status(201).send(await createUser(db, body, userOf(req)));
  });
  app.put('/api/users/:id', async (req) => updateUser(db, parse(idParam, req.params).id, parse(userSchema.extend({ active: z.boolean() }), req.body), actorOf(req)));
  app.post('/api/users/:id/password', async (req) => {
    notInDemo();
    return await setPassword(db, parse(idParam, req.params).id, parse(z.object({ password: z.string().max(200) }), req.body).password, userOf(req));
  });

  // plan & license
  app.get('/api/plan', async () => planStatus(db));
  app.post('/api/plan/license', async (req) => activateLicense(db, parse(z.object({ key: z.string().min(1).max(4000) }), req.body).key, userOf(req)));
  app.delete('/api/plan/license', async (req) => removeLicense(db, userOf(req)));
  app.post('/api/plan/trial', async (req) => startTrial(db, userOf(req)));

  app.get('/api/audit', async (req) => {
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(1000).optional() }), req.query);
    return listAudit(db, q.limit ?? 200);
  });

  // the app's own module-style features, then the modules' routes (not in the website demo), behind the same checks
  for (const feature of BUILT_IN_FEATURES) {
    for (const route of feature.routes(db, { actorOf })) add(route.method)(route.path, route.handler);
  }
  if (!options.demo) {
    for (const extension of options.extensions ?? []) {
      for (const route of extension.routes(db, { actorOf })) add(route.method)(route.path, route.handler);
    }
  }

  return routes;
}
