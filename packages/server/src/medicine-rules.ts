import { z } from 'zod';
import { isExpired, pairBonus, toWesternDigits } from '@qasa/core';
import type { Db } from './db.ts';
import { transaction } from './db.ts';
import { audit } from './audit.ts';
import { AppError, conflict, invalid } from './errors.ts';
import { planStatus } from './license.ts';
import { withItems } from './line-items.ts';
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

/**
 * The records as a request sends them with a sale (the invoice screen's post, the till's sale): bounded like the
 * register's own fields, at most one sale's lines, and nothing else in them.
 */
export const controlledAtPostSchema = z.array(z.object({
  lineNo: z.number().int().min(1).max(10_000),
  patient: z.string().max(200).optional(),
  prescriber: z.string().max(200).optional(),
  prescriptionNo: z.string().max(100).optional(),
  rxSeen: z.boolean().optional()
}).strict()).max(300);

/** Text typed by people, as the register keeps it: no control characters, spaces collapsed, Western digits, at most `max` characters. */
const clean = (text: string | undefined | null, max: number): string =>
  toWesternDigits((text ?? '').normalize('NFKC')).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** A line of a sale, as far as these rules look at it (`unitPrice` and `unit` tell a free quantity from the line it goes with). */
export interface ControlledSaleLine { lineNo: number; itemId: string; unitPrice?: number | undefined; unit?: string | null | undefined }

/**
 * The lines (their numbers) that sell a controlled medicine: the items so marked on their medicine card. Only for a
 * company whose plan has the pharmacy pack, which is where the mark is set and the register is read: a company without
 * it is never asked anything (a mark left from a plan it once had changes nothing at its counter).
 */
export function controlledLines(db: Db, lines: readonly { lineNo: number; itemId: string }[]): number[] {
  const ids = [...new Set(lines.map((l) => l.itemId))];
  const marked = new Set<string>();
  // (a few hundred ids at a time: a server database limits how many values one statement takes)
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    const rows = db.prepare(`SELECT item_id FROM pharma_details WHERE controlled = 1 AND item_id IN (${part.map(() => '?').join(', ')})`).all(...part) as { item_id: string }[];
    for (const r of rows) marked.add(r.item_id);
  }
  // the plan is read only when a marked item is sold: every other sale costs one small query here
  if (!marked.size || !planStatus(db).features.includes('pharmacy')) return [];
  return lines.filter((l) => marked.has(l.itemId)).map((l) => l.lineNo);
}

export interface ControlledSale {
  invoiceId: string;
  lines: readonly ControlledSaleLine[];
  partyId: string | null;
  records: readonly ControlledAtPost[];
  /** a sale a cut-off till made and kept: nothing is asked of it any more */
  kept: boolean;
}

/** A row of the register as a sale writes it. */
interface ControlledRow { lineNo: number; patient: string; prescriber: string; prescriptionNo: string; rxSeen: boolean; partyLicence: string | null }

/** What a sale does to the register: the rows it writes, and the controlled lines it leaves with nobody named. */
export interface ControlledPlan {
  rows: readonly ControlledRow[];
  /** lines with no record: they show as missing in the log and are recorded afterwards, as before 2.1 */
  missing: readonly number[];
  /** the company refuses such a sale, and this one went through all the same because a cut-off till had already made it */
  pastBlock: boolean;
}

/**
 * Works out the register's rows for a sale before anything is written, and refuses the sale when the company's rule is
 * 'block' and a controlled line names nobody (ph_patient_required, with the line). For each controlled line:
 * a buyer whose card has a licence number (a pharmacy buying from a warehouse) stands for the patient, and the number
 * is kept as it was on that day; else the patient the record names; else nobody. A free quantity written right after
 * its paid line ("10 + 2") takes that line's record when it has none of its own, so nobody is refused for a line they
 * never saw. Records for any other line number are left aside: only what is controlled reaches the register.
 */
export function planControlled(db: Db, sale: Omit<ControlledSale, 'invoiceId'>): ControlledPlan {
  const controlled = controlledLines(db, sale.lines);
  if (!controlled.length) return { rows: [], missing: [], pastBlock: false };
  const recordOf = new Map<number, ControlledAtPost>();
  for (const r of sale.records) if (!recordOf.has(r.lineNo)) recordOf.set(r.lineNo, r);
  if (sale.lines.every((l) => l.unitPrice !== undefined)) {
    for (const row of pairBonus(sale.lines.map((l) => ({ ...l, unitPrice: l.unitPrice!, qtyMilli: 0 })))) {
      const shared = row.paid && row.free ? recordOf.get(row.paid.lineNo) : undefined;
      if (shared && !recordOf.has(row.free!.lineNo)) recordOf.set(row.free!.lineNo, shared);
    }
  }
  const buyer = sale.partyId ? db.prepare("SELECT licence_no FROM parties WHERE id = ? AND type = 'customer'").get(sale.partyId) as { licence_no: string | null } | undefined : undefined;
  const partyLicence = buyer?.licence_no?.trim() || null;
  const rows: ControlledRow[] = [];
  const missing: number[] = [];
  for (const lineNo of controlled) {
    const r = recordOf.get(lineNo);
    const patient = clean(r?.patient, 200);
    if (!partyLicence && !patient) { missing.push(lineNo); continue; }
    rows.push({ lineNo, patient, prescriber: clean(r?.prescriber, 200), prescriptionNo: clean(r?.prescriptionNo, 100), rxSeen: r?.rxSeen === true, partyLicence });
  }
  const block = missing.length > 0 && controlledPolicy(db) === 'block';
  if (block && !sale.kept) {
    const itemOf = new Map(sale.lines.map((l) => [l.lineNo, l.itemId]));
    throw invalid(withItems(db, missing.map((line) => ({ code: 'ph_patient_required', line })), (line) => itemOf.get(line)));
  }
  return { rows, missing, pastBlock: block };
}

/**
 * Writes the register's rows for a sale, inside the transaction that posts it: a posting that fails leaves no row, and
 * a row never stands without its sale. Each row has its audit entry in the shape a later record has (Pro's pharmacy
 * pack), so the register's history reads the same wherever a row was written. The audit table (admins only) and the
 * register are the only places a patient's name or a licence number goes: never a console or a file.
 * `plan`: what planControlled answered before the transaction (worked out here when not given).
 */
export function recordControlledAtPost(db: Db, sale: ControlledSale, user: string, plan: ControlledPlan = planControlled(db, sale)): void {
  const now = new Date().toISOString();
  // (delete, then insert: the same on both databases, and a row left by anything before this posting never blocks it)
  const drop = db.prepare('DELETE FROM pharma_controlled_log WHERE invoice_id = ? AND line_no = ?');
  const insert = db.prepare(`INSERT INTO pharma_controlled_log (invoice_id, line_no, patient, prescriber, prescription_no, notes, recorded_by, recorded_at, rx_seen, party_licence)
                             VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`);
  for (const r of plan.rows) {
    drop.run(sale.invoiceId, r.lineNo);
    insert.run(sale.invoiceId, r.lineNo, r.patient, r.prescriber, r.prescriptionNo, user, now, r.rxSeen ? 1 : 0, r.partyLicence);
    audit(db, user, 'record', 'pharma_controlled', `${sale.invoiceId}:${r.lineNo}`, {
      after: { patient: r.patient, prescriber: r.prescriber, prescriptionNo: r.prescriptionNo, notes: null, rxSeen: r.rxSeen, partyLicence: r.partyLicence },
      atSale: true
    });
  }
  // a kept sale the rule would have refused: on record, so whoever reads the register knows why these lines name nobody
  if (plan.pastBlock) audit(db, user, 'controlled_missing', 'invoice', sale.invoiceId, { lines: plan.missing, kept: true });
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
