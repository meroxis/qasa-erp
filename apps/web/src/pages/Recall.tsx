import { useEffect, useState, type ReactNode } from 'react';
import { EmptyState, ErrorBox, Icon, useData, useLoad, useMay, usePageNav } from '../components.tsx';
import { isKey, useI18n, type I18n, type Key } from '../i18n.ts';
import { go, href } from '../router.ts';
import { displayPhone } from '../share.ts';
import { batchesApi, type BatchFound, type RecallCustomer, type RecallView } from '../industry/batches-api.ts';
import { BatchHoldDialog, holdInPlan } from '../industry/BatchFields.tsx';
import { LockedFeature } from '../industry/LockedFeature.tsx';
import { CompanyPrintFooter, PaperLetterhead } from '../industry/PrintDocument.tsx';
import { printDocument } from '../industry/printing.ts';
import { Paper, PrintPart, printPart } from '../industry/PrintPart.tsx';
import { HeldNote } from './Expiry.tsx';
import { unitName } from './Items.tsx';

/**
 * Batch recall (2.1, stock → Batch recall): one batch, where it is and who has it, as the records say. `batchId`: the
 * batch the link names (#/recall/<batchId>, from the Expiry & batches page); without one, the search for it. It changes
 * nothing: a batch is held with the button, and what a customer brings back is the sales return of its own invoice.
 */
export function Recall({ batchId }: { batchId?: string }) {
  const { plan } = useData();
  if (plan && !holdInPlan(plan)) return <LockedFeature feature="pharmacy" icon="box" />;
  return batchId ? <RecallOf batchId={batchId} /> : <RecallSearch />;
}

function RecallSearch() {
  const { t } = useI18n();
  usePageNav({ key: 'rcl_title', group: 'gStock' });
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  // (asked once the typing stops, not for every letter)
  useEffect(() => {
    const id = setTimeout(() => setQ(typed.trim()), 250);
    return () => clearTimeout(id);
  }, [typed]);
  const found = useLoad(() => batchesApi.find(q), [q]);
  const rows = found.data ?? [];
  return (
    <div className="stack">
      <p className="muted" style={{ margin: 0 }}>{t('rcl_help')}</p>
      <input className="input" type="search" style={{ maxWidth: 480 }} autoFocus maxLength={100} placeholder={t('rcl_search')} aria-label={t('rcl_search')} value={typed} onChange={(e) => setTyped(e.target.value)} />
      <ErrorBox error={found.error} />
      {rows.length > 0 && <FoundBatches rows={rows} title={t(q ? 'rcl_found' : 'rcl_heldNow')} />}
      {rows.length === 0 && (
        <div className="card">
          {q && found.data
            ? <EmptyState compact icon="search" title={t('rcl_noneFound')} text="" />
            : <EmptyState icon="box" title={t('rcl_pick')} text={t('rcl_pickHelp')} action={{ label: t('ex_title'), href: href('expiry'), icon: 'clock' }} />}
        </div>
      )}
    </div>
  );
}

export function FoundBatches({ rows, title }: { rows: readonly BatchFound[]; title: string }) {
  const i18n = useI18n();
  const { t } = i18n;
  return (
    <div className="card">
      <div className="card-head"><h3 style={{ margin: 0 }}>{title}</h3></div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>{t('ex_batch')}</th><th>{t('item')}</th><th>{t('ex_expiry')}</th><th className="amount">{t('rcl_left')}</th></tr></thead>
          <tbody>
            {rows.map((b) => (
              <tr key={b.batchId} className="click" onClick={() => go(`recall/${b.batchId}`)}>
                <td><a className="ltr" href={href(`recall/${b.batchId}`)} onClick={(e) => e.stopPropagation()}>{b.number || t('ex_noNumber')}</a>{b.held && <> <span className="chip bad">{t('ex_held')}</span></>}</td>
                <td>{i18n.name(b.itemName)} <span className="muted small ltr">{b.itemCode}</span></td>
                <td>{b.expiry ? i18n.date(b.expiry) : '—'}</td>
                <td className="amount">{i18n.qty(b.onHandMilli)} <span className="muted small">{unitName(i18n, b.unit)}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function RecallOf({ batchId }: { batchId: string }) {
  const { t } = useI18n();
  usePageNav({ key: 'rcl_title', group: 'gStock' });
  const { data, error, reload } = useLoad(() => batchesApi.recall(batchId), [batchId]);
  const [holding, setHolding] = useState(false);
  // one customer's note goes to the printer: drawn first (a new object each time, so the same one prints again)
  const [note, setNote] = useState<RecallCustomer | null>(null);
  useEffect(() => { if (note) printPart('rcl-note'); }, [note]);
  const may = useMay();
  if (error) {
    return (
      <div className="stack">
        <ErrorBox error={error} />
        <div><a className="btn" href={href('recall')}><Icon name="search" size={16} />{t('rcl_another')}</a></div>
      </div>
    );
  }
  if (!data) return null;
  const b = data.batch;
  return (
    <div className="stack">
      <div className="row no-print" style={{ flexWrap: 'wrap' }}>
        <a className="btn" href={href('recall')}><Icon name="search" size={16} />{t('rcl_another')}</a>
        <span className="spacer" />
        {(b.held ? may('batchRelease') : may('batchHold')) && <button type="button" className={'btn' + (b.held ? '' : ' danger')} onClick={() => setHolding(true)}>{t(b.held ? 'ex_release' : 'ex_hold')}</button>}
        <button type="button" className="btn" onClick={() => void printDocument('report')}><Icon name="printer" size={16} />{t('rcl_printList')}</button>
      </div>
      <PaperLetterhead />
      <RecallReport view={data} onNote={(c) => setNote({ ...c })} />
      <CompanyPrintFooter />
      {holding && <BatchHoldDialog batch={{ id: b.id, number: b.number, expiry: b.expiry, held: b.held, itemName: b.itemName }} onClose={() => setHolding(false)} onDone={() => { setHolding(false); reload(); }} />}
      {note && <PrintPart id="rcl-note"><ReturnNote view={data} customer={note} /></PrintPart>}
    </div>
  );
}

/** What a move that is no sale, purchase or return of one was called: an adjustment by its reason, the others by their document. */
function moveName(m: RecallView['other'][number], t: I18n['t']): string {
  const reason = `adj_r_${m.reason ?? ''}`;
  if (m.reason && isKey(reason)) return t(reason);
  const key = `src_${m.sourceType}`;
  return isKey(key) ? t(key) : m.sourceType;
}

const movePath = (m: RecallView['other'][number]): string | null => !m.sourceId ? null
  : m.sourceType.startsWith('adjustment') ? `stock-adjustment/${m.sourceId}`
    : m.sourceType.startsWith('opening') || m.sourceType.startsWith('transfer') ? `stock-doc/${m.sourceId}`
      : m.sourceType.startsWith('sale') || m.sourceType.startsWith('purchase') ? `invoice/${m.sourceId}` : null;

/** The report, on the screen and on paper. `onNote`: prints one customer's return note. */
export function RecallReport({ view, onNote }: { view: RecallView; onNote(c: RecallCustomer): void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const may = useMay();
  // the purchases and the stock documents open for someone who sees the books; a sale opens for the others too
  const books = useData().seesBooks !== false;
  const { batch: b, totals, gaps } = view;
  const unit = unitName(i18n, b.unit);
  const qty = (milli: number) => `${i18n.qty(milli)} ${unit}`;
  const withCustomers = totals.soldMilli - totals.customerReturnsMilli;
  const tiles: [Key, number][] = [['rcl_inStock', totals.onHandMilli], ['rcl_withCustomers', withCustomers], ['rcl_in', totals.inMilli], ['rcl_sold', totals.soldMilli]];
  // the rest of the sum, only where there is some: they explain a figure that doesn't add up at first sight
  const rest = ([['rcl_back', totals.customerReturnsMilli], ['rcl_toSupplier', totals.toSupplierMilli], ['rcl_writtenOff', totals.writtenOffMilli], ['rcl_other', totals.otherMilli]] as [Key, number][]).filter(([, v]) => v !== 0);
  const unsaid = [
    ...(view.partial ? [t('rcl_partial')] : []),
    ...(gaps.walkInInvoices > 0 ? [t('rcl_gapWalkIn', { n: i18n.int(gaps.walkInInvoices), q: qty(gaps.walkInMilli) })] : []),
    ...(gaps.noNumber ? [t('rcl_gapNoNumber')] : []),
    ...(gaps.salesBeforeTracking ? [t('rcl_gapBefore')] : []),
    ...(gaps.soldWhileHeldMilli > 0 ? [t('rcl_gapHeld', { q: qty(gaps.soldWhileHeldMilli) })] : [])
  ];
  const link = (path: string | null, text: string | null, open = true): ReactNode => (path && open ? <a className="ltr" href={href(path)}>{text ?? '—'}</a> : <span className="ltr">{text ?? '—'}</span>);
  return (
    <>
      <div className="card pad">
        <div className="paper-title print-only">{t('rcl_title')}</div>
        <h2 style={{ margin: 0 }}>{i18n.name(b.itemName)} <span className="muted small ltr">{b.itemCode}</span></h2>
        <div>
          {t('ex_batch')}: <strong className="ltr">{b.number || t('ex_noNumber')}</strong>
          {b.expiry && <> · {t('ex_expiry')}: <span className="num">{i18n.date(b.expiry)}</span></>}
          <span className="muted small"> · {t('rcl_asOf', { d: i18n.dateTime(new Date().toISOString()) })}</span>
        </div>
        <HeldNote batch={b} i18n={i18n} />
      </div>
      <div className="alert info">{t('rcl_records')}</div>
      <div className="grid-4">
        {tiles.map(([key, v]) => <div key={key} className="card pad tile"><div className="label">{t(key)}</div><div className="value num">{i18n.qty(v)} <span className="muted small">{unit}</span></div></div>)}
      </div>
      {rest.length > 0 && <div className="muted small">{rest.map(([key, v]) => `${t(key)}: ${qty(v)}`).join(' · ')}</div>}

      {unsaid.length > 0 && (
        <div className="alert warn">
          <strong>{t('rcl_gaps')}</strong>
          <ul style={{ margin: '4px 0 0' }}>{unsaid.map((x) => <li key={x}>{x}</li>)}</ul>
        </div>
      )}

      <Section title={t('rcl_where')} empty={view.holdings.length ? null : t('rcl_noneLeft')}>
        <table className="table">
          <thead><tr><th>{t('warehouse')}</th><th className="amount">{t('qty')}</th></tr></thead>
          <tbody>
            {view.holdings.map((h) => (
              <tr key={h.warehouseId}>
                <td>
                  {i18n.name(h.warehouseName)} <span className="muted small ltr">{h.warehouseCode}</span>
                  {h.van && <span className="muted small"> · {t('rcl_vanOf', { u: h.van.repName })}</span>}
                  {h.branchName && <span className="muted small"> · {h.branchName}</span>}
                </td>
                <td className="amount">{qty(h.qtyMilli)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section title={t('rcl_who')} empty={view.customers.length ? null : t('rcl_noSales')} help={view.customers.some((c) => c.partyId && c.netMilli > 0) ? t('rcl_noteHelp') : undefined}>
        <table className="table">
          <thead><tr><th>{t('customer')}</th><th>{t('date')}</th><th className="amount">{t('rcl_sold')}</th><th className="amount">{t('rcl_returned')}</th><th className="amount">{t('rcl_net')}</th><th className="no-print" /></tr></thead>
          {view.customers.map((c) => (
            <tbody key={c.partyId ?? 'none'}>
              <tr>
                <td colSpan={2}>
                  <strong>{c.partyId ? <a href={href(`party/${c.partyId}`)}>{c.partyName ?? '—'}</a> : t('rcl_noName')}</strong>
                  {c.phone && <>{' '}<span className="muted small ltr">{displayPhone(c.phone)}</span></>}
                </td>
                <td className="amount"><strong>{i18n.qty(c.soldMilli)}</strong></td>
                <td className="amount"><strong>{i18n.qty(c.returnedMilli)}</strong></td>
                <td className="amount"><strong>{qty(c.netMilli)}</strong></td>
                <td className="no-print">{c.partyId && c.netMilli > 0 && <button type="button" className="btn small" onClick={() => onNote(c)}><Icon name="printer" size={14} />{t('rcl_printNote')}</button>}</td>
              </tr>
              {c.invoices.map((s) => (
                <tr key={s.invoiceId}>
                  <td style={{ paddingInlineStart: 28 }}>{link(`invoice/${s.invoiceId}`, s.number)}{s.afterHold && <> <span className="chip warn">{t('rcl_afterHold')}</span></>}</td>
                  <td>{i18n.date(s.date)}</td>
                  <td className="amount">{i18n.qty(s.soldMilli)}</td>
                  <td className="amount">{i18n.qty(s.returnedMilli)}</td>
                  <td className="amount">{i18n.qty(s.netMilli)}</td>
                  {/* the invoice's own return, opened at once: what comes back is chosen and posted there */}
                  <td className="no-print">{s.netMilli > 0 && may('sale') && <a className="btn small ghost" href={href(`invoice/${s.invoiceId}/return`)}>{t('actReturnItems')}</a>}</td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </Section>

      <Section title={t('rcl_from')} empty={view.received.length ? null : t('rcl_noReceived')}>
        <table className="table">
          <thead><tr><th>{t('supplier')}</th><th>{t('rcl_kind')}</th><th>{t('date')}</th><th className="amount">{t('qty')}</th><th className="amount">{t('rcl_returned')}</th><th className="no-print" /></tr></thead>
          <tbody>
            {view.received.map((r) => (
              <tr key={r.invoiceId ?? r.consignmentDocId ?? r.date}>
                <td>{r.partyName ?? '—'}</td>
                <td>{t(r.invoiceId ? 'src_purchase' : 'src_consignment_receipt')} {link(r.invoiceId && `invoice/${r.invoiceId}`, r.number, books)}</td>
                <td>{i18n.date(r.date)}</td>
                <td className="amount">{qty(r.qtyMilli)}</td>
                <td className="amount">{i18n.qty(r.returnedMilli)}</td>
                <td className="no-print">{r.invoiceId && totals.onHandMilli > 0 && r.qtyMilli > r.returnedMilli && may('purchase') && <a className="btn small ghost" href={href(`invoice/${r.invoiceId}/return`)}>{t('ex_returnSupplier')}</a>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      {view.other.length > 0 && (
        <Section title={t('rcl_other')} empty={null}>
          <table className="table">
            <thead><tr><th>{t('rcl_kind')}</th><th>{t('date')}</th><th className="amount">{t('qty')}</th></tr></thead>
            <tbody>
              {view.other.map((m, n) => (
                <tr key={`${m.sourceType}|${m.sourceId ?? n}`}>
                  <td>{moveName(m, t)} {m.number && link(movePath(m), m.number, books || m.sourceType.startsWith('sale'))}</td>
                  <td>{i18n.date(m.date)}</td>
                  <td className="amount">{i18n.qty(m.qtyMilli, { plus: true })} <span className="muted small">{unit}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}
    </>
  );
}

function Section({ title, empty, help, children }: { title: string; empty: string | null; help?: string | undefined; children: ReactNode }) {
  return (
    <div className="card">
      <div className="card-head"><h3 style={{ margin: 0 }}>{title}</h3>{help && <span className="muted small no-print">{help}</span>}</div>
      {empty ? <p className="muted pad" style={{ margin: 0 }}>{empty}</p> : <div className="table-wrap">{children}</div>}
    </div>
  );
}

/** A paper for one customer: the batch, what they have of it by the records, room for what is handed over, and two signatures. */
export function ReturnNote({ view, customer: c }: { view: RecallView; customer: RecallCustomer }) {
  const i18n = useI18n();
  const { t } = i18n;
  const b = view.batch;
  const unit = unitName(i18n, b.unit);
  const left = c.invoices.filter((s) => s.netMilli > 0);
  return (
    <Paper title={t('rcl_note')} sub={i18n.dateTime(new Date().toISOString())}>
      <div><strong>{c.partyName ?? '—'}</strong>{c.phone && <>{' '}<span className="ltr">{displayPhone(c.phone)}</span></>}</div>
      <div>{i18n.name(b.itemName)} <span className="ltr">{b.itemCode}</span></div>
      <div>{t('ex_batch')}: <strong className="ltr">{b.number || t('ex_noNumber')}</strong>{b.expiry && <> · {t('ex_expiry')}: <span className="num">{i18n.date(b.expiry)}</span></>}</div>
      <p>{t('rcl_noteText')}</p>
      <table>
        <thead><tr><th>{t('rcl_invoice')}</th><th>{t('date')}</th><th className="num">{t('qty')}</th><th className="num">{t('rcl_handed')}</th></tr></thead>
        <tbody>
          {left.map((s) => <tr key={s.invoiceId}><td className="ltr">{s.number ?? '—'}</td><td>{i18n.date(s.date)}</td><td className="num">{i18n.qty(s.netMilli)} {unit}</td><td className="num">____________</td></tr>)}
          <tr><td colSpan={2}><strong>{t('total')}</strong></td><td className="num"><strong>{i18n.qty(c.netMilli)} {unit}</strong></td><td className="num">____________</td></tr>
        </tbody>
      </table>
      <p className="small">{t('rcl_records')}</p>
      <p className="small">{t('rcl_signCustomer')} ____________ &nbsp; {t('rcl_signReceiver')} ____________</p>
    </Paper>
  );
}
