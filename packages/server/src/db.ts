import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, renameSync, rmSync, unlinkSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { brandKey, DEFAULT_POSTING_ACCOUNTS, IRAQI_UNIFIED_CHART, normalizeForSearch, STARTER_SUB_ACCOUNTS } from '@qasa/core';
import { AppError } from './errors.ts';
import { trackConnection } from './db-track.ts';
import {
  MYSQL_TABLES, MYSQL_TRIGGERS, mysqlCollations, mysqlTableSql, pendingMysqlSteps, V10_MYSQL_STEPS, V11_MYSQL_STEPS, V12_MYSQL_STEPS, V13_MYSQL_STEPS, V14_MYSQL_STEPS, V15_MYSQL_STEPS, V16_MYSQL_STEPS, V17_MYSQL_STEPS, V18_MYSQL_STEPS, V19_MYSQL_STEPS, V21_MYSQL_STEPS, V22_MYSQL_STEPS, V23_MYSQL_STEPS, V24_MYSQL_STEPS, type MysqlCollations, type MysqlStep
} from './schema-mysql.ts';

export type SqlParam = null | number | bigint | string | Uint8Array;
export type SqlValue = null | number | bigint | string | Uint8Array;

export interface DbStatement {
  run(...params: SqlParam[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...params: SqlParam[]): Record<string, SqlValue> | undefined;
  all(...params: SqlParam[]): Record<string, SqlValue>[];
}

/**
 * The company database: an SQLite file (node:sqlite, or sql.js in the website demo) or, with Pro, a MariaDB or
 * MySQL server (dialect 'mysql'). The app's SQL is written to mean the same on both; where the two differ, the
 * helpers below (insertOrKeep, quoteId) and the server schema in schema-mysql.ts give each its own words.
 */
export interface Db {
  exec(sql: string): void;
  prepare(sql: string): DbStatement;
  close(): void;
  readonly dialect?: 'sqlite' | 'mysql';
}

export const isMysql = (db: Db): boolean => db.dialect === 'mysql';

interface Migration {
  sql: string;
  /** Rebuilds an existing table: runs with foreign keys off, then checks them. */
  rebuild?: boolean;
  /**
   * The same change on a MariaDB or MySQL server (versions 1–5 are in schema-mysql.ts): 'tables' when it only adds the
   * tables and triggers schema-mysql.ts marks `since` this version; { tables, steps } when it also changes tables
   * already there (each step skipped when it is done already); else its own statements, one each.
   */
  mysql?: 'tables' | { tables: true; steps: (collations: MysqlCollations) => readonly MysqlStep[] } | ((collations: MysqlCollations) => readonly string[]);
  /**
   * Rows the change moves: after its SQL in the same transaction on SQLite, after its steps on a server. It must be
   * safe to run again (a server upgrade cut off half way runs it on the next start).
   */
  data?: (db: Db) => void;
}

const V1 =
  // 1 — accounting core
  `
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE accounts (
    code TEXT PRIMARY KEY CHECK (code GLOB '[1-4]*' AND code NOT GLOB '*[^0-9]*'),
    name_ar TEXT NOT NULL,
    name_en TEXT NOT NULL,
    name_ku TEXT NOT NULL,
    system INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE entries (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL CHECK (type IN ('journal', 'receipt', 'payment', 'reversal')),
    number TEXT UNIQUE,
    date TEXT NOT NULL,
    description TEXT NOT NULL,
    party TEXT,
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    rate_x100 INTEGER NOT NULL CHECK (rate_x100 > 0),
    status TEXT NOT NULL CHECK (status IN ('draft', 'checked', 'approved')),
    cash_account TEXT REFERENCES accounts(code),
    reverses_id TEXT REFERENCES entries(id),
    reversed_by_id TEXT REFERENCES entries(id),
    prepared_by TEXT NOT NULL,
    prepared_at TEXT NOT NULL,
    checked_by TEXT,
    checked_at TEXT,
    approved_by TEXT,
    approved_at TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX entries_date ON entries(date);
  CREATE INDEX entries_status ON entries(status);

  CREATE TABLE entry_lines (
    entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    line_no INTEGER NOT NULL,
    account_code TEXT NOT NULL REFERENCES accounts(code),
    debit INTEGER NOT NULL CHECK (debit >= 0),
    credit INTEGER NOT NULL CHECK (credit >= 0),
    base_debit INTEGER NOT NULL CHECK (base_debit >= 0),
    base_credit INTEGER NOT NULL CHECK (base_credit >= 0),
    description TEXT,
    PRIMARY KEY (entry_id, line_no)
  );
  CREATE INDEX entry_lines_account ON entry_lines(account_code);

  CREATE TABLE sequences (
    key TEXT PRIMARY KEY,
    next INTEGER NOT NULL
  );

  CREATE TABLE locked_periods (
    period TEXT PRIMARY KEY,
    locked_by TEXT NOT NULL,
    locked_at TEXT NOT NULL
  );

  CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    user TEXT NOT NULL,
    action TEXT NOT NULL,
    entity TEXT NOT NULL,
    entity_id TEXT,
    details TEXT
  );

  -- Posted (approved) entries are permanent: they can only be corrected by a reversal entry.
  CREATE TRIGGER posted_lines_no_insert BEFORE INSERT ON entry_lines
  WHEN (SELECT status FROM entries WHERE id = NEW.entry_id) = 'approved'
  BEGIN SELECT RAISE(ABORT, 'posted_entry_is_permanent'); END;

  CREATE TRIGGER posted_lines_no_update BEFORE UPDATE ON entry_lines
  WHEN (SELECT status FROM entries WHERE id = OLD.entry_id) = 'approved'
  BEGIN SELECT RAISE(ABORT, 'posted_entry_is_permanent'); END;

  CREATE TRIGGER posted_lines_no_delete BEFORE DELETE ON entry_lines
  WHEN (SELECT status FROM entries WHERE id = OLD.entry_id) = 'approved'
  BEGIN SELECT RAISE(ABORT, 'posted_entry_is_permanent'); END;

  CREATE TRIGGER posted_entries_no_delete BEFORE DELETE ON entries
  WHEN OLD.status = 'approved'
  BEGIN SELECT RAISE(ABORT, 'posted_entry_is_permanent'); END;

  CREATE TRIGGER posted_entries_no_edit BEFORE UPDATE ON entries
  WHEN OLD.status = 'approved' AND (
    NEW.status IS NOT OLD.status OR NEW.type IS NOT OLD.type OR NEW.number IS NOT OLD.number OR
    NEW.date IS NOT OLD.date OR NEW.description IS NOT OLD.description OR NEW.party IS NOT OLD.party OR
    NEW.currency IS NOT OLD.currency OR NEW.rate_x100 IS NOT OLD.rate_x100 OR NEW.cash_account IS NOT OLD.cash_account OR
    NEW.approved_by IS NOT OLD.approved_by OR NEW.approved_at IS NOT OLD.approved_at
  )
  BEGIN SELECT RAISE(ABORT, 'posted_entry_is_permanent'); END;

  -- The audit log is append-only.
  CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log_is_append_only'); END;
  CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log_is_append_only'); END;
  `;

const V2 =
  // 2 — customers & suppliers, items, warehouses, stock, invoices
  `
  -- entries: allow invoice postings ('sale', 'purchase')
  CREATE TABLE entries_v2 (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL CHECK (type IN ('journal', 'receipt', 'payment', 'reversal', 'sale', 'purchase')),
    number TEXT UNIQUE,
    date TEXT NOT NULL,
    description TEXT NOT NULL,
    party TEXT,
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    rate_x100 INTEGER NOT NULL CHECK (rate_x100 > 0),
    status TEXT NOT NULL CHECK (status IN ('draft', 'checked', 'approved')),
    cash_account TEXT REFERENCES accounts(code),
    reverses_id TEXT REFERENCES entries(id),
    reversed_by_id TEXT REFERENCES entries(id),
    prepared_by TEXT NOT NULL,
    prepared_at TEXT NOT NULL,
    checked_by TEXT,
    checked_at TEXT,
    approved_by TEXT,
    approved_at TEXT,
    updated_at TEXT NOT NULL
  );
  INSERT INTO entries_v2 SELECT id, type, number, date, description, party, currency, rate_x100, status, cash_account,
    reverses_id, reversed_by_id, prepared_by, prepared_at, checked_by, checked_at, approved_by, approved_at, updated_at FROM entries;
  DROP TABLE entries;
  ALTER TABLE entries_v2 RENAME TO entries;
  CREATE INDEX entries_date ON entries(date);
  CREATE INDEX entries_status ON entries(status);

  CREATE TRIGGER posted_entries_no_delete BEFORE DELETE ON entries
  WHEN OLD.status = 'approved'
  BEGIN SELECT RAISE(ABORT, 'posted_entry_is_permanent'); END;

  CREATE TRIGGER posted_entries_no_edit BEFORE UPDATE ON entries
  WHEN OLD.status = 'approved' AND (
    NEW.status IS NOT OLD.status OR NEW.type IS NOT OLD.type OR NEW.number IS NOT OLD.number OR
    NEW.date IS NOT OLD.date OR NEW.description IS NOT OLD.description OR NEW.party IS NOT OLD.party OR
    NEW.currency IS NOT OLD.currency OR NEW.rate_x100 IS NOT OLD.rate_x100 OR NEW.cash_account IS NOT OLD.cash_account OR
    NEW.approved_by IS NOT OLD.approved_by OR NEW.approved_at IS NOT OLD.approved_at
  )
  BEGIN SELECT RAISE(ABORT, 'posted_entry_is_permanent'); END;

  -- customers (الزبائن) and suppliers (المجهزون)
  CREATE TABLE parties (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL CHECK (type IN ('customer', 'supplier')),
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    phone TEXT,
    address TEXT,
    account_code TEXT NOT NULL REFERENCES accounts(code),
    credit_limit INTEGER CHECK (credit_limit IS NULL OR credit_limit >= 0),
    notes TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  ALTER TABLE entry_lines ADD COLUMN party_id TEXT REFERENCES parties(id);
  CREATE INDEX entry_lines_party ON entry_lines(party_id);

  CREATE TABLE warehouses (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name_ar TEXT NOT NULL,
    name_en TEXT NOT NULL,
    name_ku TEXT NOT NULL,
    account_code TEXT NOT NULL REFERENCES accounts(code),
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE items (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    barcode TEXT,
    name_ar TEXT NOT NULL,
    name_en TEXT NOT NULL,
    name_ku TEXT NOT NULL,
    unit TEXT NOT NULL,
    sale_price INTEGER NOT NULL DEFAULT 0 CHECK (sale_price >= 0),
    sale_currency TEXT NOT NULL CHECK (sale_currency IN ('IQD', 'USD')),
    track_stock INTEGER NOT NULL DEFAULT 1,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX items_barcode ON items(barcode) WHERE barcode IS NOT NULL AND barcode <> '';

  CREATE TABLE invoices (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('sale', 'purchase')),
    status TEXT NOT NULL CHECK (status IN ('draft', 'posted', 'cancelled')),
    number TEXT UNIQUE,
    date TEXT NOT NULL,
    party_id TEXT REFERENCES parties(id),
    warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    rate_x100 INTEGER NOT NULL CHECK (rate_x100 > 0),
    payment TEXT NOT NULL CHECK (payment IN ('cash', 'credit')),
    cash_account TEXT REFERENCES accounts(code),
    discount INTEGER NOT NULL DEFAULT 0 CHECK (discount >= 0),
    subtotal INTEGER NOT NULL,
    total INTEGER NOT NULL,
    notes TEXT,
    entry_id TEXT REFERENCES entries(id),
    cancel_entry_id TEXT REFERENCES entries(id),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    posted_by TEXT,
    posted_at TEXT,
    cancelled_by TEXT,
    cancelled_at TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX invoices_date ON invoices(date);

  CREATE TABLE invoice_lines (
    invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    line_no INTEGER NOT NULL,
    item_id TEXT NOT NULL REFERENCES items(id),
    description TEXT,
    qty_milli INTEGER NOT NULL CHECK (qty_milli > 0),
    unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
    amount INTEGER NOT NULL,
    cost INTEGER,
    PRIMARY KEY (invoice_id, line_no)
  );

  -- every stock change, in quantity and IQD value; never edited or deleted
  CREATE TABLE stock_moves (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id TEXT NOT NULL REFERENCES items(id),
    warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
    date TEXT NOT NULL,
    qty_milli INTEGER NOT NULL,
    value INTEGER NOT NULL,
    source_type TEXT NOT NULL,
    source_id TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX stock_moves_item ON stock_moves(item_id, warehouse_id);
  CREATE TRIGGER stock_moves_no_update BEFORE UPDATE ON stock_moves BEGIN SELECT RAISE(ABORT, 'stock_moves_are_permanent'); END;
  CREATE TRIGGER stock_moves_no_delete BEFORE DELETE ON stock_moves BEGIN SELECT RAISE(ABORT, 'stock_moves_are_permanent'); END;

  -- posted invoices are permanent; they can only be cancelled (which reverses their entry and stock)
  CREATE TRIGGER posted_invoice_lines_no_insert BEFORE INSERT ON invoice_lines
  WHEN (SELECT status FROM invoices WHERE id = NEW.invoice_id) <> 'draft'
  BEGIN SELECT RAISE(ABORT, 'posted_invoice_is_permanent'); END;
  CREATE TRIGGER posted_invoice_lines_no_update BEFORE UPDATE ON invoice_lines
  WHEN (SELECT status FROM invoices WHERE id = OLD.invoice_id) <> 'draft'
  BEGIN SELECT RAISE(ABORT, 'posted_invoice_is_permanent'); END;
  CREATE TRIGGER posted_invoice_lines_no_delete BEFORE DELETE ON invoice_lines
  WHEN (SELECT status FROM invoices WHERE id = OLD.invoice_id) <> 'draft'
  BEGIN SELECT RAISE(ABORT, 'posted_invoice_is_permanent'); END;
  CREATE TRIGGER posted_invoices_no_delete BEFORE DELETE ON invoices
  WHEN OLD.status <> 'draft'
  BEGIN SELECT RAISE(ABORT, 'posted_invoice_is_permanent'); END;
  CREATE TRIGGER posted_invoices_no_edit BEFORE UPDATE ON invoices
  WHEN OLD.status = 'cancelled' OR (OLD.status = 'posted' AND (
    NEW.number IS NOT OLD.number OR NEW.date IS NOT OLD.date OR NEW.party_id IS NOT OLD.party_id OR
    NEW.warehouse_id IS NOT OLD.warehouse_id OR NEW.currency IS NOT OLD.currency OR NEW.rate_x100 IS NOT OLD.rate_x100 OR
    NEW.payment IS NOT OLD.payment OR NEW.cash_account IS NOT OLD.cash_account OR NEW.discount IS NOT OLD.discount OR
    NEW.subtotal IS NOT OLD.subtotal OR NEW.total IS NOT OLD.total OR NEW.entry_id IS NOT OLD.entry_id OR
    NEW.status NOT IN ('posted', 'cancelled')
  ))
  BEGIN SELECT RAISE(ABORT, 'posted_invoice_is_permanent'); END;
  `;

const V3 =
  // 3 — sales and purchase returns, opening stock, transfers between warehouses
  `
  -- entries: allow the postings of returns and stock documents
  CREATE TABLE entries_v3 (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL CHECK (type IN ('journal', 'receipt', 'payment', 'reversal', 'sale', 'purchase', 'sale_return', 'purchase_return', 'opening_stock', 'transfer')),
    number TEXT UNIQUE,
    date TEXT NOT NULL,
    description TEXT NOT NULL,
    party TEXT,
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    rate_x100 INTEGER NOT NULL CHECK (rate_x100 > 0),
    status TEXT NOT NULL CHECK (status IN ('draft', 'checked', 'approved')),
    cash_account TEXT REFERENCES accounts(code),
    reverses_id TEXT REFERENCES entries(id),
    reversed_by_id TEXT REFERENCES entries(id),
    prepared_by TEXT NOT NULL,
    prepared_at TEXT NOT NULL,
    checked_by TEXT,
    checked_at TEXT,
    approved_by TEXT,
    approved_at TEXT,
    updated_at TEXT NOT NULL
  );
  INSERT INTO entries_v3 SELECT id, type, number, date, description, party, currency, rate_x100, status, cash_account,
    reverses_id, reversed_by_id, prepared_by, prepared_at, checked_by, checked_at, approved_by, approved_at, updated_at FROM entries;
  DROP TABLE entries;
  ALTER TABLE entries_v3 RENAME TO entries;
  CREATE INDEX entries_date ON entries(date);
  CREATE INDEX entries_status ON entries(status);

  CREATE TRIGGER posted_entries_no_delete BEFORE DELETE ON entries
  WHEN OLD.status = 'approved'
  BEGIN SELECT RAISE(ABORT, 'posted_entry_is_permanent'); END;

  CREATE TRIGGER posted_entries_no_edit BEFORE UPDATE ON entries
  WHEN OLD.status = 'approved' AND (
    NEW.status IS NOT OLD.status OR NEW.type IS NOT OLD.type OR NEW.number IS NOT OLD.number OR
    NEW.date IS NOT OLD.date OR NEW.description IS NOT OLD.description OR NEW.party IS NOT OLD.party OR
    NEW.currency IS NOT OLD.currency OR NEW.rate_x100 IS NOT OLD.rate_x100 OR NEW.cash_account IS NOT OLD.cash_account OR
    NEW.approved_by IS NOT OLD.approved_by OR NEW.approved_at IS NOT OLD.approved_at
  )
  BEGIN SELECT RAISE(ABORT, 'posted_entry_is_permanent'); END;

  -- invoices: returns (مردودات), each tied to the invoice it returns goods from
  CREATE TABLE invoices_v3 (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('sale', 'purchase', 'sale_return', 'purchase_return')),
    status TEXT NOT NULL CHECK (status IN ('draft', 'posted', 'cancelled')),
    number TEXT UNIQUE,
    date TEXT NOT NULL,
    party_id TEXT REFERENCES parties(id),
    warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    rate_x100 INTEGER NOT NULL CHECK (rate_x100 > 0),
    payment TEXT NOT NULL CHECK (payment IN ('cash', 'credit')),
    cash_account TEXT REFERENCES accounts(code),
    discount INTEGER NOT NULL DEFAULT 0 CHECK (discount >= 0),
    subtotal INTEGER NOT NULL,
    total INTEGER NOT NULL,
    notes TEXT,
    return_of TEXT REFERENCES invoices(id),
    entry_id TEXT REFERENCES entries(id),
    cancel_entry_id TEXT REFERENCES entries(id),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    posted_by TEXT,
    posted_at TEXT,
    cancelled_by TEXT,
    cancelled_at TEXT,
    updated_at TEXT NOT NULL,
    CHECK ((kind IN ('sale_return', 'purchase_return')) = (return_of IS NOT NULL))
  );
  INSERT INTO invoices_v3 SELECT id, kind, status, number, date, party_id, warehouse_id, currency, rate_x100, payment, cash_account,
    discount, subtotal, total, notes, NULL, entry_id, cancel_entry_id, created_by, created_at, posted_by, posted_at, cancelled_by, cancelled_at, updated_at FROM invoices;
  DROP TABLE invoices;
  ALTER TABLE invoices_v3 RENAME TO invoices;
  CREATE INDEX invoices_date ON invoices(date);
  CREATE INDEX invoices_return_of ON invoices(return_of);

  CREATE TRIGGER posted_invoices_no_delete BEFORE DELETE ON invoices
  WHEN OLD.status <> 'draft'
  BEGIN SELECT RAISE(ABORT, 'posted_invoice_is_permanent'); END;
  CREATE TRIGGER posted_invoices_no_edit BEFORE UPDATE ON invoices
  WHEN OLD.status = 'cancelled' OR (OLD.status = 'posted' AND (
    NEW.number IS NOT OLD.number OR NEW.date IS NOT OLD.date OR NEW.party_id IS NOT OLD.party_id OR
    NEW.warehouse_id IS NOT OLD.warehouse_id OR NEW.currency IS NOT OLD.currency OR NEW.rate_x100 IS NOT OLD.rate_x100 OR
    NEW.payment IS NOT OLD.payment OR NEW.cash_account IS NOT OLD.cash_account OR NEW.discount IS NOT OLD.discount OR
    NEW.subtotal IS NOT OLD.subtotal OR NEW.total IS NOT OLD.total OR NEW.entry_id IS NOT OLD.entry_id OR
    NEW.return_of IS NOT OLD.return_of OR NEW.status NOT IN ('posted', 'cancelled')
  ))
  BEGIN SELECT RAISE(ABORT, 'posted_invoice_is_permanent'); END;

  -- the line of the original invoice that a return line gives back
  ALTER TABLE invoice_lines ADD COLUMN source_line INTEGER;
  -- a return line's part of the original invoice's discount, so partial returns add up exactly
  ALTER TABLE invoice_lines ADD COLUMN discount_share INTEGER;

  -- stock documents: opening stock (بضاعة أول المدة) and transfers between warehouses (مناقلة)
  CREATE TABLE stock_docs (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('opening', 'transfer')),
    status TEXT NOT NULL CHECK (status IN ('draft', 'posted', 'cancelled')),
    number TEXT UNIQUE,
    date TEXT NOT NULL,
    warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
    to_warehouse_id TEXT REFERENCES warehouses(id),
    counter_account TEXT REFERENCES accounts(code),
    notes TEXT,
    total_value INTEGER NOT NULL DEFAULT 0,
    entry_id TEXT REFERENCES entries(id),
    cancel_entry_id TEXT REFERENCES entries(id),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    posted_by TEXT,
    posted_at TEXT,
    cancelled_by TEXT,
    cancelled_at TEXT,
    updated_at TEXT NOT NULL,
    CHECK (kind <> 'transfer' OR (to_warehouse_id IS NOT NULL AND to_warehouse_id <> warehouse_id))
  );
  CREATE INDEX stock_docs_date ON stock_docs(date);

  CREATE TABLE stock_doc_lines (
    doc_id TEXT NOT NULL REFERENCES stock_docs(id) ON DELETE CASCADE,
    line_no INTEGER NOT NULL,
    item_id TEXT NOT NULL REFERENCES items(id),
    qty_milli INTEGER NOT NULL CHECK (qty_milli > 0),
    -- opening stock: IQD per unit, as entered
    unit_cost INTEGER CHECK (unit_cost IS NULL OR unit_cost >= 0),
    -- IQD value that moved, set when posted
    value INTEGER,
    PRIMARY KEY (doc_id, line_no)
  );

  CREATE TRIGGER posted_stock_doc_lines_no_insert BEFORE INSERT ON stock_doc_lines
  WHEN (SELECT status FROM stock_docs WHERE id = NEW.doc_id) <> 'draft'
  BEGIN SELECT RAISE(ABORT, 'posted_document_is_permanent'); END;
  CREATE TRIGGER posted_stock_doc_lines_no_update BEFORE UPDATE ON stock_doc_lines
  WHEN (SELECT status FROM stock_docs WHERE id = OLD.doc_id) <> 'draft' AND (
    NEW.item_id IS NOT OLD.item_id OR NEW.qty_milli IS NOT OLD.qty_milli OR NEW.unit_cost IS NOT OLD.unit_cost OR
    (OLD.value IS NOT NULL AND NEW.value IS NOT OLD.value)
  )
  BEGIN SELECT RAISE(ABORT, 'posted_document_is_permanent'); END;
  CREATE TRIGGER posted_stock_doc_lines_no_delete BEFORE DELETE ON stock_doc_lines
  WHEN (SELECT status FROM stock_docs WHERE id = OLD.doc_id) <> 'draft'
  BEGIN SELECT RAISE(ABORT, 'posted_document_is_permanent'); END;
  CREATE TRIGGER posted_stock_docs_no_delete BEFORE DELETE ON stock_docs
  WHEN OLD.status <> 'draft'
  BEGIN SELECT RAISE(ABORT, 'posted_document_is_permanent'); END;
  CREATE TRIGGER posted_stock_docs_no_edit BEFORE UPDATE ON stock_docs
  WHEN OLD.status = 'cancelled' OR (OLD.status = 'posted' AND (
    NEW.number IS NOT OLD.number OR NEW.date IS NOT OLD.date OR NEW.warehouse_id IS NOT OLD.warehouse_id OR
    NEW.to_warehouse_id IS NOT OLD.to_warehouse_id OR NEW.counter_account IS NOT OLD.counter_account OR
    NEW.total_value IS NOT OLD.total_value OR NEW.entry_id IS NOT OLD.entry_id OR NEW.status NOT IN ('posted', 'cancelled')
  ))
  BEGIN SELECT RAISE(ABORT, 'posted_document_is_permanent'); END;
  `;

const V4 =
  // 4 — users, sign-in and roles
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    -- the name printed on vouchers ("prepared by")
    name TEXT NOT NULL,
    -- scrypt hash; NULL until a password is set (then the user cannot sign in)
    password_hash TEXT,
    -- JSON array of roles
    roles TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    last_login_at TEXT
  );

  -- only a hash of each session token is kept; the token itself lives in the signed-in browser's cookie
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    device TEXT
  );
  CREATE INDEX sessions_user ON sessions(user_id);

  -- who prepared and who checked a voucher, for "separate duties"
  ALTER TABLE entries ADD COLUMN prepared_by_id TEXT REFERENCES users(id);
  ALTER TABLE entries ADD COLUMN checked_by_id TEXT REFERENCES users(id);
  `;

const V5 =
  // 5 — year-end closing: the closing entry (قيد الإقفال) moves each year's result into the reserves
  `
  CREATE TABLE entries_v5 (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL CHECK (type IN ('journal', 'receipt', 'payment', 'reversal', 'sale', 'purchase', 'sale_return', 'purchase_return', 'opening_stock', 'transfer', 'closing')),
    number TEXT UNIQUE,
    date TEXT NOT NULL,
    description TEXT NOT NULL,
    party TEXT,
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    rate_x100 INTEGER NOT NULL CHECK (rate_x100 > 0),
    status TEXT NOT NULL CHECK (status IN ('draft', 'checked', 'approved')),
    cash_account TEXT REFERENCES accounts(code),
    reverses_id TEXT REFERENCES entries(id),
    reversed_by_id TEXT REFERENCES entries(id),
    prepared_by TEXT NOT NULL,
    prepared_at TEXT NOT NULL,
    checked_by TEXT,
    checked_at TEXT,
    approved_by TEXT,
    approved_at TEXT,
    updated_at TEXT NOT NULL,
    prepared_by_id TEXT REFERENCES users(id),
    checked_by_id TEXT REFERENCES users(id)
  );
  INSERT INTO entries_v5 SELECT id, type, number, date, description, party, currency, rate_x100, status, cash_account,
    reverses_id, reversed_by_id, prepared_by, prepared_at, checked_by, checked_at, approved_by, approved_at, updated_at,
    prepared_by_id, checked_by_id FROM entries;
  DROP TABLE entries;
  ALTER TABLE entries_v5 RENAME TO entries;
  CREATE INDEX entries_date ON entries(date);
  CREATE INDEX entries_status ON entries(status);

  CREATE TRIGGER posted_entries_no_delete BEFORE DELETE ON entries
  WHEN OLD.status = 'approved'
  BEGIN SELECT RAISE(ABORT, 'posted_entry_is_permanent'); END;

  CREATE TRIGGER posted_entries_no_edit BEFORE UPDATE ON entries
  WHEN OLD.status = 'approved' AND (
    NEW.status IS NOT OLD.status OR NEW.type IS NOT OLD.type OR NEW.number IS NOT OLD.number OR
    NEW.date IS NOT OLD.date OR NEW.description IS NOT OLD.description OR NEW.party IS NOT OLD.party OR
    NEW.currency IS NOT OLD.currency OR NEW.rate_x100 IS NOT OLD.rate_x100 OR NEW.cash_account IS NOT OLD.cash_account OR
    NEW.approved_by IS NOT OLD.approved_by OR NEW.approved_at IS NOT OLD.approved_at
  )
  BEGIN SELECT RAISE(ABORT, 'posted_entry_is_permanent'); END;
  `;

const V6 =
  // 6 — installment sales (البيع بالتقسيط): contracts with their schedule and collections, and guarantors (الكفلاء)
  `
  CREATE TABLE guarantors (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    phone TEXT,
    -- the national ID card number (رقم البطاقة الوطنية), as the pledge shows it
    id_number TEXT,
    address TEXT,
    -- where the guarantor works (جهة العمل)
    workplace TEXT,
    notes TEXT,
    created_at TEXT NOT NULL
  );

  -- a contract schedules what a customer owes: a posted credit sale (invoice_id), or a balance from before Qasa ERP
  CREATE TABLE installment_contracts (
    id TEXT PRIMARY KEY,
    number TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL CHECK (status IN ('active', 'cancelled')),
    date TEXT NOT NULL,
    party_id TEXT NOT NULL REFERENCES parties(id),
    guarantor_id TEXT REFERENCES guarantors(id),
    invoice_id TEXT REFERENCES invoices(id),
    description TEXT NOT NULL,
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    total INTEGER NOT NULL CHECK (total > 0),
    down_payment INTEGER NOT NULL DEFAULT 0,
    months INTEGER NOT NULL CHECK (months BETWEEN 1 AND 120),
    notes TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    cancelled_by TEXT,
    cancelled_at TEXT,
    updated_at TEXT NOT NULL,
    CHECK (down_payment >= 0 AND down_payment < total)
  );
  CREATE INDEX installment_contracts_party ON installment_contracts(party_id);
  CREATE INDEX installment_contracts_invoice ON installment_contracts(invoice_id);

  -- seq 0 is the down payment, then one row a month
  CREATE TABLE installment_schedule (
    contract_id TEXT NOT NULL REFERENCES installment_contracts(id),
    seq INTEGER NOT NULL CHECK (seq >= 0),
    due_date TEXT NOT NULL,
    amount INTEGER NOT NULL CHECK (amount > 0),
    PRIMARY KEY (contract_id, seq)
  );

  -- the receipt vouchers that collected a contract's installments (in the contract's currency)
  CREATE TABLE installment_receipts (
    contract_id TEXT NOT NULL REFERENCES installment_contracts(id),
    entry_id TEXT NOT NULL UNIQUE REFERENCES entries(id),
    amount INTEGER NOT NULL CHECK (amount > 0),
    created_at TEXT NOT NULL,
    PRIMARY KEY (contract_id, entry_id)
  );

  -- a contract's terms, schedule and collections never change; a contract can only be cancelled (its collections stay)
  CREATE TRIGGER installment_contracts_no_delete BEFORE DELETE ON installment_contracts
  BEGIN SELECT RAISE(ABORT, 'installment_contract_is_permanent'); END;
  CREATE TRIGGER installment_contracts_no_edit BEFORE UPDATE ON installment_contracts
  WHEN OLD.status = 'cancelled' OR NEW.number IS NOT OLD.number OR NEW.date IS NOT OLD.date OR NEW.party_id IS NOT OLD.party_id OR
    NEW.invoice_id IS NOT OLD.invoice_id OR NEW.currency IS NOT OLD.currency OR NEW.total IS NOT OLD.total OR
    NEW.down_payment IS NOT OLD.down_payment OR NEW.months IS NOT OLD.months OR NEW.created_by IS NOT OLD.created_by OR
    NEW.created_at IS NOT OLD.created_at
  BEGIN SELECT RAISE(ABORT, 'installment_contract_is_permanent'); END;
  CREATE TRIGGER installment_schedule_no_update BEFORE UPDATE ON installment_schedule
  BEGIN SELECT RAISE(ABORT, 'installment_contract_is_permanent'); END;
  CREATE TRIGGER installment_schedule_no_delete BEFORE DELETE ON installment_schedule
  BEGIN SELECT RAISE(ABORT, 'installment_contract_is_permanent'); END;
  CREATE TRIGGER installment_receipts_no_update BEFORE UPDATE ON installment_receipts
  BEGIN SELECT RAISE(ABORT, 'installment_contract_is_permanent'); END;
  CREATE TRIGGER installment_receipts_no_delete BEFORE DELETE ON installment_receipts
  BEGIN SELECT RAISE(ABORT, 'installment_contract_is_permanent'); END;
  `;

const V7 =
  // 7 — release 1.0: industry features (real estate on Business; mobile shops, car parts, engineering works on Pro),
  // item pictures, quotations, the sales pipeline (Pro), point of sale, payroll (Pro), the dollar rate history, generator
  // owners (Pro)
  `
  CREATE TABLE re_projects (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    city TEXT,
    address TEXT,
    -- units are priced and sold in this currency
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    -- the service item its sale invoices use (made with the project)
    item_id TEXT NOT NULL REFERENCES items(id),
    active INTEGER NOT NULL DEFAULT 1,
    notes TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE re_units (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES re_projects(id),
    -- the building or block within the project ('' when it has one)
    building TEXT NOT NULL DEFAULT '',
    code TEXT NOT NULL,
    floor INTEGER NOT NULL DEFAULT 0,
    kind TEXT NOT NULL CHECK (kind IN ('apartment', 'villa', 'house', 'shop', 'office', 'land')),
    bedrooms INTEGER NOT NULL DEFAULT 0 CHECK (bedrooms >= 0),
    -- square metres × 100
    area_x100 INTEGER NOT NULL DEFAULT 0 CHECK (area_x100 >= 0),
    -- the asking price, in the project's currency
    price INTEGER NOT NULL CHECK (price >= 0),
    view TEXT,
    status TEXT NOT NULL CHECK (status IN ('available', 'reserved', 'sold')),
    -- the customer it is reserved for or sold to
    party_id TEXT REFERENCES parties(id),
    reserved_until TEXT,
    -- the sale invoice and, when sold by installments, its contract
    invoice_id TEXT REFERENCES invoices(id),
    contract_id TEXT REFERENCES installment_contracts(id),
    notes TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (project_id, building, code),
    CHECK ((status = 'available') = (party_id IS NULL)),
    CHECK (status = 'sold' OR (invoice_id IS NULL AND contract_id IS NULL))
  );
  CREATE INDEX re_units_project ON re_units(project_id);
  CREATE INDEX re_units_party ON re_units(party_id);

  -- mobile shops (Pro): each phone by its IMEI or serial number, and repair orders
  CREATE TABLE serials (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES items(id),
    -- the IMEI or serial number, upper case without spaces
    serial TEXT NOT NULL UNIQUE,
    grade TEXT NOT NULL CHECK (grade IN ('new', 'used')),
    status TEXT NOT NULL CHECK (status IN ('in_stock', 'sold', 'returned', 'defective')),
    -- where it came from: a purchase invoice, or bought from a customer (trade-in)
    purchase_invoice_id TEXT REFERENCES invoices(id),
    from_party_id TEXT REFERENCES parties(id),
    cost INTEGER,
    -- the sale that took it, and the customer's warranty
    sale_invoice_id TEXT REFERENCES invoices(id),
    party_id TEXT REFERENCES parties(id),
    sold_at TEXT,
    warranty_until TEXT,
    notes TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (status <> 'sold' OR sale_invoice_id IS NOT NULL)
  );
  CREATE INDEX serials_item ON serials(item_id);
  CREATE INDEX serials_sale ON serials(sale_invoice_id);
  -- every sale that took a serial, kept when it is sold again (serials.sale_invoice_id is only the latest)
  CREATE TABLE serial_sales (
    id TEXT PRIMARY KEY,
    serial_id TEXT NOT NULL REFERENCES serials(id),
    invoice_id TEXT NOT NULL REFERENCES invoices(id),
    warranty_until TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX serial_sales_serial ON serial_sales(serial_id);
  CREATE INDEX serial_sales_invoice ON serial_sales(invoice_id);

  CREATE TABLE repair_orders (
    id TEXT PRIMARY KEY,
    number TEXT NOT NULL UNIQUE,
    date TEXT NOT NULL,
    party_id TEXT NOT NULL REFERENCES parties(id),
    device TEXT NOT NULL,
    serial TEXT,
    problem TEXT NOT NULL,
    -- what the customer left with the device (charger, case, SIM …) and its state on arrival
    accessories TEXT,
    passcode_given INTEGER NOT NULL DEFAULT 0,
    technician TEXT,
    status TEXT NOT NULL CHECK (status IN ('received', 'diagnosing', 'waiting_parts', 'repairing', 'ready', 'delivered', 'cancelled')),
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    estimate INTEGER NOT NULL DEFAULT 0 CHECK (estimate >= 0),
    promised_date TEXT,
    -- the sale invoice that charged the repair, made at delivery
    invoice_id TEXT REFERENCES invoices(id),
    notes TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    delivered_at TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX repair_orders_party ON repair_orders(party_id);

  -- car parts (Pro): shelf, brand and origin, part numbers (OEM and alternatives) and the cars a part fits
  CREATE TABLE part_details (
    item_id TEXT PRIMARY KEY REFERENCES items(id),
    shelf TEXT,
    brand TEXT,
    -- genuine, or the country it was made in
    origin TEXT,
    -- the price for garages and wholesalers, in the item's sale currency
    wholesale_price INTEGER CHECK (wholesale_price IS NULL OR wholesale_price >= 0),
    -- reorder when stock falls to this (thousandths)
    reorder_milli INTEGER CHECK (reorder_milli IS NULL OR reorder_milli >= 0),
    updated_at TEXT NOT NULL
  );

  CREATE TABLE part_numbers (
    item_id TEXT NOT NULL REFERENCES items(id),
    -- as written, and upper case without spaces, dots or dashes for searching
    number TEXT NOT NULL,
    number_key TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('oem', 'alt')),
    maker TEXT,
    PRIMARY KEY (item_id, number_key)
  );
  CREATE INDEX part_numbers_key ON part_numbers(number_key);

  CREATE TABLE part_fitments (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES items(id),
    make TEXT NOT NULL,
    model TEXT NOT NULL,
    year_from INTEGER,
    year_to INTEGER,
    engine TEXT,
    CHECK (year_from IS NULL OR year_to IS NULL OR year_from <= year_to)
  );
  CREATE INDEX part_fitments_item ON part_fitments(item_id);
  CREATE INDEX part_fitments_car ON part_fitments(make, model);

  -- engineering works (Pro): job orders for welding, steelwork, aluminium, MDF, doors and windows — the quote and its
  -- measured lines, the job's progress from measuring to installing, deposits, what it cost, and the final sale invoice
  CREATE TABLE jobs (
    id TEXT PRIMARY KEY,
    number TEXT NOT NULL UNIQUE,
    date TEXT NOT NULL,
    party_id TEXT NOT NULL REFERENCES parties(id),
    title TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('welding', 'steel', 'aluminium', 'mdf', 'openings', 'electrical', 'solar', 'general')),
    site TEXT,
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    status TEXT NOT NULL CHECK (status IN ('quote', 'measuring', 'approved', 'fabricating', 'installing', 'done', 'invoiced', 'cancelled')),
    -- discount on the quote, in the job's currency
    discount INTEGER NOT NULL DEFAULT 0 CHECK (discount >= 0),
    due_date TEXT,
    assigned_to TEXT,
    -- the sale invoice that billed it
    invoice_id TEXT REFERENCES invoices(id),
    notes TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX jobs_party ON jobs(party_id);

  -- the quote: measured lines (2.40 m × 1.80 m of aluminium, a gate, labour …)
  CREATE TABLE job_lines (
    job_id TEXT NOT NULL REFERENCES jobs(id),
    seq INTEGER NOT NULL,
    description TEXT NOT NULL,
    unit TEXT NOT NULL CHECK (unit IN ('m2', 'm', 'piece', 'kg', 'set', 'lump')),
    qty_milli INTEGER NOT NULL CHECK (qty_milli > 0),
    unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
    PRIMARY KEY (job_id, seq)
  );

  -- what a job cost: a posted purchase invoice (materials bought for it) or an approved voucher (wages, transport …)
  CREATE TABLE job_costs (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES jobs(id),
    category TEXT NOT NULL CHECK (category IN ('materials', 'labour', 'subcontract', 'transport', 'other')),
    invoice_id TEXT REFERENCES invoices(id),
    entry_id TEXT REFERENCES entries(id),
    -- in IQD
    amount INTEGER NOT NULL CHECK (amount > 0),
    description TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    CHECK ((invoice_id IS NULL) <> (entry_id IS NULL))
  );
  CREATE INDEX job_costs_job ON job_costs(job_id);

  -- deposits (العربون) and payments the customer made on a job: receipt vouchers
  CREATE TABLE job_receipts (
    job_id TEXT NOT NULL REFERENCES jobs(id),
    entry_id TEXT NOT NULL UNIQUE REFERENCES entries(id),
    amount INTEGER NOT NULL CHECK (amount > 0),
    created_at TEXT NOT NULL,
    PRIMARY KEY (job_id, entry_id)
  );

  -- a picture for each item (shown in lists, the parts counter, POS and invoices), kept small (resized before saving)
  CREATE TABLE item_images (
    item_id TEXT PRIMARY KEY REFERENCES items(id),
    mime TEXT NOT NULL CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp')),
    data BLOB NOT NULL,
    updated_at TEXT NOT NULL
  );

  -- quotations (عروض الأسعار): priced offers that become a sale invoice when the customer accepts
  CREATE TABLE quotes (
    id TEXT PRIMARY KEY,
    number TEXT NOT NULL UNIQUE,
    date TEXT NOT NULL,
    valid_until TEXT,
    party_id TEXT REFERENCES parties(id),
    -- for someone not (yet) a customer
    customer_name TEXT,
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    discount INTEGER NOT NULL DEFAULT 0 CHECK (discount >= 0),
    status TEXT NOT NULL CHECK (status IN ('draft', 'sent', 'accepted', 'rejected', 'invoiced', 'cancelled')),
    invoice_id TEXT REFERENCES invoices(id),
    notes TEXT,
    terms TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (party_id IS NOT NULL OR customer_name IS NOT NULL)
  );

  CREATE TABLE quote_lines (
    quote_id TEXT NOT NULL REFERENCES quotes(id),
    seq INTEGER NOT NULL,
    item_id TEXT REFERENCES items(id),
    description TEXT NOT NULL,
    qty_milli INTEGER NOT NULL CHECK (qty_milli > 0),
    unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
    PRIMARY KEY (quote_id, seq)
  );

  -- the sales pipeline (Pro): leads and deals from first contact to won or lost
  CREATE TABLE deals (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    party_id TEXT REFERENCES parties(id),
    contact_name TEXT,
    phone TEXT,
    source TEXT,
    stage TEXT NOT NULL CHECK (stage IN ('lead', 'contacted', 'quoted', 'negotiating', 'won', 'lost')),
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    value INTEGER NOT NULL DEFAULT 0 CHECK (value >= 0),
    expected_date TEXT,
    next_step TEXT,
    next_date TEXT,
    owner TEXT,
    quote_id TEXT REFERENCES quotes(id),
    lost_reason TEXT,
    notes TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    closed_at TEXT
  );

  -- point of sale: a cashier's shift on a register, from opening cash to the counted cash at closing
  CREATE TABLE pos_shifts (
    id TEXT PRIMARY KEY,
    number TEXT NOT NULL UNIQUE,
    register TEXT NOT NULL,
    cash_account TEXT NOT NULL REFERENCES accounts(code),
    warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
    status TEXT NOT NULL CHECK (status IN ('open', 'closed')),
    opened_by TEXT NOT NULL,
    opened_at TEXT NOT NULL,
    opening_cash INTEGER NOT NULL DEFAULT 0 CHECK (opening_cash >= 0),
    closed_by TEXT,
    closed_at TEXT,
    -- dinars and dollars are counted apart at closing
    expected_cash INTEGER,
    counted_cash INTEGER,
    expected_usd INTEGER,
    counted_usd INTEGER,
    notes TEXT
  );
  CREATE TABLE pos_sales (
    invoice_id TEXT PRIMARY KEY REFERENCES invoices(id),
    shift_id TEXT NOT NULL REFERENCES pos_shifts(id)
  );
  CREATE INDEX pos_sales_shift ON pos_sales(shift_id);

  -- payroll (Pro): employees, a run per month that posts one journal entry, and advances paid back from salaries
  CREATE TABLE employees (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    job_title TEXT,
    department TEXT,
    phone TEXT,
    id_number TEXT,
    hire_date TEXT,
    end_date TEXT,
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    base_salary INTEGER NOT NULL CHECK (base_salary >= 0),
    -- fixed monthly allowances (transport, food, housing …)
    allowances INTEGER NOT NULL DEFAULT 0 CHECK (allowances >= 0),
    -- in the social security scheme (الضمان الاجتماعي)
    social_security INTEGER NOT NULL DEFAULT 0,
    bank_account TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    notes TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE payroll_runs (
    id TEXT PRIMARY KEY,
    -- the month, YYYY-MM
    period TEXT NOT NULL,
    date TEXT NOT NULL,
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    status TEXT NOT NULL CHECK (status IN ('draft', 'posted', 'cancelled')),
    -- the journal entry it posts (it then follows the preparer, checker and approver), and the payment voucher that paid it
    entry_id TEXT REFERENCES entries(id),
    payment_entry_id TEXT REFERENCES entries(id),
    notes TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX payroll_runs_period ON payroll_runs(period);

  CREATE TABLE payroll_lines (
    run_id TEXT NOT NULL REFERENCES payroll_runs(id),
    employee_id TEXT NOT NULL REFERENCES employees(id),
    base INTEGER NOT NULL,
    allowances INTEGER NOT NULL DEFAULT 0,
    overtime INTEGER NOT NULL DEFAULT 0,
    bonus INTEGER NOT NULL DEFAULT 0,
    absence INTEGER NOT NULL DEFAULT 0,
    advance_deduction INTEGER NOT NULL DEFAULT 0,
    social_security INTEGER NOT NULL DEFAULT 0,
    other_deductions INTEGER NOT NULL DEFAULT 0,
    net INTEGER NOT NULL,
    notes TEXT,
    PRIMARY KEY (run_id, employee_id)
  );

  -- an advance (سلفة) paid to an employee by payment voucher, taken back from salaries month by month
  CREATE TABLE employee_advances (
    id TEXT PRIMARY KEY,
    employee_id TEXT NOT NULL REFERENCES employees(id),
    date TEXT NOT NULL,
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    amount INTEGER NOT NULL CHECK (amount > 0),
    monthly INTEGER NOT NULL CHECK (monthly > 0),
    entry_id TEXT REFERENCES entries(id),
    notes TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX employee_advances_employee ON employee_advances(employee_id);

  -- the day's dollar rate (سعر الصرف) as the company enters it, kept as a history
  CREATE TABLE fx_rates (
    date TEXT PRIMARY KEY,
    -- IQD per 1 USD × 100
    rate_x100 INTEGER NOT NULL CHECK (rate_x100 > 0),
    source TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  -- generator owners (المولدات, Pro): subscribers by amps, a billing run each month, and collections
  CREATE TABLE gen_subscribers (
    -- each subscriber is a customer (their balance and statement)
    party_id TEXT PRIMARY KEY REFERENCES parties(id),
    code TEXT NOT NULL UNIQUE,
    -- amps × 10 (2.5 A → 25)
    amps_x10 INTEGER NOT NULL CHECK (amps_x10 > 0),
    -- normal hours, or the 24-hour line (الذهبي)
    line TEXT NOT NULL CHECK (line IN ('normal', 'golden')),
    area TEXT,
    route TEXT,
    status TEXT NOT NULL CHECK (status IN ('active', 'suspended', 'ended')),
    start_date TEXT,
    notes TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE gen_runs (
    id TEXT PRIMARY KEY,
    -- the month, YYYY-MM
    period TEXT NOT NULL UNIQUE,
    date TEXT NOT NULL,
    -- the price of one amp for the month, in dinars, per line
    price_normal INTEGER NOT NULL CHECK (price_normal >= 0),
    price_golden INTEGER NOT NULL CHECK (price_golden >= 0),
    status TEXT NOT NULL CHECK (status IN ('draft', 'posted', 'cancelled')),
    -- the journal entry that bills every subscriber (Dr each customer, Cr generator revenue)
    entry_id TEXT REFERENCES entries(id),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE gen_bills (
    run_id TEXT NOT NULL REFERENCES gen_runs(id),
    party_id TEXT NOT NULL REFERENCES gen_subscribers(party_id),
    amps_x10 INTEGER NOT NULL,
    line TEXT NOT NULL CHECK (line IN ('normal', 'golden')),
    amount INTEGER NOT NULL CHECK (amount >= 0),
    PRIMARY KEY (run_id, party_id)
  );

  -- a collector's receipt (وصل الجباية): a receipt voucher posted at once
  CREATE TABLE gen_collections (
    entry_id TEXT PRIMARY KEY REFERENCES entries(id),
    party_id TEXT NOT NULL REFERENCES gen_subscribers(party_id),
    collector TEXT,
    amount INTEGER NOT NULL CHECK (amount > 0),
    created_at TEXT NOT NULL
  );
  CREATE INDEX gen_collections_party ON gen_collections(party_id);

  -- the website API (Pro): keys a website or app uses (only a hash is kept), and the addresses told about changes
  CREATE TABLE api_keys (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    -- the first characters, shown so the owner can tell keys apart
    prefix TEXT NOT NULL,
    hash TEXT NOT NULL UNIQUE,
    -- what the key may do, e.g. ["items:read","orders:write"]
    scopes TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT,
    revoked_at TEXT
  );

  -- orders a website sent, by its own order number, so sending one again never makes a second invoice
  CREATE TABLE webapi_orders (
    source TEXT NOT NULL,
    external_id TEXT NOT NULL,
    invoice_id TEXT NOT NULL REFERENCES invoices(id),
    created_at TEXT NOT NULL,
    PRIMARY KEY (source, external_id)
  );

  -- stock adjustments (damaged, lost, expired, count differences, used in the company or issued to a job): quantities in
  -- (+) or out (−) of a warehouse at cost, posted against an expense or income account
  CREATE TABLE stock_adjustments (
    id TEXT PRIMARY KEY,
    number TEXT UNIQUE,
    date TEXT NOT NULL,
    warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
    reason TEXT NOT NULL CHECK (reason IN ('damaged', 'lost', 'expired', 'count', 'internal_use', 'job', 'other')),
    -- the account the value goes to (a loss or expense, or a gain for a count surplus)
    account_code TEXT REFERENCES accounts(code),
    job_id TEXT REFERENCES jobs(id),
    status TEXT NOT NULL CHECK (status IN ('draft', 'posted', 'cancelled')),
    entry_id TEXT REFERENCES entries(id),
    notes TEXT,
    created_by TEXT NOT NULL,
    -- who prepared the current draft: with separate duties, someone else posts it
    prepared_by_id TEXT REFERENCES users(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE stock_adjustment_lines (
    adjustment_id TEXT NOT NULL REFERENCES stock_adjustments(id),
    seq INTEGER NOT NULL,
    item_id TEXT NOT NULL REFERENCES items(id),
    -- thousandths; negative takes out, positive adds
    qty_milli INTEGER NOT NULL CHECK (qty_milli <> 0),
    -- IQD per unit for additions (taken out at the weighted average cost)
    unit_cost INTEGER,
    PRIMARY KEY (adjustment_id, seq)
  );

  -- purchase orders: ordered from a supplier, received (fully or in part) into a purchase invoice
  CREATE TABLE purchase_orders (
    id TEXT PRIMARY KEY,
    number TEXT NOT NULL UNIQUE,
    date TEXT NOT NULL,
    party_id TEXT NOT NULL REFERENCES parties(id),
    warehouse_id TEXT REFERENCES warehouses(id),
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    expected_date TEXT,
    status TEXT NOT NULL CHECK (status IN ('draft', 'sent', 'partial', 'received', 'cancelled')),
    notes TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE purchase_order_lines (
    order_id TEXT NOT NULL REFERENCES purchase_orders(id),
    seq INTEGER NOT NULL,
    item_id TEXT NOT NULL REFERENCES items(id),
    qty_milli INTEGER NOT NULL CHECK (qty_milli > 0),
    unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
    PRIMARY KEY (order_id, seq)
  );
  -- the purchase invoices that received an order (one order can be received over several)
  CREATE TABLE purchase_order_receipts (
    order_id TEXT NOT NULL REFERENCES purchase_orders(id),
    invoice_id TEXT NOT NULL REFERENCES invoices(id),
    PRIMARY KEY (order_id, invoice_id)
  );

  -- which price a customer pays by default: retail (the item's sale price) or wholesale (part_details / item_prices)
  CREATE TABLE party_price_lists (
    party_id TEXT PRIMARY KEY REFERENCES parties(id),
    list TEXT NOT NULL CHECK (list IN ('retail', 'wholesale'))
  );
  CREATE TABLE item_prices (
    item_id TEXT NOT NULL REFERENCES items(id),
    list TEXT NOT NULL CHECK (list IN ('wholesale')),
    price INTEGER NOT NULL CHECK (price >= 0),
    PRIMARY KEY (item_id, list)
  );

  -- fixed assets (الموجودات الثابتة) and their monthly depreciation
  CREATE TABLE fixed_assets (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    -- the category picked on the register (furniture and computers share account 116); NULL: taken from the account
    category TEXT CHECK (category IN ('land', 'buildings', 'machinery', 'vehicles', 'tools', 'furniture', 'computers')),
    -- the asset account (11…), its accumulated depreciation account and the depreciation expense account
    asset_account TEXT NOT NULL REFERENCES accounts(code),
    accum_account TEXT NOT NULL REFERENCES accounts(code),
    expense_account TEXT NOT NULL REFERENCES accounts(code),
    acquired TEXT NOT NULL,
    -- in IQD
    cost INTEGER NOT NULL CHECK (cost > 0),
    salvage INTEGER NOT NULL DEFAULT 0 CHECK (salvage >= 0),
    life_months INTEGER NOT NULL CHECK (life_months > 0),
    method TEXT NOT NULL CHECK (method IN ('straight_line')),
    -- depreciation already taken before Qasa ERP
    opening_accum INTEGER NOT NULL DEFAULT 0 CHECK (opening_accum >= 0),
    location TEXT,
    status TEXT NOT NULL CHECK (status IN ('active', 'disposed')),
    disposed_on TEXT,
    -- the draft/posted entry that took the asset off the books (cleared when the disposal is taken back)
    disposal_entry_id TEXT REFERENCES entries(id),
    notes TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE depreciation_runs (
    id TEXT PRIMARY KEY,
    -- YYYY-MM
    period TEXT NOT NULL UNIQUE,
    entry_id TEXT REFERENCES entries(id),
    status TEXT NOT NULL CHECK (status IN ('draft', 'posted', 'cancelled')),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE depreciation_lines (
    run_id TEXT NOT NULL REFERENCES depreciation_runs(id),
    asset_id TEXT NOT NULL REFERENCES fixed_assets(id),
    amount INTEGER NOT NULL CHECK (amount >= 0),
    PRIMARY KEY (run_id, asset_id)
  );

  -- a real estate reservation's deposit (عربون الحجز): a receipt voucher, counted towards the sale
  CREATE TABLE re_deposits (
    -- the receipt voucher that took it (posted at once, as document receipts are)
    entry_id TEXT PRIMARY KEY REFERENCES entries(id),
    unit_id TEXT NOT NULL REFERENCES re_units(id),
    party_id TEXT NOT NULL REFERENCES parties(id),
    -- in the project's currency
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    amount INTEGER NOT NULL CHECK (amount > 0),
    date TEXT NOT NULL,
    -- what happened to it: kept with the reservation, counted in the sale, paid back, or kept by the company
    status TEXT NOT NULL CHECK (status IN ('held', 'applied', 'refunded', 'forfeited')),
    -- the sale invoice it was counted in
    invoice_id TEXT REFERENCES invoices(id),
    -- the draft payment voucher (refund) or journal entry (forfeit) that closed it, through checking and approval
    close_entry_id TEXT REFERENCES entries(id),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    closed_at TEXT
  );
  CREATE INDEX re_deposits_unit ON re_deposits(unit_id);

  -- banking: cheques received and written (الصكوك) with their life from in hand to cleared or bounced
  CREATE TABLE cheques (
    id TEXT PRIMARY KEY,
    direction TEXT NOT NULL CHECK (direction IN ('received', 'issued')),
    number TEXT NOT NULL,
    bank TEXT NOT NULL,
    party_id TEXT NOT NULL REFERENCES parties(id),
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    amount INTEGER NOT NULL CHECK (amount > 0),
    issue_date TEXT NOT NULL,
    -- the date it may be cashed (post-dated cheques are common)
    due_date TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('in_hand', 'deposited', 'cleared', 'bounced', 'cancelled', 'pending')),
    -- the bank account it was deposited to or drawn on
    bank_account TEXT REFERENCES accounts(code),
    -- the entries of its life: receiving or writing it, depositing, clearing, bouncing
    entry_id TEXT REFERENCES entries(id),
    clear_entry_id TEXT REFERENCES entries(id),
    bounce_entry_id TEXT REFERENCES entries(id),
    notes TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX cheques_due ON cheques(status, due_date);

  -- bank reconciliation: lines of a bank statement brought in from the bank's Excel/CSV, matched to entry lines
  CREATE TABLE bank_statements (
    id TEXT PRIMARY KEY,
    account_code TEXT NOT NULL REFERENCES accounts(code),
    period_from TEXT NOT NULL,
    period_to TEXT NOT NULL,
    opening INTEGER NOT NULL,
    closing INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('open', 'reconciled')),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE bank_statement_lines (
    statement_id TEXT NOT NULL REFERENCES bank_statements(id),
    seq INTEGER NOT NULL,
    date TEXT NOT NULL,
    description TEXT NOT NULL,
    reference TEXT,
    -- money in is positive, money out negative, in the account's currency
    amount INTEGER NOT NULL,
    -- the voucher it matches (one entry may match several lines and the other way round only through split, kept simple)
    entry_id TEXT REFERENCES entries(id),
    PRIMARY KEY (statement_id, seq)
  );

  -- branches (Business): a branch groups warehouses and safes/banks, and users can be limited to their branches; an
  -- invoice belongs to its warehouse's branch and a voucher to its safe's, so the documents need no column of their own
  CREATE TABLE branches (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    city TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE branch_warehouses (
    warehouse_id TEXT PRIMARY KEY REFERENCES warehouses(id),
    branch_id TEXT NOT NULL REFERENCES branches(id)
  );
  CREATE TABLE branch_accounts (
    account_code TEXT PRIMARY KEY REFERENCES accounts(code),
    branch_id TEXT NOT NULL REFERENCES branches(id)
  );
  -- a user listed here works only in these branches (not listed: every branch)
  CREATE TABLE user_branches (
    user_id TEXT NOT NULL REFERENCES users(id),
    branch_id TEXT NOT NULL REFERENCES branches(id),
    PRIMARY KEY (user_id, branch_id)
  );

  -- electrical and solar (Pro): a solar system's design on its job order (sizing, which quote lines are stock items,
  -- equipment waiting for the sale), as JSON
  CREATE TABLE solar_designs (
    job_id TEXT PRIMARY KEY REFERENCES jobs(id),
    design TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  -- electrical and solar (Pro): maintenance plans (periodic service of an installed system) and the visits made
  CREATE TABLE maint_plans (
    id TEXT PRIMARY KEY,
    party_id TEXT NOT NULL REFERENCES parties(id),
    -- the installation it looks after (a job order), if any
    job_id TEXT REFERENCES jobs(id),
    title TEXT NOT NULL,
    site TEXT,
    every_months INTEGER NOT NULL CHECK (every_months BETWEEN 1 AND 24),
    next_date TEXT NOT NULL,
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    -- the price of one visit (0 while under warranty or prepaid)
    price INTEGER NOT NULL DEFAULT 0 CHECK (price >= 0),
    status TEXT NOT NULL CHECK (status IN ('active', 'paused', 'ended')),
    notes TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX maint_plans_party ON maint_plans(party_id);

  CREATE TABLE maint_visits (
    id TEXT PRIMARY KEY,
    number TEXT NOT NULL UNIQUE,
    plan_id TEXT REFERENCES maint_plans(id),
    party_id TEXT NOT NULL REFERENCES parties(id),
    date TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('service', 'repair', 'inspection', 'installation')),
    technician TEXT,
    status TEXT NOT NULL CHECK (status IN ('scheduled', 'done', 'cancelled')),
    -- what was found and done (readings: panel output, battery health …)
    findings TEXT,
    work_done TEXT,
    -- the sale invoice that charged it, if it was paid
    invoice_id TEXT REFERENCES invoices(id),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX maint_visits_party ON maint_visits(party_id);

  CREATE TABLE webhooks (
    id TEXT PRIMARY KEY,
    url TEXT NOT NULL,
    -- e.g. ["stock.changed","price.changed","order.updated"]
    events TEXT NOT NULL,
    -- signs each delivery (HMAC); kept as given, shown once
    secret TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    last_status INTEGER,
    last_delivery_at TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  `;

const V8 =
  // 8 — stock counts saved as they are typed: a count session per warehouse, and each item's book quantity frozen the
  // moment it is first counted (sales during the count don't turn into surpluses)
  `
  CREATE TABLE stock_counts (
    id TEXT PRIMARY KEY,
    warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
    date TEXT NOT NULL,
    notes TEXT,
    -- items not counted count as zero when it is finished
    count_all INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL CHECK (status IN ('open', 'done', 'discarded')),
    -- the draft "count" adjustment it made when finished (none when everything agreed)
    adjustment_id TEXT REFERENCES stock_adjustments(id),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_by TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX stock_counts_warehouse ON stock_counts(warehouse_id, status);
  CREATE TABLE stock_count_lines (
    count_id TEXT NOT NULL REFERENCES stock_counts(id),
    item_id TEXT NOT NULL REFERENCES items(id),
    -- thousandths, as counted on the shelves
    counted_milli INTEGER NOT NULL CHECK (counted_milli >= 0),
    -- what the books said when the item was first counted: the difference is taken against this
    book_milli INTEGER NOT NULL,
    -- IQD per unit for a surplus of an item without an average cost
    unit_cost INTEGER,
    counted_at TEXT NOT NULL,
    PRIMARY KEY (count_id, item_id)
  );
  `;

const V9 =
  // 9 — the items a count covers, fixed when it starts: with "count all", an item made or switched on again while the
  // shelves are being counted was never on the count sheet, so finishing the count does not take it for a shortage
  `
  CREATE TABLE stock_count_items (
    count_id TEXT NOT NULL REFERENCES stock_counts(id),
    item_id TEXT NOT NULL REFERENCES items(id),
    PRIMARY KEY (count_id, item_id)
  );
  `;

const V10 =
  // 10 — 1.1: units with conversions, item categories, batches and expiry dates, payments kept with an invoice (POS
  // split payments and online payments), the pharmacy pack. Old rows are never rewritten: NULL in a new line column
  // means "the base unit, no batch", which is what every line made before 1.1 was
  `
  CREATE TABLE item_categories (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name_ar TEXT NOT NULL,
    name_en TEXT NOT NULL,
    name_ku TEXT NOT NULL,
    sort INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE item_batches (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES items(id),
    -- '' = stock with no number: from before batches were tracked (no expiry), else one batch per expiry date
    number TEXT NOT NULL,
    expiry TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX item_batches_expiry ON item_batches(expiry);
  -- unique per number AND expiry date, so a date typed on the way in is never lost (a numbered batch still keeps one
  -- date: the app checks that)
  CREATE UNIQUE INDEX item_batches_number_expiry ON item_batches(item_id, number, expiry);

  ALTER TABLE items ADD COLUMN category_id TEXT REFERENCES item_categories(id);
  -- the unit picked by default on sale and on purchase lines (NULL = the base unit, items.unit)
  ALTER TABLE items ADD COLUMN sale_unit TEXT;
  ALTER TABLE items ADD COLUMN purchase_unit TEXT;
  -- 0/1: stock kept per batch number; expiry asked on the way in
  ALTER TABLE items ADD COLUMN track_batches INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE items ADD COLUMN track_expiry INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE items ADD COLUMN updated_at TEXT;
  CREATE INDEX items_category ON items(category_id);

  -- the other units an item is bought or sold in; the base unit (items.unit) is never listed here
  CREATE TABLE item_units (
    item_id TEXT NOT NULL REFERENCES items(id),
    unit TEXT NOT NULL,
    -- base units in one of this unit, in thousandths (box = 100 tablets: 100000; a gram of a kg item: 1)
    factor_milli INTEGER NOT NULL CHECK (factor_milli > 0),
    barcode TEXT,
    -- price of one of this unit, in the item's sale currency; NULL = the base price × the factor
    sale_price INTEGER CHECK (sale_price IS NULL OR sale_price >= 0),
    sort INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (item_id, unit)
  );
  CREATE UNIQUE INDEX item_units_barcode ON item_units(barcode);

  -- what a line was typed in. NULL unit = the base unit (every line made before 1.1); qty_milli stays the BASE quantity
  ALTER TABLE invoice_lines ADD COLUMN unit TEXT;
  ALTER TABLE invoice_lines ADD COLUMN unit_factor_milli INTEGER;
  ALTER TABLE invoice_lines ADD COLUMN unit_qty_milli INTEGER;
  -- batches: what came in (purchase) or the batch picked by hand (sale); NULL = automatic (earliest expiry first)
  ALTER TABLE invoice_lines ADD COLUMN batch_no TEXT;
  ALTER TABLE invoice_lines ADD COLUMN expiry TEXT;
  ALTER TABLE invoice_lines ADD COLUMN batch_id TEXT REFERENCES item_batches(id);
  ALTER TABLE stock_doc_lines ADD COLUMN unit TEXT;
  ALTER TABLE stock_doc_lines ADD COLUMN unit_factor_milli INTEGER;
  ALTER TABLE stock_doc_lines ADD COLUMN unit_qty_milli INTEGER;
  ALTER TABLE stock_doc_lines ADD COLUMN batch_no TEXT;
  ALTER TABLE stock_doc_lines ADD COLUMN expiry TEXT;
  ALTER TABLE stock_doc_lines ADD COLUMN batch_id TEXT REFERENCES item_batches(id);
  ALTER TABLE stock_adjustment_lines ADD COLUMN unit TEXT;
  ALTER TABLE stock_adjustment_lines ADD COLUMN unit_factor_milli INTEGER;
  ALTER TABLE stock_adjustment_lines ADD COLUMN unit_qty_milli INTEGER;
  ALTER TABLE stock_adjustment_lines ADD COLUMN batch_no TEXT;
  ALTER TABLE stock_adjustment_lines ADD COLUMN expiry TEXT;
  ALTER TABLE stock_adjustment_lines ADD COLUMN batch_id TEXT REFERENCES item_batches(id);
  ALTER TABLE purchase_order_lines ADD COLUMN unit TEXT;
  ALTER TABLE purchase_order_lines ADD COLUMN unit_factor_milli INTEGER;
  ALTER TABLE purchase_order_lines ADD COLUMN unit_qty_milli INTEGER;

  -- every batch quantity change, beside stock_moves (which keeps the value); never edited or deleted
  CREATE TABLE stock_batch_moves (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id TEXT NOT NULL REFERENCES item_batches(id),
    item_id TEXT NOT NULL REFERENCES items(id),
    warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
    date TEXT NOT NULL,
    qty_milli INTEGER NOT NULL,
    source_type TEXT NOT NULL,
    source_id TEXT,
    line_no INTEGER,
    created_at TEXT NOT NULL
  );
  CREATE INDEX stock_batch_moves_batch ON stock_batch_moves(batch_id, warehouse_id);
  CREATE INDEX stock_batch_moves_item ON stock_batch_moves(item_id, warehouse_id);
  CREATE INDEX stock_batch_moves_source ON stock_batch_moves(source_type, source_id);
  CREATE TRIGGER stock_batch_moves_no_update BEFORE UPDATE ON stock_batch_moves BEGIN SELECT RAISE(ABORT, 'stock_moves_are_permanent'); END;
  CREATE TRIGGER stock_batch_moves_no_delete BEFORE DELETE ON stock_batch_moves BEGIN SELECT RAISE(ABORT, 'stock_moves_are_permanent'); END;

  -- money taken for an invoice outside its own cash/credit: POS split payments (in the sale's own entry) and online
  -- payments recorded through the website API (a receipt voucher of their own)
  CREATE TABLE invoice_payments (
    id TEXT PRIMARY KEY,
    invoice_id TEXT NOT NULL REFERENCES invoices(id),
    kind TEXT NOT NULL CHECK (kind IN ('pos', 'online')),
    method TEXT NOT NULL CHECK (method IN ('cash', 'card', 'fib', 'zaincash', 'qi', 'account', 'other')),
    account_code TEXT NOT NULL REFERENCES accounts(code),
    amount INTEGER NOT NULL CHECK (amount > 0),
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    entry_id TEXT REFERENCES entries(id),
    source TEXT,
    reference TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (source, reference)
  );
  CREATE INDEX invoice_payments_invoice ON invoice_payments(invoice_id);

  -- the content hash of an item's picture, so a shop knows when it changed (filled in for old pictures at start-up)
  ALTER TABLE item_images ADD COLUMN sha256 TEXT;

  -- pharmacy (Pro)
  CREATE TABLE pharma_details (
    item_id TEXT PRIMARY KEY REFERENCES items(id),
    generic_name TEXT NOT NULL DEFAULT '',
    -- generic_name through normalizeForSearch: alternatives and search
    generic_key TEXT NOT NULL DEFAULT '',
    form TEXT NOT NULL DEFAULT 'other' CHECK (form IN ('tablet', 'capsule', 'syrup', 'suspension', 'injection', 'drops', 'cream', 'ointment', 'inhaler', 'suppository', 'sachet', 'spray', 'other')),
    strength TEXT NOT NULL DEFAULT '',
    manufacturer TEXT NOT NULL DEFAULT '',
    rx_only INTEGER NOT NULL DEFAULT 0,
    controlled INTEGER NOT NULL DEFAULT 0,
    shelf TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  );
  CREATE INDEX pharma_details_generic ON pharma_details(generic_key);
  CREATE TABLE pharma_controlled_log (
    invoice_id TEXT NOT NULL REFERENCES invoices(id),
    line_no INTEGER NOT NULL,
    patient TEXT NOT NULL,
    prescriber TEXT NOT NULL DEFAULT '',
    prescription_no TEXT NOT NULL DEFAULT '',
    notes TEXT,
    recorded_by TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    PRIMARY KEY (invoice_id, line_no)
  );
  `;

const V11 =
  // 11 — 1.1: subcategories (a category's parent; two levels only, which the app checks) and brands. The car-parts
  // brand, typed as text on each part card, moves into the brand list (movePartBrands below): from now on an item's
  // brand is items.brand_id, and part_details.brand stays empty
  `
  CREATE TABLE brands (
    id TEXT PRIMARY KEY,
    code TEXT UNIQUE,
    -- as written (a trade name is the same in every language), with an Arabic and a Kurdish spelling when it has one
    name TEXT NOT NULL,
    -- the name without case, spaces or letter forms (brandKey in @qasa/core): one brand per name
    name_key TEXT NOT NULL UNIQUE,
    name_ar TEXT NOT NULL DEFAULT '',
    name_ku TEXT NOT NULL DEFAULT '',
    -- the country of origin, an ISO 3166 two-letter code
    country TEXT,
    sort INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  ALTER TABLE item_categories ADD COLUMN parent_id TEXT REFERENCES item_categories(id);
  -- the low-stock level for the category's items that have none of their own (thousandths of each item's base unit)
  ALTER TABLE item_categories ADD COLUMN reorder_milli INTEGER CHECK (reorder_milli IS NULL OR reorder_milli >= 0);
  CREATE INDEX item_categories_parent ON item_categories(parent_id);
  ALTER TABLE items ADD COLUMN brand_id TEXT REFERENCES brands(id);
  -- reorder when stock falls to this (thousandths); NULL: the category's level, or none. Car parts kept theirs in
  -- part_details.reorder_milli, which moves here (movePartBrands below) and stays empty from then on
  ALTER TABLE items ADD COLUMN reorder_milli INTEGER CHECK (reorder_milli IS NULL OR reorder_milli >= 0);
  CREATE INDEX items_brand ON items(brand_id);
  -- a count limited to some categories (their subcategories with them) and brands: JSON {categoryIds, brandIds}; NULL: every item
  ALTER TABLE stock_counts ADD COLUMN scope TEXT;
  `;

/**
 * 12 — 1.2, offline outbox: the keys PCs on the office network and phones send with a document they may send again
 * (idempotency.ts), and the sales made at a till while the office server could not be reached (pos.ts).
 */
const V12_OUTBOX =
  `
  -- a key a client sent with a document (a UUID v4): who sent it, for which request, and the document it made
  CREATE TABLE idempotency_keys (
    idem_key TEXT PRIMARY KEY,
    -- user:<id>, or name:<owner's name> without sign-in
    user_key TEXT NOT NULL,
    -- the route's pattern, "POST /api/pos/shifts/:id/sales"
    route TEXT NOT NULL,
    -- a hash of the route, its parameters and its body: the same key with another request is refused
    request_hash TEXT NOT NULL,
    -- the document made (NULL only inside the transaction that makes it)
    result_id TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX idempotency_keys_created ON idempotency_keys(created_at);

  -- a till's sale made offline: the temporary reference on its receipt (OFF-<register>-0001), when it was sold there,
  -- and when it reached the books (the invoice has its own number from then)
  CREATE TABLE pos_offline_sales (
    invoice_id TEXT PRIMARY KEY REFERENCES invoices(id),
    reference TEXT NOT NULL,
    sold_at TEXT NOT NULL,
    synced_at TEXT NOT NULL
  );
  CREATE INDEX pos_offline_sales_reference ON pos_offline_sales(reference);
  `;

/**
 * Version 11's rows: each car part's brand text becomes a brand (one per name whatever its case or spaces, written as
 * most parts had it) and the item points at it. Safe to run again: only texts still there are moved.
 */
export function movePartBrands(db: Db): void {
  const rows = db.prepare('SELECT item_id, brand FROM part_details WHERE brand IS NOT NULL ORDER BY item_id').all() as { item_id: string; brand: string }[];
  if (!rows.length) return;
  const tidy = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
  const groups = new Map<string, { items: string[]; spellings: Map<string, number> }>();
  for (const r of rows) {
    const text = tidy(String(r.brand));
    const key = brandKey(text);
    if (!key) continue;
    const g = groups.get(key) ?? { items: [], spellings: new Map<string, number>() };
    g.items.push(r.item_id);
    g.spellings.set(text, (g.spellings.get(text) ?? 0) + 1);
    groups.set(key, g);
  }
  const existing = new Map((db.prepare('SELECT id, name_key FROM brands').all() as { id: string; name_key: string }[]).map((b) => [b.name_key, b.id]));
  let sort = Number((db.prepare('SELECT COALESCE(MAX(sort), 0) AS s FROM brands').get() as { s: number }).s);
  const now = new Date().toISOString();
  const insert = db.prepare(`INSERT INTO brands (id, code, name, name_key, name_ar, name_ku, country, sort, active, created_at, updated_at)
                             VALUES (?, NULL, ?, ?, '', '', NULL, ?, 1, ?, ?)`);
  const point = db.prepare('UPDATE items SET brand_id = ? WHERE id = ? AND brand_id IS NULL');
  // in name order, so the new brands' order follows the alphabet
  for (const key of [...groups.keys()].sort()) {
    const g = groups.get(key)!;
    let id = existing.get(key);
    if (!id) {
      // the spelling most parts used; on a tie the first part's (sort keeps the order of equals)
      const name = [...g.spellings.entries()].sort((a, b) => b[1] - a[1])[0]![0];
      id = randomUUID();
      sort += 10;
      insert.run(id, name, key, sort, now, now);
      existing.set(key, id);
    }
    for (const item of g.items) point.run(id, item);
  }
  db.prepare('UPDATE part_details SET brand = NULL WHERE brand IS NOT NULL').run();
}

/** Version 11's other rows: each car part's reorder level becomes its item's (one kept already wins). Safe to run again. */
export function movePartReorder(db: Db): void {
  db.prepare(`UPDATE items SET reorder_milli = (SELECT d.reorder_milli FROM part_details d WHERE d.item_id = items.id)
               WHERE reorder_milli IS NULL AND id IN (SELECT item_id FROM part_details WHERE reorder_milli IS NOT NULL)`).run();
  db.prepare('UPDATE part_details SET reorder_milli = NULL WHERE reorder_milli IS NOT NULL').run();
}

/**
 * Version 19's rows (2.0): from 2.0 a feature posts only into an account it made itself or one the accountant chose
 * (feature-accounts.ts). Before, cheques posted into any postable 162 and the petrol station into any postable 1379.
 * A company that made such an account itself and already has that feature's entries on it keeps posting there: the
 * choice is written down for it here (nothing to do in Settings, no balance split over two accounts). An account of
 * that code the feature never posted to stays the company's own. Safe to run again.
 */
export function keepFeatureAccounts(db: Db): void {
  const setting = (key: string): string | null => (db.prepare('SELECT value FROM settings WHERE "key" = ?').get(key) as { value: string } | undefined)?.value ?? null;
  const save = (key: string, value: string): void => {
    if (setting(key) === null) db.prepare('INSERT INTO settings ("key", value) VALUES (?, ?)').run(key, value);
    else db.prepare('UPDATE settings SET value = ? WHERE "key" = ?').run(value, key);
  };
  const ownAccount = (code: string): boolean => !!db.prepare('SELECT 1 FROM accounts WHERE code = ? AND "system" = 0').get(code);
  // notes receivable: a cheque's entry (received, cleared or bounced) has a line on the company's own 162
  if (setting('banking_notes_receivable') === null && ownAccount('162')
    && db.prepare(`SELECT 1 FROM entry_lines l WHERE l.account_code = '162' AND (l.entry_id IN (SELECT entry_id FROM cheques WHERE entry_id IS NOT NULL)
                     OR l.entry_id IN (SELECT clear_entry_id FROM cheques WHERE clear_entry_id IS NOT NULL)
                     OR l.entry_id IN (SELECT bounce_entry_id FROM cheques WHERE bounce_entry_id IS NOT NULL)) LIMIT 1`).get()) {
    save('banking_notes_receivable', '162');
  }
  // the fuel stock: a shift's, a delivery's, a dip's or a tank's opening entry has a line on the company's own 1379,
  // which the petrol station did not make (no audit row says so) and the fuel settings do not name yet
  if (ownAccount('1379')
    && !db.prepare("SELECT 1 FROM audit_log WHERE entity = 'account' AND entity_id = '1379' AND action = 'create' AND details LIKE '%fuel_stock%' LIMIT 1").get()
    && db.prepare(`SELECT 1 FROM entry_lines l WHERE l.account_code = '1379' AND (l.entry_id IN (SELECT entry_id FROM fuel_shifts WHERE entry_id IS NOT NULL)
                     OR l.entry_id IN (SELECT entry_id FROM fuel_deliveries WHERE entry_id IS NOT NULL)
                     OR l.entry_id IN (SELECT entry_id FROM fuel_dips WHERE entry_id IS NOT NULL)
                     OR l.entry_id IN (SELECT opening_entry_id FROM fuel_tanks WHERE opening_entry_id IS NOT NULL)) LIMIT 1`).get()) {
    let stored: Record<string, unknown> = {};
    try { const parsed = JSON.parse(setting('fuel_settings') ?? '{}') as unknown; if (parsed && typeof parsed === 'object') stored = parsed as Record<string, unknown>; } catch { /* unreadable: written anew */ }
    if (stored.stockAccount === undefined) save('fuel_settings', JSON.stringify({ ...stored, stockAccount: '1379' }));
  }
}

const V12_OWNER_TOOLS =
  // 12 — owner tools (1.2): the language a customer gets their WhatsApp messages in (NULL: the app's language), and
  // the loyalty points ledger (Pro): every movement of a customer's points, kept for ever like stock moves. points is
  // signed (+ in, − out); value is the dinars points paid (a sale) or gave back (a return), posted to account_code
  `
  ALTER TABLE parties ADD COLUMN lang TEXT CHECK (lang IS NULL OR lang IN ('ar', 'en', 'ku'));

  CREATE TABLE loyalty_moves (
    id TEXT PRIMARY KEY,
    party_id TEXT NOT NULL REFERENCES parties(id),
    date TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('earn', 'redeem', 'return_earn', 'return_redeem', 'cancel', 'adjust')),
    points INTEGER NOT NULL CHECK (points <> 0),
    value INTEGER NOT NULL DEFAULT 0 CHECK (value >= 0),
    account_code TEXT REFERENCES accounts(code),
    invoice_id TEXT REFERENCES invoices(id),
    -- the movement this one takes back or gives back (a return's, a cancellation's)
    source_id TEXT REFERENCES loyalty_moves(id),
    -- points in: the last day they may be used (NULL: never)
    expires_on TEXT,
    branch_id TEXT REFERENCES branches(id),
    note TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX loyalty_moves_party ON loyalty_moves(party_id, date);
  CREATE INDEX loyalty_moves_invoice ON loyalty_moves(invoice_id);
  CREATE INDEX loyalty_moves_source ON loyalty_moves(source_id);
  CREATE TRIGGER loyalty_moves_no_update BEFORE UPDATE ON loyalty_moves BEGIN SELECT RAISE(ABORT, 'loyalty_moves_are_permanent'); END;
  CREATE TRIGGER loyalty_moves_no_delete BEFORE DELETE ON loyalty_moves BEGIN SELECT RAISE(ABORT, 'loyalty_moves_are_permanent'); END;
  `;

/** Version 12: each 1.2 feature's own block, one after the other. */
const V12 = [V12_OUTBOX, V12_OWNER_TOOLS].join('\n');

const V13 =
  // 13 — the item form (1.4): what the item is bought for, beside its sale price, in its own currency (NULL: not
  // written). It is a note for the form and the margin beside it; stock value and cost of sales stay the average cost
  `
  ALTER TABLE items ADD COLUMN purchase_price INTEGER CHECK (purchase_price IS NULL OR purchase_price >= 0);
  ALTER TABLE items ADD COLUMN purchase_currency TEXT CHECK (purchase_currency IS NULL OR purchase_currency IN ('IQD', 'USD'));
  -- vouchers that wait for approval ("Vouchers need approval"): one row per voucher sent for approval: who asked and
  -- when, and the answer (approved, or rejected with the reason). A waiting or rejected voucher is still a draft in
  -- entries, so it is in no balance and no report until it is approved
  CREATE TABLE voucher_approvals (
    entry_id TEXT PRIMARY KEY REFERENCES entries(id) ON DELETE CASCADE,
    state TEXT NOT NULL CHECK (state IN ('waiting', 'rejected', 'approved')),
    requested_by TEXT NOT NULL,
    requested_by_id TEXT REFERENCES users(id),
    requested_at TEXT NOT NULL,
    decided_by TEXT,
    decided_by_id TEXT REFERENCES users(id),
    decided_at TEXT,
    reason TEXT
  );
  CREATE INDEX voucher_approvals_state ON voucher_approvals(state);
  -- "Receive payment" and "Pay supplier" opened from an invoice: the voucher and the invoice it was made for, so the
  -- invoice knows what was received for it and what is still open. Either one deleted takes the link with it
  CREATE TABLE invoice_vouchers (
    entry_id TEXT PRIMARY KEY REFERENCES entries(id) ON DELETE CASCADE,
    invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE
  );
  CREATE INDEX invoice_vouchers_invoice ON invoice_vouchers(invoice_id);
  -- a till's cash sale: the cash the customer handed over, in the sale's currency (NULL: not typed, or not a cash
  -- sale), so "Amount paid" and "Change" print again on a later copy of the receipt
  ALTER TABLE pos_sales ADD COLUMN tendered INTEGER CHECK (tendered IS NULL OR tendered >= 0);
  `;

const V14 =
  // 14 — the sign-in check's known places (auth.ts, knownPlaces) read an account's sign-ins from the audit log, newest
  // first: this index finds them without scanning the whole append-only log
  `
  CREATE INDEX IF NOT EXISTS audit_log_user_login ON audit_log(entity, entity_id, action, id);
  `;

const V15 =
  // 15 — the photo of a paper receipt kept with its voucher (expenses.ts: an expense recorded on the phone). One JPEG per
  // voucher, its location and other metadata taken out before it is kept. A draft that is deleted takes its photo with
  // it; a posted voucher keeps its photo for good, as it keeps its lines (the triggers below; schema-mysql.ts on a server).
  // And each entry's revision: one up with every change to a draft's heading or lines (journal.ts, replaceDraft), so an
  // approval sent from the phone is refused when the entry changed after it was shown, even twice in one millisecond
  // (entry-seen.ts)
  `
  ALTER TABLE entries ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE entry_images (
    entry_id TEXT PRIMARY KEY REFERENCES entries(id) ON DELETE CASCADE,
    mime TEXT NOT NULL CHECK (mime = 'image/jpeg'),
    data BLOB NOT NULL,
    bytes INTEGER NOT NULL CHECK (bytes > 0 AND bytes <= 409600),
    sha256 TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TRIGGER entry_images_no_update BEFORE UPDATE ON entry_images BEGIN SELECT RAISE(ABORT, 'entry_image_is_permanent'); END;
  -- (while a draft is deleted its row in entries is gone already, so its photo goes with it)
  CREATE TRIGGER entry_images_no_delete BEFORE DELETE ON entry_images
    WHEN (SELECT status FROM entries WHERE id = OLD.entry_id) = 'approved' BEGIN SELECT RAISE(ABORT, 'entry_image_is_permanent'); END;
  `;

const V16 =
  // 16 — petrol stations (fuel.ts): the fuels sold with their price per litre; the tanks (each one fuel, its capacity
  // and calibration chart); the pumps and their nozzles (each nozzle draws from one tank, with its meter's last reading
  // and the meter's maximum); the shifts with each nozzle's opening and closing readings; the tanker deliveries and
  // the dips; and every litre in or out of a tank with what it cost (fuel_moves: a tank's book stock and its average
  // cost are their sums). A posted shift, delivery or dip is corrected by reversing it, never by changing it.
  `
  CREATE TABLE fuel_types (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name_ar TEXT NOT NULL,
    name_en TEXT NOT NULL,
    name_ku TEXT NOT NULL,
    price INTEGER NOT NULL CHECK (price > 0),
    revenue_account TEXT NOT NULL REFERENCES accounts(code),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    sort INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE fuel_tanks (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    fuel_type_id TEXT NOT NULL REFERENCES fuel_types(id),
    capacity_milli INTEGER NOT NULL CHECK (capacity_milli > 0),
    chart TEXT,
    last_cost INTEGER NOT NULL DEFAULT 0 CHECK (last_cost >= 0),
    opening_entry_id TEXT REFERENCES entries(id),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE fuel_pumps (
    id TEXT PRIMARY KEY,
    number INTEGER NOT NULL UNIQUE CHECK (number > 0),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at TEXT NOT NULL
  );
  CREATE TABLE fuel_nozzles (
    id TEXT PRIMARY KEY,
    pump_id TEXT NOT NULL REFERENCES fuel_pumps(id),
    number INTEGER NOT NULL CHECK (number > 0),
    fuel_type_id TEXT NOT NULL REFERENCES fuel_types(id),
    tank_id TEXT NOT NULL REFERENCES fuel_tanks(id),
    meter_milli INTEGER NOT NULL DEFAULT 0 CHECK (meter_milli >= 0),
    meter_max_milli INTEGER NOT NULL DEFAULT 999999990 CHECK (meter_max_milli > 0),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at TEXT NOT NULL,
    UNIQUE (pump_id, number)
  );
  CREATE TABLE fuel_shifts (
    id TEXT PRIMARY KEY,
    number TEXT NOT NULL UNIQUE,
    date TEXT NOT NULL,
    shift TEXT NOT NULL CHECK (shift IN ('morning', 'evening', 'night')),
    attendant TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('open', 'closed', 'reversed')),
    credit INTEGER NOT NULL DEFAULT 0 CHECK (credit >= 0),
    handed INTEGER CHECK (handed IS NULL OR handed >= 0),
    sales INTEGER,
    cost INTEGER,
    difference INTEGER,
    cash_account TEXT REFERENCES accounts(code),
    entry_id TEXT REFERENCES entries(id),
    reversal_entry_id TEXT REFERENCES entries(id),
    notes TEXT,
    opened_by TEXT NOT NULL,
    opened_at TEXT NOT NULL,
    closed_by TEXT,
    closed_at TEXT,
    reversed_by TEXT,
    reversed_at TEXT,
    reverse_reason TEXT
  );
  CREATE INDEX fuel_shifts_date ON fuel_shifts(date);
  CREATE TABLE fuel_readings (
    shift_id TEXT NOT NULL REFERENCES fuel_shifts(id) ON DELETE CASCADE,
    nozzle_id TEXT NOT NULL REFERENCES fuel_nozzles(id),
    fuel_type_id TEXT NOT NULL REFERENCES fuel_types(id),
    tank_id TEXT NOT NULL REFERENCES fuel_tanks(id),
    price INTEGER NOT NULL CHECK (price > 0),
    opening_milli INTEGER NOT NULL CHECK (opening_milli >= 0),
    closing_milli INTEGER CHECK (closing_milli IS NULL OR closing_milli >= 0),
    meter_max_milli INTEGER NOT NULL CHECK (meter_max_milli > 0),
    rollover INTEGER NOT NULL DEFAULT 0 CHECK (rollover IN (0, 1)),
    cost INTEGER,
    PRIMARY KEY (shift_id, nozzle_id)
  );
  CREATE INDEX fuel_readings_nozzle ON fuel_readings(nozzle_id);
  CREATE TABLE fuel_deliveries (
    id TEXT PRIMARY KEY,
    number TEXT NOT NULL UNIQUE,
    date TEXT NOT NULL,
    tank_id TEXT NOT NULL REFERENCES fuel_tanks(id),
    supplier_id TEXT NOT NULL REFERENCES parties(id),
    note_no TEXT NOT NULL,
    qty_milli INTEGER NOT NULL CHECK (qty_milli > 0),
    cost_per_litre INTEGER NOT NULL CHECK (cost_per_litre > 0),
    cost INTEGER NOT NULL CHECK (cost > 0),
    payment TEXT NOT NULL CHECK (payment IN ('cash', 'credit')),
    cash_account TEXT REFERENCES accounts(code),
    status TEXT NOT NULL CHECK (status IN ('posted', 'reversed')),
    entry_id TEXT REFERENCES entries(id),
    reversal_entry_id TEXT REFERENCES entries(id),
    notes TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    reversed_by TEXT,
    reversed_at TEXT,
    reverse_reason TEXT
  );
  CREATE INDEX fuel_deliveries_note ON fuel_deliveries(supplier_id, note_no);
  CREATE INDEX fuel_deliveries_date ON fuel_deliveries(date);
  CREATE TABLE fuel_dips (
    id TEXT PRIMARY KEY,
    number TEXT NOT NULL UNIQUE,
    date TEXT NOT NULL,
    tank_id TEXT NOT NULL REFERENCES fuel_tanks(id),
    dip_mm INTEGER CHECK (dip_mm IS NULL OR dip_mm >= 0),
    measured_milli INTEGER NOT NULL CHECK (measured_milli >= 0),
    book_milli INTEGER NOT NULL,
    variance_milli INTEGER NOT NULL,
    value INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('posted', 'reversed')),
    entry_id TEXT REFERENCES entries(id),
    reversal_entry_id TEXT REFERENCES entries(id),
    notes TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    reversed_by TEXT,
    reversed_at TEXT,
    reverse_reason TEXT
  );
  CREATE INDEX fuel_dips_tank ON fuel_dips(tank_id, date);
  CREATE TABLE fuel_moves (
    id TEXT PRIMARY KEY,
    tank_id TEXT NOT NULL REFERENCES fuel_tanks(id),
    date TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('opening', 'delivery', 'sale', 'dip')),
    source_id TEXT NOT NULL,
    qty_milli INTEGER NOT NULL,
    value INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX fuel_moves_tank ON fuel_moves(tank_id, date);
  CREATE INDEX fuel_moves_source ON fuel_moves(source_id);
  `;

const V17 =
  // ——— 17, TILLS (pos-tills.ts) — kept in one block; other 2.0 work adds its own tables beside it ———
  // the named tills (registers) of the shop: each with the safe and warehouse its shifts use by default, whether the
  // cash drawer opens on a cash sale (through this PC's receipt printer) and whether it has a customer screen. A shift
  // opened on a till keeps it. And a dinar sale paid partly in dollar notes at the till: the dollars taken (cents) and
  // the rate they were taken at, so the drawer's dollars and dinars are expected right at closing
  `
  CREATE TABLE pos_tills (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    cash_account TEXT NOT NULL REFERENCES accounts(code),
    warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
    drawer TEXT NOT NULL DEFAULT 'off' CHECK (drawer IN ('off', 'cash')),
    customer_display INTEGER NOT NULL DEFAULT 0 CHECK (customer_display IN (0, 1)),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  ALTER TABLE pos_shifts ADD COLUMN till_id TEXT REFERENCES pos_tills(id);
  ALTER TABLE pos_sales ADD COLUMN usd_cash INTEGER CHECK (usd_cash IS NULL OR usd_cash > 0);
  ALTER TABLE pos_sales ADD COLUMN usd_rate_x100 INTEGER CHECK (usd_rate_x100 IS NULL OR usd_rate_x100 > 0);
  -- ——— 17, SUPERMARKET REPORTS (shelf-labels.ts): an item (and unit; '' its own) whose sale price changed, or that
  -- is new, until its shelf label is printed; old_price is what the label on the shelf shows ———
  CREATE TABLE shelf_label_flags (
    item_id TEXT NOT NULL REFERENCES items(id),
    unit TEXT NOT NULL DEFAULT '',
    old_price INTEGER CHECK (old_price IS NULL OR old_price >= 0),
    new_price INTEGER NOT NULL CHECK (new_price >= 0),
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    changed_at TEXT NOT NULL,
    changed_by TEXT NOT NULL,
    PRIMARY KEY (item_id, unit)
  );
  CREATE INDEX shelf_label_flags_changed ON shelf_label_flags(changed_at);
  -- ===== 17 · CONSIGNMENT (consignment.ts) — begin =====
  -- Goods a supplier leaves in the shop and is paid for only as they sell (sale-or-return, بضاعة أمانة). An item on
  -- consignment belongs to one supplier at an agreed cost per base unit (IQD or USD). A receipt brings it into stock at
  -- that cost (Dr the warehouse / Cr consignment goods held, 268), a return gives it back (the reverse); every other
  -- move of the item (a sale, a customer's return, a cancel, a write-off) is recorded beside its stock move with its
  -- value in the agreed currency. A settlement turns what sold and was not settled yet into what the supplier is owed:
  -- a journal entry (Dr 268 / Cr the supplier) that goes through checking and approval like any voucher.
  CREATE TABLE consignment_items (
    item_id TEXT PRIMARY KEY REFERENCES items(id),
    supplier_id TEXT NOT NULL REFERENCES parties(id),
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    -- the agreed cost per base unit, in the currency's minor units
    unit_cost INTEGER NOT NULL CHECK (unit_cost >= 0),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX consignment_items_supplier ON consignment_items(supplier_id);
  CREATE TABLE consignment_docs (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('receipt', 'return')),
    number TEXT UNIQUE,
    date TEXT NOT NULL,
    supplier_id TEXT NOT NULL REFERENCES parties(id),
    warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    rate_x100 INTEGER NOT NULL CHECK (rate_x100 > 0),
    status TEXT NOT NULL CHECK (status IN ('draft', 'posted', 'cancelled')),
    entry_id TEXT REFERENCES entries(id),
    notes TEXT,
    created_by TEXT NOT NULL,
    prepared_by_id TEXT REFERENCES users(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX consignment_docs_supplier ON consignment_docs(supplier_id, date);
  CREATE TABLE consignment_doc_lines (
    doc_id TEXT NOT NULL REFERENCES consignment_docs(id),
    seq INTEGER NOT NULL,
    item_id TEXT NOT NULL REFERENCES items(id),
    qty_milli INTEGER NOT NULL CHECK (qty_milli > 0),
    -- receipts: the agreed cost per unit of the line (its own unit when it has one), in the document's currency
    unit_cost INTEGER,
    unit TEXT,
    unit_factor_milli INTEGER,
    unit_qty_milli INTEGER,
    batch_no TEXT,
    expiry TEXT,
    batch_id TEXT,
    PRIMARY KEY (doc_id, seq)
  );
  CREATE TABLE consignment_settlements (
    id TEXT PRIMARY KEY,
    number TEXT NOT NULL UNIQUE,
    date TEXT NOT NULL,
    supplier_id TEXT NOT NULL REFERENCES parties(id),
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    rate_x100 INTEGER NOT NULL CHECK (rate_x100 > 0),
    -- owed to the supplier (the currency's minor units) and the goods' value in the books (IQD)
    amount INTEGER NOT NULL CHECK (amount > 0),
    book_value INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('open', 'cancelled')),
    entry_id TEXT REFERENCES entries(id),
    cancel_entry_id TEXT REFERENCES entries(id),
    notes TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX consignment_settlements_supplier ON consignment_settlements(supplier_id, date);
  -- every stock move of an item on consignment, as the supplier sees it: received, returned, sold (anything else
  -- that took it out or brought it back: sales, customers' returns, cancels, write-offs) or moved between warehouses
  CREATE TABLE consignment_moves (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES items(id),
    supplier_id TEXT NOT NULL REFERENCES parties(id),
    warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
    date TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('received', 'returned', 'sold', 'transfer')),
    source_type TEXT NOT NULL,
    source_id TEXT NOT NULL,
    qty_milli INTEGER NOT NULL,
    -- IQD, as the stock move
    value INTEGER NOT NULL,
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    ccy_value INTEGER NOT NULL,
    settlement_id TEXT REFERENCES consignment_settlements(id),
    created_at TEXT NOT NULL
  );
  CREATE INDEX consignment_moves_item ON consignment_moves(item_id, warehouse_id);
  CREATE INDEX consignment_moves_supplier ON consignment_moves(supplier_id, kind, date);
  CREATE INDEX consignment_moves_settlement ON consignment_moves(settlement_id);
  CREATE INDEX consignment_moves_source ON consignment_moves(source_type, source_id);
  -- ===== 17 · OFFERS (offers.ts) — supermarket promotions; another 1.7 block may join this migration =====
  -- The offers themselves (buy X get Y, bundles, special prices; their dates, days, hours and branches; the goods as
  -- JSON lists of item and category ids), and what each sale got: one row per line and offer (qty taken into the
  -- offer, discount given). invoices.offers_on: offers are worked out for this invoice (the till and the invoice
  -- screen; never a website order or a converted quotation); invoices.offer_discount: the part of its discount that
  -- came from offers (discount = what was typed + offer_discount).
  CREATE TABLE offers (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name_ar TEXT NOT NULL,
    name_en TEXT NOT NULL,
    name_ku TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('buyGet', 'bundle', 'price')),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    priority INTEGER NOT NULL DEFAULT 0 CHECK (priority >= 0),
    exclusive INTEGER NOT NULL DEFAULT 0 CHECK (exclusive IN (0, 1)),
    max_per_sale INTEGER CHECK (max_per_sale IS NULL OR max_per_sale > 0),
    starts_on TEXT,
    ends_on TEXT,
    weekdays TEXT,
    from_time TEXT,
    to_time TEXT,
    branch_ids TEXT,
    items TEXT NOT NULL,
    categories TEXT NOT NULL,
    get_items TEXT NOT NULL,
    get_categories TEXT NOT NULL,
    buy_milli INTEGER,
    get_milli INTEGER,
    get_percent INTEGER,
    bundle_milli INTEGER,
    bundle_price INTEGER,
    price INTEGER,
    percent_off INTEGER,
    notes TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE invoice_offer_lines (
    invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    line_no INTEGER NOT NULL,
    offer_id TEXT NOT NULL REFERENCES offers(id),
    qty_milli INTEGER NOT NULL CHECK (qty_milli >= 0),
    discount INTEGER NOT NULL CHECK (discount >= 0),
    PRIMARY KEY (invoice_id, line_no, offer_id)
  );
  CREATE INDEX invoice_offer_lines_offer ON invoice_offer_lines(offer_id);
  ALTER TABLE invoices ADD COLUMN offers_on INTEGER NOT NULL DEFAULT 0 CHECK (offers_on IN (0, 1));
  ALTER TABLE invoices ADD COLUMN offer_discount INTEGER NOT NULL DEFAULT 0 CHECK (offer_discount >= 0);
  `;
  // ——— end of 17 (tills, shelf labels, consignment, offers) ———

// ===== 18 · TILL RULES (till-rules.ts, gift-vouchers.ts) — kept in one block; other 2.0 work adds its own beside it =====
const V18 =
  // the till's rules: supervisors' PINs (scrypt, as passwords), the one-use approvals a supervisor gives at a till
  // (each in the audit log with who approved), gift vouchers (a liability until used) and their movements, the pictures
  // the customer screen shows while idle, the pairing codes of customer screens on other devices (hashed), and the
  // dinar rounding of a till sale's cash
  `
  CREATE TABLE pos_pins (
    user_id TEXT PRIMARY KEY REFERENCES users(id),
    pin_hash TEXT NOT NULL,
    digits INTEGER,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE pos_approvals (
    id TEXT PRIMARY KEY,
    shift_id TEXT NOT NULL REFERENCES pos_shifts(id),
    action TEXT NOT NULL CHECK (action IN ('line_delete', 'void', 'price', 'discount', 'no_sale', 'refund', 'credit_over', 'blind_view')),
    approver TEXT NOT NULL,
    approver_id TEXT,
    cashier TEXT NOT NULL,
    detail TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT
  );
  CREATE INDEX pos_approvals_shift ON pos_approvals(shift_id);
  CREATE TABLE gift_vouchers (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    amount INTEGER NOT NULL CHECK (amount > 0),
    balance INTEGER NOT NULL CHECK (balance >= 0),
    currency TEXT NOT NULL DEFAULT 'IQD' CHECK (currency IN ('IQD')),
    expires_on TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
    account_code TEXT NOT NULL REFERENCES accounts(code),
    shift_id TEXT REFERENCES pos_shifts(id),
    entry_id TEXT REFERENCES entries(id),
    cancel_entry_id TEXT REFERENCES entries(id),
    -- what an expired voucher still held, taken into income through a draft entry (an admin's write-off)
    expire_entry_id TEXT REFERENCES entries(id),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX gift_vouchers_expire_entry ON gift_vouchers(expire_entry_id);
  CREATE INDEX gift_vouchers_cancel_entry ON gift_vouchers(cancel_entry_id);
  CREATE INDEX gift_vouchers_entry ON gift_vouchers(entry_id);
  CREATE INDEX gift_vouchers_shift ON gift_vouchers(shift_id);
  CREATE TABLE gift_voucher_moves (
    id TEXT PRIMARY KEY,
    voucher_id TEXT NOT NULL REFERENCES gift_vouchers(id),
    kind TEXT NOT NULL CHECK (kind IN ('sold', 'redeemed', 'restored', 'cancelled', 'returned', 'expired')),
    amount INTEGER NOT NULL,
    invoice_id TEXT REFERENCES invoices(id),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX gift_voucher_moves_voucher ON gift_voucher_moves(voucher_id);
  CREATE INDEX gift_voucher_moves_invoice ON gift_voucher_moves(invoice_id);
  CREATE TABLE pos_display_images (
    id TEXT PRIMARY KEY,
    mime TEXT NOT NULL,
    data TEXT NOT NULL,
    sort INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE pos_display_codes (
    till_id TEXT PRIMARY KEY REFERENCES pos_tills(id),
    code_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  -- a customer screen paired with a code gets a long random key of its own (kept as a hash): the code works once, for
  -- ten minutes, and the screen goes on with its key
  CREATE TABLE pos_display_keys (
    key_hash TEXT PRIMARY KEY,
    till_id TEXT NOT NULL REFERENCES pos_tills(id),
    created_at TEXT NOT NULL,
    seen_at TEXT
  );
  CREATE INDEX pos_display_keys_till ON pos_display_keys(till_id);
  ALTER TABLE pos_sales ADD COLUMN rounding INTEGER NOT NULL DEFAULT 0;
  -- what gift vouchers paid of a till sale (a return gives that share back onto a voucher, never as cash)
  ALTER TABLE pos_sales ADD COLUMN voucher_paid INTEGER NOT NULL DEFAULT 0;

  -- ===== 18 · GOLD =====
  -- 18 — gold and jewellery shops: pieces by weight and karat with their making charge, the day's gold board, old gold
  -- bought from customers and melted (kept by karat and weight beside the stock), and suppliers settled in gold
  CREATE TABLE gold_items (
    item_id TEXT PRIMARY KEY REFERENCES items(id),
    weight_mg INTEGER NOT NULL CHECK (weight_mg > 0),
    karat INTEGER NOT NULL CHECK (karat IN (18, 21, 22, 24)),
    making_kind TEXT NOT NULL CHECK (making_kind IN ('gram', 'piece')),
    making_amount INTEGER NOT NULL DEFAULT 0 CHECK (making_amount >= 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE gold_prices (
    id TEXT PRIMARY KEY,
    date TEXT NOT NULL,
    karat INTEGER NOT NULL CHECK (karat IN (18, 21, 22, 24)),
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    buy_per_gram INTEGER NOT NULL CHECK (buy_per_gram >= 0),
    sell_per_gram INTEGER NOT NULL CHECK (sell_per_gram >= 0),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (date, karat, currency)
  );
  CREATE TABLE gold_suppliers (
    party_id TEXT PRIMARY KEY REFERENCES parties(id),
    basis_karat INTEGER NOT NULL CHECK (basis_karat IN (21, 24)),
    updated_at TEXT NOT NULL
  );
  CREATE TABLE gold_docs (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('buy', 'melt', 'receipt', 'delivery')),
    number TEXT UNIQUE,
    date TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('draft', 'posted', 'cancelled')),
    party_id TEXT REFERENCES parties(id),
    customer_name TEXT,
    warehouse_id TEXT REFERENCES warehouses(id),
    cash_account TEXT REFERENCES accounts(code),
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    rate_x100 INTEGER NOT NULL CHECK (rate_x100 > 0),
    karat INTEGER CHECK (karat IS NULL OR karat IN (18, 21, 22, 24)),
    weight_mg INTEGER CHECK (weight_mg IS NULL OR weight_mg > 0),
    price_per_gram INTEGER CHECK (price_per_gram IS NULL OR price_per_gram >= 0),
    karat_out INTEGER CHECK (karat_out IS NULL OR karat_out IN (18, 21, 22, 24)),
    weight_out_mg INTEGER CHECK (weight_out_mg IS NULL OR weight_out_mg > 0),
    entry_id TEXT REFERENCES entries(id),
    notes TEXT,
    created_by TEXT NOT NULL,
    prepared_by_id TEXT REFERENCES users(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX gold_docs_entry ON gold_docs(entry_id);
  CREATE INDEX gold_docs_party ON gold_docs(party_id);
  CREATE INDEX gold_docs_kind ON gold_docs(kind, date);
  CREATE TABLE gold_doc_lines (
    doc_id TEXT NOT NULL REFERENCES gold_docs(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    item_id TEXT NOT NULL REFERENCES items(id),
    making INTEGER NOT NULL DEFAULT 0 CHECK (making >= 0),
    PRIMARY KEY (doc_id, seq)
  );
  CREATE INDEX gold_doc_lines_item ON gold_doc_lines(item_id);
  CREATE TABLE gold_scrap_moves (
    id TEXT PRIMARY KEY,
    date TEXT NOT NULL,
    karat INTEGER NOT NULL CHECK (karat IN (18, 21, 22, 24)),
    weight_mg INTEGER NOT NULL,
    value INTEGER NOT NULL,
    source_type TEXT NOT NULL,
    source_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX gold_scrap_moves_karat ON gold_scrap_moves(karat, date);
  CREATE INDEX gold_scrap_moves_source ON gold_scrap_moves(source_id);
  CREATE TABLE gold_supplier_moves (
    id TEXT PRIMARY KEY,
    party_id TEXT NOT NULL REFERENCES parties(id),
    date TEXT NOT NULL,
    fine_mg INTEGER NOT NULL,
    value INTEGER NOT NULL,
    source_type TEXT NOT NULL,
    source_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX gold_supplier_moves_party ON gold_supplier_moves(party_id, date);
  CREATE INDEX gold_supplier_moves_source ON gold_supplier_moves(source_id);
  -- ===== 18 · WHOLESALE =====
  -- 18 — wholesale and distribution: the sales reps (each a user, with a van that is a warehouse of its own and a cash
  -- account for what they collect), their routes (shop customers by weekday, in visiting order), the visits made, the
  -- sales orders taken for a shop and delivered as a sale invoice, the van counts at the end of a day, the collections a
  -- rep takes (a receipt voucher into the rep's own cash account) and the handovers of that cash to the office
  CREATE TABLE ws_reps (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
    name TEXT NOT NULL,
    warehouse_id TEXT NOT NULL UNIQUE REFERENCES warehouses(id),
    load_warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
    cash_account TEXT NOT NULL REFERENCES accounts(code),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE ws_route_stops (
    id TEXT PRIMARY KEY,
    rep_id TEXT NOT NULL REFERENCES ws_reps(id),
    weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
    party_id TEXT NOT NULL REFERENCES parties(id),
    seq INTEGER NOT NULL CHECK (seq >= 0),
    UNIQUE (rep_id, weekday, party_id)
  );
  CREATE INDEX ws_route_stops_party ON ws_route_stops(party_id);
  CREATE TABLE ws_visits (
    id TEXT PRIMARY KEY,
    rep_id TEXT NOT NULL REFERENCES ws_reps(id),
    party_id TEXT NOT NULL REFERENCES parties(id),
    date TEXT NOT NULL,
    outcome TEXT NOT NULL CHECK (outcome IN ('order', 'no_order', 'closed', 'collected')),
    notes TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX ws_visits_rep ON ws_visits(rep_id, date);
  CREATE TABLE ws_orders (
    id TEXT PRIMARY KEY,
    number TEXT NOT NULL UNIQUE,
    rep_id TEXT REFERENCES ws_reps(id),
    party_id TEXT NOT NULL REFERENCES parties(id),
    date TEXT NOT NULL,
    warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    rate_x100 INTEGER NOT NULL CHECK (rate_x100 > 0),
    status TEXT NOT NULL CHECK (status IN ('draft', 'approved', 'delivered', 'cancelled')),
    total INTEGER NOT NULL CHECK (total >= 0),
    limit_check TEXT CHECK (limit_check IS NULL OR limit_check IN ('ok', 'warn', 'override')),
    override_by TEXT,
    override_reason TEXT,
    approved_by TEXT,
    approved_at TEXT,
    invoice_id TEXT REFERENCES invoices(id),
    notes TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX ws_orders_invoice ON ws_orders(invoice_id);
  CREATE INDEX ws_orders_party ON ws_orders(party_id, date);
  CREATE INDEX ws_orders_rep ON ws_orders(rep_id, date);
  CREATE TABLE ws_order_lines (
    order_id TEXT NOT NULL REFERENCES ws_orders(id),
    line_no INTEGER NOT NULL,
    item_id TEXT NOT NULL REFERENCES items(id),
    qty_milli INTEGER NOT NULL CHECK (qty_milli > 0),
    unit TEXT,
    unit_qty_milli INTEGER,
    unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
    amount INTEGER NOT NULL CHECK (amount >= 0),
    PRIMARY KEY (order_id, line_no)
  );
  CREATE TABLE ws_van_counts (
    id TEXT PRIMARY KEY,
    rep_id TEXT NOT NULL REFERENCES ws_reps(id),
    date TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('open', 'closed')),
    adjustment_id TEXT REFERENCES stock_adjustments(id),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    closed_by TEXT,
    closed_at TEXT,
    UNIQUE (rep_id, date)
  );
  CREATE TABLE ws_van_count_lines (
    count_id TEXT NOT NULL REFERENCES ws_van_counts(id),
    item_id TEXT NOT NULL REFERENCES items(id),
    expected_milli INTEGER NOT NULL,
    counted_milli INTEGER NOT NULL CHECK (counted_milli >= 0),
    PRIMARY KEY (count_id, item_id)
  );
  CREATE TABLE ws_handovers (
    id TEXT PRIMARY KEY,
    number TEXT NOT NULL UNIQUE,
    rep_id TEXT NOT NULL REFERENCES ws_reps(id),
    date TEXT NOT NULL,
    to_account TEXT NOT NULL REFERENCES accounts(code),
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    rate_x100 INTEGER NOT NULL CHECK (rate_x100 > 0),
    amount INTEGER NOT NULL CHECK (amount > 0),
    entry_id TEXT REFERENCES entries(id),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX ws_handovers_entry ON ws_handovers(entry_id);
  CREATE INDEX ws_handovers_rep ON ws_handovers(rep_id);
  CREATE TABLE ws_collections (
    id TEXT PRIMARY KEY,
    number TEXT NOT NULL UNIQUE,
    rep_id TEXT NOT NULL REFERENCES ws_reps(id),
    party_id TEXT NOT NULL REFERENCES parties(id),
    date TEXT NOT NULL,
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    rate_x100 INTEGER NOT NULL CHECK (rate_x100 > 0),
    amount INTEGER NOT NULL CHECK (amount > 0),
    entry_id TEXT REFERENCES entries(id),
    handover_id TEXT REFERENCES ws_handovers(id),
    notes TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX ws_collections_rep ON ws_collections(rep_id, date);
  CREATE INDEX ws_collections_entry ON ws_collections(entry_id);
  CREATE INDEX ws_collections_handover ON ws_collections(handover_id);
  -- ===== 18 · MARKET EXTRAS =====
  -- 18 — market extras: delivery orders taken by phone or WhatsApp (drivers, the order and its lines, the cash a driver
  -- hands over), the WhatsApp reminders sent to customers who owe, the price checker screens near the shelves (a device
  -- token, kept as its hash), and the suppliers who deliver every day (their usual items and each day's receipt).
  CREATE TABLE delivery_drivers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    phone TEXT,
    user_id TEXT REFERENCES users(id),
    cash_account TEXT REFERENCES accounts(code),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE delivery_orders (
    id TEXT PRIMARY KEY,
    number TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL CHECK (status IN ('new', 'preparing', 'out', 'delivered', 'cancelled')),
    party_id TEXT REFERENCES parties(id),
    customer_name TEXT NOT NULL,
    phone TEXT,
    address TEXT NOT NULL,
    area TEXT,
    notes TEXT,
    lang TEXT CHECK (lang IS NULL OR lang IN ('ar', 'en', 'ku')),
    warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
    payment TEXT NOT NULL CHECK (payment IN ('cod', 'account')),
    fee INTEGER NOT NULL DEFAULT 0 CHECK (fee >= 0),
    driver_id TEXT REFERENCES delivery_drivers(id),
    invoice_id TEXT REFERENCES invoices(id),
    cancel_reason TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    out_at TEXT,
    delivered_at TEXT
  );
  CREATE INDEX delivery_orders_invoice ON delivery_orders(invoice_id);
  CREATE INDEX delivery_orders_driver ON delivery_orders(driver_id);
  CREATE INDEX delivery_orders_party ON delivery_orders(party_id);
  CREATE INDEX delivery_orders_status ON delivery_orders(status, created_at);
  CREATE TABLE delivery_order_lines (
    order_id TEXT NOT NULL REFERENCES delivery_orders(id) ON DELETE CASCADE,
    line_no INTEGER NOT NULL,
    item_id TEXT NOT NULL REFERENCES items(id),
    qty_milli INTEGER NOT NULL CHECK (qty_milli > 0),
    unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
    unit TEXT,
    unit_qty_milli INTEGER CHECK (unit_qty_milli IS NULL OR unit_qty_milli > 0),
    PRIMARY KEY (order_id, line_no)
  );
  CREATE TABLE delivery_handovers (
    id TEXT PRIMARY KEY,
    driver_id TEXT NOT NULL REFERENCES delivery_drivers(id),
    entry_id TEXT NOT NULL REFERENCES entries(id),
    amount INTEGER NOT NULL CHECK (amount > 0),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX delivery_handovers_entry ON delivery_handovers(entry_id);
  CREATE INDEX delivery_handovers_driver ON delivery_handovers(driver_id, created_at);
  CREATE TABLE party_reminders (
    id TEXT PRIMARY KEY,
    party_id TEXT NOT NULL REFERENCES parties(id),
    amount INTEGER NOT NULL,
    currency TEXT NOT NULL CHECK (currency IN ('IQD', 'USD')),
    days INTEGER NOT NULL CHECK (days >= 0),
    lang TEXT NOT NULL CHECK (lang IN ('ar', 'en', 'ku')),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX party_reminders_party ON party_reminders(party_id, created_at);
  CREATE TABLE price_checker_devices (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    warehouse_id TEXT REFERENCES warehouses(id),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_seen_at TEXT,
    revoked_at TEXT
  );
  CREATE TABLE daily_supplier_items (
    party_id TEXT NOT NULL REFERENCES parties(id),
    item_id TEXT NOT NULL REFERENCES items(id),
    sort INTEGER NOT NULL DEFAULT 0,
    unit_cost INTEGER CHECK (unit_cost IS NULL OR unit_cost >= 0),
    PRIMARY KEY (party_id, item_id)
  );
  CREATE TABLE daily_receipts (
    id TEXT PRIMARY KEY,
    party_id TEXT NOT NULL REFERENCES parties(id),
    date TEXT NOT NULL,
    warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
    purchase_id TEXT REFERENCES invoices(id),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX daily_receipts_party ON daily_receipts(party_id, date);
  CREATE TABLE daily_receipt_lines (
    receipt_id TEXT NOT NULL REFERENCES daily_receipts(id) ON DELETE CASCADE,
    item_id TEXT NOT NULL REFERENCES items(id),
    received_milli INTEGER NOT NULL CHECK (received_milli >= 0),
    returned_milli INTEGER NOT NULL CHECK (returned_milli >= 0),
    unit_cost INTEGER NOT NULL CHECK (unit_cost >= 0),
    PRIMARY KEY (receipt_id, item_id)
  );
  CREATE TABLE daily_receipt_returns (
    receipt_id TEXT NOT NULL REFERENCES daily_receipts(id) ON DELETE CASCADE,
    return_id TEXT NOT NULL REFERENCES invoices(id),
    PRIMARY KEY (receipt_id, return_id)
  );
  -- ===== 18 · CLOTHING =====
  -- 18 — clothing and shoes: the shop's colours, its models (one design, with the sizes it comes in), and which item is
  -- which size and colour of which model. A variant is a real item (its stock, price, barcode and lines are the item's),
  -- color_id '' is a model without colours.
  CREATE TABLE cl_colors (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name_ar TEXT NOT NULL,
    name_en TEXT NOT NULL,
    name_ku TEXT NOT NULL,
    hex TEXT,
    sort INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE cl_models (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name_ar TEXT NOT NULL,
    name_en TEXT NOT NULL,
    name_ku TEXT NOT NULL,
    sizes TEXT NOT NULL,
    season TEXT,
    category_id TEXT REFERENCES item_categories(id),
    brand_id TEXT REFERENCES brands(id),
    unit TEXT NOT NULL,
    sale_price INTEGER NOT NULL DEFAULT 0 CHECK (sale_price >= 0),
    sale_currency TEXT NOT NULL CHECK (sale_currency IN ('IQD', 'USD')),
    purchase_price INTEGER CHECK (purchase_price IS NULL OR purchase_price >= 0),
    purchase_currency TEXT CHECK (purchase_currency IS NULL OR purchase_currency IN ('IQD', 'USD')),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX cl_models_category ON cl_models(category_id);
  CREATE INDEX cl_models_season ON cl_models(season);
  CREATE TABLE cl_variants (
    item_id TEXT PRIMARY KEY REFERENCES items(id),
    model_id TEXT NOT NULL REFERENCES cl_models(id),
    size TEXT NOT NULL,
    color_id TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    UNIQUE (model_id, size, color_id)
  );
  `;

// 19 — what the reviews of 2.0 added after version 18 was first built (a company file opened once by that build is at
// 18 already, so these come as a version of their own): the supervisor approvals as they are now (till_approvals:
// bound to the cashier, the subject, the amount and its currency, and for a refund its lines; one asked from the office
// has no shift; pos_approvals of version 18 stays, empty and unused), the counts of wrong PINs, the shift that paid a
// cash refund, the items' price history, the voucher a returned share stands for, and the taking back of a wholesale
// collection or handover.
//
// Builds made while the reviews were going on left some files at 18 with part of this already there (their version 18
// had these tables and columns). So 19 never stops on what is there: its tables and indexes are made IF NOT EXISTS,
// and its columns (V19_COLUMNS) are added one by one, each only when the table lacks it (addMissingColumns).
const V19 =
  `
  -- ===== 19 · TILL RULES =====
  CREATE TABLE IF NOT EXISTS till_approvals (
    id TEXT PRIMARY KEY,
    -- the shift it was given at; none: given at the office for a refund (the invoice screens)
    shift_id TEXT REFERENCES pos_shifts(id),
    action TEXT NOT NULL,
    approver TEXT NOT NULL,
    approver_id TEXT,
    cashier TEXT NOT NULL,
    -- who asked (the user's id with sign-in on) and what exactly was approved: the invoice (a refund), the customer
    -- (credit over the limit), the item and unit (a lower price), a kept sale's reference, or the rate (dollars);
    -- the lowest price, the largest discount or the largest total; its currency; for a discount the basket it was
    -- given on (gross); and for a return its scope: the lines and quantities that may come back (JSON; none = the whole invoice)
    cashier_id TEXT,
    subject TEXT,
    amount INTEGER,
    currency TEXT,
    gross INTEGER,
    scope TEXT,
    detail TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT
  );
  CREATE INDEX IF NOT EXISTS till_approvals_shift ON till_approvals(shift_id);
  -- wrong supervisor PINs, counted per cashier (per till with sign-in off) and for the whole company ('all'): kept
  -- here so a restart or a second server process does not start the count again
  CREATE TABLE IF NOT EXISTS pos_pin_tries (
    k TEXT PRIMARY KEY,
    n INTEGER NOT NULL DEFAULT 0,
    since TEXT NOT NULL,
    locked_until TEXT,
    day_on TEXT,
    day_n INTEGER NOT NULL DEFAULT 0
  );
  -- the shift whose drawer paid a cash refund (a return at the till, an exchange): counted in that shift alone
  CREATE TABLE IF NOT EXISTS pos_shift_refunds (
    invoice_id TEXT PRIMARY KEY REFERENCES invoices(id),
    shift_id TEXT NOT NULL REFERENCES pos_shifts(id),
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS pos_shift_refunds_shift ON pos_shift_refunds(shift_id);
  -- an item's sale prices over time, per unit ('' = the item's own unit): written at every change (the first change
  -- also keeps the price before it). A sale a till kept while cut off, at a price that was the list price since its
  -- shift opened, is told from one below the price list
  CREATE TABLE IF NOT EXISTS item_price_history (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES items(id),
    unit TEXT NOT NULL DEFAULT '',
    price INTEGER NOT NULL,
    currency TEXT NOT NULL,
    changed_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS item_price_history_item ON item_price_history(item_id, unit, changed_at);
  `;

// 20 — product lookup (2.0): what the open product databases (Open Food Facts and its sister projects) answered for a
// barcode, kept a while so the same code is not asked twice (a "not found" too), and where an item's picture came
// from when it came from one of them: the source, its licence and the product's page, for the credit the licence
// asks for wherever the picture is shown. Nothing here is the company's own records: both tables can be emptied.
const V20 =
  `
  -- ===== 20 · PRODUCT LOOKUP =====
  CREATE TABLE IF NOT EXISTS product_lookups (
    barcode TEXT PRIMARY KEY,
    found INTEGER NOT NULL DEFAULT 0 CHECK (found IN (0, 1)),
    source TEXT,
    name TEXT,
    name_ar TEXT,
    name_en TEXT,
    name_ku TEXT,
    brand TEXT,
    quantity TEXT,
    image_url TEXT,
    image_small_url TEXT,
    page_url TEXT,
    looked_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS product_lookups_when ON product_lookups(looked_at);
  CREATE TABLE IF NOT EXISTS item_image_sources (
    item_id TEXT PRIMARY KEY REFERENCES items(id),
    source TEXT NOT NULL,
    licence TEXT NOT NULL,
    url TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  `;

/** A column a version adds to a table that is already there: added only when the table lacks it. */
interface AddedColumn { table: string; column: string; definition: string }

// The columns of 19, in this order (the order they stand in on a new file and on a server database):
// - gift_voucher_moves.for_voucher_id: a share given back by a return: the voucher of the sale it stands for (itself,
//   or the one a new voucher replaces)
// - ws_handovers and ws_collections: taken back by the office: its receipt deleted (not in the books yet) or reversed
//   (cancel_entry_id)
const V19_COLUMNS: readonly AddedColumn[] = [
  { table: 'gift_voucher_moves', column: 'for_voucher_id', definition: 'TEXT' },
  { table: 'ws_handovers', column: 'cancelled_at', definition: 'TEXT' },
  { table: 'ws_handovers', column: 'cancel_entry_id', definition: 'TEXT REFERENCES entries(id)' },
  { table: 'ws_collections', column: 'cancelled_at', definition: 'TEXT' },
  { table: 'ws_collections', column: 'cancel_entry_id', definition: 'TEXT REFERENCES entries(id)' }
];

function addMissingColumns(db: Db, columns: readonly AddedColumn[]): void {
  for (const c of columns) {
    const has = (db.prepare(`PRAGMA table_info(${c.table})`).all() as { name: string }[]).some((x) => x.name === c.column);
    if (!has) db.exec(`ALTER TABLE ${c.table} ADD COLUMN ${c.column} ${c.definition}`);
  }
}

/**
 * What a company file needs beside a version's SQL (SQLite only; a server database has its own steps): for 19, its
 * columns, and version 18's approvals table back as version 18 made it. Some builds made while 2.0 was reviewed gave
 * that table more columns; it is unused from 19 on (till_approvals took its place) and was only ever a two-minute
 * approval, so it is made again, empty.
 */
function finishV19(db: Db): void {
  addMissingColumns(db, V19_COLUMNS);
  const approvals = (db.prepare('PRAGMA table_info(pos_approvals)').all() as { name: string }[]).map((x) => x.name);
  if (approvals.includes('cashier_id') || approvals.includes('subject')) {
    const made = /CREATE TABLE pos_approvals \([\s\S]*?\n {2}\);\n(?: {2}CREATE INDEX [^\n]*ON pos_approvals[^\n]*\n)*/.exec(V18);
    if (!made) throw new Error('version 18 has no pos_approvals');
    db.exec('DROP TABLE pos_approvals');
    db.exec(made[0]);
  }
}

/**
 * Version 21 (2.0.0): indexes a big company needs (bench/big-company.ts: 100,000 items, a year of sales). Stock is
 * summed from an index that holds each move's quantity and value. A barcode
 * was found by reading every item: the only index on it is the unique one for barcodes that are there, which a lookup
 * by "barcode = ?" may not use (the value asked for could be empty). And whether a customer or supplier is used
 * anywhere read whole tables that had no index on their party. On a MariaDB or MySQL server the barcode has a unique
 * key and each party column is a foreign key, indexed there already: a server gets the stock index only.
 */
const V21 =
  `
  -- ===== 21 · INDEXES FOR BIG COMPANIES =====
  CREATE INDEX IF NOT EXISTS items_barcode_find ON items(barcode);
  -- an item's stock and its value, now or on a day, from the index alone (the till's item list, the items page, low stock)
  CREATE INDEX IF NOT EXISTS stock_moves_stock ON stock_moves(item_id, warehouse_id, date, qty_milli, value);
  -- approved entries of a period (the home page's profit, the reports): the status alone said too little
  CREATE INDEX IF NOT EXISTS entries_status_date ON entries(status, date);
  CREATE INDEX IF NOT EXISTS invoices_party ON invoices(party_id);
  -- a till shift's cash: what was posted to its safe while it was open (each sale, at every sale)
  CREATE INDEX IF NOT EXISTS invoices_cash_posted ON invoices(cash_account, posted_at);
  CREATE INDEX IF NOT EXISTS invoices_cash_cancelled ON invoices(cash_account, cancelled_at);
  CREATE INDEX IF NOT EXISTS quotes_party ON quotes(party_id);
  CREATE INDEX IF NOT EXISTS deals_party ON deals(party_id);
  CREATE INDEX IF NOT EXISTS purchase_orders_party ON purchase_orders(party_id);
  CREATE INDEX IF NOT EXISTS cheques_party ON cheques(party_id);
  CREATE INDEX IF NOT EXISTS re_deposits_party ON re_deposits(party_id);
  CREATE INDEX IF NOT EXISTS serials_party ON serials(party_id);
  CREATE INDEX IF NOT EXISTS serials_from_party ON serials(from_party_id);
`;

/**
 * Version 22 (2.0.0): an item an admin removed (items.ts removeItem). An item that has moved or is named on documents
 * can't be deleted; removed, it is hidden wherever new work is done (the item list, the pickers, the till, a scan, the
 * price checker) and stays in every old document, report, statement and stock card, until an admin restores it.
 * Not the same as "inactive", which whoever keeps the items switches and the item list still shows.
 */
const V22 =
  `
  -- ===== 22 · REMOVED ITEMS =====
  ALTER TABLE items ADD COLUMN removed_at TEXT;
  ALTER TABLE items ADD COLUMN removed_by TEXT;
`;

/**
 * Version 23 (2.1): restaurants and cafés (restaurant.ts). The dining room's areas (a family section among them) and
 * tables; orders (a table's tab, one to take away or to deliver) and their lines, each with its kitchen ticket once
 * sent and its cancelling by a supervisor; and what each till sale paid of which line, so an order is paid in parts.
 */
const V23 =
  `
  -- ===== 23 · RESTAURANTS AND CAFÉS =====
  CREATE TABLE IF NOT EXISTS rs_areas (
    id TEXT PRIMARY KEY,
    name_ar TEXT NOT NULL,
    name_en TEXT NOT NULL,
    name_ku TEXT NOT NULL,
    family INTEGER NOT NULL DEFAULT 0 CHECK (family IN (0, 1)),
    sort INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS rs_tables (
    id TEXT PRIMARY KEY,
    area_id TEXT NOT NULL REFERENCES rs_areas(id),
    name TEXT NOT NULL,
    seats INTEGER NOT NULL DEFAULT 4 CHECK (seats >= 1),
    sort INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (area_id, name)
  );
  CREATE TABLE IF NOT EXISTS rs_orders (
    id TEXT PRIMARY KEY,
    number TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL CHECK (kind IN ('table', 'takeaway', 'delivery')),
    table_id TEXT REFERENCES rs_tables(id),
    guests INTEGER CHECK (guests IS NULL OR guests >= 1),
    party_id TEXT REFERENCES parties(id),
    phone TEXT,
    address TEXT,
    notes TEXT,
    status TEXT NOT NULL CHECK (status IN ('open', 'closed', 'cancelled')),
    warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
    tickets INTEGER NOT NULL DEFAULT 0,
    bill_printed_at TEXT,
    opened_by TEXT NOT NULL,
    opened_by_id TEXT,
    opened_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    closed_at TEXT,
    closed_by TEXT,
    cancel_reason TEXT
  );
  CREATE INDEX IF NOT EXISTS rs_orders_status ON rs_orders(status, opened_at);
  CREATE INDEX IF NOT EXISTS rs_orders_table ON rs_orders(table_id, status);
  CREATE TABLE IF NOT EXISTS rs_order_lines (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES rs_orders(id),
    line_no INTEGER NOT NULL,
    item_id TEXT NOT NULL REFERENCES items(id),
    qty_milli INTEGER NOT NULL CHECK (qty_milli > 0),
    unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
    note TEXT,
    ticket INTEGER,
    sent_at TEXT,
    voided_at TEXT,
    voided_by TEXT,
    void_reason TEXT,
    added_by TEXT NOT NULL,
    added_at TEXT NOT NULL,
    station TEXT CHECK (station IS NULL OR station IN ('kitchen', 'grill', 'bar')),
    ready_at TEXT,
    ready_by TEXT,
    served_at TEXT,
    UNIQUE (order_id, line_no)
  );
  CREATE INDEX IF NOT EXISTS rs_order_lines_item ON rs_order_lines(item_id);
  -- the kitchen screen reads the last hours' tickets only
  CREATE INDEX IF NOT EXISTS rs_order_lines_sent ON rs_order_lines(sent_at);
  -- which station cooks a category's dishes (none here: the kitchen)
  CREATE TABLE IF NOT EXISTS rs_category_stations (
    category_id TEXT PRIMARY KEY REFERENCES item_categories(id),
    station TEXT NOT NULL CHECK (station IN ('kitchen', 'grill', 'bar')),
    updated_at TEXT NOT NULL
  );
  -- a dish's recipe: what one of it takes of each ingredient (an item kept in stock), in the ingredient's own unit
  CREATE TABLE IF NOT EXISTS item_recipes (
    item_id TEXT NOT NULL REFERENCES items(id),
    ingredient_id TEXT NOT NULL REFERENCES items(id),
    qty_milli INTEGER NOT NULL CHECK (qty_milli > 0),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (item_id, ingredient_id)
  );
  CREATE INDEX IF NOT EXISTS item_recipes_ingredient ON item_recipes(ingredient_id);
  -- what a posted sale took of each ingredient for a line of a dish (given back if the sale is cancelled)
  CREATE TABLE IF NOT EXISTS invoice_recipe_moves (
    invoice_id TEXT NOT NULL REFERENCES invoices(id),
    line_no INTEGER NOT NULL,
    item_id TEXT NOT NULL REFERENCES items(id),
    qty_milli INTEGER NOT NULL CHECK (qty_milli > 0),
    value INTEGER NOT NULL CHECK (value >= 0),
    PRIMARY KEY (invoice_id, line_no, item_id)
  );
  CREATE TABLE IF NOT EXISTS rs_paid (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES rs_orders(id),
    line_id TEXT NOT NULL REFERENCES rs_order_lines(id),
    invoice_id TEXT NOT NULL REFERENCES invoices(id),
    qty_milli INTEGER NOT NULL CHECK (qty_milli > 0),
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS rs_paid_order ON rs_paid(order_id);
  CREATE INDEX IF NOT EXISTS rs_paid_invoice ON rs_paid(invoice_id);
  -- each kitchen ticket on its way to a printer: which PC holds it and until when, and when it was printed
  CREATE TABLE IF NOT EXISTS rs_prints (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES rs_orders(id),
    ticket INTEGER NOT NULL,
    station TEXT NOT NULL CHECK (station IN ('kitchen', 'grill', 'bar')),
    type TEXT NOT NULL CHECK (type IN ('order', 'cancel')),
    line_ids TEXT NOT NULL,
    reason TEXT,
    sent_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    held_by TEXT,
    held_until TEXT,
    printed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS rs_prints_waiting ON rs_prints(printed_at, created_at);
  CREATE INDEX IF NOT EXISTS rs_prints_order ON rs_prints(order_id);
  -- a count by shelves: the item's stock changed between two shelves, so it is counted again before the count is finished
  ALTER TABLE stock_count_lines ADD COLUMN recount INTEGER NOT NULL DEFAULT 0 CHECK (recount IN (0, 1));
`;

/**
 * Version 24 (2.1): medicine warehouses: a batch put on hold (batches.ts), a customer's licence (medicine-rules.ts), and
 * in the register of controlled medicines the prescription's tick and a licensed buyer. And the lookups that read whole
 * tables in a company file: a till shift's totals, and the invoice a voucher belongs to. Empty columns and indexes only.
 */
const V24 =
  `
  -- ===== 24 · MEDICINE WAREHOUSES, AND INDEXES =====
  -- a batch on hold (a recall, a question about quality): when, by whom and why; NULL: not held
  ALTER TABLE item_batches ADD COLUMN held_at TEXT;
  ALTER TABLE item_batches ADD COLUMN held_by TEXT;
  ALTER TABLE item_batches ADD COLUMN hold_reason TEXT;
  -- a customer's licence as the company typed it: its number and its last day (NULL: none recorded)
  ALTER TABLE parties ADD COLUMN licence_no TEXT;
  ALTER TABLE parties ADD COLUMN licence_expiry TEXT;
  -- controlled medicines: the prescription was seen; the buyer's licence number as it was at the sale
  ALTER TABLE pharma_controlled_log ADD COLUMN rx_seen INTEGER NOT NULL DEFAULT 0 CHECK (rx_seen IN (0, 1));
  ALTER TABLE pharma_controlled_log ADD COLUMN party_licence TEXT;
  -- a till shift's totals: the documents approved while it was open (pos.ts cashMovesOf)
  CREATE INDEX IF NOT EXISTS entries_status_approved ON entries(status, approved_at);
  -- the shifts of one safe by when they opened (pos.ts inShiftWindow); a server has the safe's foreign key index
  CREATE INDEX IF NOT EXISTS pos_shifts_cash_opened ON pos_shifts(cash_account, opened_at);
  -- which invoice a voucher belongs to (journal.ts listEntries); a server has both through its foreign keys
  CREATE INDEX IF NOT EXISTS invoices_entry ON invoices(entry_id);
  CREATE INDEX IF NOT EXISTS invoices_cancel_entry ON invoices(cancel_entry_id);
`;

/** SQLite-only work of a version, after its SQL and before its rows, in the same transaction (by the version's SQL). */
const SQLITE_FINISH: ReadonlyMap<string, (db: Db) => void> = new Map([[V19, finishV19]]);

const MIGRATIONS: Migration[] = [
  { sql: V1 }, { sql: V2, rebuild: true }, { sql: V3, rebuild: true }, { sql: V4 }, { sql: V5, rebuild: true },
  { sql: V6, mysql: 'tables' }, { sql: V7, mysql: 'tables' }, { sql: V8, mysql: 'tables' }, { sql: V9, mysql: 'tables' },
  { sql: V10, mysql: { tables: true, steps: () => V10_MYSQL_STEPS } },
  { sql: V11, mysql: { tables: true, steps: () => V11_MYSQL_STEPS }, data: (db) => { movePartBrands(db); movePartReorder(db); } },
  { sql: V12, mysql: { tables: true, steps: () => V12_MYSQL_STEPS } },
  { sql: V13, mysql: { tables: true, steps: () => V13_MYSQL_STEPS } },
  { sql: V14, mysql: { tables: true, steps: () => V14_MYSQL_STEPS } },
  { sql: V15, mysql: { tables: true, steps: () => V15_MYSQL_STEPS } },
  { sql: V16, mysql: { tables: true, steps: () => V16_MYSQL_STEPS } },
  { sql: V17, mysql: { tables: true, steps: () => V17_MYSQL_STEPS } },
  { sql: V18, mysql: { tables: true, steps: () => V18_MYSQL_STEPS } },
  { sql: V19, mysql: { tables: true, steps: () => V19_MYSQL_STEPS }, data: keepFeatureAccounts },
  { sql: V20, mysql: 'tables' },
  // on a server the barcode and party columns are indexed already: the stock, entry and till cash indexes only
  { sql: V21, mysql: { tables: true, steps: () => V21_MYSQL_STEPS } },
  // an item an admin removed: hidden from new work, kept in the books
  { sql: V22, mysql: { tables: true, steps: () => V22_MYSQL_STEPS } },
  // 2.1: restaurants and cafés, and recipes
  { sql: V23, mysql: { tables: true, steps: () => V23_MYSQL_STEPS } },
  // 2.1: medicine warehouses (a batch on hold, a customer's licence, the controlled register) and three lookups
  { sql: V24, mysql: { tables: true, steps: () => V24_MYSQL_STEPS } }
];

/** Server databases began at this version: its schema is in schema-mysql.ts (tables and triggers without `since`). */
const MYSQL_BASE_VERSION = 5;

/** The schema version this build writes. */
export const SCHEMA_VERSION = MIGRATIONS.length;

/**
 * How much of the company file this connection keeps in memory, in KB (SQLite's own default is 2 MB). A big company's
 * lists, reports and the till's shift totals read the same pages again and again; with 2 MB each of those reads went
 * back to Windows for them (bench: 100,000 sales, the customers' balances took five times as long). It is memory only,
 * used as pages are read and never more than the file: what is written, and when it reaches the disk, is unchanged.
 */
export const PAGE_CACHE_KB = 131_072;

export function openDatabase(file: string, options: { now?: () => Date } = {}): Db {
  if (file !== ':memory:') refuseNewerFile(file);
  const db: Db = new DatabaseSync(file);
  let copy: { target: string; version: number } | null = null;
  try {
    db.exec('PRAGMA foreign_keys = ON');
    if (file !== ':memory:') {
      // WAL + FULL sync: a committed voucher survives a power cut (generator switch-over).
      db.exec('PRAGMA journal_mode = WAL');
      db.exec('PRAGMA synchronous = FULL');
      db.exec(`PRAGMA cache_size = -${PAGE_CACHE_KB}`);
      copy = copyBeforeUpdate(db, file, options.now?.() ?? new Date());
    }
    migrate(db);
    try {
      fillDatabase(db);
    } catch (error) {
      throw fillFailed(error);
    }
    // from here on (the file is at this version's schema): statements are compiled once, changes are followed (db-track.ts)
    trackConnection(db);
  } catch (error) {
    // The update did not go through. A copy is only worth keeping once something was updated: when the file is still
    // at the version it was copied at (the failed version was rolled back whole), this try's copy goes, so tries that
    // fail again and again never fill the folder and never push out an older copy (the one from before 2.0).
    if (copy) {
      try {
        if (schemaVersion(db) === copy.version) unlinkSync(copy.target);
      } catch { /* it stays: harmless */ }
    }
    db.close();
    throw error;
  }
  // only after the update worked are older copies let go
  if (copy) pruneUpdateCopies(file);
  return db;
}

/** How many copies made before a schema update are kept next to each company file (the newest). */
export const UPDATE_COPIES_KEPT = 3;

/** The copies made before a schema update of `file`, newest first (their names sort by time). */
export function updateCopies(file: string): string[] {
  const dir = dirname(file);
  const pattern = updateCopyName(file);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.filter((n) => pattern.test(n)).sort((a, b) => updateCopyStamp(b, pattern).localeCompare(updateCopyStamp(a, pattern)) || b.localeCompare(a)).map((n) => join(dir, n));
}

/** <company file name>-before-update-v<old version>-<YYYYMMDD-HHMMSS>[-n].sqlite, beside the company file. */
function updateCopyName(file: string): RegExp {
  const stem = basename(file).replace(/\.sqlite$/i, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${stem}-before-update-v(\\d{1,4})-(\\d{8}-\\d{6})(?:-\\d{1,3})?\\.sqlite$`);
}

function updateCopyStamp(name: string, pattern: RegExp): string {
  return pattern.exec(name)?.[2] ?? '';
}

/**
 * Before this version changes the schema of an existing company file, a consistent copy of it as it is (SQLite's
 * VACUUM INTO, so work still in the write-ahead log is in it) goes beside it, and once the update has worked only the
 * newest UPDATE_COPIES_KEPT are kept (a try that fails removes nothing but its own copy: openDatabase). A new file (no schema yet) and a file already up to date are left alone. When the copy
 * can't be made (a full disk) the schema is not changed: the file opens on a later try, never updated without a copy.
 * That failure is its own error (update_copy_failed), so the app never takes the file for a damaged one. A file SQLite
 * can't read through while copying it is a damaged one, and stays that: more room on the disk would not help it.
 */
function copyBeforeUpdate(db: Db, file: string, now: Date): { target: string; version: number } | null {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_version'").get()) return null;
  const version = schemaVersion(db);
  if (version === 0 || version >= MIGRATIONS.length) return null;
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  const stem = `${basename(file).replace(/\.sqlite$/i, '')}-before-update-v${version}-${stamp}`;
  let target = join(dirname(file), `${stem}.sqlite`);
  for (let i = 2; existsSync(target); i += 1) target = join(dirname(file), `${stem}-${i}.sqlite`);
  const part = `${target}.part`;
  try {
    rmSync(part, { force: true });
    db.exec(`VACUUM INTO '${part.replace(/'/g, "''")}'`);
    renameSync(part, target);
  } catch (error) {
    // a part left in the way (even a folder) must not hide why the copy failed
    try { rmSync(part, { force: true }); } catch { /* left for next time */ }
    const reason = reasonOf(error);
    if (isDamage(error)) throw error;
    // the file itself is fine: it is not damaged, there was only no room (or no access) for its copy
    throw new AppError(507, 'update_copy_failed', { reason: reason.slice(0, 300) });
  }
  return { target, version };
}

/** Only this company file's own copies are ever removed, the oldest first, and only once an update has worked. */
function pruneUpdateCopies(file: string): void {
  for (const old of updateCopies(file).slice(UPDATE_COPIES_KEPT)) {
    try {
      unlinkSync(old);
    } catch { /* a copy in use stays until next time */ }
  }
}

/** Brings any database (a file, or the in-browser demo) to the current schema and fills in the defaults. */
export function initDatabase(db: Db): void {
  migrate(db);
  fillDatabase(db);
}

/** What every start fills in once the schema is current: each step in a transaction of its own, safe to run again. */
function fillDatabase(db: Db): void {
  ensureDefaults(db);
  refoldSearchKeys(db);
  fillImageHashes(db);
}

/** The search fold the saved keys were made with (2: from 2.0.2, ه/ە/ھ as one letter and Eastern digits as Western). */
export const SEARCH_FOLD_VERSION = '2';

/**
 * Makes the search keys saved with an older fold again, once: brand name keys (brandKey) and medicines' generic keys
 * (normalizeForSearch), so that a brand or a generic name saved before 2.0.2 is still found by what is typed now. A brand
 * whose new key another brand already has keeps its own key (two brands are never merged, and the unique key never fails).
 */
export function refoldSearchKeys(db: Db): void {
  const done = db.prepare('SELECT value FROM settings WHERE "key" = ?').get('search_fold') as { value: string } | undefined;
  if (done?.value === SEARCH_FOLD_VERSION) return;
  transaction(db, () => {
    const brands = db.prepare('SELECT id, name, name_key FROM brands ORDER BY created_at, id').all() as { id: string; name: string; name_key: string }[];
    const taken = new Set(brands.map((b) => b.name_key));
    const setBrand = db.prepare('UPDATE brands SET name_key = ? WHERE id = ?');
    for (const b of brands) {
      const key = brandKey(String(b.name));
      if (!key || key === b.name_key || taken.has(key)) continue;
      taken.delete(b.name_key);
      taken.add(key);
      setBrand.run(key, b.id);
    }
    const generics = db.prepare('SELECT item_id, generic_name, generic_key FROM pharma_details').all() as { item_id: string; generic_name: string; generic_key: string }[];
    const setGeneric = db.prepare('UPDATE pharma_details SET generic_key = ? WHERE item_id = ?');
    for (const g of generics) {
      const key = normalizeForSearch(String(g.generic_name ?? ''));
      if (key !== g.generic_key) setGeneric.run(key, g.item_id);
    }
    insertOrKeep(db, 'settings', ['key', 'value'], 'key').run('search_fold', SEARCH_FOLD_VERSION);
    db.prepare('UPDATE settings SET value = ? WHERE "key" = ?').run(SEARCH_FOLD_VERSION, 'search_fold');
  });
}

export function schemaVersion(db: Db): number {
  return (db.prepare('SELECT version FROM schema_version').get() as { version: number } | undefined)?.version ?? 0;
}

/**
 * Books a newer Qasa ERP has already upgraded (the Microsoft Store version can be a release behind the installer, and
 * both use the same data folder): this version doesn't know their tables or rules, so it changes nothing and says so.
 */
function refuseNewer(version: number, app = MIGRATIONS.length): void {
  if (version > app) throw new AppError(409, 'database_newer', { version, app });
}

/**
 * Looks at an existing company file read-only before it is opened for writing. Closing a writable connection would
 * checkpoint changes a newer version left in the write-ahead log (after a crash) into the file; a read-only one reads
 * them but never checkpoints, so refused books stay exactly as they were, -wal file included.
 */
function refuseNewerFile(file: string): void {
  let probe: DatabaseSync;
  try {
    probe = new DatabaseSync(file, { readOnly: true });
  } catch {
    return; // no file yet: a new company
  }
  try {
    if (probe.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_version'").get()) refuseNewer(schemaVersion(probe));
  } catch (error) {
    if (error instanceof AppError) throw error;
    // anything else (a damaged file, a lock): the normal open below decides, as it always did
  } finally {
    probe.close();
  }
}

/** What SQLite itself calls damage: a malformed image, or a file that is not a database. */
const DAMAGE = /malformed|not a database|disk image|corrupt/i;

/**
 * A part of the file the disk can't give back (a failing disk): SQLite's extended codes for a read that failed or came
 * short, a checksum that is wrong and a file system that is damaged. They all read "disk I/O error", as a write that
 * failed or a file held by another program does: those say nothing about the file, so only these codes count as damage.
 */
const UNREADABLE = new Set([266, 522, 8202, 8458]);

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const isDamage = (error: unknown): boolean => DAMAGE.test(reasonOf(error)) || UNREADABLE.has(Number((error as { errcode?: unknown } | null)?.errcode));

/**
 * A version that could not be applied to a company file. The file is as it was before that version (each runs in one
 * transaction), so it is not a damaged file and must never be set aside as one: update_failed says so, with the
 * version and the reason. What SQLite itself calls damage (a malformed image, not a database), and a part of the file
 * that the disk can't read, stay what they are.
 */
function updateFailed(error: unknown, version: number): unknown {
  if (error instanceof AppError) return error;
  const reason = reasonOf(error);
  if (isDamage(error)) return error;
  return new AppError(500, 'update_failed', { version, reason: reason.slice(0, 300) });
}

/**
 * A step after the versions (the defaults, the search keys, the pictures' hashes) that failed. It was rolled back
 * whole, so the books are as they were, and this is update_failed as well, whether or not the schema was updated in
 * this start: once the versions are in, the next try finds the file at this version, and the same failure (a full
 * disk, a file held by another program) must not be called damage then. "Try again" and "write to support" are the
 * honest answers to it; an empty company in the place of whole books is not. Only a table or a column missing from a
 * file at this version means that the file is not whole: that one stays a damaged file, with the way to a backup.
 */
function fillFailed(error: unknown): unknown {
  return /^no such (?:table|column)\b/i.test(reasonOf(error)) ? error : updateFailed(error, MIGRATIONS.length);
}

/** Applies pending migrations, optionally stopping at `target` (used by the upgrade test). */
export function migrate(db: Db, target = MIGRATIONS.length): void {
  if (isMysql(db)) return migrateMysql(db);
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
  if (!db.prepare('SELECT version FROM schema_version').get()) db.prepare('INSERT INTO schema_version (version) VALUES (0)').run();
  let version = schemaVersion(db);
  // (a target below the current version is what an older app would do: the upgrade test asks for that)
  refuseNewer(version, Math.min(target, MIGRATIONS.length));
  while (version < target) {
    const migration = MIGRATIONS[version]!;
    const next = version + 1;
    if (migration.rebuild) {
      // SQLite's documented way to change a table: foreign keys off, rebuild, verify, foreign keys on.
      db.exec('PRAGMA foreign_keys = OFF');
      db.exec('PRAGMA legacy_alter_table = ON');
      try {
        transaction(db, () => {
          db.exec(migration.sql);
          migration.data?.(db);
          const broken = db.prepare('PRAGMA foreign_key_check').all();
          if (broken.length) throw new Error(`Migration ${next} broke foreign keys: ${JSON.stringify(broken.slice(0, 3))}`);
          db.prepare('UPDATE schema_version SET version = ?').run(next);
        });
      } catch (error) {
        throw updateFailed(error, next);
      } finally {
        db.exec('PRAGMA legacy_alter_table = OFF');
        db.exec('PRAGMA foreign_keys = ON');
      }
    } else {
      try {
        transaction(db, () => {
          db.exec(migration.sql);
          SQLITE_FINISH.get(migration.sql)?.(db);
          migration.data?.(db);
          db.prepare('UPDATE schema_version SET version = ?').run(next);
        });
      } catch (error) {
        throw updateFailed(error, next);
      }
    }
    version = next;
  }
}

/** Tables of a Qasa company (every table but schema_version), in the order their foreign keys allow filling them. */
export const COMPANY_TABLES: readonly string[] = MYSQL_TABLES.map((t) => t.name);

/**
 * A server database starts empty and gets the whole current schema at once; later versions bring their own server
 * SQL. The server commits each CREATE on its own, so the version is written last: a half-made schema is refused
 * next time (database_not_empty) instead of being taken for a company.
 */
function migrateMysql(db: Db, options: { triggers?: boolean } = {}): void {
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INT NOT NULL PRIMARY KEY)');
  let version = schemaVersion(db);
  refuseNewer(version);
  if (version === 0) {
    if (mysqlCompanyTables(db).length) throw new Error('database_not_empty');
    createMysqlSchema(db, options);
    db.prepare('DELETE FROM schema_version').run();
    db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(MIGRATIONS.length);
    return;
  }
  if (version < MYSQL_BASE_VERSION) throw new Error(`A server database can't be at version ${version}`);
  const collations = mysqlCollations(String((db.prepare('SELECT VERSION() AS v').get() as { v: string }).v));
  while (version < MIGRATIONS.length) {
    const next = version + 1;
    const mysql = MIGRATIONS[version]!.mysql;
    if (!mysql) throw new Error(`Migration ${next} has no MariaDB/MySQL version`);
    if (mysql === 'tables') {
      createSinceObjects(db, next, collations);
    } else if (typeof mysql === 'object') {
      // new tables first (the new columns point at them), then each column and foreign key not there yet
      createSinceObjects(db, next, collations);
      for (const step of pendingMysqlSteps(mysql.steps(collations), mysqlSchemaState(db))) db.exec(step);
    } else {
      for (const step of mysql(collations)) db.exec(step);
    }
    const data = MIGRATIONS[version]!.data;
    if (data) transaction(db, () => data(db));
    version = next;
    db.prepare('UPDATE schema_version SET version = ?').run(version);
  }
}

/**
 * The tables and triggers schema-mysql.ts marks `since` a version. The server commits each CREATE on its own: after an
 * upgrade cut off half way (a dropped connection), the next start finds some of them made already and makes only the
 * rest, instead of failing on "already exists" for good.
 *
 * A table is made as the current schema has it, so an old database (version 6 to 9) may get a table whose key points
 * at a table of a later version (stock_adjustment_lines.batch_id → item_batches, made at 10): the server refuses that
 * (errno 150) unless foreign key checks are off for that one CREATE. The later version then makes the table it points
 * at, and its step for that key finds the key there already.
 */
function createSinceObjects(db: Db, version: number, collations: MysqlCollations): void {
  const tables = new Set((db.prepare('SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE()').all() as { name: string }[]).map((t) => t.name));
  const triggers = new Set((db.prepare('SELECT trigger_name AS name FROM information_schema.triggers WHERE trigger_schema = DATABASE()').all() as { name: string }[]).map((t) => t.name));
  for (const table of MYSQL_TABLES.filter((t) => t.since === version && !tables.has(t.name))) {
    const parents = [...table.sql.matchAll(/REFERENCES (\w+)\(/g)].map((m) => m[1]!);
    const ahead = parents.some((p) => p !== table.name && !tables.has(p));
    if (ahead) db.exec('SET FOREIGN_KEY_CHECKS = 0');
    try {
      db.exec(mysqlTableSql(table.sql, collations));
    } finally {
      if (ahead) db.exec('SET FOREIGN_KEY_CHECKS = 1');
    }
    tables.add(table.name);
  }
  for (const trigger of MYSQL_TRIGGERS.filter((t) => t.since === version && !triggers.has(t.name))) db.exec(trigger.sql);
}

/** The columns, foreign keys and indexes a server database has, for the migration steps to skip what is done. */
function mysqlSchemaState(db: Db): { columns: Set<string>; foreignKeys: Set<string>; indexes: Set<string> } {
  const columns = new Set((db.prepare('SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = DATABASE()').all() as { t: string; c: string }[])
    .map((r) => `${r.t}.${r.c}`));
  const foreignKeys = new Set((db.prepare(`SELECT table_name AS t, column_name AS c, referenced_table_name AS p FROM information_schema.key_column_usage
                                           WHERE table_schema = DATABASE() AND referenced_table_name IS NOT NULL`).all() as { t: string; c: string; p: string }[])
    .map((r) => `${r.t}.${r.c}>${r.p}`));
  const indexes = new Set((db.prepare('SELECT DISTINCT table_name AS t, index_name AS i FROM information_schema.statistics WHERE table_schema = DATABASE()').all() as { t: string; i: string }[])
    .map((r) => `${r.t}.${r.i}`));
  return { columns, foreignKeys, indexes };
}

/** The company tables already in a server database (a Qasa company, or something else that must not be touched). */
export function mysqlCompanyTables(db: Db): string[] {
  const names = db.prepare('SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE()').all() as { name: string }[];
  const ours = new Set(COMPANY_TABLES);
  return names.map((t) => t.name).filter((n) => ours.has(n));
}

/** Makes the tables of an empty server database, with or without the triggers (a copy adds them after the rows, see db-copy.ts). */
export function createMysqlSchema(db: Db, options: { triggers?: boolean } = {}): void {
  const version = String((db.prepare('SELECT VERSION() AS v').get() as { v: string }).v);
  const collations = mysqlCollations(version);
  for (const table of MYSQL_TABLES) db.exec(mysqlTableSql(table.sql, collations));
  if (options.triggers !== false) createMysqlTriggers(db);
}

export function createMysqlTriggers(db: Db): void {
  for (const trigger of MYSQL_TRIGGERS) db.exec(trigger.sql);
}

/** Starts a server database with the tables only (no rows, no triggers), ready for copyCompany. */
export function prepareMysqlForCopy(db: Db): void {
  migrateMysql(db, { triggers: false });
}

/** An INSERT that leaves an existing row with the same key alone. Any other error (a missing account, a bad value) still fails. */
export function insertOrKeep(db: Db, table: string, columns: readonly string[], key: string): DbStatement {
  const cols = columns.map(quoteId).join(', ');
  const marks = columns.map(() => '?').join(', ');
  return db.prepare(isMysql(db)
    ? `INSERT INTO ${table} (${cols}) VALUES (${marks}) ON DUPLICATE KEY UPDATE ${quoteId(key)} = ${quoteId(key)}`
    : `INSERT INTO ${table} (${cols}) VALUES (${marks}) ON CONFLICT (${quoteId(key)}) DO NOTHING`);
}

/** A column name that may be a reserved word ("key", "system"): double quotes mean a name in SQLite and in the server session (ANSI_QUOTES). */
export const quoteId = (name: string): string => `"${name}"`;

function hasLines(db: Db, code: string): boolean {
  return !!db.prepare('SELECT 1 FROM entry_lines WHERE account_code = ? LIMIT 1').get(code);
}

function accountExists(db: Db, code: string): boolean {
  return !!db.prepare('SELECT 1 FROM accounts WHERE code = ?').get(code);
}

function hasChildren(db: Db, code: string): boolean {
  return !!db.prepare("SELECT 1 FROM accounts WHERE code LIKE ? || '%' AND code <> ? LIMIT 1").get(code, code);
}

/** Creates the chart, settings and default warehouse on a new database, and fills in anything a newer version needs. Safe to run every time. */
function ensureDefaults(db: Db): void {
  const now = new Date().toISOString();
  const insertAccount = db.prepare('INSERT INTO accounts (code, name_ar, name_en, name_ku, "system", created_at) VALUES (?, ?, ?, ?, ?, ?)');
  transaction(db, () => {
    const empty = (db.prepare('SELECT COUNT(*) AS n FROM accounts').get() as { n: number }).n === 0;
    if (empty) {
      for (const a of IRAQI_UNIFIED_CHART) insertAccount.run(a.code, a.name.ar, a.name.en, a.name.ku, 1, now);
    }
    for (const a of STARTER_SUB_ACCOUNTS) {
      if (accountExists(db, a.code)) continue;
      const parent = a.code.slice(0, -1);
      // Never split an account that already holds entries — its lines would end up on a parent account.
      if (!accountExists(db, parent) || hasLines(db, parent)) continue;
      insertAccount.run(a.code, a.name.ar, a.name.en, a.name.ku, 0, now);
    }

    const setting = insertOrKeep(db, 'settings', ['key', 'value'], 'key');
    setting.run('company_name', JSON.stringify({ ar: '', en: '', ku: '' }));
    setting.run('default_rate_x100', '142000');
    setting.run('fiscal_year_start', '01-01');
    const postable = (code: string, fallback: string) => (accountExists(db, code) && !hasChildren(db, code) ? code : fallback);
    setting.run('posting_accounts', JSON.stringify({
      customers: postable(DEFAULT_POSTING_ACCOUNTS.customers, '161'),
      suppliers: postable(DEFAULT_POSTING_ACCOUNTS.suppliers, '261'),
      sales: DEFAULT_POSTING_ACCOUNTS.sales,
      costOfSales: DEFAULT_POSTING_ACCOUNTS.costOfSales,
      cash: postable(DEFAULT_POSTING_ACCOUNTS.cash, '181'),
      yearResult: postable(DEFAULT_POSTING_ACCOUNTS.yearResult, '22')
    }));

    // the owner: the one user a company starts with; the app opens as this user until sign-in is switched on
    if ((db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n === 0) {
      db.prepare("INSERT INTO users (id, username, name, password_hash, roles, active, created_at) VALUES (?, 'admin', 'Admin', NULL, '[\"admin\"]', 1, ?)")
        .run(randomUUID(), now);
    }

    // 1.1: batches and expiry dates (Settings → Stock)
    setting.run('near_expiry_days', '90');
    setting.run('expired_sales', 'block');
    setting.run('default_track_expiry', '0');

    const warehouses = (db.prepare('SELECT COUNT(*) AS n FROM warehouses').get() as { n: number }).n;
    if (warehouses === 0) {
      const account = accountExists(db, '1371') && !hasChildren(db, '1371') ? '1371' : '137';
      db.prepare('INSERT INTO warehouses (id, code, name_ar, name_en, name_ku, account_code, active, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)')
        .run(randomUUID(), 'MAIN', 'المخزن الرئيسي', 'Main warehouse', 'کۆگای سەرەکی', account, now);
    }
  });
}

/** Pictures hashed per start-up, so a large picture table never holds the start up for long. */
export const IMAGE_HASHES_PER_START = 50;

/** The SHA-256 (hex) of a picture, or null where hashing is not available (the website demo). */
export function imageSha256(data: Uint8Array): string | null {
  try {
    return createHash('sha256').update(data).digest('hex');
  } catch {
    return null;
  }
}

/**
 * Fills in the content hash of pictures saved before 1.1 (a shop sees when a picture changed by it), a few each start.
 * Returns how many it filled.
 */
export function fillImageHashes(db: Db, limit = IMAGE_HASHES_PER_START): number {
  const rows = db.prepare('SELECT item_id, data FROM item_images WHERE sha256 IS NULL ORDER BY item_id LIMIT ?').all(limit) as { item_id: string; data: Uint8Array }[];
  if (!rows.length) return 0;
  let filled = 0;
  transaction(db, () => {
    const set = db.prepare('UPDATE item_images SET sha256 = ? WHERE item_id = ? AND sha256 IS NULL');
    for (const r of rows) {
      const hash = imageSha256(r.data);
      if (!hash) return;
      set.run(hash, r.item_id);
      filled += 1;
    }
  });
  return filled;
}

let depth = 0;

/** Runs `fn` in a transaction. Nested calls join the outer transaction. */
export function transaction<T>(db: Db, fn: () => T): T {
  if (depth > 0) return fn();
  db.exec(isMysql(db) ? 'START TRANSACTION' : 'BEGIN IMMEDIATE');
  depth += 1;
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // a lost server connection has rolled back already; the error that stopped the work is the one to report
    }
    throw error;
  } finally {
    depth -= 1;
  }
}

/** Returns the next number of a named counter (1, 2, 3 …). Call inside a transaction. */
export function nextSequence(db: Db, key: string): number {
  const row = db.prepare('SELECT next FROM sequences WHERE "key" = ?').get(key) as { next: number } | undefined;
  const seq = row?.next ?? 1;
  if (row) db.prepare('UPDATE sequences SET next = ? WHERE "key" = ?').run(seq + 1, key);
  else db.prepare('INSERT INTO sequences ("key", next) VALUES (?, ?)').run(key, seq + 1);
  return seq;
}
