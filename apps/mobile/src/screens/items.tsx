import { useEffect, useRef, useState } from 'react';
import { Image, Keyboard, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { exactMatch, OfficeError, type CountSession, type Currency, type Item, type ItemDetail, type PartHit } from '../api';
import { addCount, addLine, countListBody, countSessionBody, leftAfter, readAmount, readQty } from '../documents';
import { withItem } from '../explain';
import { lookupBarcodeFor, namesFor, photoAfterLookup, SOURCE_NAMES, type ChosenPhoto, type ItemLookup } from '../item-lookup';
import { money, nameIn, qty as qtyText } from '../i18n';
import { useLists } from '../lists';
import type { Purpose } from '../nav';
import { recall, remember } from '../office-cache';
import { deleteTemporary } from '../staff/files';
import { radius, space } from '../theme';
import {
  Banner, Button, Card, Chip, EmptyState, ErrorState, Field, Group, IconButton, ListItem, Screen, Section, Segmented, Skeleton, Txt, useApp, useLook, useNotice, useShown
} from '../ui';
import { useBackOnline, useLoad } from '../use-load';
import { useSending } from '../use-sending';
import { uuidV4 } from '../uuid';
import { Scanner } from './scanner';
import { StockItemScreen } from './staff/transfer';

// ——— items: search by name or code, or scan ———

export function ItemsScreen() {
  const { t, lang } = useLook();
  const { api, go, explain, can } = useApp();
  const [text, setText] = useState('');
  const [results, setResults] = useState<Item[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const again = useBackOnline(!!error);
  useEffect(() => {
    const q = text.trim();
    if (q.length < 2) { setError(null); return; }
    let live = true;
    const timer = setTimeout(() => {
      setBusy(true);
      api.items(q, 50).then((r) => { if (live) { setResults(r.slice(0, 50)); setError(null); } }, (e: unknown) => { if (live) setError(explain(e)); })
        .finally(() => { if (live) setBusy(false); });
    }, 300);
    return () => { live = false; clearTimeout(timer); };
  }, [text, api, explain, again]);

  return (
    <Screen title={t('items')} large right={<IconButton icon="scan" label={t('scan')} onPress={() => go({ name: 'scan', purpose: 'look' })} tone="accentText" />}>
      <Field label={t('searchItems')} value={text} onChangeText={setText} placeholder={t('searchItems')} returnKeyType="search" autoCorrect={false} />
      <View style={{ flexDirection: 'row', gap: space.s }}>
        <Button kind="secondary" icon="scan" label={t('scan')} onPress={() => go({ name: 'scan', purpose: 'look' })} style={{ flex: 1 }} />
        {can('count') && <Button kind="secondary" icon="clipboard" label={t('count')} onPress={() => go({ name: 'count' })} style={{ flex: 1 }} />}
      </View>
      {/* 1.1: moving stock between warehouses and receiving goods, when the office offers them */}
      {(can('transfer') || can('receive')) && (
        <View style={{ flexDirection: 'row', gap: space.s }}>
          {can('transfer') && <Button kind="secondary" icon="truck" label={t('mvAction')} onPress={() => go({ name: 'transfer' })} style={{ flex: 1 }} />}
          {can('receive') && <Button kind="secondary" icon="inbox" label={t('rcvAction')} onPress={() => go({ name: 'receive' })} style={{ flex: 1 }} />}
        </View>
      )}
      {error && <Banner kind="bad" text={error} />}
      {text.trim().length < 2 ? <EmptyState icon="search" title={t('searchItems')} text={t('typeTwo')} />
        : busy && !results ? <Skeleton rows={4} />
        : results && !results.length ? <EmptyState icon="box" title={t('nothing')} />
        : results ? (
          <Group>
            {results.map((i) => (
              <ListItem key={i.id} icon="box" title={nameIn(lang, i.name)} subtitle={[i.code, i.barcode].filter(Boolean).join(' · ')}
                value={money(i.salePrice, i.saleCurrency, lang)} onPress={() => go({ name: 'item', code: i.barcode || i.code, itemId: i.id, purpose: 'look' })} />
            ))}
          </Group>
        ) : null}
    </Screen>
  );
}

export function ScanScreen({ purpose }: { purpose: Purpose }) {
  const { t } = useLook();
  const { nav } = useApp();
  return <Scanner title={t('scan')} hint={t('pointCamera')} onBack={() => nav({ type: 'back' })} onCode={(code) => nav({ type: 'replace', route: { name: 'item', code, purpose } })} />;
}

// ——— an item: price, stock per warehouse, shelf, picture ———

/** A scanned or found item: for stock being moved or received (1.1), the screen of that; else the item itself. */
export function ItemScreen(props: { code: string; itemId?: string | undefined; purpose: Purpose }) {
  if (props.purpose === 'transfer' || props.purpose === 'receive') return <StockItemScreen code={props.code} itemId={props.itemId} purpose={props.purpose} />;
  return <LookItemScreen {...props} />;
}

function LookItemScreen({ code, itemId, purpose }: { code: string; itemId?: string | undefined; purpose: Purpose }) {
  const { t, lang } = useLook();
  const { api, go, nav, explain, can, toast } = useApp();
  const lists = useLists();
  const [part, setPart] = useState<PartHit | null>(null);
  const [picture, setPicture] = useState<string | null>(null);
  const [qty, setQty] = useState('1');
  const load = useLoad<ItemDetail | null>(async () => {
    const id = itemId ?? exactMatch(await api.items(code), code)?.id;
    return id ? api.item(id) : null;
  }, [code, itemId]);
  const item = load.data;
  useEffect(() => {
    if (!item) return;
    let live = true;
    void api.part(item.id).then((p) => live && setPart(p)).catch(() => {});
    void api.image(item.id).then((p) => live && setPicture(p)).catch(() => {});
    return () => { live = false; };
  }, [item, api]);

  const back = () => nav({ type: 'back' });
  if (load.loading) return <Screen title={code} onBack={back}><Skeleton rows={1} height={220} /><Skeleton rows={3} /></Screen>;
  if (load.error) return <Screen title={code} onBack={back}><ErrorState text={explain(load.error)} onRetry={load.reload} /></Screen>;
  if (!item) {
    return (
      <Screen title={code} onBack={back}>
        <EmptyState icon="search" title={t('nothing')} text={`${t('notFound')} ${code}`} />
        {can('newItem') && <Button icon="plus" label={t('addItem')} onPress={() => nav({ type: 'replace', route: { name: 'newItem', barcode: code } })} />}
        <Button kind="secondary" icon="scan" label={t('scanNext')} onPress={() => nav({ type: 'replace', route: { name: 'scan', purpose } })} />
      </Screen>
    );
  }
  const n = readQty(qty);
  const onHand = item.stock.reduce((s, w) => s + w.qtyMilli, 0);
  const add = () => {
    if (!n) return;
    if (purpose === 'count') {
      // counted again (another shelf of it): on top of what the list has
      lists.setCount(addCount(lists.count, item, n));
      nav({ type: 'replace', route: { name: 'scan', purpose } });
    } else {
      lists.setCart(addLine(lists.cart, item, n));
      toast(t('addedToCart'), 'ok');
      // found by name: back to the list; scanned: on to the next scan
      if (itemId) nav({ type: 'back' });
      else nav({ type: 'replace', route: { name: 'scan', purpose: purpose === 'look' ? 'look' : 'cart' } });
    }
  };
  const canAdd = purpose === 'count' ? true : can('sale') || can('order');
  const inList = purpose === 'count' ? lists.count.find((l) => l.item.id === item.id) : undefined;
  return (
    <Screen title={nameIn(lang, item.name)} subtitle={[item.code, item.barcode].filter(Boolean).join(' · ')} onBack={back}
      footer={canAdd ? (
        <View style={{ flexDirection: 'row', gap: space.s, alignItems: 'flex-end' }}>
          <View style={{ width: 120 }}><Field label={t('qty')} value={qty} onChangeText={setQty} keyboardType="decimal-pad" numeric selectTextOnFocus error={qty && !n ? ' ' : undefined} /></View>
          <Button style={{ flex: 1 }} icon={purpose === 'count' ? 'clipboard' : 'cart'} label={purpose === 'count' ? t('addToCount') : t('addToCart')} onPress={add} disabled={!n} />
        </View>
      ) : undefined}>
      {inList && <Banner kind="info" icon="clipboard" text={t('inYourList', { n: qtyText(Math.round(inList.qty * 1000)) })} />}
      <Card>
        {/* white behind it in both themes: a picture may have a transparent background */}
        {picture ? <Image source={{ uri: picture }} style={{ width: '100%', height: 220, borderRadius: radius.m, backgroundColor: '#fff' }} resizeMode="contain" accessibilityIgnoresInvertColors accessibilityLabel={nameIn(lang, item.name)} /> : null}
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Txt tone="ink2">{t('price')}</Txt>
          <Txt v="numberLarge" accessibilityLabel={`${t('price')} ${money(item.salePrice, item.saleCurrency, lang)}`}>{money(item.salePrice, item.saleCurrency, lang)}</Txt>
        </View>
        {part?.wholesalePrice != null && (
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><Txt tone="ink2">{t('wholesale')}</Txt><Txt v="number">{money(part.wholesalePrice, item.saleCurrency, lang)}</Txt></View>
        )}
        {part?.shelf ? <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><Txt tone="ink2">{t('shelf')}</Txt><Txt v="bodyStrong">{part.shelf}</Txt></View> : null}
      </Card>
      <Section title={`${t('stock')} · ${qtyText(onHand)}`}>
        {item.stock.length > 0 && (
          <Group>
            {item.stock.map((w) => (
              <ListItem key={w.warehouseId} title={nameIn(lang, w.warehouseName)} subtitle={w.warehouseCode} value={qtyText(w.qtyMilli)} valueTone={w.qtyMilli > 0 ? 'ink' : 'bad'} />
            ))}
          </Group>
        )}
      </Section>
      {purpose === 'look' && <Button kind="secondary" icon="scan" label={t('scanNext')} onPress={() => nav({ type: 'replace', route: { name: 'scan', purpose: 'look' } })} />}
      {purpose === 'cart' && <Button kind="ghost" label={t('cart')} onPress={() => go({ name: 'cart' })} />}
    </Screen>
  );
}

// ——— a new item from a scanned barcode, with a photo ———

const UNITS = ['piece', 'box', 'carton', 'kg', 'm', 'service'] as const;

export function NewItemScreen({ barcode }: { barcode: string }) {
  const { t, lang } = useLook();
  const { api, nav, explain, toast, can } = useApp();
  const camera = useRef<CameraView>(null);
  const [permission, requestPermission] = useCameraPermissions();
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [currency, setCurrency] = useState<Currency>('IQD');
  const [unit, setUnit] = useState<(typeof UNITS)[number]>('piece');
  const [photo, setPhoto] = useState<ChosenPhoto | null>(null);
  // phone app 1.2: what the office found for this barcode (only an office that offers it; the form never waits for it)
  const looksUp = can('itemLookup');
  const [lookup, setLookup] = useState<ItemLookup | 'looking' | null>(looksUp ? 'looking' : null);
  const [shooting, setShooting] = useState(false);
  const { busy, sending } = useSending();
  const [message, setMessage] = useNotice();
  const shown = useShown();
  // the item being saved, with its key: saved again after a lost answer, or for its picture, it stays one item
  const made = useRef<{ what: string; key: string; id: string | null } | null>(null);
  const minor = readAmount(price, currency);

  useEffect(() => {
    if (!looksUp) return;
    let live = true;
    void api.lookupItem(barcode).then((found) => {
      if (!live) return;
      setLookup(found);
      // the found picture is used unless the person took or chose their own meanwhile
      setPhoto((current) => photoAfterLookup(found, current));
    });
    return () => { live = false; };
  }, [api, barcode, looksUp]);

  /**
   * A picture made small enough for the office (≤ 800 px, JPEG): the same size the desktop app keeps. It is drawn anew,
   * so nothing the camera wrote into the original (the place it was taken) is in what the office gets; the original and
   * the small file are deleted from this app's cache at once, and the form keeps the small one in memory.
   */
  async function keepSmall(uri: string, width?: number) {
    try {
      const picture = ImageManipulator.manipulate(uri);
      const ref = await (width !== undefined && width > 0 && width <= 800 ? picture : picture.resize({ width: 800 })).renderAsync();
      const saved = await ref.saveAsync({ compress: 0.7, format: SaveFormat.JPEG, base64: true });
      deleteTemporary(saved.uri);
      if (saved.base64) setPhoto({ from: 'own', uri: `data:image/jpeg;base64,${saved.base64}`, base64: saved.base64 });
    } finally {
      deleteTemporary(uri);
    }
  }

  async function shoot() {
    const shot = await camera.current?.takePictureAsync({ quality: 0.8 });
    if (!shot) return;
    await keepSmall(shot.uri);
    setShooting(false);
  }

  /** A picture already on the phone (the system's own picker: the app asks for no permission to the gallery). */
  async function choose() {
    try {
      const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: 'images', quality: 1 });
      const asset = picked.canceled ? null : picked.assets[0];
      if (asset) await keepSmall(asset.uri, asset.width);
    } catch (e) {
      setMessage({ kind: 'bad', text: explain(e) });
    }
  }

  const save = () => sending(async () => {
    if (!name.trim() || minor === null) return;
    setMessage(null);
    try {
      const names = { ar: '', en: '', ku: '', [lang]: name.trim().slice(0, 200) } as { ar: string; en: string; ku: string };
      const input = { name: names, barcode: barcode.slice(0, 64), unit, salePrice: minor, saleCurrency: currency };
      const what = JSON.stringify(input);
      if (made.current?.what !== what) made.current = { what, key: uuidV4(), id: null };
      const item = made.current;
      item.id ??= (await api.createItem(input, item.key)).id;
      // a picture the office's lookup found is saved with its barcode: the office keeps where it came from, for the credit
      if (photo) await api.setImage(item.id, photo.base64, lookupBarcodeFor(photo, barcode));
      toast(t('saved'), 'ok');
      // (left while it was on its way: whoever left is somewhere else by now)
      if (shown.current) nav({ type: 'replace', route: { name: 'item', code: barcode, itemId: item.id, purpose: 'look' } });
    } catch (e) {
      setMessage({ kind: 'bad', text: explain(e) });
    }
  });

  const found = lookup !== null && lookup !== 'looking' && lookup.found ? lookup : null;
  // over the form, which stays as it was left: scrolled to the photo, the keyboard closed
  const cameraOn = () => { Keyboard.dismiss(); setShooting(true); };
  const viewfinder = (
      <View style={{ position: 'absolute', top: 0, bottom: 0, start: 0, end: 0, backgroundColor: '#000' }}>
        <CameraView ref={camera} style={{ flex: 1 }} facing="back" />
        <View style={{ position: 'absolute', start: 0, end: 0, bottom: 0, padding: space.l, paddingBottom: space.xxl, gap: space.m }}>
          <Button icon="camera" label={t('takePhoto')} onPress={() => void shoot()} />
          <Button kind="secondary" label={t('cancel')} onPress={() => setShooting(false)} />
        </View>
      </View>
  );
  return (
    <View style={{ flex: 1 }}>
    <View style={{ flex: 1 }} importantForAccessibility={shooting ? 'no-hide-descendants' : 'auto'}>
    <Screen title={t('addItem')} onBack={() => nav({ type: 'back' })} notice={message}
      footer={<Button icon="check" label={t('save')} onPress={() => void save()} busy={busy} disabled={!name.trim() || minor === null} />}>
      <Field label={t('barcode')} value={barcode} editable={false} />
      <Field label={t('name')} value={name} onChangeText={setName} autoFocus maxLength={200} />
      {found && found.names.length > 0 && (
        <>
          {/* a name is filled in only when its chip is pressed: what was typed is never replaced by itself */}
          <Txt v="label" tone="ink2">{t('suggestedNames')}</Txt>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.s }}>
            {namesFor(found.names, lang).map((n) => <Chip key={`${n.lang}:${n.text}`} label={n.text} on={name === n.text} onPress={() => setName(n.text)} />)}
          </View>
        </>
      )}
      <Segmented<Currency> label={t('currency')} options={[{ value: 'IQD', label: t('iqdShort') }, { value: 'USD', label: '$' }]} value={currency} onChange={setCurrency} />
      <Field label={t('price')} value={price} onChangeText={setPrice} keyboardType="decimal-pad" numeric error={price && minor === null ? t('amountInvalid') : undefined} />
      <Txt v="label" tone="ink2">{t('unit')}</Txt>
      <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.s }}>
        {UNITS.map((u) => <Chip key={u} label={t(u)} on={unit === u} onPress={() => setUnit(u)} />)}
      </View>
      {lookup === 'looking' && !photo && <Txt v="label" tone="ink2">{t('lookingPicture')}</Txt>}
      {lookup !== null && lookup !== 'looking' && !lookup.picture && !photo && <Txt v="label" tone="ink2">{t('noPictureFound')}</Txt>}
      {photo && <Image source={{ uri: photo.uri }} style={{ width: '100%', height: 200, borderRadius: radius.m }} resizeMode="contain" accessibilityIgnoresInvertColors />}
      {found?.picture && found.source && (
        <View style={{ gap: space.xs }}>
          <View style={{ flexDirection: 'row' }}>
            <Chip label={t('useThisPicture')} on={photo?.from === 'lookup'} onPress={() => setPhoto(photo?.from === 'lookup' ? null : photoAfterLookup(found, null))} />
          </View>
          {photo?.from === 'lookup' && <Txt v="label" tone="ink2">{t('pictureFrom', { s: SOURCE_NAMES[found.source] })}</Txt>}
        </View>
      )}
      <Button kind="secondary" icon="camera" label={photo?.from === 'own' ? t('retake') : t('takePhoto')}
        onPress={() => { if (!permission?.granted) void requestPermission().then((r) => { if (r.granted) cameraOn(); }); else cameraOn(); }} />
      <Button kind="secondary" label={t('chooseFromGallery')} onPress={() => void choose()} />
      {photo && <Button kind="secondary" label={t('removePhoto')} onPress={() => setPhoto(null)} />}
    </Screen>
    </View>
    {shooting && viewfinder}
    </View>
  );
}

// ——— stock count: into the warehouse's open count on the PC, or a list for the admin ———

/** A warehouse's open count as read last (null: none was open): what is counted while the link is down still goes into it. */
const openCountOf = (warehouseId: string) => `count.open.${warehouseId}`;
/** `asked` false: not known (never read, and the office can't be reached). */
interface OpenCount { warehouseId: string | null; session: CountSession | null; asked: boolean }

export function CountScreen() {
  const { t, lang } = useLook();
  const { api, nav, go, queueFor, explain, can, state } = useApp();
  const lists = useLists();
  const { busy, sending } = useSending('count');
  const [message, setMessage] = useNotice();
  const warehouseId = lists.warehouseId;
  const open = useLoad(async (): Promise<OpenCount> => {
    const none: OpenCount = { warehouseId, session: null, asked: true };
    if (!warehouseId || !can('countSession')) return none;
    try {
      const read = { ...none, session: await api.openCount(warehouseId) };
      remember(openCountOf(warehouseId), read);
      return read;
    } catch (e) {
      // (the office's refusal: none for this phone)
      return e instanceof OfficeError ? none : recall<OpenCount>(openCountOf(warehouseId)) ?? { ...none, asked: false };
    }
  }, [warehouseId, state === 'online']);
  // another warehouse was just chosen: the last one's open count is never the one to send into
  const count = open.data?.warehouseId === warehouseId ? open.data : null;
  const session = count?.session ?? null;
  const warehouse = lists.warehouses.find((w) => w.id === warehouseId);
  // an office that offers it: what is sent adds to the open count (a shelf at a time, several phones)
  const adds = !!session && can('countAdd');
  // items that sold between two of their shelves: counted again, the first quantity sent for one starts it anew
  const again = new Set(adds ? (session?.lines ?? []).filter((l) => l.recount).map((l) => l.itemId) : []);
  const soFar = new Map((session?.lines ?? []).filter((l) => !again.has(l.itemId)).map((l) => [l.itemId, l.countedMilli]));
  const againNames = useLoad(async () => (await Promise.all([...again].slice(0, 20).map((id) => api.item(id).then((i) => nameIn(lang, i.name), () => '')))).filter(Boolean), [[...again].join()]);

  const send = () => sending(async () => {
    const lines = lists.count;
    if (!lines.length) return;
    setMessage(null);
    const items = lines.map((l) => nameIn(lang, l.item.name));
    try {
      const summary = { title: warehouse ? nameIn(lang, warehouse.name) : t('count'), lines: lines.length, items };
      const list = countListBody(warehouseId, lines, (i) => nameIn(lang, i.name));
      // (the open count may be finished on the PC before this gets there: it goes as a list then, never nowhere)
      const { result, answer } = session
        ? await queueFor('countSession', { ...countSessionBody(lines, adds, again), list }, summary, session.id)
        : await queueFor('count', list, summary);
      const asList = (answer as { asList?: unknown } | null)?.asList === true;
      lists.setCount((now) => leftAfter(now, lines));
      // not known whether a count is open: said, so whoever finishes one on the PC looks for this list
      if (result === 'queued' && !count?.asked) setMessage({ kind: 'warn', text: `${t('queuedOne')} ${t('countAsList')}` });
      else if (asList) setMessage({ kind: 'warn', text: t('countOverList') });
      else setMessage({ kind: 'ok', text: result === 'queued' ? t('queuedOne') : session ? t('countSessionSent') : t('countSent') });
      // what the count has now, for "counted so far"
      if (session && result !== 'queued') open.reload();
    } catch (e) {
      setMessage({ kind: 'bad', text: withItem(explain(e), e, items) });
    }
  });

  return (
    <Screen title={t('count')} onBack={() => nav({ type: 'back' })} notice={message}
      footer={lists.count.length ? <Button icon="send" label={t('sendCount')} onPress={() => void send()} busy={busy} disabled={!count} /> : undefined}>
      {lists.warehouses.length > 1 && (
        <View accessibilityRole="radiogroup" accessibilityLabel={t('warehouse')} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.s }}>
          {lists.warehouses.map((w) => <Chip key={w.id} label={nameIn(lang, w.name)} on={w.id === warehouseId} onPress={() => lists.setWarehouseId(w.id)} />)}
        </View>
      )}
      {session && <Banner kind="info" icon="clipboard" text={t(adds ? 'openCountAddNote' : 'openCountNote')} />}
      {again.size > 0 && <Banner kind="warn" text={t('countAgainN', { c: (againNames.data ?? []).join(lang === 'en' ? ', ' : '، ') || String(again.size) })} />}
      <Button icon="scan" label={t('scan')} onPress={() => go({ name: 'scan', purpose: 'count' })} />
      {!lists.count.length ? <EmptyState icon="clipboard" title={t('count')} text={t('countEmpty')} /> : (
        <Section title={t('linesN', { n: lists.count.length })}>
          <Group>
            {lists.count.map((l) => (
              <ListItem key={l.item.id} title={nameIn(lang, l.item.name)}
                subtitle={again.has(l.item.id) ? `${l.item.code} · ${t('countAgain')}` : soFar.has(l.item.id) ? `${l.item.code} · ${t('countedSoFar', { n: qtyText(soFar.get(l.item.id)!) })}` : l.item.code}
                value={qtyText(Math.round(l.qty * 1000))}
                right={busy ? undefined : <IconButton icon="trash" label={`${t('remove')} ${nameIn(lang, l.item.name)}`} tone="bad" onPress={() => lists.setCount(lists.count.filter((x) => x !== l))} />} />
            ))}
          </Group>
        </Section>
      )}
    </Screen>
  );
}
