import { randomUUID } from 'node:crypto';
import { isLang, isMinorAmount, normalizeExpiry, normalizeForSearch, toWesternDigits, type CurrencyCode, type Lang } from '@qasa/core';
import { isMysql, type Db } from './db.ts';
import { featureAccountCodes } from './feature-accounts.ts';
import { nextSequence, transaction } from './db.ts';
import { audit } from './audit.ts';
import { conflict, invalid, notFound } from './errors.ts';
import { loadAccounts } from './accounts.ts';
import { postedLines } from './journal.ts';
import { entryInBranchSql } from './branches.ts';

/** The warehouses and safes of the branches a user is limited to (null: the whole company). See branches.ts. */
export type PartyBranch = { warehouses: string[]; accounts: string[] } | null;
import { getPostingAccounts } from './settings.ts';

export type PartyType = 'customer' | 'supplier';

export interface PartyInput {
  name: string;
  phone?: string | undefined;
  address?: string | undefined;
  accountCode?: string | undefined;
  /** IQD; null = no limit. Customers only. */
  creditLimit?: number | null | undefined;
  notes?: string | undefined;
  active?: boolean | undefined;
  /** 1.2: the language their WhatsApp messages are written in (null: the app's); left out on a change, it stays */
  lang?: Lang | null | undefined;
  /**
   * 2.1: a customer's licence as the company recorded it: its number (up to 60 characters) and its last day (null or
   * '': none). Customers only. Left out on a change, each stays as it is.
   */
  licenceNo?: string | null | undefined;
  licenceExpiry?: string | null | undefined;
}

export interface PartyView {
  id: string;
  type: PartyType;
  code: string;
  name: string;
  phone: string;
  address: string;
  accountCode: string;
  creditLimit: number | null;
  notes: string;
  active: boolean;
  /** In IQD, in the party's own direction: what a customer owes us, or what we owe a supplier. */
  balance: number;
  hasEntries: boolean;
  /**
   * 1.1: the same per currency, each in its own: the sum of the party's lines grouped by their entry's currency
   * (dinars in dinars, dollars in dollars). `balance` (IQD at the book rates) stays the official total.
   */
  balances: Record<CurrencyCode, number>;
  /** 1.2: the language their WhatsApp messages are written in; null: the app's */
  lang: Lang | null;
  /** 2.1: a customer's licence number and its last day, as recorded on their card (null: none; always null for a supplier) */
  licenceNo: string | null;
  licenceExpiry: string | null;
}

interface PartyRow {
  id: string; type: PartyType; code: string; name: string; phone: string | null; address: string | null;
  account_code: string; credit_limit: number | null; notes: string | null; active: number; lang?: string | null;
  licence_no?: string | null; licence_expiry?: string | null;
}

/** Customer accounts sit under 16 (المدينون), supplier accounts under 26 (الدائنون). */
const ACCOUNT_ROOT: Record<PartyType, string> = { customer: '16', supplier: '26' };
const CODE_PREFIX: Record<PartyType, string> = { customer: 'C', supplier: 'S' };

/** Each party's approved debits and credits; for a user limited to branches, only their branches' entries count. */
/**
 * `only`: the one party asked for, summed from its own lines (the entry_lines_party index). Without it every party's
 * lines were summed to read one: at every credit sale, a big company (bench/big-company.ts) spent 70% of the sale there.
 */
function balances(db: Db, branch: PartyBranch = null, only?: string): Map<string, { debit: number; credit: number }> {
  const [b0, bp0] = entryInBranchSql('e', branch);
  const b = only === undefined ? b0 : `${b0} AND l.party_id = ?`;
  const bp = only === undefined ? bp0 : [...bp0, only];
  // one pass, from the parties' own lines (the entry_lines_party index; CROSS JOIN keeps that order in SQLite): taken
  // from every approved entry first, a big company's list of customers read the whole journal (bench/big-company.ts)
  const rows = db.prepare(`SELECT l.party_id, e.currency, SUM(l.base_debit) AS base_debit, SUM(l.base_credit) AS base_credit, SUM(l.debit) AS debit, SUM(l.credit) AS credit
                           FROM entry_lines l CROSS JOIN entries e ON e.id = l.entry_id
                           WHERE e.status = 'approved' AND l.party_id IS NOT NULL${b} GROUP BY l.party_id, e.currency`).all(...bp) as
    { party_id: string; currency: CurrencyCode; base_debit: number; base_credit: number; debit: number; credit: number }[];
  const map = new Map<string, { debit: number; credit: number; own: Record<CurrencyCode, { debit: number; credit: number }> }>();
  for (const r of rows) {
    let e = map.get(r.party_id);
    if (!e) map.set(r.party_id, e = { debit: 0, credit: 0, own: { IQD: { debit: 0, credit: 0 }, USD: { debit: 0, credit: 0 } } });
    e.debit += Number(r.base_debit);
    e.credit += Number(r.base_credit);
    if (r.currency === 'IQD' || r.currency === 'USD') e.own[r.currency] = { debit: Number(r.debit), credit: Number(r.credit) };
  }
  return map;
}

type Sums = { debit: number; credit: number; own?: Record<CurrencyCode, { debit: number; credit: number }> };

function toView(row: PartyRow, sums: Sums | undefined, used: boolean): PartyView {
  const debit = sums?.debit ?? 0;
  const credit = sums?.credit ?? 0;
  const dir = (d: number, c: number) => (row.type === 'customer' ? d - c : c - d);
  return {
    id: row.id, type: row.type, code: row.code, name: row.name, phone: row.phone ?? '', address: row.address ?? '',
    accountCode: row.account_code, creditLimit: row.credit_limit, notes: row.notes ?? '', active: row.active === 1,
    balance: dir(debit, credit),
    hasEntries: used,
    balances: { IQD: dir(sums?.own?.IQD.debit ?? 0, sums?.own?.IQD.credit ?? 0), USD: dir(sums?.own?.USD.debit ?? 0, sums?.own?.USD.credit ?? 0) },
    lang: isLang(row.lang) ? row.lang : null,
    licenceNo: row.licence_no || null, licenceExpiry: row.licence_expiry || null
  };
}

/**
 * Every record that keeps a customer or supplier (besides its own price list, which goes with it): such a party can
 * be made inactive but not deleted. A new table that refers to parties belongs in this list.
 */
const PARTY_USERS: readonly [table: string, column: string][] = [
  ['entry_lines', 'party_id'], ['invoices', 'party_id'], ['quotes', 'party_id'], ['deals', 'party_id'], ['jobs', 'party_id'],
  ['purchase_orders', 'party_id'], ['cheques', 'party_id'], ['installment_contracts', 'party_id'], ['gen_subscribers', 'party_id'],
  ['re_units', 'party_id'], ['re_deposits', 'party_id'], ['repair_orders', 'party_id'], ['serials', 'party_id'],
  ['serials', 'from_party_id'], ['maint_plans', 'party_id'], ['maint_visits', 'party_id'], ['loyalty_moves', 'party_id']
];

function usedParties(db: Db): Set<string> {
  const rows = db.prepare(PARTY_USERS.map(([t, c]) => `SELECT DISTINCT ${c} AS id FROM ${t} WHERE ${c} IS NOT NULL`).join(' UNION ')).all() as { id: string }[];
  return new Set(rows.map((r) => r.id));
}

/** Whether one party is used anywhere: a look in each table for that party alone, not a list of every party used. */
function partyUsed(db: Db, id: string): boolean {
  return PARTY_USERS.some(([t, c]) => !!db.prepare(`SELECT 1 FROM ${t} WHERE ${c} = ? LIMIT 1`).get(id));
}

/**
 * A write refused by the database over a reference (SQLite or MySQL/MariaDB): a delete of a row something still refers
 * to (1451), or a row pointing at one that is not there (1452), which SQLite reports with the same message.
 */
export function isForeignKeyFailure(error: unknown): boolean {
  const e = error as { message?: unknown; code?: unknown; errno?: unknown } | null;
  return !!e && (String(e.message ?? '').includes('FOREIGN KEY constraint failed')
    || e.code === 'ER_ROW_IS_REFERENCED_2' || e.errno === 1451 || e.code === 'ER_NO_REFERENCED_ROW_2' || e.errno === 1452);
}

/**
 * 1.4: a party owes (a customer owes us, or we owe a supplier) when its whole position, in IQD at the book rates, is
 * above zero: the same figure "biggest debt first" sorts by. A customer who paid a dollar invoice in dinars owes
 * nothing, though the two currencies each still hold an amount.
 */
export const partyOwes = (p: Pick<PartyView, 'balance'>): boolean => p.balance > 0;

/**
 * 1.4: what a party owes (side 'owes') or is ahead by ('advance'), as amounts to show and to total. Each currency in
 * its own, as the books keep them, when they all stand on the side of the whole position. When one currency was paid
 * in the other (the two stand on opposite sides) there is one amount: the position in IQD at the book rates. Nothing
 * when that position is zero. apps/web/src/industry/parties-api.ts (oweLines) follows the same rule.
 */
export function partyPosition(net: number, own: Record<CurrencyCode, number>): { side: 'owes' | 'advance'; amounts: Record<CurrencyCode, number> } | null {
  if (net === 0) return null;
  const up = net > 0;
  const oneSide = (['IQD', 'USD'] as const).every((c) => own[c] === 0 || own[c] > 0 === up);
  const some = own.IQD !== 0 || own.USD !== 0;
  return {
    side: up ? 'owes' : 'advance',
    amounts: oneSide && some ? { IQD: Math.abs(own.IQD), USD: Math.abs(own.USD) } : { IQD: Math.abs(net), USD: 0 }
  };
}

export interface PartyListFilters {
  type?: PartyType | undefined;
  q?: string | undefined;
  active?: boolean | undefined;
  /** 1.4: only those with a balance in their own direction (customers who owe us, suppliers we owe) */
  owing?: boolean | undefined;
  /** 1.4: 'debt' puts the biggest balance first (IQD at the book rates, as `balance`); otherwise by code */
  sort?: 'code' | 'debt' | undefined;
  /** 2.0.0: at most this many, after the sort (a phone's search: its link carries a megabyte at most) */
  limit?: number | undefined;
}

/** up to this many parties found by a search are each read on their own; more, and all are read in one pass */
const FEW_PARTIES = 25;

export function listParties(db: Db, filters: PartyListFilters = {}, branch: PartyBranch = null): PartyView[] {
  const where: string[] = [];
  const params: string[] = [];
  if (filters.type) { where.push('type = ?'); params.push(filters.type); }
  if (filters.active !== undefined) where.push(`active = ${filters.active ? 1 : 0}`);
  const rows = db.prepare(`SELECT * FROM parties ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY code`).all(...params) as unknown as PartyRow[];
  const q = filters.q ? normalizeForSearch(filters.q) : '';
  const found = rows.filter((r) => !q || normalizeForSearch(`${r.code} ${r.name} ${r.phone ?? ''}`).includes(q));
  // a search that found a few: each one's balance from its own lines (the same sums, as one party's page reads them),
  // not the balance of every party of the company to show three of them (bench: 20,000 credit sales, at each search)
  // on a company file only: there each look is a call in this process. On a database server each would be a trip
  // over the network that every till waits for (up to 18 for each party found), where the one pass takes three
  const few = !!q && !isMysql(db) && found.length <= FEW_PARTIES;
  const sums = few ? new Map(found.flatMap((r) => [...balances(db, branch, r.id)])) : balances(db, branch);
  const used = few ? new Set(found.filter((r) => partyUsed(db, r.id)).map((r) => r.id)) : usedParties(db);
  const list = found
    .map((r) => toView(r, sums.get(r.id), used.has(r.id)))
    .filter((p) => !filters.owing || partyOwes(p));
  // the rows come by code; the sort is stable, so equal balances keep that order
  if (filters.sort === 'debt') list.sort((a, b) => b.balance - a.balance);
  return filters.limit === undefined ? list : list.slice(0, filters.limit);
}

/** Each currency's own amounts: dinars in dinars, dollars in cents. */
export type PartyAmounts = Record<CurrencyCode, number>;

export interface PartyTotals {
  type: PartyType;
  /** in the type's own direction: what customers owe us, or what we owe suppliers (the parties whose position is above zero) */
  owed: PartyAmounts;
  /** the other way (those below zero, as positive amounts): advances customers paid, or paid to suppliers */
  advance: PartyAmounts;
  /** how many parties stand each way; one whose position is zero is in neither */
  owing: number;
  advanced: number;
}

/**
 * 1.4: the line above the customers (or suppliers) list: how much they owe in all, per currency. A party counts by its
 * whole position at the book rates (partyOwes, partyPosition), so one who paid a dollar debt in dinars adds nothing.
 * Worked out from the same two grouped queries as the list (never one query per party), over every party of the type,
 * active or not; a user limited to branches gets their branches' entries only, as in the list.
 */
export function partyTotals(db: Db, type: PartyType, branch: PartyBranch = null): PartyTotals {
  const ids = db.prepare('SELECT id FROM parties WHERE type = ?').all(type) as { id: string }[];
  const sums = balances(db, branch);
  const totals: PartyTotals = { type, owed: { IQD: 0, USD: 0 }, advance: { IQD: 0, USD: 0 }, owing: 0, advanced: 0 };
  const sign = type === 'customer' ? 1 : -1;
  for (const { id } of ids) {
    const s = sums.get(id) as Sums | undefined;
    if (!s) continue;
    const ownOf = (c: CurrencyCode) => sign * (Number(s.own?.[c].debit ?? 0) - Number(s.own?.[c].credit ?? 0));
    const position = partyPosition(sign * (Number(s.debit) - Number(s.credit)), { IQD: ownOf('IQD'), USD: ownOf('USD') });
    if (!position) continue;
    const into = position.side === 'owes' ? totals.owed : totals.advance;
    into.IQD += position.amounts.IQD;
    into.USD += position.amounts.USD;
    if (position.side === 'owes') totals.owing += 1; else totals.advanced += 1;
  }
  return totals;
}

function loadRow(db: Db, id: string): PartyRow {
  const row = db.prepare('SELECT * FROM parties WHERE id = ?').get(id) as unknown as PartyRow | undefined;
  if (!row) throw notFound('party');
  return row;
}

export function getParty(db: Db, id: string, branch: PartyBranch = null): PartyView {
  const row = loadRow(db, id);
  return toView(row, balances(db, branch, id).get(id), partyUsed(db, id));
}

function assertInput(db: Db, type: PartyType, input: PartyInput, accountCode: string): void {
  const errors: { code: string }[] = [];
  if (!input.name?.trim()) errors.push({ code: 'name_required' });
  const account = loadAccounts(db).find((a) => a.code === accountCode);
  if (!account || !accountCode.startsWith(ACCOUNT_ROOT[type])) errors.push({ code: 'account_invalid' });
  // 2.0 (accounting review #3): never an account a feature posts to (gift vouchers, gold owed, consignment…)
  else if (featureAccountCodes(db).has(accountCode)) errors.push({ code: 'account_feature' });
  else if (!account.postable) errors.push({ code: 'account_not_postable' });
  if (input.creditLimit !== undefined && input.creditLimit !== null && (!isMinorAmount(input.creditLimit) || input.creditLimit < 0)) {
    errors.push({ code: 'credit_limit_invalid' });
  }
  if (input.lang !== undefined && input.lang !== null && !isLang(input.lang)) errors.push({ code: 'lang_invalid' });
  // (a supplier has no licence here: whatever is sent for one is left aside, never refused)
  if (type === 'customer') {
    if (typeof input.licenceNo === 'string' && cleanLicenceNo(input.licenceNo).length > MAX_LICENCE_NO) errors.push({ code: 'licence_no_invalid' });
    if (normalizeExpiry(input.licenceExpiry) === 'invalid') errors.push({ code: 'licence_expiry_invalid' });
  }
  if (errors.length) throw invalid(errors);
}

/** the longest licence number kept */
const MAX_LICENCE_NO = 60;
/** A licence number as typed: no control characters, spaces collapsed, Western digits. */
const cleanLicenceNo = (text: string): string => toWesternDigits(text).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * What is kept of a customer's licence: what the request names (cleaned; '' or null: none), else what was there
 * (`was`; a new customer: none). A supplier keeps none. Checked by assertInput first.
 */
function licenceOf(type: PartyType, input: PartyInput, was: { no: string | null; expiry: string | null } = { no: null, expiry: null }): { no: string | null; expiry: string | null } {
  if (type !== 'customer') return { no: null, expiry: null };
  const expiry = input.licenceExpiry === undefined ? was.expiry : normalizeExpiry(input.licenceExpiry);
  return {
    no: input.licenceNo === undefined ? was.no : cleanLicenceNo(input.licenceNo ?? '') || null,
    expiry: expiry === 'invalid' ? was.expiry : expiry
  };
}

export function createParty(db: Db, type: PartyType, input: PartyInput, user: string): PartyView {
  const posting = getPostingAccounts(db);
  const accountCode = input.accountCode || (type === 'customer' ? posting.customers : posting.suppliers);
  assertInput(db, type, input, accountCode);
  const id = randomUUID();
  const licence = licenceOf(type, input);
  transaction(db, () => {
    const code = `${CODE_PREFIX[type]}-${String(nextSequence(db, `party:${type}`)).padStart(4, '0')}`;
    db.prepare(`INSERT INTO parties (id, type, code, name, phone, address, account_code, credit_limit, notes, active, created_at, lang, licence_no, licence_expiry)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, type, code, input.name.trim(), input.phone?.trim() || null, input.address?.trim() || null, accountCode,
        type === 'customer' ? input.creditLimit ?? null : null, input.notes?.trim() || null, input.active === false ? 0 : 1, new Date().toISOString(),
        input.lang ?? null, licence.no, licence.expiry);
    audit(db, user, 'create', 'party', id, { type, code, name: input.name.trim(), ...(licence.no || licence.expiry ? { licenceNo: licence.no, licenceExpiry: licence.expiry } : {}) });
  });
  return getParty(db, id);
}

export function updateParty(db: Db, id: string, input: PartyInput, user: string): PartyView {
  const row = loadRow(db, id);
  const accountCode = input.accountCode || row.account_code;
  assertInput(db, row.type, input, accountCode);
  // a customer's credit limit changes only when the request names it (null: no limit); left out, it stays as it is
  const before = row.credit_limit === null ? null : Number(row.credit_limit);
  const creditLimit = row.type !== 'customer' ? null : input.creditLimit === undefined ? before : input.creditLimit;
  // the language changes only when the request names it, as the credit limit does
  const lang = input.lang === undefined ? (isLang(row.lang) ? row.lang : null) : input.lang;
  // 2.1: the licence too: a screen that does not know the two fields (an older page, the phone) leaves them as they are
  const licenceBefore = { no: row.licence_no || null, expiry: row.licence_expiry || null };
  const licence = licenceOf(row.type, input, licenceBefore);
  const licenceChanged = licence.no !== licenceBefore.no || licence.expiry !== licenceBefore.expiry;
  // (the audit entry says what was kept, never the text as it was typed, and nothing of a licence for a supplier)
  const { licenceNo: _no, licenceExpiry: _expiry, ...typed } = input;
  transaction(db, () => {
    db.prepare('UPDATE parties SET name = ?, phone = ?, address = ?, account_code = ?, credit_limit = ?, notes = ?, active = ?, lang = ?, licence_no = ?, licence_expiry = ? WHERE id = ?')
      .run(input.name.trim(), input.phone?.trim() || null, input.address?.trim() || null, accountCode,
        creditLimit, input.notes?.trim() || null, input.active === false ? 0 : 1, lang, licence.no, licence.expiry, id);
    audit(db, user, 'update', 'party', id, {
      ...typed, ...(creditLimit !== before ? { creditLimitBefore: before, creditLimit } : {}),
      // a licence that changed: what it was and what it is now (who made a customer saleable again must be findable)
      ...(licenceChanged ? { licenceBefore: { licenceNo: licenceBefore.no, licenceExpiry: licenceBefore.expiry }, licenceNo: licence.no, licenceExpiry: licence.expiry } : {})
    });
  });
  return getParty(db, id);
}

export function deleteParty(db: Db, id: string, user: string): void {
  loadRow(db, id);
  if (partyUsed(db, id)) throw conflict('party_has_entries');
  try {
    transaction(db, () => {
      // the party's own price list goes with it
      db.prepare('DELETE FROM party_price_lists WHERE party_id = ?').run(id);
      db.prepare('DELETE FROM parties WHERE id = ?').run(id);
      audit(db, user, 'delete', 'party', id);
    });
  } catch (error) {
    // something not in PARTY_USERS still refers to it: say so instead of a server error
    if (isForeignKeyFailure(error)) throw conflict('party_has_entries');
    throw error;
  }
}

export interface PartyStatementLine {
  entryId: string;
  invoiceId: string | null;
  number: string;
  date: string;
  description: string;
  debit: number;
  credit: number;
  /** Running balance in the party's own direction. */
  balance: number;
  /** 1.1: the entry's currency and the line's amount in it */
  currency: CurrencyCode;
  amount: number;
}

export interface PartyStatement {
  party: PartyView;
  from: string | null;
  to: string | null;
  /** 1.1: null = every line in IQD at the book rates; IQD or USD = that currency's lines only, in that currency */
  currency: CurrencyCode | null;
  opening: number;
  lines: PartyStatementLine[];
  totalDebit: number;
  totalCredit: number;
  closing: number;
}

/**
 * كشف حساب زبون / مجهز — every posted line tagged with this party, in IQD. For a user limited to branches (`branch`),
 * only the lines of their branches' entries, as in the aging report: another branch's sales and receipts stay out.
 */
export function partyStatement(
  db: Db, id: string, range: { from?: string | undefined; to?: string | undefined; currency?: CurrencyCode | undefined } = {}, branch: PartyBranch = null
): PartyStatement {
  const party = getParty(db, id, branch);
  const sign = party.type === 'customer' ? 1 : -1;
  const invoiceOf = new Map((db.prepare('SELECT id, entry_id, cancel_entry_id FROM invoices WHERE party_id = ?').all(id) as
    { id: string; entry_id: string | null; cancel_entry_id: string | null }[])
    .flatMap((r) => [[r.entry_id, r.id], [r.cancel_entry_id, r.id]] as [string | null, string][]));
  let opening = 0;
  let running = 0;
  const lines: PartyStatementLine[] = [];
  let totalDebit = 0;
  let totalCredit = 0;
  // Within a day, in the order the papers were approved. The entry number alone orders a day by the kind of paper
  // (INV before PV before RV), so a receipt taken in the morning would follow the afternoon's invoice, and the balance
  // a paper prints before it and after it (balancesAround in the web app reads these rows in order) would be wrong.
  // The sort is stable: the same moment, or none recorded, keeps the order by number.
  const inOrder = postedLines(db, { partyId: id, ...(range.to ? { to: range.to } : {}), branch })
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.approvedAt ?? '') < (b.approvedAt ?? '') ? -1 : (a.approvedAt ?? '') > (b.approvedAt ?? '') ? 1 : 0));
  for (const posted of inOrder) {
    // one currency: that currency's lines only, in that currency (a running balance in dollars)
    if (range.currency && posted.currency !== range.currency) continue;
    const l = range.currency ? { ...posted, debit: posted.ownDebit, credit: posted.ownCredit } : posted;
    const change = sign * (l.debit - l.credit);
    if (range.from && l.date < range.from) { opening += change; continue; }
    if (lines.length === 0) running = opening;
    running += change;
    totalDebit += l.debit;
    totalCredit += l.credit;
    lines.push({
      entryId: l.entryId, invoiceId: invoiceOf.get(l.entryId) ?? null, number: l.number, date: l.date, description: l.description, debit: l.debit, credit: l.credit,
      balance: running, currency: posted.currency, amount: posted.ownDebit - posted.ownCredit
    });
  }
  return {
    party, from: range.from ?? null, to: range.to ?? null, currency: range.currency ?? null,
    opening, lines, totalDebit, totalCredit, closing: lines.length ? running : opening
  };
}
