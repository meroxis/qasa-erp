import { z } from 'zod';
import { isExpired } from '@qasa/core';
import type { Db } from './db.ts';
import { transaction } from './db.ts';
import { audit } from './audit.ts';
import { AppError, conflict } from './errors.ts';
import { readSetting, writeSetting } from './settings.ts';
import type { ApiExtension } from './routes.ts';

/**
 * What a company checks when it sells medicines (2.1): the customer's licence, and who a controlled medicine goes to.
 * Both rules belong to the company: the app compares what was typed on the customer's card and on the sale, and says
 * nothing about whether a licence is genuine or a prescription right. Every posted sale passes here (invoices.ts), so
 * the till, the invoice screen, wholesale orders and website orders follow the same rules.
 */

/** A customer without a licence number, or past its last day: not looked at, sold to with a warning, or refused. */
export const LICENCE_POLICIES = ['off', 'warn', 'block'] as const;
export type LicencePolicy = (typeof LICENCE_POLICIES)[number];

/** A controlled medicine sold with no patient named: a warning, or refused. */
export const CONTROLLED_POLICIES = ['warn', 'block'] as const;
export type ControlledPolicy = (typeof CONTROLLED_POLICIES)[number];

const LICENCE_KEY = 'customer_licence_policy';
const CONTROLLED_KEY = 'controlled_policy';

/**
 * The company's choice. Until an admin makes one it is a warning for a medicine warehouse (its customers are
 * pharmacies), and off for every other company: a shop from before 2.1 sees nothing new. The same for a value this
 * version does not know (from a newer one).
 */
export function licencePolicy(db: Db): LicencePolicy {
  const stored = readSetting(db, LICENCE_KEY);
  if ((LICENCE_POLICIES as readonly string[]).includes(stored ?? '')) return stored as LicencePolicy;
  return readSetting(db, 'business_type') === 'medicineWarehouse' ? 'warn' : 'off';
}

/** The company's choice; a warning until an admin makes one, so nothing that sold before 2.1 stops selling. */
export function controlledPolicy(db: Db): ControlledPolicy {
  const stored = readSetting(db, CONTROLLED_KEY);
  return (CONTROLLED_POLICIES as readonly string[]).includes(stored ?? '') ? stored as ControlledPolicy : 'warn';
}

export interface MedicineSettings { licencePolicy: LicencePolicy; controlledPolicy: ControlledPolicy }

export const medicineSettings = (db: Db): MedicineSettings => ({ licencePolicy: licencePolicy(db), controlledPolicy: controlledPolicy(db) });

export function updateMedicineSettings(db: Db, patch: { licencePolicy?: LicencePolicy | undefined; controlledPolicy?: ControlledPolicy | undefined }, user: string): MedicineSettings {
  transaction(db, () => {
    if (patch.licencePolicy !== undefined) writeSetting(db, LICENCE_KEY, patch.licencePolicy);
    if (patch.controlledPolicy !== undefined) writeSetting(db, CONTROLLED_KEY, patch.controlledPolicy);
    audit(db, user, 'update', 'settings', 'medicine', patch);
  });
  return medicineSettings(db);
}

// ——— the customer's licence ———

export interface CustomerLicence {
  /** 'no_customer': the document names none; 'missing': no number on their card; 'ended': past its last day on that date */
  state: 'ok' | 'missing' | 'ended' | 'no_customer';
  licenceNo: string | null;
  expiry: string | null;
}

/**
 * A customer's licence as their card has it, on a document's date. It counts through its last day, as a batch does on
 * its expiry date; a number with no date recorded counts until one is.
 */
export function customerLicence(db: Db, partyId: string | null | undefined, date: string): CustomerLicence {
  const row = partyId ? db.prepare('SELECT licence_no, licence_expiry FROM parties WHERE id = ?').get(partyId) as { licence_no: string | null; licence_expiry: string | null } | undefined : undefined;
  if (!row) return { state: 'no_customer', licenceNo: null, expiry: null };
  const licenceNo = row.licence_no?.trim() || null;
  const expiry = row.licence_expiry || null;
  return { state: !licenceNo ? 'missing' : isExpired(expiry, date) ? 'ended' : 'ok', licenceNo, expiry };
}

export interface LicenceCheckOptions {
  /** a sale a cut-off till made and kept: the goods are gone, so it is never refused, only warned about */
  kept?: boolean | undefined;
  /** a sale at the till: with no customer named it is a walk-in, which this rule is not about */
  counter?: boolean | undefined;
}

/**
 * Whether a sale to this customer goes on under the company's rule: 'ok', or 'warn' (whoever posts it writes the
 * warning down). Under 'block' it is refused with what is wrong, so the screen can say it.
 */
export function checkCustomerLicence(db: Db, partyId: string | null | undefined, date: string, opts: LicenceCheckOptions = {}): 'ok' | 'warn' {
  const policy = licencePolicy(db);
  if (policy === 'off') return 'ok';
  const licence = customerLicence(db, partyId, date);
  if (licence.state === 'ok' || (licence.state === 'no_customer' && opts.counter)) return 'ok';
  if (policy === 'block' && !opts.kept) throw conflict('customer_licence_blocked', { reason: licence.state, ...(licence.expiry ? { expiry: licence.expiry } : {}) });
  return 'warn';
}

// ——— controlled medicines ———

/** Who a controlled medicine on a sale's line went to, as asked before the sale is posted. */
export interface ControlledAtPost {
  /** the line's place in the invoice (1 on) */
  lineNo: number;
  patient?: string | undefined;
  prescriber?: string | undefined;
  prescriptionNo?: string | undefined;
  /** the prescription was seen */
  rxSeen?: boolean | undefined;
}

/** The lines (their numbers) that sell a controlled medicine. Filled in with the posting rules: none is named yet. */
export function controlledLines(_db: Db, _lines: readonly { lineNo: number; itemId: string }[]): number[] {
  return [];
}

export interface ControlledSale {
  invoiceId: string;
  lines: readonly { lineNo: number; itemId: string }[];
  partyId: string | null;
  records: readonly ControlledAtPost[];
  /** a sale a cut-off till made and kept: nothing is asked of it any more */
  kept: boolean;
}

/**
 * Writes the register's rows for a sale, inside the transaction that posts it. Filled in with the posting rules, and
 * called by nothing until then: controlled medicines are recorded after the sale, as before 2.1.
 */
export function recordControlledAtPost(_db: Db, _sale: ControlledSale, _user: string): void {
  // (see above)
}

// ——— the API ———

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new AppError(400, 'validation', r.error.issues.map((i) => ({ code: 'schema', path: i.path.join('.'), message: i.message })));
  return r.data;
}

const settingsBody = z.object({ licencePolicy: z.enum(LICENCE_POLICIES), controlledPolicy: z.enum(CONTROLLED_POLICIES) }).partial().strict();

/** Every signed-in user reads the two rules (the sale screens follow them); only an admin changes them. */
export const medicineRulesApi: ApiExtension = {
  rules: { 'PUT /api/medicine/settings': 'admin' },
  routes(db, { actorOf }) {
    return [
      { method: 'GET', path: '/api/medicine/settings', handler: async () => medicineSettings(db) },
      { method: 'PUT', path: '/api/medicine/settings', handler: async (req) => updateMedicineSettings(db, parse(settingsBody, req.body), actorOf(req).name) }
    ];
  }
};
