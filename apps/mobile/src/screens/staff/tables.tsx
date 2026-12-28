import { useEffect, useReducer, useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import type { Item, OfficeApi } from '../../api';
import { money, nameIn, qty } from '../../i18n';
import { Icon } from '../../icons';
import { radius, space } from '../../theme';
import { Banner, Button, Card, EmptyState, ErrorState, Field, Group, ListItem, Screen, Section, Skeleton, Stepper, Txt, useApp, useLook, useShown } from '../../ui';
import { useBackOnline, useLoad } from '../../use-load';
import { useSending } from '../../use-sending';
import { uuidV4 } from '../../uuid';
import { OfficeError } from '../../answers';
import { LinkError } from '../../link';
import { recall, remember } from '../../office-cache';
import {
  addDish, areaTitle, keepPicks, lineState, minutesSince, notSent, picksOf, putPicks, putsUnderWay, refused, roomWith, RS_MAX_GUESTS, setDishCount, settleAll, settlePicks,
  stillShown,
  type DishDraft, type LineState, type RsFloor, type RsOrder, type RsTable
} from '../../staff/waiter';

/**
 * A restaurant's waiter (phone app 1.3): the room, each area's tables, free or with their order (what it comes to, how
 * long it has been eating, dishes not sent yet and dishes ready in the kitchen); then a table's order: its dishes and
 * where each is, dishes picked and sent to the kitchen, and what is ready taken to the table. Read again every 10
 * seconds while open: other waiters and the till change the same orders.
 */

const REFRESH_MS = 10_000;
/** The room and an order as read last: opened again without the link, they are shown with what is not sent (office-cache.ts). */
const FLOOR = 'rs.floor';
const orderKept = (id: string) => `rs.order.${id}`;
/**
 * The office's answer to a change of an order is the order as it is now: kept as read, also when its screen has gone (the
 * dishes put on it while leaving), or it would open without them once the link is down and they would be picked twice.
 * A try sent again is answered with less than the order: what was kept is then too old, and is forgotten. The room as it
 * was read last is put right too: opened without the link, it shows a table opened since.
 */
function keepOrder(id: string, order: RsOrder | undefined): RsOrder | null {
  const whole = Array.isArray(order?.lines) ? order : null;
  remember(orderKept(id), whole);
  const room = recall<RsFloor>(FLOOR);
  if (whole && room) remember(FLOOR, roomWith(room, whole));
  return whole;
}
/** Dishes onto an order. */
const addTo = (api: Pick<OfficeApi, 'rsAdd'>, id: string) => (dishes: readonly DishDraft[], key: string) => api.rsAdd(id, dishes, key).then((order) => keepOrder(id, order));

export function TablesScreen() {
  const { t, lang, p, rtl } = useLook();
  const { api, nav, go, explain, toast } = useApp();
  const load = useLoad(async () => {
    await settleAll((id, dishes, key) => addTo(api, id)(dishes, key));
    const floor = await api.rsFloor();
    remember(FLOOR, floor);
    return floor;
  }, [], recall<RsFloor>(FLOOR) ?? undefined);
  const [now, setNow] = useState(Date.now());
  const [opening, setOpening] = useState<RsTable | null>(null);
  const [guests, setGuests] = useState(2);
  const { busy, sending } = useSending();
  const shown = useShown();
  useEffect(() => {
    const timer = setInterval(() => { load.reload(); setNow(Date.now()); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // back from an order: the dishes picked there are still going onto it, so the tables are read once more after them
  useEffect(() => {
    let live = true;
    void putsUnderWay()?.then(() => { if (live) load.reload(); });
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const back = () => nav({ type: 'back' });

  // an order's key, until the office answers: a lost answer followed by the same tap opens one order, not two
  const openKey = useRef<{ what: string; key: string } | null>(null);
  const open = (kind: 'table' | 'takeaway', table?: RsTable) => sending(async () => {
    const body = kind === 'table' ? { kind, tableId: table!.id, guests } : { kind };
    const what = JSON.stringify(body);
    if (openKey.current?.what !== what) openKey.current = { what, key: uuidV4() };
    try {
      const order = await api.rsOpen(body, openKey.current.key);
      openKey.current = null;
      keepOrder(order.id, order);
      setOpening(null);
      // (left while it was being opened: the table shows its order, and nobody is taken back to it)
      if (shown.current) go({ name: 'tableOrder', id: order.id });
    } catch (e) {
      if (refused(e)) openKey.current = null;
      toast(explain(e), 'bad');
      load.reload();
    }
  });

  const data = stillShown(load);
  return (
    <Screen title={t('rsTables')} onBack={back} onRefresh={load.reload} refreshing={load.refreshing}
      footer={!data?.available ? undefined : opening ? (
        // at the foot of the screen, in sight wherever the table tapped is in a long room
        <>
          <Txt v="bodyStrong">{t('rsOpenTable', { t: opening.name })}</Txt>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.m }}>
            <Txt style={{ flex: 1 }}>{t('rsGuests')}</Txt>
            <Stepper value={guests} onChange={(n) => setGuests(Math.min(Math.max(n, 1), RS_MAX_GUESTS))} label={t('rsGuests')} />
          </View>
          <View style={{ flexDirection: 'row', gap: space.s }}>
            <Button kind="secondary" label={t('cancel')} onPress={() => setOpening(null)} style={{ flex: 1 }} />
            <Button icon="check" label={t('rsOpen')} onPress={() => void open('table', opening)} busy={busy} style={{ flex: 1 }} />
          </View>
        </>
      ) : <Button kind="secondary" icon="plus" label={t('rsTakeaway')} onPress={() => void open('takeaway')} busy={busy} />}>
      {load.loading ? <Skeleton rows={6} />
        : !data ? <ErrorState text={explain(load.error)} onRetry={load.reload} />
        : !data.areas.length ? <EmptyState icon="table" title={t('rsTables')} text={t('rsNoRoom')} />
        : (
          <>
            {!data.available && <Banner kind="warn" text={t('rsNoPlan')} />}
            {load.error instanceof OfficeError && <Banner kind="warn" text={explain(load.error)} />}
            {data.areas.map((a) => (
              <Section key={a.id} title={areaTitle(lang, a)}>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.s }}>
                  {a.tables.map((tb) => {
                    const o = tb.order;
                    const taken = !o && tb.taken === true;
                    const label = o ? `${tb.name}: ${money(o.paid > 0 ? o.unpaid : o.total, 'IQD', lang)}${o.ready ? `, ${t('rsReadyN', { n: o.ready })}` : ''}` : `${tb.name}: ${t(taken ? 'rsElsewhere' : 'rsFree')}`;
                    return (
                      <Pressable key={tb.id} accessibilityRole="button" accessibilityLabel={label} disabled={taken} accessibilityState={{ disabled: taken }}
                        onPress={() => (o ? go({ name: 'tableOrder', id: o.id }) : data.available ? (setGuests(Math.min(tb.seats, 4)), setOpening(tb)) : undefined)}
                        style={({ pressed }) => ({
                          flexBasis: '30%', flexGrow: 1, minHeight: 92, borderRadius: radius.l, padding: space.s, gap: 2, alignItems: 'center', justifyContent: 'center',
                          borderWidth: o?.ready ? 3 : 1, borderColor: o?.ready ? p.ok : o ? p.accent : p.line,
                          backgroundColor: pressed || taken ? p.surface2 : o ? p.accentSoft : p.surface
                        })}>
                        <Txt v="title" style={{ textAlign: 'center' }}>{tb.name}</Txt>
                        {o ? (
                          <>
                            <Txt v="caption">{money(o.paid > 0 ? o.unpaid : o.total, 'IQD', lang)}</Txt>
                            <Txt v="caption" tone="ink3">{t('rsMinutes', { n: minutesSince(o.openedAt, now) })}</Txt>
                            {o.ready > 0 && (
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
                                <Icon name="bell" size={14} color={p.ok} rtl={rtl} /><Txt v="caption" tone="ok">{t('rsReadyN', { n: o.ready })}</Txt>
                              </View>
                            )}
                            {notSent(o) > 0 && <Txt v="caption" tone="warn">{t('rsUnsentN', { n: notSent(o) })}</Txt>}
                          </>
                        ) : <Txt v="caption" tone="ink3" style={{ textAlign: 'center' }}>{t(taken ? 'rsElsewhere' : 'rsFree')}</Txt>}
                      </Pressable>
                    );
                  })}
                  {/* three to a row: the last row's empty places, so a table there is as wide as the others */}
                  {Array.from({ length: (3 - (a.tables.length % 3)) % 3 }, (_, i) => <View key={i} style={{ flexBasis: '30%', flexGrow: 1 }} />)}
                </View>
              </Section>
            ))}
            {data.orders.filter((o) => o.kind === 'takeaway').length > 0 && (
              <Section title={t('rsTakeaways')}>
                <Group>
                  {data.orders.filter((o) => o.kind === 'takeaway').map((o) => (
                    <ListItem key={o.id} icon="cart" title={`#${o.number}`} subtitle={t('rsMinutes', { n: minutesSince(o.openedAt, now) })}
                      value={money(o.total, 'IQD', lang)} onPress={() => go({ name: 'tableOrder', id: o.id })} />
                  ))}
                </Group>
              </Section>
            )}
          </>
        )}
    </Screen>
  );
}

const STATE_TONE: Record<LineState, 'ink3' | 'warn' | 'ok' | 'ink' | 'bad'> = { unsent: 'warn', cooking: 'ink3', ready: 'ok', served: 'ink', cancelled: 'bad' };
const STATE_KEY = { unsent: 'rsStUnsent', cooking: 'rsStCooking', ready: 'rsStReady', served: 'rsStServed', cancelled: 'rsStCancelled' } as const;

export function TableOrderScreen({ id }: { id: string }) {
  const { t, lang } = useLook();
  const { api, nav, explain, toast, state } = useApp();
  const [error, setError] = useState<unknown>(null);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const shown = useRef(true);
  // dishes whose answer was lost are asked about first (settlePicks): the order never shows them beside themselves
  const load = useLoad(async () => {
    await settlePicks(id, addTo(api, id), () => { if (shown.current) redraw(); })
      .catch((e: unknown) => { if (picksOf(id).sent) throw e; setError(e); });
    const order = await api.rsOrder(id);
    keepOrder(id, order);
    return order;
  }, [id], recall<RsOrder>(orderKept(id)) ?? undefined);
  // what is picked, kept while the app is open (staff/waiter.ts): leaving the screen never throws it away
  const { draft, sent: waiting } = picksOf(id);
  const setDraft = (change: (list: DishDraft[]) => DishDraft[]) => { const p = picksOf(id); keepPicks(id, { ...p, draft: change(p.draft) }); redraw(); };
  // the office's answer is the order as it is now: shown even if the link drops before it is read again, or dishes just
  // added would be nowhere on the screen
  const show = (order: RsOrder | undefined) => {
    const whole = keepOrder(id, order);
    if (whole && shown.current) load.set(whole);
  };
  const put = () => putPicks(id, (dishes, key) => api.rsAdd(id, dishes, key).then(show), uuidV4, () => { if (shown.current) redraw(); });
  const [noPrinter, setNoPrinter] = useState(false);
  const [search, setSearch] = useState('');
  const [found, setFound] = useState<Item[] | null>(null);
  const [notFound, setNotFound] = useState<unknown>(null);
  const { busy, sending } = useSending();
  // the link is back: "not connected" goes (what the office itself refused stays until the next action)
  useEffect(() => {
    if (state !== 'online') return;
    setError((e: unknown) => (e instanceof LinkError ? null : e));
  }, [state]);
  // left by any way (Back, the phone's own back key): the picked dishes go onto the order, not sent to the kitchen, as
  // on the PC; without the link they stay here for when the table is opened again
  useEffect(() => {
    shown.current = true;
    return () => { shown.current = false; void put().catch(() => {}); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const timer = setInterval(() => { if (!busy) load.reload(); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [busy]); // eslint-disable-line react-hooks/exhaustive-deps
  // the menu: what is searched, the dishes first (an item kept in stock is an ingredient, never served as it is)
  const again = useBackOnline(!!notFound);
  useEffect(() => {
    const text = search.trim();
    if (text.length < 1) { setFound(null); setNotFound(null); return; }
    let live = true;
    const timer = setTimeout(() => {
      void api.items(text, 30).then((list) => { if (live) { setFound(list.filter((it) => it.salePrice > 0)); setNotFound(null); } })
        // (not "nothing by that name": nobody was asked)
        .catch((e: unknown) => { if (live) { setFound(null); setNotFound(e); } });
    }, 300);
    return () => { live = false; clearTimeout(timer); };
  }, [search, again]); // eslint-disable-line react-hooks/exhaustive-deps
  const back = () => nav({ type: 'back' });
  if (load.loading) return <Screen title={t('rsOrder')} onBack={back}><Skeleton rows={6} /></Screen>;
  const o = stillShown(load);
  if (!o) return <Screen title={t('rsOrder')} onBack={back}><ErrorState text={explain(load.error)} onRetry={load.reload} /></Screen>;
  const open = o.status === 'open';
  const toSend = notSent(o);
  const title = o.tableName ? t('rsTable', { t: o.tableName }) : t('rsTakeawayN', { n: o.number });

  // (that there is no connection stands above it already)
  const why = (e: unknown) => (e instanceof LinkError ? t('needsOnline') : explain(e));
  const run = (work: () => Promise<unknown>) => sending(async () => {
    setError(null);
    try {
      await work();
    } catch (e) {
      if (shown.current) setError(e); else toast(why(e), 'bad');
    } finally {
      load.reload();
    }
  });
  const send = () => run(async () => {
    await put();
    const { order, printing } = await api.rsSend(o.id);
    show(order);
    // the kitchen works on paper and nobody prints it: said until the next sending, never only for a moment
    setNoPrinter(printing === 'none');
    if (printing !== 'none') toast(t('rsSent'), 'ok');
    else if (!shown.current) toast(t('rsSentNoPrinter'), 'bad');
  });

  // (a takeaway's title has its number already)
  const about = [o.tableName ? `#${o.number}` : null, o.guests ? t('rsGuestsN', { n: o.guests }) : null].filter(Boolean).join(' · ');
  return (
    <Screen title={title} subtitle={about} onBack={back} onRefresh={load.reload} refreshing={load.refreshing}
      notice={error ? { kind: 'bad', text: why(error) } : noPrinter ? { kind: 'warn', text: t('rsSentNoPrinter') } : null}
      footer={open && toSend > 0 ? <Button icon="send" label={t('rsSend', { n: toSend })} onPress={() => void send()} busy={busy} /> : undefined}>
      {!open && <Banner kind="info" text={t('rsClosed')} />}
      {load.error instanceof OfficeError && <Banner kind="warn" text={explain(load.error)} />}
      {/* above what is on the order: what a search finds stays in sight, over the keyboard and the button, however long the order is */}
      {open && (
        <Section title={t('rsAddDishes')}>
          <Field label={t('rsSearchMenu')} value={search} onChangeText={setSearch} autoCorrect={false} returnKeyType="search" />
          {notFound ? <Txt v="caption" tone="warn">{why(notFound)}</Txt> : null}
          {found && (!found.length ? <Txt v="caption" tone="ink3">{t('rsNoDish')}</Txt> : (
            <Group>
              {found.map((it) => (
                <ListItem key={it.id} icon="plus" title={nameIn(lang, it.name)} value={it.saleCurrency === 'IQD' ? money(it.salePrice, 'IQD', lang) : undefined}
                  onPress={() => setDraft((list) => addDish(list, it))} />
              ))}
            </Group>
          ))}
          {waiting && (
            <Section title={t('rsPicked', { n: waiting.dishes.length })}>
              <Txt v="caption" tone="warn">{t('rsWaiting')}</Txt>
              <Group>
                {waiting.dishes.map((d, i) => <ListItem key={`${d.itemId}-${i}`} title={`${qty(d.qtyMilli)} × ${nameIn(lang, d.name)}`} subtitle={d.note.trim() || undefined} />)}
              </Group>
            </Section>
          )}
          {draft.length > 0 && (
            <Section title={t('rsPicked', { n: draft.length })}>
              <Group>
                {draft.map((d, i) => (
                  <View key={`${d.itemId}-${i}`} style={{ padding: space.m, gap: space.s }}>
                    <ListItem title={nameIn(lang, d.name)} right={<Stepper value={d.qtyMilli / 1000} min={0} label={nameIn(lang, d.name)} onChange={(n) => setDraft((list) => setDishCount(list, i, n))} />} />
                    <Field label={t('rsNote')} placeholder={t('rsNotePh')} value={d.note} maxLength={120}
                      onChangeText={(note) => setDraft((list) => list.map((x, j) => (j === i ? { ...x, note } : x)))} />
                  </View>
                ))}
              </Group>
            </Section>
          )}
        </Section>
      )}
      {o.ready > 0 && open && (
        <Card>
          <Txt v="bodyStrong" tone="ok">{t('rsReadyN', { n: o.ready })}</Txt>
          <Button icon="bell" label={t('rsServed')} onPress={() => void run(() => api.rsServed(o.id).then(show))} busy={busy} />
        </Card>
      )}
      <Section title={t('rsOnOrder')}>
        {!o.lines.length ? <Txt v="caption" tone="ink3">{t('rsNoLines')}</Txt> : (
          <Group>
            {o.lines.map((l) => {
              const state = lineState(l);
              return (
                <ListItem key={l.id} title={`${qty(l.qtyMilli)} × ${nameIn(lang, l.name)}`} subtitle={[l.note, money(l.amount, 'IQD', lang)].filter(Boolean).join(' · ')}
                  value={t(STATE_KEY[state])} valueTone={STATE_TONE[state]}
                  right={open && state === 'unsent' && !waiting ? (
                    <Stepper value={Math.round(l.qtyMilli / 1000)} min={0} label={nameIn(lang, l.name)}
                      onChange={(n) => void run(() => (n <= 0 ? api.rsRemoveLine(o.id, l.id) : api.rsChangeLine(o.id, l.id, n * 1000)).then(show))} />
                  ) : undefined} />
              );
            })}
          </Group>
        )}
        <Txt v="bodyStrong">{t('rsTotal', { v: money(o.total, 'IQD', lang) })}</Txt>
      </Section>
    </Screen>
  );
}
