import { useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { formatQty } from '@qasa/core';
import { Icon } from '../components.tsx';
import { useI18n, type I18n } from '../i18n.ts';
import { kitchenPc, PHONES_EVENT, printsPhones } from './kitchen-pc.ts';
import { kitchenQueue } from './kitchen-queue.ts';
import { restaurantApi, type TicketView } from './restaurant-api.ts';
import '../pos.css';

/**
 * The kitchen's tickets on this PC (2.1), mounted in App.tsx so leaving an order, or closing the pay window, never
 * loses one that waits (kitchen-queue.ts). It draws the ticket being printed, says which did not print, and on a PC an
 * admin chose for it asks for what the waiters' phones send.
 */

/** Asked this often while orders are open, less often while none is, and rarely while the kitchen works from its screen. */
export const PHONES_BUSY_MS = 5_000;
export const PHONES_QUIET_MS = 15_000;
export const PHONES_OFF_MS = 60_000;
const RENEW_MS = 40_000;

export function KitchenQueue() {
  const { t } = useI18n();
  const items = useSyncExternalStore(kitchenQueue.subscribe, kitchenQueue.all, kitchenQueue.all);
  const current = useSyncExternalStore(kitchenQueue.subscribe, kitchenQueue.current, kitchenQueue.current);
  const [phones, setPhones] = useState(printsPhones);
  useEffect(() => kitchenQueue.attach(), []);
  useEffect(() => {
    const chosen = () => setPhones(printsPhones());
    window.addEventListener(PHONES_EVENT, chosen);
    const renew = window.setInterval(() => void kitchenQueue.renew(), RENEW_MS);
    // what this PC sent and had not printed when its page was last closed
    const own = () => { void restaurantApi.claimPrints(kitchenPc(), 'own').then((r) => kitchenQueue.add(r.tickets), () => {}); };
    own();
    const later = window.setTimeout(own, 150_000);
    return () => { window.removeEventListener(PHONES_EVENT, chosen); window.clearInterval(renew); window.clearTimeout(later); };
  }, []);
  useEffect(() => {
    if (!phones) return;
    let live = true;
    let timer = 0;
    const ask = async () => {
      let next = PHONES_QUIET_MS;
      try {
        const r = await restaurantApi.claimPrints(kitchenPc(), 'phones');
        kitchenQueue.add(r.tickets, true);
        next = !r.on ? PHONES_OFF_MS : r.busy ? PHONES_BUSY_MS : PHONES_QUIET_MS;
      } catch { /* the office PC is away: asked again */ }
      if (live) timer = window.setTimeout(() => void ask(), next);
    };
    void ask();
    return () => { live = false; window.clearTimeout(timer); };
  }, [phones]);

  const failed = items.filter((i) => i.failed);
  return (
    <>
      {current && <TicketPaper key={current.key} ticket={current.ticket} />}
      {failed.map((i) => (
        <div key={i.key} className="alert bad no-print row" role="alert" style={{ margin: '0 0 10px', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ flex: 1 }}>{t('rs_ticketFailed', { w: whereText(t, i.ticket), s: stationTitle(t, i.ticket.station), n: `#${i.ticket.number}` })}</span>
          <button type="button" className="btn small primary" onClick={() => kitchenQueue.again(i.key)}><Icon name="printer" size={14} />{t('rs_ticketAgain')}</button>
          <button type="button" className="btn small" onClick={() => void kitchenQueue.aside(i.key)}>{t('rs_ticketAside')}</button>
        </div>
      ))}
    </>
  );
}

function TicketPaper({ ticket }: { ticket: TicketView }) {
  const i18n = useI18n();
  return createPortal(
    <div className="rs-ticket-host" dir={i18n.dir} lang={i18n.lang === 'ku' ? 'ckb' : i18n.lang}><TicketContent ticket={ticket} /></div>,
    document.body
  );
}

/** The station's name on top of its ticket. */
const stationTitle = (t: I18n['t'], station: TicketView['station']): string => t(station === 'grill' ? 'rs_ticket_grill' : station === 'bar' ? 'rs_ticket_bar' : 'rs_kitchen');
const whereText = (t: I18n['t'], k: Pick<TicketView, 'tableName' | 'kind'>): string => (k.tableName ? t('rs_table', { t: k.tableName }) : k.kind === 'delivery' ? t('rs_delivery') : t('rs_takeaway'));
/** The time on a ticket or a bill, 24-hour, in the digits the app shows. */
export const clock = (i18n: I18n, at: Date) => i18n.digitsOf(`${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`);

/** What a kitchen ticket says: where, which order and ticket, when and by whom, each dish with its note. */
export function TicketContent({ ticket }: { ticket: TicketView }) {
  const i18n = useI18n();
  const { t } = i18n;
  return (
    <div className="pos-receipt rs-ticket-paper">
      {/* the station it is for (2.1): the kitchen, the grill or the drinks bar, on its own printer */}
      <div className="pos-r-center rs-ticket-head">{ticket.type === 'cancel' ? `✕ ${t('rs_kitchenCancel')} · ${stationTitle(t, ticket.station)}` : stationTitle(t, ticket.station)}</div>
      <div className="pos-r-center rs-ticket-where">{whereText(t, ticket)}</div>
      <div className="pos-r-row small"><span>#{ticket.number} · {t('rs_ticketN', { n: i18n.int(ticket.ticket) })}</span><span>{clock(i18n, new Date(ticket.at))}</span></div>
      <div className="pos-r-row small"><span>{ticket.by}</span><span>{ticket.guests ? t('rs_guests', { n: i18n.int(ticket.guests) }) : ''}</span></div>
      <div className="pos-r-sep" />
      {ticket.lines.map((l, i) => (
        <div key={i} className="rs-ticket-line">
          {/* cancelled before this ticket was printed (it came from a phone while no PC was on): never to be made */}
          <div>{l.cancelled && `✕ ${t('rs_kitchenCancel')} `}<strong className="num">{formatQty(l.qtyMilli)}</strong> × {l.cancelled ? <s>{i18n.name(l.name)}</s> : <strong>{i18n.name(l.name)}</strong>}</div>
          {l.note && !l.cancelled && <div className="rs-ticket-note">» {l.note}</div>}
          {l.reason && <div className="rs-ticket-note">{t('rs_voided', { r: l.reason })}</div>}
        </div>
      ))}
      {ticket.notes && <><div className="pos-r-sep" /><div className="small">{ticket.notes}</div></>}
    </div>
  );
}
