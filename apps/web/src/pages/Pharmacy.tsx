import { useState, type ReactNode } from 'react';
import { formatQty } from '@qasa/core';
import { api, type ControlledPolicy } from '../api.ts';
import { EmptyState, ErrorBox, Icon, Modal, SearchCombo, downloadCsv, useData, useLoad, useMay, useToast, type PickOption } from '../components.tsx';
import { isKey, useI18n, type Key } from '../i18n.ts';
import { go, href } from '../router.ts';
import { DOSAGE_FORMS, pharmacyApi, type ControlledLine, type ControlledRegister, type DosageForm, type MedicineView, type PharmaDetails, type RegisterRow } from '../industry/pharmacy-api.ts';
import type { BatchReportRow } from '../industry/batches-api.ts';
import { MoreRows, ROWS_AT_ONCE } from '../industry/LongList.tsx';
import { printDocument } from '../industry/printing.ts';
import { CompanyPrintFooter, PaperLetterhead } from '../industry/PrintDocument.tsx';
import { ExpiryChip } from './Expiry.tsx';
import { unitName } from './Items.tsx';
import { PlanNote } from '../plan-note.tsx';

type Tab = 'medicines' | 'alternatives' | 'near' | 'controlled';

/** The tabs someone sees: the controlled-medicines log (patients and prescriptions) needs the sales permission, as on the server. */
export const pharmacyTabs = (sales: boolean): Tab[] => (sales ? ['medicines', 'alternatives', 'near', 'controlled'] : ['medicines', 'alternatives', 'near']);

/** What a line of the controlled log offers: Record until it is recorded, then Correct for an admin only (the server's rule). */
export const controlledAction = (line: Pick<ControlledLine, 'missing' | 'recordedAt'>, admin: boolean): 'record' | 'correct' | null =>
  line.missing && !line.recordedAt ? 'record' : admin ? 'correct' : null;

/**
 * الصيدلية (Pro): medicines with their pharmacy details, alternatives by generic name, near expiry (2.1: with who each
 * batch was bought from), and the controlled medicines: the log of their sales and the register of each one.
 */
export function Pharmacy({ admin = false, sales = false }: { admin?: boolean; sales?: boolean }) {
  const { t } = useI18n();
  const { plan } = useData();
  const allowed = !!plan?.features.includes('pharmacy');
  const [tab, setTab] = useState<Tab>('medicines');
  const tabs = pharmacyTabs(sales);
  const shown = tabs.includes(tab) ? tab : 'medicines';
  return (
    <div className="stack">
      {!allowed && <div className="alert info"><PlanNote k="phm_needsPro" /> <a href={href('plans')}>{t('planLicense')}</a></div>}
      <div className="tabs no-print">
        {tabs.map((x) => (
          <button key={x} type="button" aria-pressed={shown === x} onClick={() => setTab(x)}>
            {t(x === 'medicines' ? 'ph_medicines' : x === 'alternatives' ? 'ph_alternatives' : x === 'near' ? 'ph_nearExpiry' : 'ph_controlledLog')}
          </button>
        ))}
      </div>
      {allowed && shown === 'medicines' && <Medicines />}
      {allowed && shown === 'alternatives' && <Alternatives />}
      {allowed && shown === 'near' && <NearExpiry />}
      {allowed && sales && shown === 'controlled' && <Controlled admin={admin} />}
    </div>
  );
}

const formKey = (f: DosageForm) => `ph_form_${f}` as Key;

/** `more`: the row after the last one that says how many are not shown yet. */
function MedicineTable({ rows, more, onEdit }: { rows: MedicineView[]; more?: ReactNode; onEdit?(m: MedicineView): void }) {
  const i18n = useI18n();
  const { t } = i18n;
  return (
    <table className="table">
      <thead>
        <tr>
          <th>{t('item')}</th><th>{t('ph_generic')}</th><th>{t('ph_form')}</th><th>{t('ph_strength')}</th><th>{t('ph_shelf')}</th>
          <th className="amount">{t('available')}</th><th>{t('ph_nearestExpiry')}</th><th className="amount">{t('salePrice')}</th>{onEdit && <th />}
        </tr>
      </thead>
      <tbody>
        {rows.map((m) => (
          <tr key={m.itemId}>
            <td>
              <a href={href(`item/${m.itemId}`)}>{i18n.name(m.name)}</a> <span className="muted small ltr">{m.code}</span>
              {m.rxOnly && <span className="chip warn" style={{ marginInlineStart: 6 }}>Rx</span>}
              {m.controlled && <span className="chip bad" style={{ marginInlineStart: 6 }}>{t('ph_controlled')}</span>}
            </td>
            <td>{m.genericName}</td>
            <td>{t(formKey(m.form))}</td>
            <td className="ltr">{m.strength}</td>
            <td className="ltr">{m.shelf}</td>
            <td className="amount">{i18n.qty(m.stockMilli)} <span className="muted small">{unitName(i18n, m.unit)}</span></td>
            <td>{m.nearestExpiry ? <span className="num">{i18n.date(m.nearestExpiry)}</span> : '—'}</td>
            <td className="amount">{i18n.money(m.price, m.currency)}</td>
            {onEdit && <td><button type="button" className="btn icon ghost" aria-label={t('actEdit')} title={t('actEdit')} onClick={() => onEdit(m)}><Icon name="edit" size={16} /></button></td>}
          </tr>
        ))}
        {more}
      </tbody>
    </table>
  );
}

export function Medicines() {
  const i18n = useI18n();
  const { t } = i18n;
  const [q, setQ] = useState('');
  const [form, setForm] = useState<DosageForm | ''>('');
  const [editing, setEditing] = useState<string | null>(null);
  const [pick, setPick] = useState('');
  const can = useMay()('medicine');
  // a pharmacy has thousands of medicines: the first few hundred, the others when asked for
  const [count, setCount] = useState(ROWS_AT_ONCE);
  const list = useLoad(() => pharmacyApi.firstMedicines({ ...(q.trim() ? { q: q.trim() } : {}), ...(form ? { form } : {}) }, count), [q, form, count]);
  const items = useLoad(() => api.items({ active: 'true' }), []);
  const options: PickOption[] = (items.data ?? []).filter((it) => it.trackStock).map((it) => ({ id: it.id, code: it.code, label: i18n.name(it.name), search: `${it.name.ar} ${it.name.en} ${it.name.ku} ${it.barcode}` }));
  return (
    <div className="stack">
      <div className="row">
        {can && (
          <div style={{ minWidth: 260 }}>
            <SearchCombo value={pick} options={options} onChange={(v) => { if (v) setEditing(v); setPick(''); }} placeholder={t('ph_addMedicine')} ariaLabel={t('ph_addMedicine')} />
          </div>
        )}
        <span className="spacer" />
        <select className="input" style={{ width: 160 }} value={form} onChange={(e) => { setForm(e.target.value as DosageForm | ''); setCount(ROWS_AT_ONCE); }} aria-label={t('ph_form')}>
          <option value="">{t('all')}</option>
          {DOSAGE_FORMS.map((f) => <option key={f} value={f}>{t(formKey(f))}</option>)}
        </select>
        <input className="input" style={{ width: 220 }} type="search" placeholder={t('search')} aria-label={t('search')} value={q} onChange={(e) => { setQ(e.target.value); setCount(ROWS_AT_ONCE); }} />
      </div>
      <ErrorBox error={list.error} />
      <div className="card">
        {list.data && (list.data.items.length ? <MedicineTable rows={list.data.items}
          more={<MoreRows hidden={list.data.total - list.data.items.length} columns={can ? 9 : 8} onMore={() => setCount((n) => n + ROWS_AT_ONCE)} onAll={() => setCount(Number.POSITIVE_INFINITY)} />}
          {...(can ? { onEdit: (m: MedicineView) => setEditing(m.itemId) } : {})} /> : <EmptyState compact icon="pill" title={t('ph_noDetails')} text="" />)}
      </div>
      {editing && <MedicineForm itemId={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); list.reload(); }} />}
    </div>
  );
}

function MedicineForm({ itemId, onClose, onSaved }: { itemId: string; onClose(): void; onSaved(): void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const toast = useToast();
  const current = useLoad(() => pharmacyApi.medicine(itemId), [itemId]);
  const [form, setForm] = useState<PharmaDetails | null>(null);
  const [error, setError] = useState<unknown>(null);
  const m = current.data;
  const v = form ?? (m ? { genericName: m.genericName, form: m.form, strength: m.strength, manufacturer: m.manufacturer, rxOnly: m.rxOnly, controlled: m.controlled, shelf: m.shelf } : null);
  async function save() {
    if (!v) return;
    setError(null);
    try {
      await pharmacyApi.save(itemId, v);
      toast(t('saved'));
      onSaved();
    } catch (e) {
      setError(e);
    }
  }
  return (
    <Modal title={m ? `${m.code} — ${i18n.name(m.name)}` : t('phm_title')} onClose={onClose}>
      <ErrorBox error={current.error} />
      {v && (
        <div className="stack">
          <label className="field"><span>{t('ph_generic')}</span><input className="input" maxLength={200} value={v.genericName} onChange={(e) => setForm({ ...v, genericName: e.target.value })} autoFocus /></label>
          <div className="grid-2">
            <label className="field"><span>{t('ph_form')}</span>
              <select className="input" value={v.form} onChange={(e) => setForm({ ...v, form: e.target.value as DosageForm })}>
                {DOSAGE_FORMS.map((f) => <option key={f} value={f}>{t(formKey(f))}</option>)}
              </select>
            </label>
            <label className="field"><span>{t('ph_strength')}</span><input className="input ltr" maxLength={60} placeholder="500 mg" value={v.strength} onChange={(e) => setForm({ ...v, strength: e.target.value })} /></label>
            <label className="field"><span>{t('ph_manufacturer')}</span><input className="input" maxLength={200} value={v.manufacturer} onChange={(e) => setForm({ ...v, manufacturer: e.target.value })} /></label>
            <label className="field"><span>{t('ph_shelf')}</span><input className="input ltr" maxLength={60} value={v.shelf} onChange={(e) => setForm({ ...v, shelf: e.target.value })} /></label>
          </div>
          <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={v.rxOnly} onChange={(e) => setForm({ ...v, rxOnly: e.target.checked })} />{t('ph_rxOnly')}</label>
          <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={v.controlled} onChange={(e) => setForm({ ...v, controlled: e.target.checked })} />{t('ph_controlled')}</label>
          {m && m.alternatives.length > 0 && (
            <div className="stack" style={{ gap: 4 }}>
              <strong>{t('ph_alternatives')}</strong>
              {m.alternatives.slice(0, 8).map((a) => (
                <div key={a.itemId} className="row small" style={{ gap: 8 }}>
                  <span style={{ flex: 1 }}>{i18n.name(a.name)} <span className="muted ltr">{a.strength}</span></span>
                  <span className="num">{i18n.qty(a.stockMilli)}</span>
                  <span className="num">{i18n.money(a.price, a.currency)}</span>
                </div>
              ))}
            </div>
          )}
          <ErrorBox error={error} />
          <div className="row">
            <button type="button" className="btn primary" onClick={() => void save()}><Icon name="check" size={16} />{t('save')}</button>
            <button type="button" className="btn" onClick={onClose}>{t('cancel')}</button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function Alternatives() {
  const { t } = useI18n();
  const [generic, setGeneric] = useState('');
  const list = useLoad(() => (generic.trim() ? pharmacyApi.alternatives(generic.trim()) : Promise.resolve([])), [generic]);
  return (
    <div className="stack">
      <input className="input" style={{ maxWidth: 360 }} type="search" placeholder={t('ph_searchGeneric')} aria-label={t('ph_searchGeneric')} value={generic} onChange={(e) => setGeneric(e.target.value)} autoFocus />
      <ErrorBox error={list.error} />
      {(list.data?.length ?? 0) > 0 && <div className="card"><MedicineTable rows={list.data!} /></div>}
    </div>
  );
}

export function NearExpiry() {
  const i18n = useI18n();
  const { t } = i18n;
  const list = useLoad(() => pharmacyApi.nearExpiry(), []);
  const rows = list.data ?? [];
  // 1.4: the value of the stock is not sent to someone who may not see cost: no such column
  const cost = useData().seesCost !== false && rows.every((r) => r.value !== undefined);
  return (
    <div className="stack">
      <div className="row no-print">
        <span className="spacer" />
        <a className="btn" href={href('expiry')}><Icon name="clock" size={16} />{t('ex_title')}</a>
        <button type="button" className="btn" onClick={() => void printDocument('report')}><Icon name="printer" size={16} />{t('print')}</button>
      </div>
      <PaperLetterhead />
      <ErrorBox error={list.error} />
      <div className="card">
        {list.data && rows.length === 0 && <EmptyState compact icon="clock" title={t('ex_none')} text="" />}
        {rows.length > 0 && <div className="table-wrap"><NearExpiryTable rows={rows} cost={cost} /></div>}
      </div>
      <CompanyPrintFooter />
    </div>
  );
}

/**
 * The medicines near their expiry date. 2.1: who each batch was last bought from, when the server sent it (as on the
 * expiry page), and for whoever may buy, the way to send it back: the purchase's own return, opened at once.
 */
export function NearExpiryTable({ rows, cost }: { rows: readonly BatchReportRow[]; cost: boolean }) {
  const i18n = useI18n();
  const { t } = i18n;
  const suppliers = rows.some((r) => r.supplier !== undefined);
  const mayReturn = useMay()('purchase');
  return (
    <table className="table">
      <thead>
        <tr>
          <th>{t('item')}</th><th>{t('ex_batch')}</th><th>{t('ex_expiry')}</th><th>{t('warehouse')}</th><th className="amount">{t('qty')}</th>{cost && <th className="amount">{t('stockValue')}</th>}
          {suppliers && <th>{t('supplier')}</th>}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={`${r.batchId}|${r.warehouseId}`}>
            <td>{i18n.name(r.itemName)} <span className="muted small ltr">{r.itemCode}</span></td>
            <td className="ltr">{r.batch || t('ex_noNumber')}</td>
            <td><ExpiryChip state={r.state} expiry={r.expiry} i18n={i18n} /></td>
            <td>{i18n.name(r.warehouseName)}</td>
            <td className="amount">{i18n.qty(r.qtyMilli)}</td>
            {cost && <td className="amount">{i18n.money(r.value ?? 0, 'IQD')}</td>}
            {suppliers && (
              <td>
                {r.supplier ? (
                  <>
                    {r.supplier.name}
                    <div className="muted small"><a className="ltr" href={href(`invoice/${r.supplier.invoiceId}`)}>{r.supplier.invoiceNumber ?? '—'}</a> · {i18n.date(r.supplier.date)}</div>
                    {/* (what goes back is chosen there) */}
                    {mayReturn && <a className="btn small no-print" href={href(`invoice/${r.supplier.invoiceId}/return`)}>{t('ex_returnSupplier')}</a>}
                  </>
                ) : <span className="muted">—</span>}
              </td>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * The controlled medicines tab: the company's rule (an admin), then the log of the sales, or the register of one
 * medicine (2.1).
 */
function Controlled({ admin }: { admin: boolean }) {
  const { t } = useI18n();
  const [view, setView] = useState<'log' | 'register'>('log');
  return (
    <div className="stack">
      <ControlledPolicy />
      <div className="track no-print" role="tablist" style={{ alignSelf: 'flex-start' }}>
        {(['log', 'register'] as const).map((v) => (
          <button key={v} type="button" role="tab" aria-selected={view === v} aria-pressed={view === v} onClick={() => setView(v)}>{t(v === 'log' ? 'ph_viewLog' : 'ph_viewRegister')}</button>
        ))}
      </div>
      {view === 'log' ? <ControlledLog admin={admin} /> : <ControlledRegisterView />}
    </div>
  );
}

/**
 * 2.1: what happens when a controlled medicine is sold with nobody named, the company's own rule: shown to whoever may
 * change it (an admin, as the server says), with one plain sentence for each choice.
 */
function ControlledPolicy() {
  const { t } = useI18n();
  const toast = useToast();
  const mayChange = useMay()('medicineSettings');
  const rules = useLoad(() => (mayChange ? api.medicineSettings() : Promise.resolve(null)), [mayChange]);
  const [error, setError] = useState<unknown>(null);
  if (!mayChange) return null;
  const change = async (controlledPolicy: ControlledPolicy) => {
    setError(null);
    try {
      await api.updateMedicineSettings({ controlledPolicy });
      toast(t('saved'));
      rules.reload();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <>
      <ErrorBox error={rules.error ?? error} />
      {rules.data && <PolicyChoice policy={rules.data.controlledPolicy} onChange={(p) => void change(p)} />}
    </>
  );
}

/** The two choices of the rule, each with what it does. */
export function PolicyChoice({ policy, onChange }: { policy: ControlledPolicy; onChange(policy: ControlledPolicy): void }) {
  const { t } = useI18n();
  return (
    <fieldset className="card pad stack no-print" style={{ gap: 8 }}>
      <legend><strong>{t('ph_policyTitle')}</strong></legend>
      {(['warn', 'block'] as const).map((p) => (
        <label key={p} className="row" style={{ gap: 8, alignItems: 'flex-start', flexWrap: 'nowrap' }}>
          <input type="radio" name="ph-controlled-policy" checked={policy === p} onChange={() => onChange(p)} />
          <span><strong>{t(p === 'warn' ? 'ph_policy_warn' : 'ph_policy_block')}</strong><br /><span className="muted small">{t(p === 'warn' ? 'ph_policy_warnText' : 'ph_policy_blockText')}</span></span>
        </label>
      ))}
    </fieldset>
  );
}

function ControlledLog({ admin }: { admin: boolean }) {
  const i18n = useI18n();
  const { t } = i18n;
  const [missing, setMissing] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [editing, setEditing] = useState<ControlledLine | null>(null);
  const list = useLoad(() => pharmacyApi.controlled({ ...(from ? { from } : {}), ...(to ? { to } : {}), ...(missing ? { missing: '1' as const } : {}) }), [from, to, missing]);
  const rows = list.data ?? [];
  const exportCsv = () => downloadCsv('controlled.csv', [
    [t('date'), t('number'), t('item'), t('qty'), t('ex_batch'), t('customer'), t('ph_buyerLicence'), t('ph_patient'), t('ph_prescriber'), t('ph_prescriptionNo'), t('ph_rxSeenCol')],
    ...rows.map((l) => [
      l.date, l.invoiceNumber ?? '', i18n.name(l.itemName), formatQty(l.qtyMilli), l.batches.join(' '), l.partyName ?? '', l.partyLicence ?? '',
      l.patient ?? '', l.prescriber ?? '', l.prescriptionNo ?? '', l.rxSeen ? t('ph_rxSeenYes') : ''
    ])
  ]);
  return (
    <div className="stack">
      <div className="row no-print">
        <label className="field"><span>{t('from')}</span><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="field"><span>{t('to')}</span><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <label className="row" style={{ gap: 8, alignSelf: 'end' }}><input type="checkbox" checked={missing} onChange={(e) => setMissing(e.target.checked)} />{t('ph_onlyMissing')}</label>
        <span className="spacer" />
        <button type="button" className="btn" disabled={!rows.length} onClick={exportCsv}><Icon name="download" size={16} />{t('exportExcel')}</button>
        <button type="button" className="btn" onClick={() => void printDocument('report')}><Icon name="printer" size={16} />{t('print')}</button>
      </div>
      <PaperLetterhead />
      <ErrorBox error={list.error} />
      <div className="card">
        {list.data && rows.length === 0 && <EmptyState compact icon="pill" title={t('ph_controlledLog')} text="" />}
        {rows.length > 0 && <div className="table-wrap"><ControlledLogTable rows={rows} admin={admin} onEdit={setEditing} /></div>}
      </div>
      <CompanyPrintFooter />
      {editing && <ControlledRecord lines={[editing]} correcting={controlledAction(editing, admin) === 'correct'} onDone={() => { setEditing(null); list.reload(); }} />}
    </div>
  );
}

/**
 * The log's lines. 2.1: who bought (the customer, with their licence number as it was on the day of the sale) and
 * whether the prescription was seen. A line is missing when it names nobody: no patient, and no licence number of the
 * buyer (the server's `missing`); a sale to a licensed buyer has no patient and is not missing.
 */
export function ControlledLogTable({ rows, admin, onEdit }: { rows: readonly ControlledLine[]; admin: boolean; onEdit(line: ControlledLine): void }) {
  const i18n = useI18n();
  const { t } = i18n;
  return (
    <table className="table">
      <thead>
        <tr>
          <th>{t('date')}</th><th>{t('number')}</th><th>{t('item')}</th><th className="amount">{t('qty')}</th><th>{t('ex_batch')}</th><th>{t('customer')}</th>
          <th>{t('ph_patient')}</th><th>{t('ph_prescriber')}</th><th>{t('ph_prescriptionNo')}</th><th>{t('ph_rxSeenCol')}</th><th className="no-print" />
        </tr>
      </thead>
      <tbody>
        {rows.map((l) => (
          <tr key={`${l.invoiceId}|${l.lineNo}`}>
            <td className="num">{i18n.date(l.date)}</td>
            <td><a className="ltr num" href={href(`invoice/${l.invoiceId}`)} onClick={(e) => { e.preventDefault(); go(`invoice/${l.invoiceId}`); }}>{l.invoiceNumber}</a></td>
            <td>{i18n.name(l.itemName)}</td>
            <td className="amount">{i18n.qty(l.qtyMilli)}</td>
            <td className="ltr">{l.batches.join(', ')}</td>
            <td>
              {l.partyName ?? ''}
              {l.partyLicence && <div className="muted small">{t('ph_buyerLicence')}: <bdi className="ltr">{l.partyLicence}</bdi></div>}
            </td>
            <td style={l.missing ? { color: 'var(--bad)' } : undefined}>{l.patient || (l.missing ? t('ph_missing') : '—')}</td>
            <td>{l.prescriber ?? ''}</td>
            <td className="ltr">{l.prescriptionNo ?? ''}</td>
            <td>{l.rxSeen ? t('ph_rxSeenYes') : ''}</td>
            <td className="no-print">
              {controlledAction(l, admin) && (
                <button type="button" className="btn small" onClick={() => onEdit(l)}>{t(controlledAction(l, admin) === 'correct' ? 'ph_correct' : 'ph_record')}</button>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A register row's kind in the reader's words (the names of the item's stock card), or as the server wrote it. */
const kindName = (kind: string, t: (key: Key) => string): string => {
  const key = `src_${kind}`;
  return isKey(key) ? t(key) : kind;
};

/** Who a register row's quantity went to: the patient, or the buyer's licence number kept with the sale. */
const toWhom = (r: Pick<RegisterRow, 'patient' | 'partyLicence'>, licenceLabel: string): string =>
  r.patient ?? (r.partyLicence ? `${licenceLabel}: ${r.partyLicence}` : '');

/** 2.1: the register of one controlled medicine: pick it and a period; Excel and print. */
export function ControlledRegisterView() {
  const i18n = useI18n();
  const { t } = i18n;
  const [itemId, setItemId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  // (every one of them: the box finds a medicine only among those it has)
  const medicines = useLoad(() => pharmacyApi.firstMedicines({ controlled: '1' }, Number.POSITIVE_INFINITY), []);
  const options: PickOption[] = (medicines.data?.items ?? []).map((m) => ({ id: m.itemId, code: m.code, label: i18n.name(m.name), search: `${m.name.ar} ${m.name.en} ${m.name.ku} ${m.genericName} ${m.barcode}` }));
  const register = useLoad(() => (itemId ? pharmacyApi.register({ itemId, ...(from ? { from } : {}), ...(to ? { to } : {}) }) : Promise.resolve(null)), [itemId, from, to]);
  const data = itemId ? register.data : null;
  const exportCsv = () => {
    if (!data) return;
    downloadCsv(`controlled-register-${data.item.code}.csv`, [
      [`${data.item.code} ${i18n.name(data.item.name)}`, from, to],
      [t('date'), t('colType'), t('number'), t('ph_party'), t('ph_toWhom'), t('movesIn'), t('movesOut'), t('balance')],
      ['', t('ph_openingQty'), '', '', '', '', '', formatQty(data.openingMilli)],
      ...data.rows.map((r) => [
        r.date, kindName(r.kind, t), r.number ?? '', r.partyName ?? '', toWhom(r, t('ph_buyerLicence')),
        r.inMilli ? formatQty(r.inMilli) : '', r.outMilli ? formatQty(r.outMilli) : '', formatQty(r.balanceMilli)
      ]),
      ['', t('ph_closingQty'), '', '', '', '', '', formatQty(data.closingMilli)]
    ]);
  };
  return (
    <div className="stack">
      <div className="row no-print">
        <div style={{ minWidth: 280 }}>
          <SearchCombo value={itemId} options={options} onChange={setItemId} placeholder={t('ph_registerPick')} ariaLabel={t('ph_registerPick')} />
        </div>
        <label className="field"><span>{t('from')}</span><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="field"><span>{t('to')}</span><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <span className="spacer" />
        <button type="button" className="btn" disabled={!data} onClick={exportCsv}><Icon name="download" size={16} />{t('exportExcel')}</button>
        <button type="button" className="btn" disabled={!data} onClick={() => void printDocument('report')}><Icon name="printer" size={16} />{t('print')}</button>
      </div>
      <PaperLetterhead />
      <ErrorBox error={medicines.error ?? (itemId ? register.error : null)} />
      {!itemId && <p className="muted no-print" style={{ margin: 0 }}>{t('ph_registerPickHelp')}</p>}
      {data && <RegisterTable data={data} from={from} to={to} />}
      <CompanyPrintFooter />
    </div>
  );
}

/**
 * The register as a table: the quantity before the period, every move with who it came from or went to and the
 * quantity left after it, and the quantity at the end. Quantities only; the line of help says where they come from.
 */
export function RegisterTable({ data, from = '', to = '' }: { data: ControlledRegister; from?: string; to?: string }) {
  const i18n = useI18n();
  const { t } = i18n;
  const qty = (milli: number) => i18n.qty(milli);
  return (
    <div className="card">
      <div style={{ padding: '12px 16px' }}>
        <div className="paper-title print-only">{t('ph_viewRegister')}</div>
        <h2 style={{ margin: 0 }}>{i18n.name(data.item.name)} <span className="muted small ltr">{data.item.code}</span> <span className="muted small">{unitName(i18n, data.item.unit)}</span></h2>
        {(from || to) && <div className="muted small num">{from ? i18n.date(from) : '…'} – {to ? i18n.date(to) : '…'}</div>}
        <p className="muted small" style={{ margin: '6px 0 0' }}>{t('ph_registerHelp')}</p>
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>{t('date')}</th><th>{t('colType')}</th><th>{t('number')}</th><th>{t('ph_party')}</th><th>{t('ph_toWhom')}</th>
              <th className="amount">{t('movesIn')}</th><th className="amount">{t('movesOut')}</th><th className="amount">{t('balance')}</th>
            </tr>
          </thead>
          <tbody>
            <tr><td colSpan={7}><strong>{t('ph_openingQty')}</strong></td><td className="amount"><strong>{qty(data.openingMilli)}</strong></td></tr>
            {data.rows.length === 0 && <tr><td colSpan={8} className="muted">{t('noStockMoves')}</td></tr>}
            {data.rows.map((r, n) => (
              <tr key={n}>
                <td className="num">{i18n.date(r.date)}</td>
                <td>{kindName(r.kind, t)}</td>
                <td><span className="ltr num">{r.number ?? ''}</span></td>
                <td>{r.partyName ?? ''}</td>
                <td>{r.patient ?? (r.partyLicence ? <>{t('ph_buyerLicence')}: <bdi className="ltr">{r.partyLicence}</bdi></> : '')}</td>
                <td className="amount">{r.inMilli ? qty(r.inMilli) : ''}</td>
                <td className="amount">{r.outMilli ? qty(r.outMilli) : ''}</td>
                <td className="amount">{qty(r.balanceMilli)}</td>
              </tr>
            ))}
            <tr><td colSpan={7}><strong>{t('ph_closingQty')}</strong></td><td className="amount"><strong>{qty(data.closingMilli)}</strong></td></tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** What is typed about one controlled line: who it goes to, and whether the prescription was seen. */
export interface ControlledValues { patient: string; prescriber: string; prescriptionNo: string; rxSeen: boolean }

/**
 * The lines a Record press saves: those with a patient (the others stay missing in the log, for later). `licensed`
 * (2.1): a line whose buyer's licence number is kept with the sale names its buyer already, so it is saved with or
 * without a patient.
 */
export const recordableLines = (values: readonly { patient: string }[], licensed: readonly boolean[] = []): number[] =>
  values.flatMap((v, i) => (v.patient.trim() || licensed[i] ? [i] : []));

/**
 * The fields of one controlled line: the patient, the prescriber, the prescription number and (2.1) the "prescription
 * seen" tick. The same in the question before a sale (PharmacyPrompts.tsx) and in the record made or corrected afterwards.
 */
export function ControlledFields({ name, value, onChange, autoFocus = false, licence }: {
  name: string; value: ControlledValues; onChange(value: ControlledValues): void; autoFocus?: boolean;
  /** the buyer's licence number kept with the sale: shown, never typed here */
  licence?: string | null | undefined;
}) {
  const { t } = useI18n();
  return (
    <fieldset className="card pad stack" style={{ gap: 6 }}>
      <legend><strong>{name}</strong></legend>
      {licence && <div className="muted small">{t('ph_buyerLicence')}: <bdi className="ltr">{licence}</bdi></div>}
      <label className="field"><span>{t('ph_patient')}</span><input className="input" maxLength={200} autoComplete="off" autoFocus={autoFocus} value={value.patient} onChange={(e) => onChange({ ...value, patient: e.target.value })} /></label>
      <div className="grid-2">
        <label className="field"><span>{t('ph_prescriber')}</span><input className="input" maxLength={200} autoComplete="off" value={value.prescriber} onChange={(e) => onChange({ ...value, prescriber: e.target.value })} /></label>
        <label className="field"><span>{t('ph_prescriptionNo')}</span><input className="input ltr" maxLength={100} autoComplete="off" value={value.prescriptionNo} onChange={(e) => onChange({ ...value, prescriptionNo: e.target.value })} /></label>
      </div>
      <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={value.rxSeen} onChange={(e) => onChange({ ...value, rxSeen: e.target.checked })} />{t('ph_rxSeen')}</label>
    </fieldset>
  );
}

/**
 * Asks for the patient, prescriber and prescription number of each controlled line of a sale already posted: from the
 * log, and after a sale whose question was not answered before it (a sale a cut-off till kept, a company from before
 * 2.1's habit). The patient is required, except on a line whose buyer's licence number is kept with the sale.
 */
export function ControlledRecord({ lines, correcting = false, onDone }: {
  lines: (Pick<ControlledLine, 'invoiceId' | 'lineNo' | 'itemName' | 'patient' | 'prescriber' | 'prescriptionNo'> & Partial<Pick<ControlledLine, 'rxSeen' | 'partyLicence'>>)[];
  correcting?: boolean; onDone(): void;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const toast = useToast();
  const [values, setValues] = useState<ControlledValues[]>(() => lines.map((l) => ({ patient: l.patient ?? '', prescriber: l.prescriber ?? '', prescriptionNo: l.prescriptionNo ?? '', rxSeen: !!l.rxSeen })));
  const [error, setError] = useState<unknown>(null);
  const ready = recordableLines(values, lines.map((l) => !!l.partyLicence));
  async function save() {
    setError(null);
    // nothing to save: no "Saved" for nothing (the button is off until a patient is typed)
    if (ready.length === 0) return;
    try {
      for (const i of ready) {
        const v = values[i]!;
        await pharmacyApi.record(lines[i]!.invoiceId, lines[i]!.lineNo, { patient: v.patient, prescriber: v.prescriber, prescriptionNo: v.prescriptionNo, rxSeen: v.rxSeen });
      }
      toast(t('saved'));
      onDone();
    } catch (e) {
      setError(e);
    }
  }
  return (
    <Modal title={t(correcting ? 'ph_correctTitle' : 'ph_recordTitle')} onClose={onDone}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <p className="muted small" style={{ margin: 0 }}>{t(correcting ? 'ph_correctHelp' : 'ph_recordHelp')}</p>
        {lines.map((l, i) => (
          <ControlledFields key={`${l.invoiceId}|${l.lineNo}`} name={i18n.name(l.itemName)} value={values[i]!} licence={l.partyLicence} autoFocus={i === 0}
            onChange={(v) => setValues((vs) => vs.map((x, j) => (j === i ? v : x)))} />
        ))}
        <ErrorBox error={error} />
        {ready.length === 0 && <div className="small" style={{ color: 'var(--bad)' }}>{t('err_ph_patient_required')}</div>}
        <div className="row">
          <button type="submit" className="btn primary" disabled={ready.length === 0}><Icon name="check" size={16} />{t(correcting ? 'ph_correct' : 'ph_record')}</button>
          <button type="button" className="btn" onClick={onDone}>{t('ph_later')}</button>
        </div>
      </form>
    </Modal>
  );
}
