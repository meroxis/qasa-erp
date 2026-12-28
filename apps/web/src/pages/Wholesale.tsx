import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { bonusQtyText, isExpired, pairBonus, rateFromX100, todayIso, type BonusRow, type CurrencyCode, type UnitCode } from '@qasa/core';
import { api, ApiError, type ControlledAtPost, type ItemView, type LicencePolicy, type PartyView } from '../api.ts';
import { AccountCombo, AmountInput, EmptyState, ErrorBox, Modal, QtyInput, SearchCombo, useData, useLoad, usePageNav, useToast, type PickOption } from '../components.tsx';
import { useI18n, type I18n, type Key } from '../i18n.ts';
import { href } from '../router.ts';
import { salePriceFor, unitLabel } from '../industry/units.ts';
import { pricesApi, type PriceQuote } from '../industry/prices-api.ts';
import { useRatePrefill } from '../industry/fx-prefill.ts';
import { parseRateText } from '../industry/quick-voucher.ts';
import { BatchPick } from '../industry/BatchFields.tsx';
import { askForLines } from '../industry/controlled-ask.ts';
import { partyOption } from '../industry/PartyPicker.tsx';
import { useControlledBefore } from '../industry/PharmacyPrompts.tsx';
import {
  wholesaleApi, type CollectionView, type DocState, type LineBatches, type OrderInput, type OrderLineInput, type OrderLineView, type OrderView, type RepView, type ShortDatedLine,
  type StockLine, type VanDay, type VanMoveBody, type WsOrderStatus, type WsOutcome, type WsSettings
} from '../industry/wholesale-api.ts';
import { LockedFeature } from '../industry/LockedFeature.tsx';
import { Paper, PrintPart, PrintPartButton } from '../industry/PrintPart.tsx';
import { PlanNote } from '../plan-note.tsx';
import { convertAmount } from './currency-switch.ts';

/**
 * الجملة والتوزيع (1.8): the rep's day on their route (visits, orders, collections), the sales orders with credit
 * control (approved in the office, delivered as a posted sale invoice), the vans (loads, unloads, the day's count),
 * collections and handovers to the office, reps and routes, the reports and the rules. A rep sees only their own; the
 * server decides that on every request. Quantities and sale prices only: no cost or stock value here.
 * 2.1: a quantity given free beside the paid one ("10 + 2"), the batches of a van's load and of a delivery, and the
 * customer's recorded licence where the company asks for it.
 */

export type WholesaleTab = 'day' | 'orders' | 'vans' | 'money' | 'reps' | 'reports' | 'settings';
export const WHOLESALE_TABS: readonly WholesaleTab[] = ['day', 'orders', 'vans', 'money', 'reps', 'reports', 'settings'];
const TAB_LABEL: Record<WholesaleTab, Key> = {
  day: 'ws_tabDay', orders: 'ws_tabOrders', vans: 'ws_tabVans', money: 'ws_tabMoney', reps: 'ws_tabReps', reports: 'ws_tabReports', settings: 'ws_tabSettings'
};
const ADMIN_TABS: ReadonlySet<WholesaleTab> = new Set(['reps', 'settings']);
/** The tabs someone sees: reps, routes and the rules are an admin's. */
export const wholesaleTabsFor = (admin: boolean): WholesaleTab[] => WHOLESALE_TABS.filter((k) => admin || !ADMIN_TABS.has(k));
const NAV = { key: 'ws_title' as Key, group: 'gIndustry' as Key };
const WEEKDAYS: Key[] = ['ws_weekday0', 'ws_weekday1', 'ws_weekday2', 'ws_weekday3', 'ws_weekday4', 'ws_weekday5', 'ws_weekday6'];
const OUTCOMES: WsOutcome[] = ['order', 'no_order', 'closed', 'collected'];

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>;
}

/** A form's busy state, its error and a run that toasts and reloads on success. */
function useAction(onDone: () => void) {
  const { t } = useI18n();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      toast(t('ws_saved'));
      onDone();
      return true;
    } catch (e) {
      setError(e);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

/**
 * The dollar's rate of a form: the rate board's for its day (else the company's) until someone writes their own, as on an
 * invoice. A paper already in dollars keeps its own (`saved`). `rateX100` is 0 while there is none to send.
 */
function useDollarRate(currency: CurrencyCode, day: string, saved?: number): { rateX100: number; box: ReactNode } {
  const { t } = useI18n();
  const { settings } = useData();
  const [text, setText] = useState(() => { const first = saved ?? settings?.defaultRateX100; return first ? String(rateFromX100(first)) : ''; });
  const prefill = useRatePrefill({ active: saved === undefined, currency, date: day, setRateText: setText });
  return {
    rateX100: parseRateText(text) ?? 0,
    box: currency === 'USD' && <Field label={t('ws_rate')}><input className="input num" inputMode="decimal" value={text} onChange={(e) => { prefill.typed(); setText(e.target.value); }} /></Field>
  };
}

const stateKey = (s: DocState): Key => (s === 'approved' ? 'ws_state_approved' : s === 'waiting' ? 'ws_state_waiting' : s === 'cancelled' ? 'ws_state_cancelled' : 'ws_state_rejected');

function RepPicker({ reps, value, onChange }: { reps: readonly RepView[]; value: string; onChange(id: string): void }) {
  const { t } = useI18n();
  if (reps.length <= 1) return null;
  return (
    <Field label={t('ws_rep')}>
      <select className="input" value={value} onChange={(e) => onChange(e.target.value)}>
        {reps.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
      </select>
    </Field>
  );
}

/* ---------- the page ---------- */

/** 2.0.0: without the plan, what the page does and how to get it (LockedFeature), not its tabs over an empty page. */
export function Wholesale(props: { tab?: WholesaleTab }) {
  const { plan } = useData();
  if (plan && !plan.features.includes('wholesale')) return <LockedFeature feature="wholesale" icon="truck" />;
  return <WholesalePage {...props} />;
}

function WholesalePage({ tab: asked = 'day' }: { tab?: WholesaleTab }) {
  const { t } = useI18n();
  const { permissions } = useData();
  const admin = !!permissions?.includes('admin');
  const tabs = wholesaleTabsFor(admin);
  const tab = tabs.includes(asked) ? asked : 'day';
  usePageNav(NAV);
  const setup = useLoad(() => wholesaleApi.settings(), []);
  const reps = useLoad(() => wholesaleApi.reps(), []);
  // the company's rule about a customer's licence; where it can't be read nothing is shown (the server decides anyway)
  const rules = useLoad(() => api.medicineSettings(), []);
  const licencePolicy = rules.data?.licencePolicy ?? 'off';
  if (setup.error) return <ErrorBox error={setup.error} />;
  const list = reps.data ?? [];
  return (
    <div className="stack">
      {setup.data && !setup.data.available && <div className="alert"><PlanNote k="ws_needsPlan" /> <a href={href('plans')}>{t('planLicense')}</a></div>}
      <div className="row no-print" style={{ flexWrap: 'wrap' }}>
        <div className="track" role="tablist">
          {tabs.map((k) => (
            <a key={k} role="tab" aria-selected={tab === k} aria-pressed={tab === k} className="btn" style={{ border: 'none' }}
              href={href(k === 'day' ? 'wholesale' : `wholesale/${k}`)}>{t(TAB_LABEL[k])}</a>
          ))}
        </div>
      </div>
      {reps.error ? <ErrorBox error={reps.error} /> : null}
      {tab !== 'reps' && tab !== 'settings' && tab !== 'reports' && reps.data && !list.length && <EmptyState icon="truck" title={t('ws_title')} text={t('ws_noReps')} />}
      {tab === 'day' && list.length > 0 && <Day reps={list} licencePolicy={licencePolicy} />}
      {tab === 'orders' && <Orders reps={list} licencePolicy={licencePolicy} />}
      {tab === 'vans' && list.length > 0 && <Vans reps={list} />}
      {tab === 'money' && list.length > 0 && <Money reps={list} settings={setup.data?.settings ?? null} />}
      {tab === 'reps' && <Reps reps={list} onChange={reps.reload} />}
      {tab === 'reports' && <Reports />}
      {tab === 'settings' && setup.data && (rules.data || !!rules.error) && (
        <Settings settings={setup.data.settings} licencePolicy={rules.data?.licencePolicy ?? null} onChange={() => { setup.reload(); rules.reload(); }} />
      )}
    </div>
  );
}

/* ---------- the rep's day ---------- */

function Day({ reps, licencePolicy }: { reps: RepView[]; licencePolicy: LicencePolicy }) {
  const i18n = useI18n();
  const { t } = i18n;
  const [repId, setRepId] = useState(reps[0]!.id);
  const [date, setDate] = useState(todayIso());
  const day = useLoad(() => wholesaleApi.day(repId, date), [repId, date]);
  const [ordering, setOrdering] = useState<string | null>(null);
  const [collecting, setCollecting] = useState<string | null>(null);
  const { error, run } = useAction(day.reload);
  return (
    <div className="stack">
      <div className="row" style={{ flexWrap: 'wrap', alignItems: 'end' }}>
        <RepPicker reps={reps} value={repId} onChange={setRepId} />
        <Field label={t('ws_date')}><input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value || todayIso())} /></Field>
        {day.data && <span className="muted">{t(WEEKDAYS[day.data.weekday]!)}</span>}
        {day.data && day.data.stops.length > 0 && <PrintPartButton id="ws-route" label={t('ux_printRoute')} />}
      </div>
      <p className="muted small" style={{ margin: 0 }}>{t('ws_phoneHelp')}</p>
      <ErrorBox error={day.error ?? error} />
      {day.data && !day.data.stops.length && <div className="alert info">{t('ws_noStops')}</div>}
      {day.data && day.data.stops.length > 0 && (
        <div className="card table-wrap">
          <table className="table">
            <thead><tr><th>#</th><th>{t('ws_shop')}</th><th className="num">{t('ws_balance')}</th><th className="num">{t('ws_limit')}</th><th>{t('ws_visit')}</th><th /></tr></thead>
            <tbody>
              {day.data.stops.map((s, i) => (
                <tr key={s.id}>
                  <td className="num">{i18n.int(i + 1)}</td>
                  <td>
                    <div>{s.partyName}</div>
                    <div className="muted small">{s.address}{s.address && s.phone ? ' · ' : ''}{s.phone && <span className="ltr">{s.phone}</span>}</div>
                    {s.overLimit && <span className="chip bad">{t('ws_overLimit')}</span>} {s.overdue && <span className="chip warn">{t('ws_overdue', { n: s.oldestDays })}</span>}
                  </td>
                  <td className="num">{i18n.money(s.balance, 'IQD')}</td>
                  <td className="num">{s.limit === null ? '—' : i18n.money(s.limit, 'IQD')}</td>
                  <td>
                    <select className="input" value="" aria-label={t('ws_visit')}
                      onChange={(e) => { const outcome = e.target.value as WsOutcome; if (outcome) void run(() => wholesaleApi.visit({ repId, partyId: s.partyId, date, outcome })); }}>
                      <option value="">{s.visits.length ? s.visits.map((v) => t(`ws_out_${v}` as Key)).join('، ') : '—'}</option>
                      {OUTCOMES.map((o) => <option key={o} value={o}>{t(`ws_out_${o}` as Key)}</option>)}
                    </select>
                  </td>
                  <td>
                    <div className="row" style={{ gap: 6 }}>
                      <button type="button" className="btn small" onClick={() => setOrdering(s.partyId)}>{t('ws_newOrder')}</button>
                      <button type="button" className="btn small" onClick={() => setCollecting(s.partyId)}>{t('ws_collect')}</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {day.data && day.data.stops.length > 0 && (
        <PrintPart id="ws-route">
          <Paper title={t('ux_routeSheet')} sub={`${reps.find((r) => r.id === repId)?.name ?? ''} · ${i18n.date(date)} · ${t(WEEKDAYS[day.data.weekday]!)}`}>
            <table>
              <thead><tr><th>#</th><th>{t('ws_shop')}</th><th className="num">{t('ws_balance')}</th><th>{t('ux_orderNote')}</th><th>{t('ux_collectedNote')}</th></tr></thead>
              <tbody>
                {day.data.stops.map((s, i) => (
                  <tr key={s.id}>
                    <td>{i18n.int(i + 1)}</td>
                    <td>{s.partyName}<div className="small">{s.address}{s.address && s.phone ? ' · ' : ''}{s.phone && <span className="ltr">{s.phone}</span>}</div></td>
                    <td className="num">{i18n.money(s.balance, 'IQD')}</td><td style={{ minWidth: 140 }} /><td style={{ minWidth: 110 }} />
                  </tr>
                ))}
              </tbody>
            </table>
          </Paper>
        </PrintPart>
      )}
      {ordering && <OrderForm reps={reps} licencePolicy={licencePolicy} repId={repId} partyId={ordering} date={date} onClose={() => { setOrdering(null); day.reload(); }} />}
      {collecting && <CollectForm repId={repId} partyId={collecting} date={date} onClose={() => { setCollecting(null); day.reload(); }} />}
    </div>
  );
}

/* ---------- orders ---------- */

/** A row of the order form: `free` is what is given free beside the quantity (2.1), in the same unit. */
export interface OrderRow { itemId: string; unit: UnitCode | ''; qty: number | null; free: number | null; price: number | null }
/** `byHand`: the price someone wrote, or agreed in the saved order, in the currency it was written in; null: the price list's (orderPrice). */
type Line = Omit<OrderRow, 'price'> & { key: number; byHand: { price: number | null; currency: CurrencyCode } | null };
const emptyLine: Omit<Line, 'key'> = { itemId: '', unit: '', qty: null, free: null, byHand: null };

/**
 * The price a line starts with, by the rules of a sales invoice: what the customer buys the item at (`list`, once it is
 * known), else the item's own price; for another unit its own price, or that of what it holds (always so from a customer's
 * list). In the order's currency at `rateX100`; null while there is no rate to convert it at.
 */
export function orderPrice(it: Pick<ItemView, 'salePrice' | 'saleCurrency' | 'units'>, unit: UnitCode | '', list: Pick<PriceQuote, 'price' | 'source'> | undefined, currency: CurrencyCode, rateX100: number): number | null {
  if (it.saleCurrency !== currency && rateX100 <= 0) return null;
  const inOrder = (price: number) => convertAmount(price, it.saleCurrency, currency, rateX100);
  const own = it.units.find((u) => u.unit === unit)?.salePrice ?? null;
  return salePriceFor(it, unit || null, inOrder(list?.price ?? it.salePrice), { own: own === null ? null : inOrder(own), fromList: !!list && list.source !== 'retail' });
}

/** A line's quantity in the unit it was written in. */
const written = (l: Pick<OrderLineView, 'unit' | 'unitQtyMilli' | 'qtyMilli'>): number => (l.unit ? l.unitQtyMilli ?? l.qtyMilli : l.qtyMilli);

/** An order's lines as the form shows them: a paid line and the free one right after it are one row. */
export const orderRows = (lines: readonly OrderLineView[]): OrderRow[] => pairBonus(lines).map(({ paid, free }) => {
  const line = (paid ?? free)!;
  return { itemId: line.itemId, unit: (line.unit ?? '') as UnitCode | '', qty: paid ? written(paid) : null, free: free ? written(free) : null, price: paid ? paid.unitPrice : null };
});

/**
 * And back again: the paid line, then what is free as a line of its own at price 0 (core bonus.ts). A row with only a
 * free quantity (goods given with another item) is that one line, so nothing written in the form is left out of the order.
 */
export const orderLines = (rows: readonly OrderRow[]): OrderLineInput[] => rows.flatMap((r) => {
  const line = (qty: number, unitPrice: number): OrderLineInput => (r.unit ? { itemId: r.itemId, unit: r.unit, unitQtyMilli: qty, unitPrice } : { itemId: r.itemId, qtyMilli: qty, unitPrice });
  if (!r.itemId) return [];
  return [...(r.qty && r.price !== null ? [line(r.qty, r.price)] : []), ...(r.free ? [line(r.free, 0)] : [])];
});

/** Whether the form can be saved: it orders something, and no row has a quantity that would be left out for want of a price. */
export const orderReady = (rows: readonly OrderRow[]): boolean => orderLines(rows).length > 0 && !rows.some((r) => r.itemId && r.qty && r.price === null);

/** A row's quantity as it is read: "10", or "10 + 2" with what is free (left to right in Arabic and Kurdish too), and its unit. */
export function orderQty(i18n: I18n, { paid, free }: BonusRow<OrderLineView>): string {
  const unit = (paid ?? free)?.unit;
  const qty = i18n.qty(paid ? written(paid) : 0);
  const text = free ? i18n.ltr(bonusQtyText(qty, i18n.qty(written(free)))) : qty;
  return unit ? `${text} ${unitLabel(i18n, unit as UnitCode)}` : text;
}

/**
 * How a customer's licence, as recorded on their card, stands on a day; null: not known here (a server that does not
 * send it). A date already gone by is looked at as of today, as the server does: the order is still to be delivered.
 */
export function licenceState(party: Pick<PartyView, 'licenceNo' | 'licenceExpiry'> | undefined, day: string, today = todayIso()): OrderView['licence'] | null {
  if (!party || party.licenceNo === undefined) return null;
  if (!party.licenceNo) return 'missing';
  return isExpired(party.licenceExpiry ?? null, day < today ? today : day) ? 'ended' : 'ok';
}

/** Said only where the company asks for a licence (Settings), and only what is recorded: no number, or a date gone by. */
export function LicenceChip({ state, expiry, policy }: { state: OrderView['licence'] | null; expiry: string | null | undefined; policy: LicencePolicy }) {
  const i18n = useI18n();
  if (policy === 'off' || !state || state === 'ok') return null;
  return <span className={'chip ' + (policy === 'block' ? 'bad' : 'warn')}>{i18n.t(`ws_licence_${state}`)}{state === 'ended' && expiry ? ` · ${i18n.date(expiry)}` : ''}</span>;
}

/** The customer's licence as it is recorded, for whoever looks over an order: its number and last day (nothing without one). */
export function LicenceLine({ number, expiry }: { number: string | null | undefined; expiry: string | null | undefined }) {
  const i18n = useI18n();
  if (!number) return null;
  return <span className="muted small">{i18n.t('bns_licencePaper')}: <span className="ltr">{number}</span>{expiry && <> · {i18n.t('bns_licenceEnds', { d: i18n.date(expiry) })}</>}</span>;
}

/** The customers to choose from. `error`: they could not be read; the form says so, for an empty list looks like no customer at all. */
function useCustomerList(): { list: PartyView[]; error: unknown } {
  const parties = useLoad(() => api.parties({ type: 'customer', active: 'true' }), []);
  return { list: useMemo(() => parties.data ?? [], [parties.data]), error: parties.error };
}
const customerOptions = (list: readonly PartyView[]): PickOption[] => list.map(partyOption);
/** An item in a picker: found by its code, its name in any of the three languages, and its barcode. */
const itemOption = (i18n: I18n, it: ItemView): PickOption => ({ id: it.id, code: it.code, label: i18n.name(it.name), search: `${it.name.ar} ${it.name.en} ${it.name.ku} ${it.barcode ?? ''}` });
function useCustomers(): { options: PickOption[]; error: unknown } {
  const { list, error } = useCustomerList();
  return { options: useMemo(() => customerOptions(list), [list]), error };
}

export function OrderForm({ reps, licencePolicy, repId, partyId, date, order, onClose }: {
  reps: RepView[]; licencePolicy: LicencePolicy; repId?: string; partyId?: string; date?: string; order?: OrderView; onClose(): void;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const { list: customerList, error: customersError } = useCustomerList();
  const customers = useMemo(() => customerOptions(customerList), [customerList]);
  const items = useLoad(() => api.items({ active: 'true' }), []);
  const warehouses = useLoad(() => api.warehouses(), []);
  const rep = reps.find((r) => r.id === (order?.repId ?? repId)) ?? null;
  const [party, setParty] = useState(order?.partyId ?? partyId ?? '');
  const [day, setDay] = useState(order?.date ?? date ?? todayIso());
  const [currency, setCurrency] = useState<CurrencyCode>(order?.currency ?? 'IQD');
  const { settings, permissions, seesBooks, userKey } = useData();
  // (a dollar order saved at 1.00, the dinars' rate, before 2.1: the day's rate, like a new one)
  const dollar = useDollarRate(currency, day, order?.currency === 'USD' && order.rateX100 !== 100 ? order.rateX100 : undefined);
  const [chosenWarehouse, setWarehouseId] = useState(order?.warehouseId ?? rep?.warehouseId ?? '');
  // until one is chosen, the one the server would take: a rep's own van, else the first the box shows
  const office = seesBooks !== false || !!permissions?.includes('admin');
  const warehouseId = chosenWarehouse || (office ? undefined : reps.find((r) => userKey === `user:${r.userId}`)?.warehouseId) || (warehouses.data ?? []).find((w) => w.active)?.id || '';
  const [notes, setNotes] = useState(order?.notes ?? '');
  const [drafts, setLines] = useState<Line[]>(order ? orderRows(order.lines).map(({ price, ...r }, key) => ({ ...r, key, byHand: { price, currency: order.currency } })) : [{ ...emptyLine, key: 0 }]);
  const { busy, error, run } = useAction(onClose);
  const itemList = items.data ?? [];
  const itemOptions = useMemo(() => itemList.map((it) => itemOption(i18n, it)), [itemList, i18n]);
  const credit = useLoad(() => (party ? wholesaleApi.credit(party) : Promise.resolve(null)), [party]);
  const customer = customerList.find((c) => c.id === party);
  // (until the customers are here, and for one no longer active, what the order itself says)
  const licence = licenceState(customer, day) ?? (order && order.partyId === party ? order.licence : null);

  const setLine = (key: number, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  // the customer's own price of each item (wholesale or retail list), in the item's currency, as the invoice asks for it
  const [lists, setLists] = useState<Readonly<Record<string, PriceQuote>>>({});
  const asked = useRef(new Set<string>());
  const listKey = (itemId: string) => `${party} ${itemId}`;
  useEffect(() => {
    if (!party) return;
    for (const { itemId, byHand } of drafts) {
      const key = listKey(itemId);
      if (!itemId || byHand || asked.current.has(key)) continue;
      asked.current.add(key);
      // (not answered: the item's own price stays, and it is asked again with the next change)
      pricesApi.priceFor(itemId, party).then((q) => setLists((all) => ({ ...all, [key]: q })), () => { asked.current.delete(key); });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [party, drafts]);
  // Prices follow the customer, the currency and the rate, so none is left over from before: a filled-in one is worked
  // out again; one written by hand stays, and is converted only while the order is in the other currency (as a quote's).
  // An item priced in dollars goes into a dinar order at the company's rate
  const priceRate = currency === 'USD' ? dollar.rateX100 : settings?.defaultRateX100 ?? 0;
  const lines = drafts.map((l) => {
    const it = itemList.find((x) => x.id === l.itemId);
    const { byHand } = l;
    const price = !byHand ? (it ? orderPrice(it, l.unit, lists[listKey(l.itemId)], currency, priceRate) : null)
      : byHand.price === null || byHand.currency === currency ? byHand.price
      : priceRate > 0 ? convertAmount(byHand.price, byHand.currency, currency, priceRate) : null;
    return { ...l, price };
  });
  const amount = (l: Pick<OrderRow, 'qty' | 'price'>) => (l.qty && l.price !== null ? Math.round((l.qty * l.price) / 1000) : 0);
  const total = lines.reduce((s, l) => s + amount(l), 0);
  const ready = party && orderReady(lines) && (currency === 'IQD' || dollar.rateX100 > 0);

  const body = (): OrderInput => ({
    partyId: party, date: day, currency, rateX100: currency === 'IQD' ? 100 : dollar.rateX100, notes: notes.trim() || undefined,
    ...(warehouseId ? { warehouseId } : {}), ...(rep ? { repId: rep.id } : {}),
    lines: orderLines(lines)
  });
  return (
    <Modal title={order ? order.number : t('ws_newOrder')} onClose={onClose}>
      <div className="stack return-modal">
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <Field label={t('ws_shop')}><SearchCombo value={party} options={customers} onChange={setParty} placeholder={t('ws_shop')} /></Field>
          <Field label={t('ws_date')}><input className="input" type="date" value={day} onChange={(e) => setDay(e.target.value)} /></Field>
          <Field label={t('ws_currency')}>
            <select className="input" value={currency} onChange={(e) => setCurrency(e.target.value as CurrencyCode)}><option value="IQD">{t('iqdName')}</option><option value="USD">{t('usdName')}</option></select>
          </Field>
          {dollar.box}
          <Field label={t('ws_from')}>
            <select className="input" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              {(warehouses.data ?? []).filter((w) => w.active).map((w) => <option key={w.id} value={w.id}>{w.code} · {i18n.name(w.name)}</option>)}
            </select>
          </Field>
        </div>
        {credit.data && credit.data.verdict !== 'ok' && (
          <div className={'alert' + (credit.data.verdict === 'block' ? '' : ' info')}>
            {credit.data.overLimit && <span className="chip bad">{t('ws_overLimit')}</span>} {credit.data.overdue && <span className="chip warn">{t('ws_overdue', { n: credit.data.oldestDays })}</span>}
            {' '}{t('ws_balance')}: {i18n.money(credit.data.balance, 'IQD')}{credit.data.limit !== null ? ` · ${t('ws_limit')}: ${i18n.money(credit.data.limit, 'IQD')}` : ''}
          </div>
        )}
        <LicenceLine number={customer ? customer.licenceNo : order?.partyLicenceNo} expiry={customer ? customer.licenceExpiry : order?.partyLicenceExpiry} />
        {licencePolicy !== 'off' && licence && licence !== 'ok' && <div><LicenceChip state={licence} expiry={customer ? customer.licenceExpiry : order?.partyLicenceExpiry} policy={licencePolicy} /></div>}
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>{t('ws_item')}</th><th>{t('ws_unit')}</th><th className="num">{t('ws_qty')}</th><th className="num">{t('ws_free')}</th><th className="num">{t('ws_price')}</th><th className="num">{t('ws_total')}</th><th /></tr></thead>
            <tbody>
              {lines.map((l) => {
                const it = itemList.find((x) => x.id === l.itemId);
                return (
                  <tr key={l.key}>
                    <td style={{ minWidth: 220 }}><SearchCombo value={l.itemId} options={itemOptions} onChange={(itemId) => setLine(l.key, { itemId, unit: '', byHand: null })} placeholder={t('ws_item')} /></td>
                    <td>
                      <select className="input" value={l.unit} disabled={!it || !it.units.length} onChange={(e) => setLine(l.key, { unit: e.target.value as UnitCode | '', byHand: null })}>
                        <option value="">{it ? unitLabel(i18n, it.unit) : '—'}</option>
                        {(it?.units ?? []).map((u) => <option key={u.unit} value={u.unit}>{unitLabel(i18n, u.unit)}</option>)}
                      </select>
                    </td>
                    <td><QtyInput value={l.qty} onChange={(v) => setLine(l.key, { qty: v })} ariaLabel={t('ws_qty')} /></td>
                    <td style={{ minWidth: 70 }}><QtyInput value={l.free} onChange={(v) => setLine(l.key, { free: v })} ariaLabel={t('ws_freeQty')} /></td>
                    <td><AmountInput value={l.price} currency={currency} onChange={(price) => setLine(l.key, { byHand: { price, currency } })} ariaLabel={t('ws_price')} /></td>
                    <td className="num">{i18n.money(amount(l), currency)}</td>
                    <td><button type="button" className="btn small" onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((x) => x.key !== l.key) : ls))}>{t('ws_remove')}</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="row">
          <button type="button" className="btn" onClick={() => setLines((ls) => [...ls, { ...emptyLine, key: Math.max(...ls.map((x) => x.key)) + 1 }])}>{t('ws_addLine')}</button>
          <strong style={{ marginInlineStart: 'auto' }}>{t('ws_total')}: {i18n.money(total, currency)}</strong>
        </div>
        <Field label={t('notes')}><input className="input" value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} /></Field>
        <ErrorBox error={error ?? customersError ?? items.error ?? warehouses.error} />
        <div className="row">
          <button type="button" className="btn primary" disabled={busy || !ready}
            onClick={() => void run(() => (order ? wholesaleApi.updateOrder(order.id, body()) : wholesaleApi.createOrder(body())))}>{t('save')}</button>
          <button type="button" className="btn" onClick={onClose}>{t('cancel')}</button>
        </div>
      </div>
    </Modal>
  );
}

/** 2.1: a row of the delivery window: one row is the whole line, more rows share it. */
export interface BatchRow { key: number; batchId: string; qty: number | null }
/** The rows of each line, by the line's number; a line not in it is on automatic. */
export type LinePicks = Readonly<Record<number, readonly BatchRow[]>>;
const AUTOMATIC: readonly BatchRow[] = [{ key: 0, batchId: '', qty: null }];
/** the server takes this many batches for one line */
const MAX_BATCHES = 20;

/** How a line's batches stand: how much of it has none yet (below 0: they are more than the line), and whether it can go. */
export function splitState(line: OrderLineView, rows: readonly BatchRow[]): { left: number; ok: boolean } {
  if (rows.length < 2) return { left: 0, ok: true };
  const left = written(line) - rows.reduce((s, r) => s + (r.qty ?? 0), 0);
  return { left, ok: left === 0 && rows.every((r) => r.batchId && r.qty !== null && r.qty > 0) };
}

/** What the delivery sends: only the lines a batch was chosen for; the server gives the others the earliest expiry first. */
export const lineBatches = (order: OrderView, picks: LinePicks): LineBatches[] => order.lines.filter((l) => l.trackBatches).flatMap((l): LineBatches[] => {
  const rows = picks[l.lineNo] ?? AUTOMATIC;
  if (rows.length < 2) return rows[0]?.batchId ? [{ lineNo: l.lineNo, picks: [{ batchId: rows[0].batchId, qtyMilli: written(l) }] }] : [];
  return [{ lineNo: l.lineNo, picks: rows.map((r) => ({ batchId: r.batchId, qtyMilli: r.qty ?? 0 })) }];
});

/** Before an order with batch-tracked items is delivered: the batch each of them was handed over from, or automatic. */
export function DeliverWindow({ order, picks, busy, error, onChange, onDeliver, onClose }: {
  order: OrderView; picks: LinePicks; busy: boolean; error: unknown; onChange(picks: LinePicks): void; onDeliver(): void; onClose(): void;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const lines = order.lines.filter((l) => l.trackBatches);
  const ready = lines.every((l) => splitState(l, picks[l.lineNo] ?? AUTOMATIC).ok);
  return (
    <Modal title={`${t('ws_deliver')} · ${i18n.ltr(order.number)}`} onClose={onClose}>
      <div className="stack">
        <p className="muted small" style={{ margin: 0 }}>{t('ws_deliverHelp')}</p>
        {lines.map((l) => {
          const rows = picks[l.lineNo] ?? AUTOMATIC;
          const { left, ok } = splitState(l, rows);
          const set = (next: readonly BatchRow[]) => onChange({ ...picks, [l.lineNo]: next });
          const setRow = (key: number, patch: Partial<BatchRow>) => set(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
          return (
            <div key={l.lineNo} className="stack" style={{ gap: 6 }}>
              <div>
                <strong>{l.itemCode} · {i18n.name(l.itemName)}</strong>{' '}
                <span className="muted">{i18n.qty(written(l))}{l.unit ? ` ${unitLabel(i18n, l.unit as UnitCode)}` : ''}</span>
                {l.unitPrice === 0 && <> <span className="chip">{t('ws_free')}</span></>}
              </div>
              {rows.map((r) => (
                <div key={r.key} className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                  <div style={{ flex: 1, minWidth: 220 }}>
                    <BatchPick item={{ id: l.itemId, trackBatches: true }} warehouseId={order.warehouseId} value={r.batchId} heldUsable={false} onChange={(batchId) => setRow(r.key, { batchId })} />
                  </div>
                  {rows.length > 1 && (
                    <>
                      <div style={{ width: 110 }}><QtyInput value={r.qty} onChange={(qty) => setRow(r.key, { qty })} ariaLabel={t('ws_qty')} /></div>
                      <button type="button" className="btn small" onClick={() => set(rows.filter((x) => x.key !== r.key))}>{t('ws_remove')}</button>
                    </>
                  )}
                </div>
              ))}
              {!ok && <div className="muted small" role="status">{left > 0 ? t('ws_batchLeft', { a: i18n.qty(left) }) : left < 0 ? t('ws_batchOver', { a: i18n.qty(-left) }) : t('ws_batchEach')}</div>}
              {rows.length < MAX_BATCHES && (
                <div><button type="button" className="btn small" onClick={() => set([...rows, { key: Math.max(...rows.map((x) => x.key)) + 1, batchId: '', qty: null }])}>{t('ws_addBatch')}</button></div>
              )}
            </div>
          );
        })}
        <ErrorBox error={error} />
        <div className="row">
          <button type="button" className="btn primary" disabled={busy || !ready} onClick={onDeliver}>{t('ws_deliver')}</button>
          <button type="button" className="btn" onClick={onClose}>{t('cancel')}</button>
        </div>
      </div>
    </Modal>
  );
}

/** Approve or deliver, and when the customer is blocked, an admin's override with a reason. */
export function OrderActions({ order, onDone }: { order: OrderView; onDone(): void }) {
  const { t } = useI18n();
  const { permissions } = useData();
  const admin = !!permissions?.includes('admin');
  const [blocked, setBlocked] = useState<'approve' | 'deliver' | null>(null);
  const [reason, setReason] = useState('');
  const [delivering, setDelivering] = useState(false);
  // (kept here, not in the window: an admin's override sends the same batches again)
  const [picks, setPicks] = useState<LinePicks>({});
  const { busy, error, setError, run } = useAction(onDone);
  // 2.1: who a controlled medicine goes to is asked before the order is delivered, as before any sale. The answers are
  // kept beside the batches for the same reason; the list the question needs is read then, not for each order shown.
  const before = useControlledBefore(false);
  const records = useRef<readonly ControlledAtPost[]>([]);
  const going = useRef(false);
  const act = async (step: 'approve' | 'deliver', override?: { reason: string }) => {
    if (going.current) return;
    going.current = true;
    try {
      if (step === 'deliver' && !override) {
        const answers = await askForLines({
          lines: order.lines.map((l) => ({ lineNo: l.lineNo, itemId: l.itemId, itemName: l.itemName, unitPrice: l.unitPrice, qtyMilli: l.qtyMilli, unit: l.unit })), partyLicenceNo: order.partyLicenceNo ?? null, buyer: order.partyId
        }, before.ask);
        if (!answers) return;
        records.current = answers;
      }
      const done = await run(() => (step === 'approve' ? wholesaleApi.approve(order.id, override) : wholesaleApi.deliver(order.id, override, lineBatches(order, picks), records.current)));
      if (done) { setBlocked(null); setDelivering(false); }
      // refused for another reason: the next try opens the question with what was typed, and with the list as it is now
      if (step === 'deliver') {
        if (done) { records.current = []; before.forget(); } else { before.refused(); before.refresh(); }
      }
    } finally {
      going.current = false;
    }
  };
  // the window opens only where there is a batch to choose: any other order is delivered at once, as before
  const deliver = () => {
    if (!order.lines.some((l) => l.trackBatches)) { void act('deliver'); return; }
    setError(null);
    setPicks({});
    setDelivering(true);
  };
  useEffect(() => {
    if (error instanceof ApiError && error.code === 'ws_credit_blocked' && !blocked) setBlocked(order.status === 'draft' ? 'approve' : 'deliver');
  }, [error, blocked, order.status]);
  return (
    <>
      <div className="row" style={{ gap: 6 }}>
        {order.actions.includes('approve') && <button type="button" className="btn small primary" disabled={busy} onClick={() => void act('approve')}>{t('ws_approve')}</button>}
        {order.actions.includes('deliver') && <button type="button" className="btn small primary" disabled={busy} onClick={deliver}>{t('ws_deliver')}</button>}
        {order.actions.includes('cancel') && <button type="button" className="btn small" disabled={busy} onClick={() => void run(() => wholesaleApi.cancel(order.id))}>{t('ws_cancelOrder')}</button>}
      </div>
      {!blocked && !delivering && <ErrorBox error={error} />}
      {before.dialog}
      {delivering && !blocked && !before.dialog && (
        <DeliverWindow order={order} picks={picks} busy={busy} error={error} onChange={setPicks} onDeliver={() => void act('deliver')} onClose={() => { setDelivering(false); setError(null); }} />
      )}
      {blocked && (
        <Modal title={t('ws_blockedTitle')} onClose={() => { setBlocked(null); setError(null); }}>
          <div className="stack">
            <ErrorBox error={error} />
            {admin ? (
              <>
                <p className="muted small" style={{ margin: 0 }}>{t('ws_blockedHelp')}</p>
                <Field label={t('ws_reason')}><input className="input" value={reason} maxLength={300} autoFocus onChange={(e) => setReason(e.target.value)} /></Field>
                <button type="button" className="btn danger" disabled={busy || reason.trim().length < 3} onClick={() => void act(blocked, { reason: reason.trim() })}>{t('ws_override')}</button>
              </>
            ) : null}
          </div>
        </Modal>
      )}
    </>
  );
}

/** An order's lines, on its paper and in its window: each quantity in the unit its price is for, "10 + 2" with what is free. */
function OrderTable({ order, className }: { order: OrderView; className?: string }) {
  const i18n = useI18n();
  const { t } = i18n;
  return (
    <table className={className}>
      <thead><tr><th>{t('item')}</th><th className="num">{t('qty')}</th><th className="num">{t('unitPrice')}</th><th className="num">{t('amount')}</th></tr></thead>
      <tbody>
        {pairBonus(order.lines).map((r) => {
          const l = (r.paid ?? r.free)!;
          return (
            <tr key={l.lineNo}>
              <td>{l.itemCode} · {i18n.name(l.itemName)}</td><td className="num">{orderQty(i18n, r)}</td>
              <td className="num">{i18n.money(l.unitPrice, order.currency)}</td><td className="num">{i18n.money(l.amount, order.currency)}</td>
            </tr>
          );
        })}
        <tr><td colSpan={3}><strong>{t('total')}</strong></td><td className="num"><strong>{i18n.money(order.total, order.currency)}</strong></td></tr>
      </tbody>
    </table>
  );
}

const orderChip = (s: WsOrderStatus): string => 'chip ' + (s === 'delivered' ? 'ok' : s === 'approved' ? 'warn' : '');

/** 2.1: an order to read, once it is no longer changed (or by someone who doesn't change it). */
export function OrderWindow({ order, licencePolicy, onClose }: { order: OrderView; licencePolicy: LicencePolicy; onClose(): void }) {
  const i18n = useI18n();
  const { t } = i18n;
  return (
    <Modal title={`${t('ux_salesOrder')} ${i18n.ltr(order.number)}`} onClose={onClose}>
      <div className="stack return-modal">
        <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
          <strong>{order.partyName}</strong><span className="muted">{i18n.date(order.date)}{order.repName ? ` · ${order.repName}` : ''}</span>
          <span className={orderChip(order.status)}>{t(`ws_status_${order.status}`)}</span>
          <LicenceChip state={order.licence} expiry={order.partyLicenceExpiry} policy={licencePolicy} />
        </div>
        <LicenceLine number={order.partyLicenceNo} expiry={order.partyLicenceExpiry} />
        <div className="table-wrap"><OrderTable order={order} className="table" /></div>
        {order.notes && <p style={{ margin: 0 }}>{order.notes}</p>}
        <div className="row"><button type="button" className="btn" onClick={onClose}>{t('back')}</button></div>
      </div>
    </Modal>
  );
}

/** In the list, under the shop: the items an order gives something free with, "10 + 2". */
export function FreeQuantities({ order }: { order: OrderView }) {
  const i18n = useI18n();
  const rows = pairBonus(order.lines).filter((r) => r.free);
  if (!rows.length) return null;
  const shown = rows.slice(0, 3).map((r) => `${i18n.name(r.free!.itemName)} ${orderQty(i18n, r)}`);
  return <div className="muted small">{shown.join(i18n.lang === 'en' ? ', ' : '، ')}{rows.length > 3 ? ` ${i18n.ltr(`+${i18n.int(rows.length - 3)}`)}` : ''}</div>;
}

function Orders({ reps, licencePolicy }: { reps: RepView[]; licencePolicy: LicencePolicy }) {
  const i18n = useI18n();
  const { t } = i18n;
  const [status, setStatus] = useState<WsOrderStatus | ''>('');
  const list = useLoad(() => wholesaleApi.orders(status ? { status } : {}), [status]);
  const [editing, setEditing] = useState<OrderView | 'new' | null>(null);
  const [reading, setReading] = useState<OrderView | null>(null);
  return (
    <div className="stack">
      <div className="row" style={{ flexWrap: 'wrap', alignItems: 'end' }}>
        <Field label={t('ws_status')}>
          <select className="input" value={status} onChange={(e) => setStatus(e.target.value as WsOrderStatus | '')}>
            <option value="">{t('ws_all')}</option>
            {(['draft', 'approved', 'delivered', 'cancelled'] as const).map((s) => <option key={s} value={s}>{t(`ws_status_${s}`)}</option>)}
          </select>
        </Field>
        <button type="button" className="btn primary" onClick={() => setEditing('new')}>{t('ws_newOrder')}</button>
      </div>
      <ErrorBox error={list.error} />
      {list.data && !list.data.length && <div className="muted">{t('ws_noData')}</div>}
      {list.data && list.data.length > 0 && (
        <div className="card table-wrap">
          <table className="table">
            <thead><tr><th>{t('ws_order')}</th><th>{t('ws_date')}</th><th>{t('ws_shop')}</th><th>{t('ws_rep')}</th><th className="num">{t('ws_total')}</th><th>{t('ws_status')}</th><th /></tr></thead>
            <tbody>
              {list.data.map((o) => (
                <tr key={o.id}>
                  <td className="num ltr">
                    <a href="#" onClick={(e) => { e.preventDefault(); if (o.actions.includes('edit')) setEditing(o); else setReading(o); }}>{o.number}</a>
                  </td>
                  <td>{i18n.date(o.date)}</td>
                  <td>
                    <div>{o.partyName}</div>
                    <FreeQuantities order={o} />
                    {(o.status === 'draft' || o.status === 'approved') && <LicenceChip state={o.licence} expiry={o.partyLicenceExpiry} policy={licencePolicy} />}
                  </td>
                  <td>{o.repName ?? '—'}</td>
                  <td className="num">{i18n.money(o.total, o.currency)}</td>
                  <td>
                    <span className={orderChip(o.status)}>{t(`ws_status_${o.status}`)}</span>
                    {o.limitCheck === 'warn' && <div className="muted small">{t('ws_limitWarn')}</div>}
                    {o.limitCheck === 'override' && <div className="muted small">{t('ws_limitOverride', { r: o.overrideReason ?? '' })}</div>}
                    {o.invoiceId && <div className="small"><a href={href(`invoice/${o.invoiceId}`)}>{t('ws_invoice')} {o.invoiceNumber ?? ''}</a></div>}
                  </td>
                  <td>
                    <div className="row" style={{ gap: 6 }}><OrderActions order={o} onDone={list.reload} /><PrintPartButton id={`ws-order-${o.id}`} /></div>
                    <PrintPart id={`ws-order-${o.id}`}>
                      <Paper title={`${t('ux_salesOrder')} ${o.number}`} sub={`${o.partyName} · ${i18n.date(o.date)}${o.repName ? ` · ${o.repName}` : ''}`}>
                        <LicenceLine number={o.partyLicenceNo} expiry={o.partyLicenceExpiry} />
                        <OrderTable order={o} />
                        {o.notes && <p>{o.notes}</p>}
                      </Paper>
                    </PrintPart>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {reading && <OrderWindow order={reading} licencePolicy={licencePolicy} onClose={() => setReading(null)} />}
      {editing && <OrderForm reps={reps} licencePolicy={licencePolicy} {...(editing === 'new' ? {} : { order: editing })} onClose={() => { setEditing(null); list.reload(); }} />}
    </div>
  );
}

/* ---------- vans ---------- */

export function Vans({ reps }: { reps: RepView[] }) {
  const i18n = useI18n();
  const { t } = i18n;
  const { permissions, seesBooks } = useData();
  const stock = !!permissions?.includes('admin') || !!permissions?.includes('stock');
  // the rep or the stock team counts the van; someone who only reads the books sees the count
  const mayCount = stock || !!permissions?.includes('sales');
  const [repId, setRepId] = useState(reps[0]!.id);
  const [date, setDate] = useState(todayIso());
  const day = useLoad(() => wholesaleApi.vanDay(repId, date), [repId, date]);
  const moves = useLoad(() => wholesaleApi.vanMoves(repId), [repId]);
  const [moving, setMoving] = useState<'load' | 'unload' | null>(null);
  const [counts, setCounts] = useState<Record<string, number | null>>({});
  useEffect(() => setCounts(Object.fromEntries((day.data?.rows ?? []).map((r) => [r.itemId, r.counted]))), [day.data]);
  const reload = () => { day.reload(); moves.reload(); };
  const { busy, error, run } = useAction(reload);
  const d: VanDay | null = day.data;
  const rep = reps.find((r) => r.id === repId) ?? reps[0]!;
  return (
    <div className="stack">
      <div className="row" style={{ flexWrap: 'wrap', alignItems: 'end' }}>
        <RepPicker reps={reps} value={repId} onChange={setRepId} />
        <Field label={t('ws_date')}><input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value || todayIso())} /></Field>
        {stock && <button type="button" className="btn" onClick={() => setMoving('load')}>{t('ws_load')}</button>}
        {stock && <button type="button" className="btn" onClick={() => setMoving('unload')}>{t('ws_unload')}</button>}
        <a className="btn" href={href(`expiry/${rep.warehouseId}`)}>{t('ws_vanBatches')}</a>
      </div>
      <ErrorBox error={day.error ?? error} />
      <div className="row" style={{ gap: 8 }}><h3 style={{ margin: 0 }}>{t('ws_vanDay')}</h3>{d && d.rows.length > 0 && <PrintPartButton id="ws-van" label={t('ux_printVan')} />}</div>
      {d && d.rows.length > 0 && (
        <PrintPart id="ws-van">
          <Paper title={t('ux_vanSheet')} sub={`${reps.find((r) => r.id === repId)?.name ?? ''} · ${i18n.date(date)}`}>
            <table>
              <thead><tr><th>{t('item')}</th><th className="num">{t('ux_vanOpening')}</th><th className="num">{t('ux_vanLoaded')}</th><th className="num">{t('ux_vanUnloaded')}</th><th className="num">{t('ux_vanSold')}</th><th className="num">{t('ux_vanExpected')}</th><th className="num">{t('ws_counted')}</th></tr></thead>
              <tbody>
                {d.rows.map((r) => <tr key={r.itemId}><td>{r.code} · {i18n.name(r.name)}</td><td className="num">{i18n.qty(r.opening)}</td><td className="num">{i18n.qty(r.loaded)}</td><td className="num">{i18n.qty(r.unloaded)}</td><td className="num">{i18n.qty(r.sold - r.returned)}</td><td className="num">{i18n.qty(r.expected)}</td><td className="num">{r.counted === null ? '' : i18n.qty(r.counted)}</td></tr>)}
              </tbody>
            </table>
            <p className="small">{t('ux_signRep')} ____________ &nbsp; {t('ux_signStore')} ____________</p>
          </Paper>
        </PrintPart>
      )}
      {d && !d.rows.length && <div className="muted">{t('ws_nothingInVan')}</div>}
      {d && d.rows.length > 0 && (
        <div className="card table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{t('ws_item')}</th><th className="num">{t('ws_opening')}</th><th className="num">{t('ws_loaded')}</th><th className="num">{t('ws_unloaded')}</th>
                <th className="num">{t('ws_sold')}</th><th className="num">{t('ws_returned')}</th><th className="num">{t('ws_other')}</th><th className="num">{t('ws_expected')}</th>
                <th className="num">{t('ws_counted')}</th><th className="num">{t('ws_difference')}</th>
              </tr>
            </thead>
            <tbody>
              {d.rows.map((r) => {
                const c = counts[r.itemId] ?? null;
                return (
                  <tr key={r.itemId}>
                    <td>{r.code} · {i18n.name(r.name)}</td>
                    <td className="num">{i18n.qty(r.opening)}</td><td className="num">{i18n.qty(r.loaded)}</td><td className="num">{i18n.qty(r.unloaded)}</td>
                    <td className="num">{i18n.qty(r.sold)}</td><td className="num">{i18n.qty(r.returned)}</td><td className="num">{i18n.qty(r.other)}</td>
                    <td className="num"><strong>{i18n.qty(r.expected)}</strong></td>
                    <td className="num" style={{ minWidth: 110 }}>
                      {d.status === 'closed' ? i18n.qty(r.counted ?? 0) : !mayCount ? (c === null ? '—' : i18n.qty(c)) : <QtyInput value={c} onChange={(v) => setCounts((m) => ({ ...m, [r.itemId]: v }))} ariaLabel={t('ws_counted')} />}
                    </td>
                    <td className="num">{c === null ? '—' : i18n.qty(c - r.expected, { plus: true })}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {d && d.rows.length > 0 && d.status !== 'closed' && mayCount && (
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <button type="button" className="btn primary" disabled={busy}
            onClick={() => void run(() => wholesaleApi.saveVanCount(repId, date, Object.entries(counts).filter(([, v]) => v !== null).map(([itemId, v]) => ({ itemId, countedMilli: Math.max(0, v!) }))))}>
            {t('ws_saveCount')}
          </button>
          {stock && d.status === 'open' && <button type="button" className="btn" disabled={busy} onClick={() => void run(() => wholesaleApi.closeVanCount(repId, date))}>{t('ws_closeCount')}</button>}
          {stock && <span className="muted small">{t('ws_closeCountHelp')}</span>}
        </div>
      )}
      {d?.status === 'closed' && (
        <div className="alert info">{t('ws_countClosed')}{d.adjustmentId && seesBooks !== false ? <> · <a href={href(`stock-adjustment/${d.adjustmentId}`)}>{t('ws_adjustment')}</a></> : null}</div>
      )}
      <h3 style={{ margin: 0 }}>{t('ws_moves')}</h3>
      {(moves.data ?? []).length === 0 ? <div className="muted">{t('ws_noData')}</div> : (
        <div className="card table-wrap">
          <table className="table">
            <tbody>
              {(moves.data ?? []).map((m) => (
                <tr key={m.id}>
                  <td className="num ltr">{seesBooks !== false ? <a href={href(`stock-doc/${m.id}`)}>{m.number ?? '—'}</a> : m.number ?? '—'}</td>
                  <td>{i18n.date(m.date)}</td>
                  <td>{t(m.direction === 'load' ? 'ws_dir_load' : 'ws_dir_unload')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {moving && <VanMoveForm rep={rep} direction={moving} date={date} onClose={() => { setMoving(null); reload(); }} />}
    </div>
  );
}

export interface VanLine { key: number; itemId: string; unit: UnitCode | ''; qty: number | null; batchId: string }
/** What a load or an unload sends. `confirmed`: whoever loads it was shown the stock past its date or near it, and said yes. */
export const vanMoveBody = (direction: 'load' | 'unload', date: string, lines: readonly VanLine[], confirmed: boolean): VanMoveBody => ({
  direction, date,
  lines: lines.filter((l) => l.itemId && l.qty).map((l): StockLine => ({
    itemId: l.itemId, ...(l.unit ? { unit: l.unit, unitQtyMilli: l.qty! } : { qtyMilli: l.qty! }), ...(l.batchId ? { batchId: l.batchId } : {})
  })),
  ...(confirmed ? { confirmShortDated: true as const } : {})
});

/** The stock a refused load asks about; null for any other error. */
export const shortDatedLines = (error: unknown): ShortDatedLine[] | null => {
  if (!(error instanceof ApiError) || error.code !== 'ws_van_short_dated') return null;
  const lines = (error.details as { lines?: unknown } | null)?.lines;
  return Array.isArray(lines) && lines.length ? lines as ShortDatedLine[] : null;
};

/** The question before such stock goes into a van: nothing is loaded until the answer is yes. */
export function ShortDatedWindow({ lines, items, busy, onYes, onNo }: { lines: readonly ShortDatedLine[]; items: readonly Pick<ItemView, 'id' | 'code' | 'name' | 'unit'>[]; busy: boolean; onYes(): void; onNo(): void }) {
  const i18n = useI18n();
  const { t } = i18n;
  return (
    <Modal title={t('ws_shortTitle')} onClose={onNo}>
      <div className="stack">
        <p style={{ margin: 0 }}>{t('ws_shortHelp')}</p>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>{t('ws_item')}</th><th>{t('ex_batch')}</th><th>{t('ex_expiry')}</th><th className="num">{t('ws_qty')}</th></tr></thead>
            <tbody>
              {lines.map((l, i) => {
                const it = items.find((x) => x.id === l.itemId);
                return (
                  <tr key={i}>
                    <td>{it ? `${it.code} · ${i18n.name(it.name)}` : '—'}</td>
                    <td className="ltr">{l.batch || t('ex_noNumber')}</td>
                    <td>{i18n.date(l.expiry)} <span className={'chip ' + (l.state === 'expired' ? 'bad' : 'warn')}>{t(l.state === 'expired' ? 'ex_state_expired' : 'ex_state_near')}</span></td>
                    <td className="num">{i18n.qty(l.qtyMilli)}{it ? ` ${unitLabel(i18n, it.unit)}` : ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="row">
          <button type="button" className="btn danger" disabled={busy} onClick={onYes}>{t('ws_shortYes')}</button>
          <button type="button" className="btn" onClick={onNo} autoFocus>{t('cancel')}</button>
        </div>
      </div>
    </Modal>
  );
}

export function VanMoveForm({ rep, direction, date, onClose }: { rep: RepView; direction: 'load' | 'unload'; date: string; onClose(): void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const items = useLoad(() => api.items({ active: 'true' }), []);
  const itemList = items.data ?? [];
  const itemOptions = useMemo(() => itemList.map((it) => itemOption(i18n, it)), [itemList, i18n]);
  const [lines, setLines] = useState<VanLine[]>([{ key: 0, itemId: '', unit: '', qty: null, batchId: '' }]);
  const { busy, error, setError, run } = useAction(onClose);
  const set = (key: number, patch: Partial<VanLine>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const ready = lines.some((l) => l.itemId && l.qty);
  const send = (confirmed: boolean) => void run(() => wholesaleApi.moveVan(rep.id, vanMoveBody(direction, date, lines, confirmed)));
  // where the goods come from: a load leaves the warehouse the van is filled from, an unload leaves the van
  const from = direction === 'load' ? rep.loadWarehouseId : rep.warehouseId;
  // (in the form's place, which keeps what was written in it: "cancel" goes back to it)
  const short = shortDatedLines(error);
  if (short) return <ShortDatedWindow lines={short} items={itemList} busy={busy} onYes={() => send(true)} onNo={() => setError(null)} />;
  return (
    <Modal title={t(direction === 'load' ? 'ws_load' : 'ws_unload')} onClose={onClose}>
      <div className="stack">
        {lines.map((l) => {
          const it = itemList.find((x) => x.id === l.itemId);
          return (
            <div key={l.key} className="row" style={{ flexWrap: 'wrap' }}>
              <div style={{ minWidth: 220, flex: 1 }}><SearchCombo value={l.itemId} options={itemOptions} onChange={(id) => set(l.key, { itemId: id, unit: '', batchId: '' })} placeholder={t('ws_item')} /></div>
              <select className="input" value={l.unit} disabled={!it || !it.units.length} onChange={(e) => set(l.key, { unit: e.target.value as UnitCode | '' })} aria-label={t('ws_unit')}>
                <option value="">{it ? unitLabel(i18n, it.unit) : '—'}</option>
                {(it?.units ?? []).map((u) => <option key={u.unit} value={u.unit}>{unitLabel(i18n, u.unit)}</option>)}
              </select>
              <div style={{ width: 120 }}><QtyInput value={l.qty} onChange={(v) => set(l.key, { qty: v })} ariaLabel={t('ws_qty')} /></div>
              {it?.trackBatches && <div style={{ flexBasis: '100%' }}><BatchPick item={it} warehouseId={from} value={l.batchId} heldUsable={direction === 'unload'} onChange={(batchId) => set(l.key, { batchId })} /></div>}
            </div>
          );
        })}
        <button type="button" className="btn" onClick={() => setLines((ls) => [...ls, { key: Math.max(...ls.map((x) => x.key)) + 1, itemId: '', unit: '', qty: null, batchId: '' }])}>{t('ws_addLine')}</button>
        <ErrorBox error={error ?? items.error} />
        <div className="row">
          <button type="button" className="btn primary" disabled={busy || !ready} onClick={() => send(false)}>{t('save')}</button>
          <button type="button" className="btn" onClick={onClose}>{t('cancel')}</button>
        </div>
      </div>
    </Modal>
  );
}

/* ---------- collections and handovers ---------- */

export function CollectForm({ repId, partyId, date, onClose }: { repId: string; partyId?: string; date?: string; onClose(): void }) {
  const { t } = useI18n();
  const { options: customers, error: customersError } = useCustomers();
  const [party, setParty] = useState(partyId ?? '');
  const [day, setDay] = useState(date ?? todayIso());
  const [currency, setCurrency] = useState<CurrencyCode>('IQD');
  const dollar = useDollarRate(currency, day);
  const [amount, setAmount] = useState<number | null>(null);
  const [notes, setNotes] = useState('');
  const { busy, error, run } = useAction(onClose);
  const ready = party && amount && amount > 0 && (currency === 'IQD' || dollar.rateX100 > 0);
  return (
    <Modal title={t('ws_collect')} onClose={onClose}>
      <div className="stack">
        <Field label={t('ws_shop')}><SearchCombo value={party} options={customers} onChange={setParty} placeholder={t('ws_shop')} /></Field>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <Field label={t('ws_date')}><input className="input" type="date" value={day} onChange={(e) => setDay(e.target.value)} /></Field>
          <Field label={t('ws_currency')}>
            <select className="input" value={currency} onChange={(e) => setCurrency(e.target.value as CurrencyCode)}><option value="IQD">{t('iqdName')}</option><option value="USD">{t('usdName')}</option></select>
          </Field>
          {dollar.box}
          <Field label={t('ws_amount')}><AmountInput value={amount} currency={currency} onChange={setAmount} /></Field>
        </div>
        <Field label={t('notes')}><input className="input" value={notes} maxLength={300} onChange={(e) => setNotes(e.target.value)} /></Field>
        <ErrorBox error={error ?? customersError} />
        <div className="row">
          <button type="button" className="btn primary" disabled={busy || !ready}
            onClick={() => void run(() => wholesaleApi.collect({ repId, partyId: party, date: day, currency, rateX100: currency === 'IQD' ? 100 : dollar.rateX100, amount: amount!, notes: notes.trim() || undefined }))}>
            {t('save')}
          </button>
          <button type="button" className="btn" onClick={onClose}>{t('cancel')}</button>
        </div>
      </div>
    </Modal>
  );
}

export function HandOverForm({ repId, settings, onClose }: { repId: string; settings: WsSettings | null; onClose(): void }) {
  const { t } = useI18n();
  const [day, setDay] = useState(todayIso());
  const [currency, setCurrency] = useState<CurrencyCode>('IQD');
  const dollar = useDollarRate(currency, day);
  const [toAccount, setToAccount] = useState(settings?.officeCashAccount ?? '');
  const { busy, error, run } = useAction(onClose);
  return (
    <Modal title={t('ws_handOver')} onClose={onClose}>
      <div className="stack">
        <p className="muted small" style={{ margin: 0 }}>{t('ws_handOverHelp')}</p>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <Field label={t('ws_date')}><input className="input" type="date" value={day} onChange={(e) => setDay(e.target.value)} /></Field>
          <Field label={t('ws_currency')}>
            <select className="input" value={currency} onChange={(e) => setCurrency(e.target.value as CurrencyCode)}><option value="IQD">{t('iqdName')}</option><option value="USD">{t('usdName')}</option></select>
          </Field>
          {dollar.box}
        </div>
        <Field label={t('ws_toAccount')}><AccountCombo value={toAccount} onChange={setToAccount} filter={(a) => a.code.startsWith('18')} /></Field>
        <ErrorBox error={error} />
        <div className="row">
          <button type="button" className="btn primary" disabled={busy || !toAccount || (currency === 'USD' && !dollar.rateX100)}
            onClick={() => void run(() => wholesaleApi.handOver({ repId, date: day, currency, rateX100: currency === 'IQD' ? 100 : dollar.rateX100, toAccount }))}>{t('ws_handOver')}</button>
          <button type="button" className="btn" onClick={onClose}>{t('cancel')}</button>
        </div>
      </div>
    </Modal>
  );
}

function Money({ reps, settings }: { reps: RepView[]; settings: WsSettings | null }) {
  const i18n = useI18n();
  const { t } = i18n;
  const { seesBooks, permissions } = useData();
  const office = seesBooks !== false || !!permissions?.includes('admin');
  const [repId, setRepId] = useState(reps[0]!.id);
  const collections = useLoad(() => wholesaleApi.collections({ repId }), [repId]);
  const handovers = useLoad(() => wholesaleApi.handovers(repId), [repId]);
  const [collecting, setCollecting] = useState(false);
  const [handing, setHanding] = useState(false);
  const reload = () => { collections.reload(); handovers.reload(); };
  const toast = useToast();
  const [failure, setFailure] = useState<unknown>(null);
  /** Takes a collection or a handover back (the wrong amount, shop or safe): the server deletes or reverses its receipt. */
  async function takeBack(send: () => Promise<unknown>) {
    if (!window.confirm(t('ws_takeBackConfirm'))) return;
    setFailure(null);
    try { await send(); toast(t('saved')); reload(); } catch (e) { setFailure(e); }
  }
  const open = (collections.data ?? []).filter((c: CollectionView) => c.state === 'approved' && !c.handoverId);
  const sum = (cur: CurrencyCode) => open.filter((c) => c.currency === cur).reduce((s, c) => s + c.amount, 0);
  return (
    <div className="stack">
      <div className="row" style={{ flexWrap: 'wrap', alignItems: 'end' }}>
        <RepPicker reps={reps} value={repId} onChange={setRepId} />
        <button type="button" className="btn primary" onClick={() => setCollecting(true)}>{t('ws_collect')}</button>
        {office && <button type="button" className="btn" onClick={() => setHanding(true)}>{t('ws_handOver')}</button>}
        <span className="muted">{t('ws_notHanded')}: {i18n.money(sum('IQD'), 'IQD')}{sum('USD') ? ` · ${i18n.money(sum('USD'), 'USD')}` : ''}</span>
      </div>
      <ErrorBox error={collections.error ?? handovers.error ?? failure} />
      <h3 style={{ margin: 0 }}>{t('ws_collections')}</h3>
      {(collections.data ?? []).length === 0 ? <div className="muted">{t('ws_noData')}</div> : (
        <div className="card table-wrap">
          <table className="table">
            <thead><tr><th>#</th><th>{t('ws_date')}</th><th>{t('ws_shop')}</th><th className="num">{t('ws_amount')}</th><th>{t('ws_status')}</th><th /></tr></thead>
            <tbody>
              {(collections.data ?? []).map((c) => (
                <tr key={c.id}>
                  <td className="num ltr">{c.number}</td><td>{i18n.date(c.date)}</td><td>{c.partyName}</td>
                  <td className="num">{i18n.money(c.amount, c.currency)}</td>
                  <td>{t(stateKey(c.state))}{c.state === 'approved' ? ` · ${t(c.handoverId ? 'ws_handed' : 'ws_notHanded')}` : ''}</td>
                  <td>
                    {c.mayCancel && <button type="button" className="btn small ghost no-print" onClick={() => void takeBack(() => wholesaleApi.cancelCollection(c.id))}>{t('ws_takeBack')}</button>}
                    <PrintPartButton id={`ws-col-${c.id}`} />
                    <PrintPart id={`ws-col-${c.id}`}>
                      <Paper title={`${t('ux_collectionReceipt')} ${c.number}`} sub={i18n.date(c.date)}>
                        <p>{t('ux_receivedFrom', { p: c.partyName, a: i18n.money(c.amount, c.currency) })}</p>
                        {c.notes && <p>{c.notes}</p>}
                        <p className="small">{t('ux_signRep')}: {c.repName} ____________</p>
                      </Paper>
                    </PrintPart>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <h3 style={{ margin: 0 }}>{t('ws_handovers')}</h3>
      {(handovers.data ?? []).length === 0 ? <div className="muted">{t('ws_noData')}</div> : (
        <div className="card table-wrap">
          <table className="table">
            <thead><tr><th>#</th><th>{t('ws_date')}</th><th>{t('ws_toAccount')}</th><th className="num">{t('ws_amount')}</th><th className="num">{t('ws_count')}</th><th>{t('ws_status')}</th><th /></tr></thead>
            <tbody>
              {(handovers.data ?? []).map((h) => (
                <tr key={h.id}>
                  <td className="num ltr">{h.number}</td><td>{i18n.date(h.date)}</td><td className="num ltr">{h.toAccount}</td>
                  <td className="num">{i18n.money(h.amount, h.currency)}</td><td className="num">{i18n.int(h.collections)}</td><td>{t(stateKey(h.state))}</td>
                  <td>{h.mayCancel && <button type="button" className="btn small ghost no-print" onClick={() => void takeBack(() => wholesaleApi.cancelHandover(h.id))}>{t('ws_takeBack')}</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {collecting && <CollectForm repId={repId} onClose={() => { setCollecting(false); reload(); }} />}
      {handing && <HandOverForm repId={repId} settings={settings} onClose={() => { setHanding(false); reload(); }} />}
    </div>
  );
}

/* ---------- reps and routes (admin) ---------- */

function RepForm({ rep, onClose }: { rep: RepView | null; onClose(): void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const users = useLoad(() => api.users(), []);
  const warehouses = useLoad(() => api.warehouses(), []);
  const [userId, setUserId] = useState(rep?.userId ?? '');
  const [name, setName] = useState(rep?.name ?? '');
  const [warehouseId, setWarehouseId] = useState(rep?.warehouseId ?? '');
  const [loadWarehouseId, setLoadWarehouseId] = useState(rep?.loadWarehouseId ?? '');
  const [cashAccount, setCashAccount] = useState(rep?.cashAccount ?? '');
  const [active, setActive] = useState(rep?.active ?? true);
  const { busy, error, run } = useAction(onClose);
  const ws = (warehouses.data ?? []).filter((w) => w.active);
  const input = { userId, name: name.trim(), warehouseId, loadWarehouseId, cashAccount, active };
  return (
    <Modal title={t(rep ? 'ws_editRep' : 'ws_addRep')} onClose={onClose}>
      <div className="stack">
        <p className="muted small" style={{ margin: 0 }}>{t('ws_repHelp')}</p>
        <Field label={t('ws_user')}>
          <select className="input" value={userId} onChange={(e) => { setUserId(e.target.value); if (!name) setName((users.data ?? []).find((u) => u.id === e.target.value)?.name ?? ''); }}>
            <option value="" />
            {(users.data ?? []).filter((u) => u.active).map((u) => <option key={u.id} value={u.id}>{u.name} ({u.username})</option>)}
          </select>
        </Field>
        <Field label={t('ws_name')}><input className="input" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={t('ws_van')}>
          <select className="input" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
            <option value="" />{ws.map((w) => <option key={w.id} value={w.id}>{w.code} · {i18n.name(w.name)}</option>)}
          </select>
        </Field>
        <Field label={t('ws_loadFrom')}>
          <select className="input" value={loadWarehouseId} onChange={(e) => setLoadWarehouseId(e.target.value)}>
            <option value="" />{ws.map((w) => <option key={w.id} value={w.id}>{w.code} · {i18n.name(w.name)}</option>)}
          </select>
        </Field>
        <Field label={t('ws_cashAccount')}><AccountCombo value={cashAccount} onChange={setCashAccount} filter={(a) => a.code.startsWith('18')} /></Field>
        <label className="row"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> {t('ws_active')}</label>
        <ErrorBox error={error} />
        <div className="row">
          <button type="button" className="btn primary" disabled={busy || !userId || !name.trim() || !warehouseId || !loadWarehouseId || !cashAccount}
            onClick={() => void run(() => (rep ? wholesaleApi.updateRep(rep.id, input) : wholesaleApi.createRep(input)))}>{t('save')}</button>
          <button type="button" className="btn" onClick={onClose}>{t('cancel')}</button>
        </div>
      </div>
    </Modal>
  );
}

function RouteEditor({ rep }: { rep: RepView }) {
  const i18n = useI18n();
  const { t } = i18n;
  const { options: customers, error: customersError } = useCustomers();
  const route = useLoad(() => wholesaleApi.route(rep.id), [rep.id]);
  const [weekday, setWeekday] = useState(new Date().getDay());
  const [stops, setStops] = useState<string[]>([]);
  const [adding, setAdding] = useState('');
  useEffect(() => setStops((route.data ?? []).filter((s) => s.weekday === weekday).map((s) => s.partyId)), [route.data, weekday]);
  const { busy, error, run } = useAction(route.reload);
  const nameOf = (id: string) => customers.find((c) => c.id === id)?.label ?? (route.data ?? []).find((s) => s.partyId === id)?.partyName ?? id;
  const move = (i: number, by: number) => setStops((s) => {
    const next = [...s];
    const j = i + by;
    if (j < 0 || j >= next.length) return s;
    [next[i], next[j]] = [next[j]!, next[i]!];
    return next;
  });
  return (
    <div className="card stack" style={{ padding: 12 }}>
      <div className="row" style={{ flexWrap: 'wrap', alignItems: 'end' }}>
        <strong>{t('ws_route')}: {rep.name}</strong>
        <div className="track" role="tablist">
          {WEEKDAYS.map((k, d) => (
            <button key={k} type="button" className="btn small" aria-pressed={weekday === d} onClick={() => setWeekday(d)}>
              {t(k)} ({i18n.int((route.data ?? []).filter((s) => s.weekday === d).length)})
            </button>
          ))}
        </div>
      </div>
      <ol className="stack" style={{ margin: 0 }}>
        {stops.map((id, i) => (
          <li key={id} className="row" style={{ gap: 6 }}>
            <span style={{ flex: 1 }}>{nameOf(id)}</span>
            <button type="button" className="btn small" onClick={() => move(i, -1)}>{t('ws_up')}</button>
            <button type="button" className="btn small" onClick={() => move(i, 1)}>{t('ws_down')}</button>
            <button type="button" className="btn small" onClick={() => setStops((s) => s.filter((x) => x !== id))}>{t('ws_remove')}</button>
          </li>
        ))}
      </ol>
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <div style={{ minWidth: 240, flex: 1 }}>
          <SearchCombo value={adding} options={customers.filter((c) => !stops.includes(c.id))} placeholder={t('ws_addStop')}
            onChange={(id) => { if (id) setStops((s) => [...s, id]); setAdding(''); }} />
        </div>
        <button type="button" className="btn primary" disabled={busy} onClick={() => void run(() => wholesaleApi.setRouteDay(rep.id, weekday, stops))}>{t('ws_saveRoute')}</button>
      </div>
      <ErrorBox error={error ?? route.error ?? customersError} />
    </div>
  );
}

function Reps({ reps, onChange }: { reps: RepView[]; onChange(): void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const [editing, setEditing] = useState<RepView | 'new' | null>(null);
  const [routeOf, setRouteOf] = useState<string | null>(reps[0]?.id ?? null);
  const shown = reps.find((r) => r.id === routeOf) ?? null;
  return (
    <div className="stack">
      <div className="row"><button type="button" className="btn primary" onClick={() => setEditing('new')}>{t('ws_addRep')}</button></div>
      {reps.length > 0 && (
        <div className="card table-wrap">
          <table className="table">
            <thead><tr><th>{t('ws_name')}</th><th>{t('ws_user')}</th><th>{t('ws_van')}</th><th>{t('ws_cashAccount')}</th><th className="num">{t('ws_stops')}</th><th /></tr></thead>
            <tbody>
              {reps.map((r) => (
                <tr key={r.id} className={r.active ? '' : 'muted'}>
                  <td>{r.name}</td><td>{r.userName}</td><td>{i18n.name(r.warehouseName)}</td><td className="num ltr">{r.cashAccount}</td><td className="num">{i18n.int(r.stops)}</td>
                  <td>
                    <div className="row" style={{ gap: 6 }}>
                      <button type="button" className="btn small" onClick={() => setEditing(r)}>{t('ws_editRep')}</button>
                      <button type="button" className="btn small" aria-pressed={routeOf === r.id} onClick={() => setRouteOf(r.id)}>{t('ws_route')}</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {shown && <RouteEditor key={shown.id} rep={shown} />}
      {editing && <RepForm rep={editing === 'new' ? null : editing} onClose={() => { setEditing(null); onChange(); }} />}
    </div>
  );
}

/* ---------- reports ---------- */

function Reports() {
  const i18n = useI18n();
  const { t } = i18n;
  const today = todayIso();
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const r = useLoad(() => wholesaleApi.reports(from, to), [from, to]);
  const d = r.data;
  return (
    <div className="stack">
      <div className="row" style={{ flexWrap: 'wrap', alignItems: 'end' }}>
        <Field label={t('from')}><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label={t('to')}><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
      </div>
      <ErrorBox error={r.error} />
      {d && (
        <>
          <h3 style={{ margin: 0 }}>{t('ws_salesByRep')}</h3>
          {!d.sales.length ? <div className="muted">{t('ws_noData')}</div> : (
            <div className="card table-wrap">
              <table className="table">
                <thead><tr><th>{t('ws_rep')}</th><th className="num">{t('ws_orders')}</th><th className="num">{t('ws_total')}</th>{WEEKDAYS.map((k) => <th key={k} className="num">{t(k)}</th>)}</tr></thead>
                <tbody>
                  {d.sales.map((s) => (
                    <tr key={s.repId ?? 'office'}>
                      <td>{s.repName || '—'}</td><td className="num">{i18n.int(s.orders)}</td><td className="num">{i18n.money(s.total, 'IQD')}</td>
                      {s.byWeekday.map((v, i) => <td key={i} className="num">{v ? i18n.money(v, 'IQD') : '—'}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <h3 style={{ margin: 0 }}>{t('ws_collections')}</h3>
          {!d.collections.length ? <div className="muted">{t('ws_noData')}</div> : (
            <div className="card table-wrap">
              <table className="table">
                <thead><tr><th>{t('ws_rep')}</th><th className="num">{t('ws_count')}</th><th className="num">IQD</th><th className="num">USD</th><th className="num">{t('ws_handed')}</th></tr></thead>
                <tbody>
                  {d.collections.map((c) => (
                    <tr key={c.repId}>
                      <td>{c.repName}</td><td className="num">{i18n.int(c.count)}</td><td className="num">{i18n.money(c.IQD, 'IQD')}</td><td className="num">{i18n.money(c.USD, 'USD')}</td>
                      <td className="num">{i18n.money(c.handedIQD, 'IQD')}{c.handedUSD ? ` · ${i18n.money(c.handedUSD, 'USD')}` : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <h3 style={{ margin: 0 }}>{t('ws_visitsReport')}</h3>
          <div className="card table-wrap">
            <table className="table">
              <thead><tr><th>{t('ws_rep')}</th><th className="num">{t('ws_planned')}</th><th className="num">{t('ws_done')}</th><th className="num">{t('ws_unplanned')}</th></tr></thead>
              <tbody>
                {d.visits.map((v) => <tr key={v.repId}><td>{v.repName}</td><td className="num">{i18n.int(v.planned)}</td><td className="num">{i18n.int(v.done)}</td><td className="num">{i18n.int(v.unplanned)}</td></tr>)}
              </tbody>
            </table>
          </div>
          <h3 style={{ margin: 0 }}>{t('ws_creditReport')}</h3>
          {!d.credit.length ? <div className="muted">{t('ws_noneOver')}</div> : (
            <div className="card table-wrap">
              <table className="table">
                <thead><tr><th>{t('ws_shop')}</th><th className="num">{t('ws_balance')}</th><th className="num">{t('ws_limit')}</th><th className="num">{t('ws_oldestDays')}</th><th /></tr></thead>
                <tbody>
                  {d.credit.map((c) => (
                    <tr key={c.partyId}>
                      <td><a href={href(`party/${c.partyId}`)}>{c.name}</a></td><td className="num">{i18n.money(c.balance, 'IQD')}</td>
                      <td className="num">{c.limit === null ? '—' : i18n.money(c.limit, 'IQD')}</td><td className="num">{i18n.int(c.oldestDays)}</td>
                      <td>{c.overLimit && <span className="chip bad">{t('ws_overLimit')}</span>} {c.overdue && <span className="chip warn">{t('ws_overdue', { n: c.oldestDays })}</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/* ---------- the rules (admin) ---------- */

/** `licencePolicy` (2.1): the company's rule about a customer's licence; null: it could not be read, and is left alone. */
export function Settings({ settings, licencePolicy, onChange }: { settings: WsSettings; licencePolicy: LicencePolicy | null; onChange(): void }) {
  const { t } = useI18n();
  const [s, setS] = useState<WsSettings>(settings);
  const [licence, setLicence] = useState(licencePolicy);
  const save = async () => {
    await wholesaleApi.saveSettings(s);
    if (licence && licence !== licencePolicy) await api.updateMedicineSettings({ licencePolicy: licence });
  };
  const { busy, error, run } = useAction(onChange);
  const policy = (k: 'off' | 'warn' | 'block'): Key => `ws_policy_${k}`;
  return (
    <div className="card stack" style={{ padding: 12, maxWidth: 560 }}>
      <Field label={t('ws_creditPolicy')}>
        <select className="input" value={s.creditPolicy} onChange={(e) => setS({ ...s, creditPolicy: e.target.value as WsSettings['creditPolicy'] })}>
          {(['warn', 'block'] as const).map((k) => <option key={k} value={k}>{t(policy(k))}</option>)}
        </select>
      </Field>
      <Field label={t('ws_overduePolicy')}>
        <select className="input" value={s.overduePolicy} onChange={(e) => setS({ ...s, overduePolicy: e.target.value as WsSettings['overduePolicy'] })}>
          {(['off', 'warn', 'block'] as const).map((k) => <option key={k} value={k}>{t(policy(k))}</option>)}
        </select>
      </Field>
      <Field label={t('ws_overdueDays')}><input className="input num" inputMode="numeric" value={String(s.overdueDays)} onChange={(e) => setS({ ...s, overdueDays: Math.max(0, Math.min(3650, Number(e.target.value) || 0)) })} /></Field>
      {licence && (
        <>
          <Field label={t('ws_licencePolicy')}>
            <select className="input" value={licence} onChange={(e) => setLicence(e.target.value as LicencePolicy)}>
              {(['off', 'warn', 'block'] as const).map((k) => <option key={k} value={k}>{t(k === 'block' ? 'ws_licence_block' : policy(k))}</option>)}
            </select>
          </Field>
          <p className="muted small" style={{ margin: 0 }}>{t('ws_licencePolicyHelp')}</p>
        </>
      )}
      <Field label={t('ws_officeCash')}><AccountCombo value={s.officeCashAccount} onChange={(v) => setS({ ...s, officeCashAccount: v })} filter={(a) => a.code.startsWith('18')} /></Field>
      <Field label={t('ws_vanShort')}><AccountCombo value={s.vanShortAccount} onChange={(v) => setS({ ...s, vanShortAccount: v })} /></Field>
      <p className="muted small" style={{ margin: 0 }}>{t('ws_vanShortHelp')}</p>
      <ErrorBox error={error} />
      <div className="row"><button type="button" className="btn primary" disabled={busy} onClick={() => void run(save)}>{t('save')}</button></div>
    </div>
  );
}
