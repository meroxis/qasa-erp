import type { CurrencyCode, Names, UnitCode } from '@qasa/core';
import { qs, request } from '../api.ts';
import type { BatchReportRow } from './batches-api.ts';

/** The pharmacy pack (Pro). Missing (404) in builds without Pro. */

export const DOSAGE_FORMS = ['tablet', 'capsule', 'syrup', 'suspension', 'injection', 'drops', 'cream', 'ointment', 'inhaler', 'suppository', 'sachet', 'spray', 'other'] as const;
export type DosageForm = (typeof DOSAGE_FORMS)[number];

export interface PharmaDetails { genericName: string; form: DosageForm; strength: string; manufacturer: string; rxOnly: boolean; controlled: boolean; shelf: string }
export interface MedicineView extends PharmaDetails {
  itemId: string; code: string; barcode: string; name: Names; unit: UnitCode; price: number; currency: CurrencyCode; active: boolean;
  stockMilli: number; nearestExpiry: string | null; hasDetails: boolean;
}
export interface MedicineDetail extends MedicineView { alternatives: MedicineView[] }
export interface ControlledLine {
  invoiceId: string; invoiceNumber: string | null; date: string; lineNo: number; itemId: string; itemCode: string; itemName: Names; qtyMilli: number; unit: UnitCode;
  batches: string[]; patient: string | null; prescriber: string | null; prescriptionNo: string | null; notes: string | null;
  recordedBy: string | null; recordedAt: string | null;
  /** 2.1: nobody is named for it: no patient, and no licence number of the buyer kept with the sale */
  missing: boolean;
  /** 2.1: the prescription was seen; the sale's customer, and their licence number as it was on the day of the sale */
  rxSeen: boolean; partyId: string | null; partyName: string | null; partyLicence: string | null;
}

/** 2.1: one move of a controlled medicine's stock, as its register shows it. */
export interface RegisterRow {
  date: string;
  /** what moved it, named as on the item's stock card: sale, purchase, sale_return, transfer, a cancel of one of them… */
  kind: string;
  number: string | null;
  /** the supplier of a purchase, the customer of a sale */
  partyName: string | null;
  /** a sale's line: who it went to, as the log has it */
  patient: string | null; partyLicence: string | null;
  inMilli: number; outMilli: number; balanceMilli: number;
}
/** 2.1: the register of one controlled medicine between two days: quantities only, never a cost or a value. */
export interface ControlledRegister {
  item: { id: string; code: string; name: Names; unit: UnitCode };
  openingMilli: number; rows: RegisterRow[]; closingMilli: number;
}

/** The first `count` medicines a filter finds (by code), a page of 500 at a time, and how many it finds in all. */
async function firstMedicines(filter: { q?: string; form?: DosageForm; rx?: '1'; controlled?: '1' }, count: number): Promise<{ items: MedicineView[]; total: number }> {
  const items: MedicineView[] = [];
  for (;;) {
    const page = await pharmacyApi.medicines({ ...filter, limit: String(Math.min(500, count - items.length)), offset: String(items.length) });
    items.push(...page.items);
    if (page.items.length === 0 || items.length >= Math.min(count, page.total)) return { items, total: page.total };
  }
}

/** Every item id of the medicines a filter finds. */
const medicineIds = async (filter: { rx?: '1'; controlled?: '1' }): Promise<string[]> => (await firstMedicines(filter, 20_000)).items.map((m) => m.itemId);

export const pharmacyApi = {
  status: () => request<{ available: boolean; forms: DosageForm[] }>('GET', '/api/pharmacy'),
  medicines: (f: { q?: string; form?: DosageForm; rx?: '0' | '1'; controlled?: '0' | '1'; limit?: string; offset?: string } = {}) => request<{ items: MedicineView[]; total: number }>('GET', '/api/pharmacy/items' + qs(f)),
  firstMedicines,
  /** Every prescription-only medicine's item id (for the Rx badge on sale lines), a page of 500 at a time. */
  rxItemIds: (): Promise<string[]> => medicineIds({ rx: '1' }),
  /** 2.1: every controlled medicine's item id (for the question before a sale), the same way. */
  controlledItemIds: (): Promise<string[]> => medicineIds({ controlled: '1' }),
  medicine: (itemId: string) => request<MedicineDetail>('GET', `/api/pharmacy/items/${itemId}`),
  save: (itemId: string, body: PharmaDetails) => request<MedicineDetail>('PUT', `/api/pharmacy/items/${itemId}`, body),
  search: (q: string) => request<MedicineView[]>('GET', '/api/pharmacy/search' + qs({ q })),
  alternatives: (generic: string) => request<MedicineView[]>('GET', '/api/pharmacy/alternatives' + qs({ generic })),
  nearExpiry: () => request<BatchReportRow[]>('GET', '/api/pharmacy/near-expiry'),
  controlled: (f: { from?: string; to?: string; missing?: '1' } = {}) => request<ControlledLine[]>('GET', '/api/pharmacy/controlled' + qs(f)),
  /** `patient` may be empty when the sale's customer has a licence number; `rxSeen` (2.1) left out stays as it is */
  record: (invoiceId: string, lineNo: number, body: { patient: string; prescriber?: string; prescriptionNo?: string; notes?: string; rxSeen?: boolean }) =>
    request<ControlledLine>('PUT', `/api/pharmacy/controlled/${invoiceId}/${lineNo}`, body),
  /** 2.1: the register of one controlled medicine: what came in, what went out and to whom, and the quantity left after each */
  register: (f: { itemId: string; from?: string; to?: string }) => request<ControlledRegister>('GET', '/api/pharmacy/controlled/register' + qs(f))
};
