import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import { z } from 'zod';
import {
  GROWTH_NUDGE_INVOICES, isIsoDate, licenseState, PAID_PLAN_IDS, resolvePlan, trialEndsOn,
  type LicenseInfo, type LicenseState, type LimitName, type PlanResolution
} from '@qasa/core';
import type { Db } from './db.ts';
import { loadNative } from './native-licence.ts';
import { transaction } from './db.ts';
import { audit } from './audit.ts';
import { AppError, conflict } from './errors.ts';
import { deleteSetting, readSetting, writeSetting } from './settings.ts';
import {
  ACTIVATION_GRACE_DAYS, activationStatus, deactivateOnline, licensingConfig, licensingToday, maybeCheckInBackground, noteFirstStart, noteTrialInBooks, sealTrial, trialStartInBooks, trialUsedOnThisPc,
  trustedTrialStart,
  type ActivationStatus
} from './activation.ts';
import { FREE_REGISTRATION_USE_SLACK_DAYS, freeRegistrationStatus, type FreeRegistrationStatus } from './free-registration.ts';
import { useDaysCounted } from './free-registration-days.ts';

/**
 * The public keys Meroxis signs licenses with (Ed25519, base64url). Keys are signed with the private halves,
 * which never leave Meroxis; the app can only check them. A key works offline, on any PC of the licensed company.
 */
const LICENSE_PUBLIC_KEYS: readonly string[] = [
  // Meroxis' offline key (licensing/issue.mjs)
  'fEaDX9tiI7598uVB-udxo5b0FfwGjBC0W9l0QlURoe0',
  // the customer portal, my.qasaerp.com (its private half never leaves that server)
  '2La4PsoYPOuS5wrVsEWrFLSDmi0q5xG5LZkJFwFycus'
];
/** "QASA1.<payload>.<signature>"; the version tag is part of the signed text. */
const PREFIX = 'QASA1';

// For now the license is kept with the company's data (one company per installation).
const LICENSE_SETTING = 'license_key';
const TRIAL_SETTING = 'trial_started';

const isoDate = z.string().refine(isIsoDate);
const payloadSchema = z.object({
  v: z.literal(1),
  id: z.string().min(1).max(40),
  plan: z.enum(PAID_PLAN_IDS),
  to: z.string().min(1).max(120),
  users: z.number().int().positive().optional(),
  companies: z.number().int().positive().optional(),
  issued: isoDate,
  expires: isoDate.nullable()
});

let publicKeys: KeyObject[] | undefined;
let lastChecked: { text: string; info: LicenseInfo | null } | undefined;

const toKey = (x: string): KeyObject => createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' });

/** The tests sign keys with key pairs of their own. */
export function setLicensePublicKeyForTests(...x: string[]): void {
  publicKeys = x.map(toKey);
  lastChecked = undefined;
}

/** True when one of Meroxis' keys signed `body` (licence keys, and the portal's activation tokens). */
export function verifyLicenseSignature(body: string, signatureB64url: string): boolean {
  publicKeys ??= LICENSE_PUBLIC_KEYS.map(toKey);
  const signature = Buffer.from(signatureB64url, 'base64url');
  if (!publicKeys.some((publicKey) => verify(null, Buffer.from(body), publicKey, signature))) return false;
  return nativeAgrees(body, signatureB64url);
}

/** Official builds check every signature a second time in the Rust module; a build without it counts nothing paid. */
function nativeAgrees(body: string, signatureB64url: string): boolean {
  if (!licensingConfig().requireNative) return true;
  const native = loadNative();
  if (!native) return false;
  return native.publicKeys().some((key) => native.verifyEd25519(key, Buffer.from(body), signatureB64url))
    || native.activationKeys().some((key) => native.verifyEd25519(key, Buffer.from(body), signatureB64url));
}

/** Reads a license key (spaces and line breaks from chat apps are ignored). Returns null unless Meroxis signed it. */
export function readLicenseKey(text: string): LicenseInfo | null {
  const key = text.replace(/\s+/g, '');
  if (lastChecked?.text === key) return lastChecked.info;
  let info: LicenseInfo | null = null;
  const parts = key.split('.');
  if (parts.length === 3 && parts[0] === PREFIX) {
    try {
      publicKeys ??= LICENSE_PUBLIC_KEYS.map(toKey);
      const body = Buffer.from(`${parts[0]}.${parts[1]}`);
      const signature = Buffer.from(parts[2]!, 'base64url');
      if (publicKeys.some((publicKey) => verify(null, body, publicKey, signature)) && nativeAgrees(body.toString(), parts[2]!)) {
        const p = payloadSchema.parse(JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')));
        info = {
          id: p.id, plan: p.plan, licensee: p.to, issued: p.issued, expires: p.expires,
          ...(p.users !== undefined ? { users: p.users } : {}),
          ...(p.companies !== undefined ? { companies: p.companies } : {})
        };
      }
    } catch {
      info = null;
    }
  }
  lastChecked = { text: key, info };
  return info;
}

export interface PlanStatus extends PlanResolution {
  /** The activated license, also after it ended (so the app can say so). */
  license: (LicenseInfo & { state: LicenseState }) | null;
  trialAvailable: boolean;
  trialStarted: string | null;
  usage: { warehouses: number; salesThisMonth: number };
  /** A Free company that has grown past what Free is meant for: show a friendly note, never block. */
  nudge: boolean;
  /** Online activation of the licence on this PC (needed in the official app before the licence counts). */
  activation: ActivationStatus;
  /** The Free plan's registration of this PC (free-registration.ts): whether it is needed, by when, and whether it is done. */
  freeRegistration: FreeRegistrationStatus;
}

function storedLicense(db: Db): LicenseInfo | null {
  const text = readSetting(db, LICENSE_SETTING);
  return text ? readLicenseKey(text) : null;
}

function count(db: Db, sql: string, ...params: string[]): number {
  return (db.prepare(sql).get(...params) as { n: number }).n;
}

export function planStatus(db: Db, today: string = licensingToday()): PlanStatus {
  // the first start in a version that asks for activation decides whether a stored key is a 0.1.8 one (strict mode)
  noteFirstStart(db);
  const license = storedLicense(db);
  let activation = activationStatus(db, license, readSetting(db, LICENSE_SETTING) ?? null);
  // The 0.1.8 grace is 30 days by the date, and no more days of use than that with 3 to spare (counted without
  // trusting the date, free-registration-days.ts): a clock kept before the grace's last day does not stretch it. With
  // a right clock the days of use never pass the days of the calendar, so nobody loses a day of the grace to this.
  if (activation.inGrace && useDaysCounted(db) > ACTIVATION_GRACE_DAYS + FREE_REGISTRATION_USE_SLACK_DAYS) activation = { ...activation, inGrace: false };
  // in the official app a licence counts only once activated on this PC (and checked in now and then), or for its
  // first 30 days in this version when it came from 0.1.8 (before activation existed) while the app activates it
  const counts = !activation.required || activation.state === 'active' || activation.inGrace;
  const trialStarted = trustedTrialStart(db, readSetting(db, TRIAL_SETTING) ?? null);
  const resolved = resolvePlan({ license: counts ? license : null, trialStarted, today });
  if (licensingConfig().strict) maybeCheckInBackground(db, activation);
  // A known customer's PC is not asked for the Free plan's registration: one where the portal activated this key (its
  // token names this PC and this key; the licence may have ended since, the last check-in may be long ago), or one
  // whose 0.1.8 key still counts while the app activates it. A key that is only stored proves nothing about this PC:
  // never activated here, activated on another PC, freed, revoked or passed around, it leaves the PC a Free one.
  const licensedHere = !!license && (activation.inGrace || activation.state === 'active' || activation.state === 'stale' || activation.state === 'clock');
  // What the company used this month is counted when it is read, once (the plan page, the usage note), not at every
  // question about the plan: who is signed in, and every "does the plan have this" of a till sale, asked for the plan
  // and never read the count, which reads the month's invoices (bench: 15 tills, a month of 8,000 sales).
  let used: PlanStatus['usage'] | undefined;
  const usage = (): PlanStatus['usage'] => used ??= {
    warehouses: count(db, 'SELECT COUNT(*) AS n FROM warehouses'),
    // the month as a range of days, which the invoices_date index answers (a "LIKE" read every invoice, at every request)
    salesThisMonth: count(db, "SELECT COUNT(*) AS n FROM invoices WHERE kind = 'sale' AND status = 'posted' AND date >= ? AND date <= ?",
      `${today.slice(0, 7)}-01`, `${today.slice(0, 7)}-31`)
  };
  const status = {
    ...resolved,
    license: license ? { ...license, state: licenseState(license, today) } : null,
    trialAvailable: !trialStarted && !license && !trialUsedOnThisPc(db),
    trialStarted
  } as PlanStatus;
  // (each in the place it always had in the answer: usage, nudge, activation, freeRegistration)
  Object.defineProperty(status, 'usage', { enumerable: true, configurable: true, get: usage });
  Object.defineProperty(status, 'nudge', { enumerable: true, configurable: true, get: () => resolved.plan === 'free' && usage().salesThisMonth >= GROWTH_NUDGE_INVOICES });
  status.activation = activation;
  status.freeRegistration = freeRegistrationStatus(db, {
    source: resolved.source, hasLicenceKey: licensedHere, trialEnds: resolved.trialEnds, trialActive: resolved.trialActive,
    // a 0.1.8 key that counts only by its grace, with no token the portal signed for this PC
    graceOnly: licensedHere && activation.inGrace && activation.state === 'needs_activation'
  });
  return status;
}

/** Throws "plan_limit" when adding one more would go over the current plan. Existing records always keep working. */
export function assertWithinLimit(db: Db, limit: LimitName, current: number): void {
  const status = planStatus(db);
  const max = status.limits[limit];
  if (max !== null && current >= max) throw conflict('plan_limit', { limit, max, plan: status.plan });
}

export function activateLicense(db: Db, text: string, user: string, today: string = licensingToday()): PlanStatus {
  const info = readLicenseKey(text);
  // an official build whose compiled checks did not load on this PC can check no key at all: said as what it is,
  // not as a fault of the key (a new PC without the Visual C++ runtime, before the addon carried it: 2.0.0-beta.3)
  if (!info && licensingConfig().requireNative && !loadNative()) throw new AppError(409, 'license_module_missing');
  if (!info) throw new AppError(400, 'license_invalid');
  if (licenseState(info, today) === 'expired') throw conflict('license_expired', { expires: info.expires });
  // recorded before the key is stored, so a key entered in this version never gets the 0.1.8 grace
  noteFirstStart(db);
  transaction(db, () => {
    writeSetting(db, LICENSE_SETTING, text.replace(/\s+/g, ''));
    audit(db, user, 'activate', 'license', info.id, { plan: info.plan, licensee: info.licensee, expires: info.expires });
  });
  return planStatus(db, today);
}

/**
 * Takes the license off this installation (for example to move it to a new PC). The data stays as it is. Gives this
 * PC's seat back to the portal first, so the key can be activated on the new PC; offline (or refused) the seat stays
 * taken until it is freed at my.qasaerp.com, and the licence is still removed here.
 */
export async function removeLicense(db: Db, user: string): Promise<PlanStatus> {
  if (readSetting(db, 'activation_token')) {
    try {
      await deactivateOnline(db, user);
    } catch { /* offline: the customer frees the seat in the portal */ }
  }
  const info = storedLicense(db);
  transaction(db, () => {
    deleteSetting(db, LICENSE_SETTING);
    deleteSetting(db, 'activation_token');
    audit(db, user, 'remove', 'license', info?.id ?? null);
  });
  return planStatus(db);
}

/** Starts the free Pro trial: once per company, and not after a license was activated. */
export function startTrial(db: Db, user: string, today: string = licensingToday()): PlanStatus {
  // once per company, and (in the official app) once per PC, also after the company file's settings were reset
  // (and never again on books whose own log shows a free month: it takes no delete, so deleting the settings and this
  // PC's records with them starts no second one)
  if (readSetting(db, TRIAL_SETTING) || readSetting(db, LICENSE_SETTING) || trialUsedOnThisPc(db) || trialStartInBooks(db)) throw conflict('trial_unavailable');
  transaction(db, () => {
    writeSetting(db, TRIAL_SETTING, today);
    sealTrial(db, today);
    audit(db, user, 'start', 'trial', null, { started: today, ends: trialEndsOn(today) });
  });
  noteTrialInBooks(db, today);
  return planStatus(db, today);
}
