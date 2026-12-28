import { useState } from 'react';
import { View } from 'react-native';
import { refused } from '../../answers';
import { OfficeError, today, type ItemDetail } from '../../api';
import { fromTo } from '../../direction';
import { readQty } from '../../documents';
import { withItem } from '../../explain';
import { nameIn, qty } from '../../i18n';
import { useLists, type Lists } from '../../lists';
import type { Purpose } from '../../nav';
import { recall, remember } from '../../office-cache';
import { space } from '../../theme';
import { Banner, Button, Card, Chip, EmptyState, ErrorState, Field, Group, IconButton, ListItem, Screen, Section, Skeleton, Stepper, Txt, useApp, useLook, useNotice } from '../../ui';
import { useLoad } from '../../use-load';
import { useSending } from '../../use-sending';
import type { BarcodeHit, Destination, OrderDetail } from '../../staff/api';
import { addStockLine, arrivalProblem, moreThanThere, scannedQtyMilli, setStockLine, stockLeftAfter, transferBody, transferProblem, type StockLine } from '../../staff/stock';
import { confirm } from '../../confirm';

/** Where a transfer may go, as read last: it can still be recorded when the link drops (office-cache.ts). */
const DESTINATIONS = 'transfer.destinations';

/** The warehouse stock leaves: the one chosen while the person may still use it, else their first. */
const leaves = ({ transferWarehouses: { from }, warehouses }: Pick<Lists, 'transferWarehouses' | 'warehouses'>): string | null =>
  (warehouses.some((w) => w.id === from) ? from : warehouses[0]?.id ?? null);

/**
 * Moving stock between warehouses by scanning: from and to (two active warehouses), the items with their quantities,
 * then a draft transfer for the office, posted at once while the office can be reached. The post is an outbox item of
 * its own from the moment the draft is there (its key kept with it, encrypted on the phone): a post whose answer was
 * lost goes again with the same key once connected, after a restart too, and is never taken for a refused one. Kept in
 * the outbox when the office can't be reached: it reaches the PC as a draft, posted there.
 */

export function TransferScreen() {
  const { t, lang, rtl } = useLook();
  const { api, nav, go, queueFor, explain, state } = useApp();
  const lists = useLists();
  const { busy, sending } = useSending('transfer');
  const [message, setMessage] = useNotice();
  const warehouses = lists.warehouses;
  // someone limited to a branch sends from their own warehouses to any of the company's (an older office: their own only)
  const load = useLoad<Destination[] | null>(async () => {
    const read = await api.transferDestinations().catch((e: unknown) => {
      const last = recall<Destination[]>(DESTINATIONS);
      // (an older office has no such list. One that couldn't be asked is asked again when the link is back)
      if (last || refused(e)) return last;
      throw e;
    });
    if (read) remember(DESTINATIONS, read);
    return read;
  }, [], recall<Destination[]>(DESTINATIONS) ?? undefined);
  const places: readonly Destination[] = load.data ?? warehouses;
  const from = leaves(lists);
  const chosenTo = lists.transferWarehouses.to;
  // the one chosen, or none while it isn't among them (not read yet, or no longer theirs): never another in its place
  const first = warehouses.find((w) => w.id !== from) ?? places.find((w) => w.id !== from);
  const to = (chosenTo && chosenTo !== from ? [...places, ...warehouses].find((w) => w.id === chosenTo) : first)?.id ?? null;
  const name = (id: string | null) => nameIn(lang, [...warehouses, ...places].find((w) => w.id === id)?.name);
  const setWarehouses = (f: string | null, tt: string | null) => lists.setTransferWarehouses({ from: f, to: tt });
  const problem = transferProblem({ from: from ?? '', to: to ?? '', lines: lists.transfer });

  /**
   * Posts the draft: kept in the outbox first (with its own key), then sent. No answer: it waits there and goes by itself
   * once connected; a refusal keeps the draft at the office and says why.
   */
  async function post(draftId: string, title: string, items: string[]) {
    try {
      const { result, answer } = await queueFor('transferPost', {}, { title, items }, draftId);
      if (result === 'queued') { setMessage({ kind: 'warn', text: t('mvPostQueued') }); return; }
      const number = (answer as { number?: unknown } | null)?.number;
      setMessage({ kind: 'ok', text: t('mvPosted', { n: typeof number === 'string' ? number : '' }) });
    } catch (e) {
      setMessage({ kind: 'bad', text: `${t('mvDraft')}\n${e instanceof OfficeError ? withItem(explain(e), e, items) : t('needsOnline')}` });
    }
  }

  const send = () => sending(async () => {
    if (problem || !from || !to) return;
    const sure = await confirm(t('mvTitle'), t('mvConfirm', { n: lists.transfer.length, f: name(from), t: name(to) }), t('mvSend'), t('cancel'));
    if (!sure) return;
    setMessage(null);
    const lines = lists.transfer;
    const items = lines.map((l) => nameIn(lang, l.item.name));
    const title = fromTo(name(from), name(to), rtl);
    // refused after the next move was begun (another item scanned, another warehouse chosen): this one waits apart
    let kept = false;
    const apart = () => {
      const { transfer, transferWarehouses: w } = lists.now();
      return (kept = stockLeftAfter(transfer, lines).length > 0 || w.from !== lists.transferWarehouses.from || w.to !== chosenTo);
    };
    try {
      const body = transferBody({ date: today(), from, to, notes: t('phoneNote'), lines });
      const { result, answer } = await queueFor('transfer', body, { title, lines: lines.length, items }, undefined, undefined, apart);
      lists.setTransfer((now) => stockLeftAfter(now, lines));
      const draftId = (answer as { id?: unknown } | null)?.id;
      if (result === 'queued' || typeof draftId !== 'string') {
        setMessage({ kind: 'info', text: `${t('queuedOne')} ${t('mvQueuedNote')}` });
        return;
      }
      // the draft is there: posted now, with a key of its own for this post (kept on the phone until it is done)
      await post(draftId, title, items);
    } catch (e) {
      const why = withItem(explain(e), e, items);
      if (kept) lists.setTransfer((now) => stockLeftAfter(now, lines));
      setMessage({ kind: 'bad', text: kept ? t('refusedApart', { w: title, r: why }) : why });
    }
  });

  const back = () => nav({ type: 'back' });
  if (!from || !places.some((w) => w.id !== from)) {
    // (the office couldn't be asked: how many there are isn't known)
    const unread = !!load.error || (!warehouses.length && state !== 'online');
    return (
      <Screen title={t('mvTitle')} onBack={back} notice={message} onRefresh={load.reload} refreshing={load.refreshing}>
        {from && load.loading ? <Skeleton rows={3} /> : <EmptyState icon="truck" title={t(unread ? 'mvTitle' : 'mvNeedsTwo')} text={unread ? t('needsOnline') : undefined} />}
      </Screen>
    );
  }
  return (
    <Screen title={t('mvTitle')} onBack={back} notice={message}
      footer={lists.transfer.length ? <Button icon="truck" label={t('mvSend')} onPress={() => void send()} busy={busy} disabled={!!problem} /> : undefined}>
      <Section title={t('mvFrom')}>
        <View accessibilityRole="radiogroup" accessibilityLabel={t('mvFrom')} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.s }}>
          {warehouses.map((w) => <Chip key={w.id} label={nameIn(lang, w.name)} on={w.id === from} onPress={() => setWarehouses(w.id, to === w.id ? from : to)} />)}
        </View>
      </Section>
      <Section title={t('mvTo')}>
        <View accessibilityRole="radiogroup" accessibilityLabel={t('mvTo')} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.s }}>
          {places.filter((w) => w.id !== from).map((w) => <Chip key={w.id} label={nameIn(lang, w.name)} on={w.id === to} onPress={() => setWarehouses(from, w.id)} />)}
        </View>
      </Section>
      {problem === 'service' && <Banner kind="warn" text={t('mvService')} />}
      <Button icon="scan" label={t('scan')} onPress={() => go({ name: 'scan', purpose: 'transfer' })} />
      {!lists.transfer.length ? <EmptyState icon="truck" title={t('mvTitle')} text={t('mvEmpty')} /> : (
        <Section title={t('linesN', { n: lists.transfer.length })}>
          <Group>
            {lists.transfer.map((l) => <StockLineRow key={l.item.id} line={l} fixed={busy} onChange={(q) => lists.setTransfer(setStockLine(lists.transfer, l.item.id, q))} />)}
          </Group>
        </Section>
      )}
    </Screen>
  );
}

/** A line of stock: the item, its quantity (a stepper while it is whole) and a way to take it off (`fixed`: neither, it is being sent). */
export function StockLineRow({ line, fixed = false, onChange }: { line: StockLine; fixed?: boolean; onChange(qtyMilli: number): void }) {
  const { t, lang } = useLook();
  const whole = line.qtyMilli % 1000 === 0 && !fixed;
  return (
    <View style={{ paddingVertical: space.m, paddingHorizontal: space.l, gap: space.s }}>
      <Txt v="bodyStrong">{nameIn(lang, line.item.name)}</Txt>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.s }}>
        <Txt v="caption" tone="ink3" style={{ flex: 1 }}>{line.item.code}</Txt>
        {whole ? <Stepper label={nameIn(lang, line.item.name)} value={line.qtyMilli / 1000} onChange={(v) => onChange(v * 1000)} /> : <Txt v="number">{qty(line.qtyMilli)}</Txt>}
        {!fixed && <IconButton icon="trash" label={`${t('remove')} ${nameIn(lang, line.item.name)}`} tone="bad" onPress={() => onChange(0)} />}
      </View>
    </View>
  );
}

/**
 * A scanned item for the stock being moved or received: what is in the warehouse it leaves (moving), or what is still to
 * come of it on the order (receiving), and the quantity to add (a box's barcode counts the box).
 */
export function StockItemScreen({ code, itemId, purpose }: { code: string; itemId?: string | undefined; purpose: Extract<Purpose, 'transfer' | 'receive'> }) {
  const { t, lang } = useLook();
  const { api, nav, explain } = useApp();
  const lists = useLists();
  const orderId = purpose === 'receive' ? lists.arrival?.orderId ?? null : null;
  const load = useLoad<{ item: ItemDetail & { trackStock?: boolean }; scanned: number; order: OrderDetail | null } | null>(async () => {
    const hit: BarcodeHit | null = itemId ? null : await api.itemByBarcode(code);
    const id = itemId ?? hit?.item?.id;
    if (!id) return null;
    const [item, order] = await Promise.all([api.item(id), orderId ? api.purchaseOrder(orderId) : Promise.resolve(null)]);
    return { item: item as ItemDetail & { trackStock?: boolean }, scanned: hit ? scannedQtyMilli(hit) : 1000, order };
  }, [code, itemId ?? null, orderId]);
  const [typed, setTyped] = useState<string | null>(null);
  const back = () => nav({ type: 'back' });
  const next = () => (itemId ? back() : nav({ type: 'replace', route: { name: 'scan', purpose } }));
  if (load.loading) return <Screen title={code} onBack={back}><Skeleton rows={3} /></Screen>;
  if (load.error) return <Screen title={code} onBack={back}><ErrorState text={explain(load.error)} onRetry={load.reload} /></Screen>;
  if (!load.data) {
    return (
      <Screen title={code} onBack={back}>
        <EmptyState icon="search" title={t('nothing')} text={`${t('notFound')} ${code}`} />
        <Button kind="secondary" icon="scan" label={t('scanNext')} onPress={() => nav({ type: 'replace', route: { name: 'scan', purpose } })} />
      </Screen>
    );
  }
  const { item, scanned, order } = load.data;
  const n = readQty(typed ?? String(scanned / 1000));
  const qtyMilli = n === null ? null : Math.round(n * 1000);
  const line = { id: item.id, code: item.code, name: item.name, unit: item.unit, trackStock: item.trackStock };
  let note: { kind: 'warn' | 'bad' | 'info'; text: string } | null = null;
  let blocked = qtyMilli === null;
  const from = leaves(lists);
  const inUse = item.active !== false;
  if (!inUse) { note = { kind: 'bad', text: t('errItemInvalid') }; blocked = true; }
  else if (purpose === 'transfer') {
    const there = item.stock.find((s) => s.warehouseId === from);
    const already = lists.transfer.find((l) => l.item.id === item.id)?.qtyMilli ?? 0;
    if (item.trackStock === false) { note = { kind: 'bad', text: t('mvService') }; blocked = true; }
    else if (qtyMilli !== null && moreThanThere(already + qtyMilli, there?.qtyMilli ?? 0)) {
      note = { kind: 'warn', text: t('mvMore', { w: nameIn(lang, there?.warehouseName ?? lists.warehouses.find((w) => w.id === from)?.name), q: qty(there?.qtyMilli ?? 0) }) };
    }
  } else if (order && qtyMilli !== null) {
    const problem = arrivalProblem(order, lists.arrival?.lines ?? [], item.id, qtyMilli);
    if (problem?.code === 'po_line_unknown') { note = { kind: 'bad', text: t('rcvNotOnOrder') }; blocked = true; }
    else if (problem?.code === 'po_over_remaining') { note = { kind: 'bad', text: t('rcvOverRemaining', { q: qty(problem.remaining) }) }; blocked = true; }
  } else if (!order) blocked = true;

  const add = () => {
    if (blocked || qtyMilli === null) return;
    if (purpose === 'transfer') lists.setTransfer(addStockLine(lists.transfer, line, qtyMilli));
    else if (lists.arrival) lists.setArrival({ ...lists.arrival, lines: addStockLine(lists.arrival.lines, line, qtyMilli) });
    next();
  };
  const fromName = lists.warehouses.find((w) => w.id === from)?.name;
  const inFrom = item.stock.find((s) => s.warehouseId === from)?.qtyMilli ?? 0;
  return (
    <Screen title={nameIn(lang, item.name)} subtitle={[item.code, item.barcode].filter(Boolean).join(' · ')} onBack={back}
      footer={(
        <View style={{ flexDirection: 'row', gap: space.s, alignItems: 'flex-end' }}>
          <View style={{ width: 120 }}>
            <Field label={purpose === 'receive' ? t('rcvNow') : t('qty')} value={typed ?? String(scanned / 1000)} onChangeText={setTyped} keyboardType="decimal-pad" numeric selectTextOnFocus
              error={qtyMilli === null ? ' ' : undefined} />
          </View>
          <Button style={{ flex: 1 }} icon={purpose === 'transfer' ? 'truck' : 'inbox'} label={purpose === 'transfer' ? t('mvAdd') : t('rcvAdd')} onPress={add} disabled={blocked} />
        </View>
      )}>
      <Card>
        {purpose === 'transfer' && <Txt v="bodyStrong">{t('mvAvailable', { w: nameIn(lang, fromName), q: qty(inFrom) })}</Txt>}
        {purpose === 'receive' && order && (() => {
          const toCome = order.lines.filter((l) => l.itemId === item.id).reduce((s, l) => s + l.remainingMilli, 0);
          return <Txt v="bodyStrong">{`${t('rcvToCome')}: ${qty(toCome)}`}</Txt>;
        })()}
      </Card>
      {note && <Banner kind={note.kind} text={note.text} />}
    </Screen>
  );
}
