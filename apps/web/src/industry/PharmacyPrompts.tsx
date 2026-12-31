import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { businessPages, type Names } from '@qasa/core';
import { api, type ControlledAtPost, type ControlledPolicy } from '../api.ts';
import { buildHas, Icon, Modal, useData } from '../components.tsx';
import { useI18n } from '../i18n.ts';
import { ControlledFields, ControlledRecord, type ControlledValues } from '../pages/Pharmacy.tsx';
import { pharmacyApi, type ControlledLine } from './pharmacy-api.ts';

/**
 * The pharmacy's reminders on a sale (Pro, a company that is a pharmacy): the Rx badge and the "prescription seen" tick
 * on each line of a prescription-only medicine (a reminder, never enforced), and the patient and prescription asked for
 * each controlled medicine: before the sale is posted (2.1), and afterwards for what is still missing, from the POS
 * or the sale invoice.
 */

/**
 * Whether the pharmacy pack is on: the plan has it, the company is a pharmacy or does work with its pages (2.1: a
 * medicine warehouse), and this build serves its routes (a build without the Pro module has none to ask, whatever the
 * plan says).
 */
export function usePharmacyOn(): boolean {
  const { plan, settings, modules } = useData();
  return !!plan?.features.includes('pharmacy') && businessPages(settings?.businessTypes).includes('pharmacy') && buildHas(modules, 'pharmacy');
}

/** The item ids of the prescription-only medicines, for the Rx badge on sale lines; none when the pack is off. */
export function useRxItems(on: boolean): ReadonlySet<string> {
  const [ids, setIds] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    if (!on) { setIds(new Set()); return; }
    let alive = true;
    pharmacyApi.rxItemIds().then((r) => { if (alive) setIds(new Set(r)); }, () => {});
    return () => { alive = false; };
  }, [on]);
  return ids;
}

/** The Rx badge and the "prescription seen" tick of a sale line; it stays in the warning colour until ticked. */
export function RxTick({ seen, onChange }: { seen: boolean; onChange(seen: boolean): void }) {
  const { t } = useI18n();
  return (
    <label className="row small" style={{ gap: 6, marginTop: 4, flexWrap: 'nowrap', color: seen ? undefined : 'var(--warn)' }}>
      <span className="chip warn" title={t('ph_rxOnly')}>Rx</span>
      <input type="checkbox" checked={seen} onChange={(e) => onChange(e.target.checked)} />
      <span>{t('ph_rxSeen')}</span>
    </label>
  );
}

/** The controlled lines of one sale that still miss their patient. */
export const controlledOf = <L extends Pick<ControlledLine, 'invoiceId'>>(lines: readonly L[], invoiceId: string): L[] =>
  lines.filter((l) => l.invoiceId === invoiceId);

/** A sale about to be posted, as far as its controlled medicines matter. */
export interface ControlledSale {
  /** the sale's lines in their order; `lineNo` is the line's place in the invoice (1 on) */
  lines: readonly { lineNo: number; itemId: string; itemName: Names; rxSeen?: boolean; typed?: Omit<ControlledAtPost, 'lineNo'> }[];
  /** the customer's licence number: a buyer with one is named by it, so no patient is asked for */
  partyLicenceNo: string | null;
  /** the customer's id: what was typed for one buyer is never put to another */
  buyer?: string | null;
}

/** A controlled line of the sale, as the question shows it. */
export type ControlledAskLine = ControlledSale['lines'][number];

/** What was typed for a sale that was then refused for another reason: the item each record was for. */
export interface TypedRecord { itemId: string; record: Omit<ControlledAtPost, 'lineNo'> }

/** The lines of the next try, each with what was typed for its item before (`typed`), in the order it was typed. */
export function withTyped(lines: ControlledSale['lines'], typed: readonly TypedRecord[]): ControlledSale['lines'] {
  const left = [...typed];
  return lines.map((l) => {
    const at = left.findIndex((r) => r.itemId === l.itemId);
    return at < 0 ? l : { ...l, typed: left.splice(at, 1)[0]!.record };
  });
}

/** What the question needs to know, each read when it is needed. Null: it could not be read. */
export interface ControlledKnown {
  /** the item ids of the controlled medicines */
  ids(): Promise<ReadonlySet<string> | null>;
  /** the company's rule: 'warn' lets the sale go without a record ("Later"), 'block' does not */
  policy(): Promise<ControlledPolicy | null>;
}

/**
 * What the question before a sale comes to. Nothing is asked, and nothing is sent ([]), when the sale has no
 * controlled medicine, when its buyer has a licence number (the server keeps that number with the sale: a pharmacy
 * buying from a warehouse names no patient), and when what the question needs cannot be read: a sale is never held up
 * by a list that did not load, and its lines then show as missing in the log, as before 2.1. Else `show` puts the
 * question to the person: their records, [] for "Later", or null when they closed it (the sale is not posted).
 */
export async function controlledQuestion(
  sale: ControlledSale, known: ControlledKnown, show: (lines: ControlledAskLine[], block: boolean) => Promise<ControlledAtPost[] | null>
): Promise<ControlledAtPost[] | null> {
  if (!sale.lines.length || sale.partyLicenceNo?.trim()) return [];
  let lines: ControlledAskLine[];
  let policy: ControlledPolicy | null;
  try {
    const ids = await known.ids();
    if (!ids) return [];
    lines = sale.lines.filter((l) => ids.has(l.itemId));
    // (the rule is read only for a sale that has such a medicine: every other sale asks the server nothing)
    if (!lines.length) return [];
    policy = await known.policy();
  } catch {
    return [];
  }
  if (!policy) return [];
  return show(lines, policy === 'block');
}

/**
 * The records a Record press sends: one for each line with a patient typed, with only what was typed (the server
 * refuses a field it does not know, and writes nothing for a line with nobody named).
 */
export function controlledAnswer(lines: readonly Pick<ControlledAskLine, 'lineNo'>[], values: readonly ControlledValues[]): ControlledAtPost[] {
  return lines.flatMap((l, i) => {
    const v = values[i];
    const patient = v?.patient.trim();
    if (!v || !patient) return [];
    const prescriber = v.prescriber.trim();
    const prescriptionNo = v.prescriptionNo.trim();
    return [{ lineNo: l.lineNo, patient, ...(prescriber ? { prescriber } : {}), ...(prescriptionNo ? { prescriptionNo } : {}), ...(v.rxSeen ? { rxSeen: true } : {}) }];
  });
}

/** Whether Record can be pressed: under 'block' every line names its patient, under 'warn' at least one does. */
export const controlledReady = (values: readonly Pick<ControlledValues, 'patient'>[], block: boolean): boolean =>
  block ? values.every((v) => v.patient.trim()) : values.some((v) => v.patient.trim());

/**
 * The question itself, over the sale: the fields of each controlled line (the "prescription seen" tick starts as the
 * line's own). Enter records and the sale goes on; Escape goes back to the sale, which is not posted. "Later" (only
 * while the company's rule is a warning) posts the sale with no record. Nothing typed here is written anywhere on this
 * PC: it goes with the sale to the server, or is gone when the window closes. (A sale the server then refused for
 * another reason asks again with the fields as they were: `typed`, from this screen's memory.)
 */
export function ControlledAsk({ lines, block, onDone }: { lines: readonly ControlledAskLine[]; block: boolean; onDone(records: ControlledAtPost[] | null): void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const [values, setValues] = useState<ControlledValues[]>(() => lines.map((l) => ({
    patient: l.typed?.patient ?? '', prescriber: l.typed?.prescriber ?? '', prescriptionNo: l.typed?.prescriptionNo ?? '', rxSeen: !!l.rxSeen || !!l.typed?.rxSeen
  })));
  const ready = controlledReady(values, block);
  // one buyer for the whole sale is the usual case: the first line's details go to the lines still empty
  const sameForAll = () => setValues((vs) => vs.map((v, i) => (i === 0 || v.patient.trim() ? v : { ...v, patient: vs[0]!.patient, prescriber: vs[0]!.prescriber, prescriptionNo: vs[0]!.prescriptionNo })));
  return (
    <Modal title={t('ph_askTitle')} onClose={() => onDone(null)} stay>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (ready) onDone(controlledAnswer(lines, values)); }}>
        <p className="muted small" style={{ margin: 0 }}>{t(block ? 'ph_askHelpBlock' : 'ph_askHelpWarn')}</p>
        {lines.map((l, i) => (
          <ControlledFields key={l.lineNo} name={i18n.name(l.itemName)} value={values[i]!} autoFocus={i === 0}
            onChange={(v) => setValues((vs) => vs.map((x, j) => (j === i ? v : x)))} />
        ))}
        {lines.length > 1 && <button type="button" className="link-btn small" style={{ alignSelf: 'flex-start' }} disabled={!values[0]!.patient.trim()} onClick={sameForAll}>{t('ph_sameForAll')}</button>}
        {block && !ready && <div className="small" style={{ color: 'var(--bad)' }}>{t('ph_askNeedsAll')}</div>}
        <div className="row">
          <button type="submit" className="btn primary" disabled={!ready}><Icon name="check" size={16} />{t('ph_record')}</button>
          {!block && <button type="button" className="btn" onClick={() => onDone([])}>{t('ph_later')}</button>}
          <button type="button" className="btn" onClick={() => onDone(null)}>{t('ph_backToSale')}</button>
        </div>
      </form>
    </Modal>
  );
}

/** How long a Pay waits for what the question needs before it goes on without asking. */
const ASK_WAIT_MS = 3_000;
/** How old the list of controlled medicines may be before it is read again (behind the sale, never in its way). */
const IDS_FRESH_MS = 5 * 60_000;

/** `p`, or null when it takes longer than `ms`. */
const within = <T,>(p: Promise<T>, ms: number): Promise<T | null> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    p.then((v) => { clearTimeout(timer); resolve(v); }, () => { clearTimeout(timer); resolve(null); });
  });

// When the question was last put to a person and answered (a record, or "Later"): the reminder after that sale
// (useControlledPrompt) does not ask the same thing a second time.
let answeredAt = 0;
const ANSWER_HOLDS_MS = 2 * 60_000;

/**
 * 2.1: who each controlled medicine goes to, asked before the sale is posted. `ask` answers with what to send along
 * (`controlled` of api.postInvoice, or of a till sale): an empty list when there is nothing to send, null when the
 * person closed the question, and then the sale is not posted.
 *
 * A sale with no controlled medicine is answered at once, with no request: the list of controlled medicines is read
 * when the screen opens and kept in memory. A list or a rule that cannot be read (or takes over a few seconds) never
 * holds a sale up: nothing is asked, and the sale's lines show as missing in the log, to be recorded afterwards.
 * `refresh`: reads the list again (a sale the server refused for want of a patient the screen did not ask for).
 * `refused`: the server refused the sale for another reason, and it stays on the screen: the next question for the same
 * buyer opens with what was typed. In this screen's memory only, and dropped by that question, or by `forget`.
 * `early` false: the list is read when a sale is posted, not when the screen opens (a page of many orders).
 */
export function useControlledBefore(early = true): {
  dialog: ReactNode; ask(sale: ControlledSale): Promise<ControlledAtPost[] | null>; refresh(): void; refused(): void; forget(): void;
} {
  const on = usePharmacyOn();
  const [open, setOpen] = useState<{ lines: ControlledAskLine[]; block: boolean } | null>(null);
  const answer = useRef<((records: ControlledAtPost[] | null) => void) | null>(null);
  const last = useRef<{ buyer: string; records: TypedRecord[] } | null>(null);
  const typed = useRef<{ buyer: string; records: TypedRecord[] } | null>(null);
  const known = useRef<{ ids: ReadonlySet<string> | null; at: number; loading: Promise<ReadonlySet<string> | null> | null; policy: ControlledPolicy | null }>({ ids: null, at: 0, loading: null, policy: null });
  const load = useCallback((): Promise<ReadonlySet<string> | null> => {
    const k = known.current;
    if (!k.loading) {
      k.loading = pharmacyApi.controlledItemIds().then((r): ReadonlySet<string> | null => { k.ids = new Set(r); k.at = Date.now(); return k.ids; }, () => null)
        .finally(() => { k.loading = null; });
    }
    return k.loading;
  }, []);
  useEffect(() => { if (on && early) void load(); }, [on, early, load]);
  // a question left open when the screen goes away is closed: its sale is not posted
  useEffect(() => () => { answer.current?.(null); answer.current = null; }, []);
  const finish = (records: ControlledAtPost[] | null) => {
    setOpen(null);
    if (records) answeredAt = Date.now();
    answer.current?.(records);
    answer.current = null;
  };
  const ask = useCallback(async (sale: ControlledSale): Promise<ControlledAtPost[] | null> => {
    answeredAt = 0;
    if (!on) return [];
    const k = known.current;
    const buyer = sale.buyer ?? '';
    const before = typed.current?.buyer === buyer ? typed.current.records : [];
    typed.current = null;
    last.current = null;
    const records = await controlledQuestion({ ...sale, lines: withTyped(sale.lines, before) }, {
      ids: async () => {
        // the list in memory answers at once; an old one is read again behind the sale
        if (k.ids) { if (Date.now() - k.at > IDS_FRESH_MS) void load(); return k.ids; }
        return within(load(), ASK_WAIT_MS);
      },
      // the rule as it is now (an admin may have changed it since the screen opened); the one last read when it can't be
      policy: async () => {
        const now = await within(api.medicineSettings(), ASK_WAIT_MS);
        if (now) k.policy = now.controlledPolicy;
        return k.policy;
      }
    }, (lines, block) => new Promise((resolve) => {
      answer.current?.(null);
      answer.current = resolve;
      setOpen({ lines, block });
    }));
    if (records?.length) {
      last.current = {
        buyer, records: records.flatMap(({ lineNo, ...record }) => { const line = sale.lines.find((l) => l.lineNo === lineNo); return line ? [{ itemId: line.itemId, record }] : []; })
      };
    }
    return records;
  }, [on, load]);
  const refused = useCallback(() => { typed.current = last.current; last.current = null; }, []);
  const forget = useCallback(() => { typed.current = null; last.current = null; }, []);
  const refresh = useCallback(() => { if (on) { known.current.at = 0; void load(); } }, [on, load]);
  return { dialog: open ? <ControlledAsk lines={open.lines} block={open.block} onDone={finish} /> : null, ask, refresh, refused, forget };
}

// a sale posted from the invoice editor, whose page opens next: that page asks (the editor is gone by then)
let askOnOpen: string | null = null;

/** The invoice editor posted sale `invoiceId` and goes to its page: the page asks for its controlled medicines. */
export function askControlledOnOpen(invoiceId: string): void {
  askOnOpen = invoiceId;
}

/**
 * After a sale is posted: when it sold controlled medicines whose details are missing, the dialog asks for them now
 * (or later, from the pharmacy log). `openedId`: the sale whose page this is, asked for once if the editor posted it.
 * 2.1: the question is put before the sale now (useControlledBefore), so this is only for what is still missing with
 * nobody asked: a sale whose question could not be read. A person who answered the question just before (a record for
 * some lines, or "Later") is not asked again here.
 */
export function useControlledPrompt(openedId?: string): { dialog: ReactNode; check(invoiceId: string): void } {
  const on = usePharmacyOn();
  const [lines, setLines] = useState<ControlledLine[] | null>(null);
  const check = useCallback((invoiceId: string) => {
    if (!on) return;
    const answered = Date.now() - answeredAt < ANSWER_HOLDS_MS;
    answeredAt = 0;
    if (answered) return;
    pharmacyApi.controlled({ missing: '1' }).then((all) => {
      const mine = controlledOf(all, invoiceId);
      if (mine.length) setLines(mine);
    }, () => {});
  }, [on]);
  useEffect(() => {
    if (!on || !openedId || askOnOpen !== openedId) return;
    askOnOpen = null;
    check(openedId);
  }, [on, openedId, check]);
  return { dialog: lines ? <ControlledRecord lines={lines} onDone={() => setLines(null)} /> : null, check };
}
