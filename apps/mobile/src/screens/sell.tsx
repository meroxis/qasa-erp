import { View } from 'react-native';
import { today } from '../api';
import { cartCurrency, lineAmount, linesIn, orderBody, paymentReady, saleBody, total, type Payment } from '../documents';
import { withItem } from '../explain';
import { money, nameIn, onePhone } from '../i18n';
import { nextBegun, useLists } from '../lists';
import { lastTerms, sellingTerms } from '../own-safe';
import { space } from '../theme';
import { Banner, Button, Card, Chip, EmptyState, Group, IconButton, ListItem, Screen, Section, Segmented, Stepper, Txt, useApp, useLook, useNotice, useShown } from '../ui';
import { useLoad } from '../use-load';
import { useSending } from '../use-sending';

/**
 * The sale being made: its lines with their quantities, the customer (or a walk-in customer paying cash), the
 * warehouse, and how it goes to the office — a draft invoice the accountant posts, or an order (a quote) the office
 * turns into an invoice on delivery. A sale is paid one way as a whole, as on the desktop's till and invoice (1.4):
 * cash, or on credit to a chosen customer.
 */
export function CartScreen() {
  const { t, lang } = useLook();
  const { api, go, queue, explain, me, can } = useApp();
  const lists = useLists();
  const limited = me?.user?.branchLimited === true;
  const terms = useLoad(() => sellingTerms(api, limited, can('figures')), [limited]);
  // kept with the cart, not here: choosing the customer or another item closes this screen
  const mode = can(lists.saleAs.mode) ? lists.saleAs.mode : can('sale') ? 'sale' : 'order';
  const { payment } = lists.saleAs;
  const setMode = (m: 'sale' | 'order') => lists.setSaleAs({ ...lists.saleAs, mode: m });
  const setPayment = (p: Payment) => lists.setSaleAs({ ...lists.saleAs, payment: p });
  const { busy, sending } = useSending('cart');
  const [message, setMessage] = useNotice();
  const shown = useShown();
  const currency = cartCurrency(lists.cart);
  const lines = linesIn(lists.cart, currency);
  const others = lists.cart.length - lines.length;
  const sum = total(lines);
  const customer = lists.customer;
  const names = (i: { name: { ar: string; en: string; ku: string } }) => nameIn(lang, i.name);

  const send = () => sending(async () => {
    if (!lines.length) return;
    if (mode === 'order' && !customer) { setMessage({ kind: 'warn', text: t('orderNeedsCustomer') }); return; }
    if (mode === 'sale' && !lists.warehouseId) return;
    if (mode === 'sale' && !paymentReady(payment, customer)) { setMessage({ kind: 'warn', text: t('creditNeedsCustomer') }); return; }
    setMessage(null);
    const date = today();
    const notes = t('phoneNote');
    const items = lines.map((l) => names(l.item));
    const { saleAs } = lists;
    // refused after the next sale was begun: this one waits apart, with its customer, and never becomes one with that one
    const sent = { cart: lists.cart, customer, saleAs };
    let kept = false;
    const apart = () => (kept = nextBegun(lists.now().sale, sent));
    const summary = { title: customer?.name ?? t('walkIn'), amount: sum, currency, lines: lines.length, items };
    try {
      const { cash, rateX100 } = terms.data ?? lastTerms();
      const result = mode === 'order'
        ? await queue('order', orderBody({ lines, currency, date, customer: customer!, notes, names }), summary, undefined, apart)
        : await queue('sale', saleBody({
          lines, currency, date, warehouseId: lists.warehouseId!, customer, payment, notes,
          cashAccount: cash, rateX100
        }), summary, undefined, apart);
      lists.saleGone({ cart: lines, customer, saleAs }, sent.cart);
      setMessage({ kind: 'ok', text: result === 'queued' ? t('queuedOne') : mode === 'order' ? t('orderSent') : t('draftSent') });
    } catch (e) {
      const why = withItem(explain(e), e, items);
      if (kept) lists.saleGone({ cart: lines, customer, saleAs }, sent.cart);
      // refused with this page closed: nothing of it went, and all of it waits with its customer. Whoever is choosing the
      // next customer or item at that moment would give it to them
      else if (!shown.current) lists.saleGone({ cart: [], customer, saleAs }, sent.cart);
      setMessage({ kind: 'bad', text: kept ? t('refusedApart', { w: summary.title, r: why }) : why });
    }
  });

  // no line left is no sale: the next one doesn't begin on credit for this one's customer
  const keepLines = (left: typeof lists.cart) => {
    if (left.length) lists.setCart(left); else lists.saleEmptied();
  };
  const modes = [...(can('sale') ? [{ value: 'sale' as const, label: t('modeSale') }] : []), ...(can('order') ? [{ value: 'order' as const, label: t('modeOrder') }] : [])];
  const buyer = customer?.name ?? (mode === 'order' || payment === 'credit' ? t('chooseCustomer') : t('walkIn'));
  return (
    <Screen title={t('cart')} large notice={message}
      right={lists.cart.length && !busy ? <IconButton icon="trash" label={t('emptyCart')} tone="bad" onPress={() => { keepLines([]); setMessage(null); }} /> : undefined}
      footer={lines.length ? (
        <>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }} accessible accessibilityLabel={`${t('total')} ${money(sum, currency, lang)}`}>
            <Txt v="bodyStrong" tone="ink2">{t('total')}</Txt>
            <Txt v="numberLarge">{money(sum, currency, lang)}</Txt>
          </View>
          <Button icon="send" label={mode === 'order' ? t('sendOrder') : t('sendDraft')} onPress={() => void send()} busy={busy} disabled={mode === 'sale' && !lists.warehouseId} />
        </>
      ) : undefined}>
      <View style={{ flexDirection: 'row', gap: space.s }}>
        <Button icon="scan" label={t('scan')} onPress={() => go({ name: 'scan', purpose: 'cart' })} style={{ flex: 1 }} />
        <Button kind="secondary" icon="search" label={t('searchToAdd')} onPress={() => go({ name: 'items' })} style={{ flex: 1 }} />
      </View>
      {(lists.rest ?? []).map((s, i) => (
        <Banner key={i} kind="warn" action={busy ? undefined : { label: t('rsOpen'), onPress: () => { lists.takeUp(s); setMessage(null); } }}
          text={t('saleWaits', { c: s.customer?.name ?? t('walkIn'), a: (['IQD', 'USD'] as const).filter((c) => linesIn(s.cart, c).length).map((c) => money(total(linesIn(s.cart, c)), c, lang)).join(' + ') })} />
      ))}
      {!lists.cart.length ? <EmptyState icon="cart" title={t('cart')} text={t('cartEmpty')} /> : (
        <>
          {modes.length > 1 && <Segmented<'sale' | 'order'> label={t('cart')} options={modes} value={mode} onChange={setMode} />}
          {mode === 'sale' && (
            <Segmented<Payment> label={t('payment')} value={payment} onChange={(p) => { setPayment(p); setMessage(null); }}
              options={[{ value: 'cash', label: t('payCash') }, { value: 'credit', label: t('payCredit') }]} />
          )}
          <Section title={t('customer')}>
            <Card onPress={() => go({ name: 'customers', pick: 'sale' })} label={`${t('customer')}: ${buyer}`}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.m }}>
                <View style={{ flex: 1 }}>
                  <Txt v="bodyStrong">{buyer}</Txt>
                  {customer?.phone ? <Txt v="caption" tone="ink3">{onePhone(customer.phone)}</Txt> : null}
                </View>
                <Txt v="label" tone="accentText">{t('change')}</Txt>
              </View>
            </Card>
          </Section>
          {lists.warehouses.length > 1 && mode === 'sale' && (
            <Section title={t('warehouse')}>
              <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.s }}>
                {lists.warehouses.map((w) => <Chip key={w.id} label={nameIn(lang, w.name)} on={w.id === lists.warehouseId} onPress={() => lists.setWarehouseId(w.id)} />)}
              </View>
            </Section>
          )}
          {others > 0 && <Banner kind="info" text={t('oneCurrency', { c: currency === 'IQD' ? t('iqdShort') : '$' })} />}
          <Section title={t('linesN', { n: lines.length })}>
            <Group>
              {lines.map((l) => (
                <View key={l.item.id} style={{ padding: space.l, gap: space.s }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: space.m }}>
                    <Txt v="bodyStrong" style={{ flex: 1 }} numberOfLines={2}>{nameIn(lang, l.item.name)}</Txt>
                    <Txt v="number">{money(lineAmount(l), l.item.saleCurrency, lang)}</Txt>
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                    <Stepper label={nameIn(lang, l.item.name)} value={l.qty}
                      onChange={(v) => lists.setCart(lists.cart.map((x) => (x === l ? { ...x, qty: v } : x)))} />
                    {/* not while it is on its way: the same item picked anew for the next sale would be taken off as the one sent */}
                    {!busy && <IconButton icon="trash" tone="bad" label={`${t('remove')} ${nameIn(lang, l.item.name)}`} onPress={() => keepLines(lists.cart.filter((x) => x !== l))} />}
                  </View>
                  <Txt v="caption" tone="ink3">{`${money(l.item.salePrice, l.item.saleCurrency, lang)} × ${l.qty}`}</Txt>
                </View>
              ))}
            </Group>
          </Section>
          {lists.cart.length > lines.length && (
            <Group>
              {lists.cart.filter((l) => !lines.includes(l)).map((l) => <ListItem key={l.item.id} title={nameIn(lang, l.item.name)} value={money(lineAmount(l), l.item.saleCurrency, lang)} />)}
            </Group>
          )}
        </>
      )}
    </Screen>
  );
}
