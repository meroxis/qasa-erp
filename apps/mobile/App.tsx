import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { ActivityIndicator, Animated, AppState, BackHandler, Keyboard, useColorScheme, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { getLocales } from 'expo-localization';
import { useFonts } from 'expo-font';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { OfficeError, officeApi, type Party, type Warehouse } from './src/api';
import type { CartLine, CountLine } from './src/documents';
import { explainWith } from './src/explain';
import { FONT_SOURCES } from './src/fonts';
import { companyName, isRtl, translate, type Key, type Lang } from './src/i18n';
import type { IconName } from './src/icons';
import { KnownOffice } from './src/known-office';
import { LinkError, OfficeLink, type AnsweredBy, type Connection, type LinkState, type OfficeInfo, type Route as LinkRoute, type SocketLike } from './src/link';
import { ConfirmHost, dropQuestion } from './src/confirm';
import { afterSale, ListsCtx, newSaleFor, NO_SALE, saleEmptied, takeUp, type Arrival, type Lists, type Sale } from './src/lists';
import { shouldLock, type LockSettings } from './src/lock';
import { canGoBack, current, initialNav, navigate, type Tab } from './src/nav';
import { forgetOffice, officeScope, setOfficeScope } from './src/office-cache';
import { belongs, isPending, Outbox, receiptPosted, retryDelay, type OutboxItem, type OutboxKind, type OutboxSummary, type Owner } from './src/outbox';
import { askSafeAgain, fillTerms, lacksTerms, sellingTerms } from './src/own-safe';
import { sendItem } from './src/send';
import { cleanTemporaryFiles, sweepShared } from './src/staff/files';
import type { StockLine } from './src/staff/stock';
import { forgetPicks } from './src/staff/waiter';
import { ExpenseScreen } from './src/screens/staff/expense';
import { InvoiceScreen, InvoicesScreen } from './src/screens/staff/invoices';
import { ShareScreen } from './src/screens/staff/share';
import { TransferScreen } from './src/screens/staff/transfer';
import { ReceiveOrderScreen, ReceiveScreen } from './src/screens/staff/receive';
import { TableOrderScreen, TablesScreen } from './src/screens/staff/tables';
import { readPairingCode } from './src/pairing';
import { toB64, type KeyPair } from './src/protocol';
import { actsAs, anotherOwner, featuresOf, lockRequired, whoIs, type Feature, type Me } from './src/roles';
import {
  forgetMe, loadLang, loadLock, loadMe, loadName, loadOffice, loadTheme, outboxStorage, phoneKey, saveLang, saveLock, saveMe, saveName, saveOffice, saveTheme, wipePairing
} from './src/store';
import { PALETTES, radius, space, type ThemeChoice } from './src/theme';
import { Ctx, LookCtx, TabBar, Txt, useLook, type AppCtx, type Look } from './src/ui';
import { CollectScreen, CustomerScreen, CustomersScreen, StatementScreen } from './src/screens/customers';
import { Home } from './src/screens/home';
import { CountScreen, ItemScreen, ItemsScreen, NewItemScreen, ScanScreen } from './src/screens/items';
import { biometricReady, LockScreen } from './src/screens/lock';
import { AboutScreen, MoreScreen, OutboxScreen, PrefsCtx, SecurityScreen, type Prefs } from './src/screens/more';
import { ApprovalScreen, ApprovalsScreen } from './src/screens/owner/approvals';
import { DayCloseScreen } from './src/screens/owner/dayclose';
import { RateScreen } from './src/screens/owner/rate';
import { PairScreen } from './src/screens/pair';
import { CartScreen } from './src/screens/sell';

const APP_JSON = require('./app.json') as { expo: { version: string; android: { versionCode: number } } };
const VERSION: string = APP_JSON.expo.version;
/** this app's version and build, as the office PC shows them for each phone (prebuild writes both from app.json) */
const APP = { version: VERSION, build: APP_JSON.expo.android.versionCode };
const socket = (url: string) => new WebSocket(url) as unknown as SocketLike;
const NO_LOCK: LockSettings = { pin: null, length: 0, biometric: false, after: 60_000 };

function deviceLanguage(): Lang {
  const code = getLocales()[0]?.languageCode ?? 'en';
  return code === 'ar' ? 'ar' : code === 'ckb' || code === 'ku' ? 'ku' : 'en';
}

/**
 * Whose work what is made on the phone is: the company it is paired with and who it acts as there (outbox.ts). `by`: who
 * answered last; an office from before 2.1 sends no tag of its company, and its PC may have another one open.
 */
const ownerOf = (office: OfficeInfo, me: Me | null, lang: Lang, by: AnsweredBy | null): Owner => ({
  office: `${office.serverKey}|${by && by.deviceId !== office.deviceId ? by.company : office.company}`, ...(me?.companyTag ? { company: me.companyTag } : {}), user: whoIs(me),
  name: [companyName(lang, me?.companyNames, office.company), actsAs(me)].filter(Boolean).join(' · ')
});

export default function App() {
  return <SafeAreaProvider><Main /></SafeAreaProvider>;
}

function Main() {
  const system = useColorScheme();
  const [fontsLoaded, fontError] = useFonts(FONT_SOURCES);
  const [lang, setLangState] = useState<Lang>('en');
  const [themeChoice, setThemeChoice] = useState<ThemeChoice>('system');
  const [key, setKey] = useState<KeyPair | null>(null);
  const [office, setOffice] = useState<OfficeInfo | null | undefined>(undefined);
  const [name, setName] = useState('');
  const [me, setMe] = useState<Me | null>(null);
  const [lock, setLockState] = useState<LockSettings | null>(null);
  const [locked, setLocked] = useState(true);
  const [bioReady, setBioReady] = useState(false);
  const [link, setLink] = useState<OfficeLink | null>(null);
  const [state, setState] = useState<LinkState>('offline');
  const [at, setAt] = useState<Connection | null>(null);
  const [by, setBy] = useState<AnsweredBy | null>(null);
  const [via, setVia] = useState<LinkRoute | null>(null);
  const [detail, setDetail] = useState<string | undefined>();
  const [pairNote, setPairNote] = useState<string | null>(null);
  const [nav, dispatch] = useReducer(navigate, undefined, initialNav);
  const [items, setItems] = useState<OutboxItem[]>([]);
  const outbox = useMemo(() => new Outbox(outboxStorage, setItems), []);
  const [sale, setSale] = useState<Sale>(NO_SALE);
  const [count, setCount] = useState<CountLine[]>([]);
  const [transfer, setTransfer] = useState<StockLine[]>([]);
  const [transferWarehouses, setTransferWarehouses] = useState<{ from: string | null; to: string | null }>({ from: null, to: null });
  const [arrival, setArrival] = useState<Arrival>(null);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [warehouseId, setWarehouseId] = useState<string | null>(null);
  const [toastText, setToastText] = useState<{ text: string; kind: 'ok' | 'bad' | 'plain' } | null>(null);
  const backgroundSince = useRef<number | null>(null);

  const scheme = themeChoice === 'system' ? (system === 'dark' ? 'dark' : 'light') : themeChoice;
  const t = useCallback((k: Key, vars?: Record<string, string | number>) => translate(lang, k, vars), [lang]);
  const look: Look = useMemo(() => ({ lang, rtl: isRtl(lang), scheme, p: PALETTES[scheme], fonts: fontsLoaded && !fontError, t }), [lang, scheme, fontsLoaded, fontError, t]);
  // (a refusal of the phone reads by what the office says it offers: me.phoneLink, explain.ts)
  const explain = useCallback((e: unknown) => explainWith(t, e, me), [t, me]);

  // first start: language, look, the lock, the outbox, this phone's key, the office and who the phone acts as there
  useEffect(() => {
    // a photo or a shared PDF left from the last run (the app was closed before it cleaned up)
    cleanTemporaryFiles();
    void (async () => {
      setLangState((await loadLang()) ?? deviceLanguage());
      setThemeChoice(await loadTheme());
      setName((await loadName()) ?? '');
      setMe(await loadMe());
      const l = await loadLock();
      setLocked(!!l.pin);
      setLockState(l);
      setBioReady(await biometricReady());
      await outbox.load().catch(() => []);
      setKey(await phoneKey());
      setOffice(await loadOffice());
    })();
  }, [outbox]);

  const makeLink = useCallback((info: OfficeInfo, phone: KeyPair, phoneName: string, pairing?: { id: string; secret: Uint8Array }) => {
    const l = new OfficeLink({
      office: info, phone, name: phoneName, pairing, socket, app: APP,
      onState: (st, d, v) => {
        const here = st === 'online' ? l.here() : null;
        setState(st);
        setDetail(d);
        setVia(v ?? null);
        setAt(here);
      },
      onPaired: (deviceId, company) => {
        const saved = { ...info, deviceId, company: company || info.company };
        void saveOffice(saved);
        setOffice(saved);
      }
    });
    setLink((old) => { old?.close(); return l; });
    setBy(null);
    return l;
  }, []);

  // a paired phone connects at start
  useEffect(() => {
    if (office?.deviceId && key && !link) void makeLink(office, key, name || 'Phone').connect().catch(() => {});
  }, [office, key, link, name, makeLink]);

  // (a change goes only over a connection in which the office has said whose it is: known-office.ts)
  const there = useMemo(() => (link ? new KnownOffice(link) : null), [link]);
  const api = useMemo(() => (there ? officeApi(there) : null), [there]);

  // what screens keep in memory of the office belongs to the office paired now (office-cache.ts): another office, or
  // none, forgets it
  useEffect(() => { setOfficeScope(officeScope(office)); }, [office]);

  // and what is made on the phone, to the company and the person it is paired for: nothing of theirs is sent for another
  // (an office that removed the phone keeps its place, `office` without a device: what an older app kept was for it)
  const owner = useMemo(() => (office?.deviceId ? ownerOf(office, me, lang, by) : null), [office, me, lang, by]);
  useEffect(() => {
    if (office) void outbox.setOwner(owner, ownerOf(office, me, lang, by)).catch(() => {});
  }, [outbox, owner, office, me, lang, by]);

  /** One change from the outbox to the office, with its own key (`last` keeps the office's answer for the screen). */
  const sender = useCallback((last?: { e: unknown; b?: unknown }) => async (item: OutboxItem, blob: () => Promise<string | null>): Promise<unknown> => {
    try {
      if (!there) throw new LinkError('closed');
      // this connection from here to the end: what it needs first (the safe, a photo) may take long enough for it to drop
      const now = officeApi(there.now());
      let change = item;
      if (lacksTerms(item.body)) {
        // written before the office had said the safe or the rate: they are kept with it first, so every try is the same
        change = { ...item, body: fillTerms(item.body, await sellingTerms(now, me?.user?.branchLimited === true, featuresOf(me).has('figures'))) };
        await outbox.fill(item.id, change.body);
      }
      const answer = await sendItem(now, change, blob);
      if (last) last.b = answer;
      // (told on its screen when it was sent from there)
      else if ((answer as { asList?: unknown } | null)?.asList === true) setToastText({ text: t('countOverList'), kind: 'plain' });
      return answer;
    } catch (e) {
      if (last) last.e = e;
      throw e;
    }
  }, [there, me, outbox, t]);

  // what waited goes by itself; receipts (and expenses) that went say what the office made of them (and stay under
  // Waiting to send)
  const replay = useCallback(() => {
    if (!api) return;
    void outbox.replay(sender()).then((r) => {
      if (r.receipts.length) {
        const waits = r.receipts.filter((i) => i.result === 'waiting').length;
        setToastText({ text: waits ? t('receiptsSentWaiting', { n: waits }) : t('receiptsSentPosted', { n: r.receipts.length }), kind: 'ok' });
      } else if (r.expenses.length) setToastText({ text: t('expSentN', { n: r.expenses.length }), kind: 'ok' });
    }).catch(() => {});
  }, [api, outbox, sender, t]);

  /**
   * What was being made, and every open screen, was for whoever the phone was paired for: the next one starts at Home
   * with nothing picked, whether they unpaired it, the office removed it or it answers for another company.
   */
  const startAnew = useCallback(() => {
    dropQuestion();
    forgetOffice();
    forgetPicks();
    cleanTemporaryFiles();
    setMe(null);
    setSale(NO_SALE);
    setCount([]);
    setTransfer([]);
    setTransferWarehouses({ from: null, to: null });
    setArrival(null);
    setWarehouses([]);
    setWarehouseId(null);
    dispatch({ type: 'reset' });
  }, []);

  // whenever the link comes up: who the phone acts as now (the admin may have changed the role), and which company the
  // PC has open. Nothing is sent before it has said so (`known`): it could be for another one.
  const [known, setKnown] = useState(false);
  const last = useRef({ me, by, lang });
  last.current = { me, by, lang };
  const gotMe = useCallback((m: Me, from: AnsweredBy) => {
    if (!office || !there) return;
    const before = last.current;
    // (without a tag of the company to compare: by the phone's id there, which each company of a PC gives it)
    const elsewhere = !(m.companyTag && before.me?.companyTag) && from.deviceId !== (before.by?.deviceId ?? office.deviceId);
    if (elsewhere || anotherOwner(before.me, m)) {
      there.another();
      startAnew();
      setOfficeScope(officeScope(office));
    }
    // (before anything can be sent over this connection, not once the screens are drawn again)
    void outbox.setOwner(ownerOf(office, m, before.lang, from)).catch(() => {});
    setBy(from);
    setMe(m);
    void saveMe(m);
  }, [office, there, outbox, startAnew]);
  const refreshMe = useCallback(() => {
    if (at) void officeApi(at).me().then((m) => gotMe(m, at.by)).catch(() => {});
  }, [at, gotMe]);
  useEffect(() => {
    // (while pairing: once it is kept which office this is)
    if (!at || !there || !office?.deviceId) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let over = false;
    const ask = () => {
      officeApi(at).me().then((m) => {
        if (over) return;
        gotMe(m, at.by);
        there.known(at);
        setKnown(true);
      }).catch(() => { if (!over) timer = setTimeout(ask, 5_000); });
    };
    ask();
    return () => { over = true; clearTimeout(timer); there.lost(); setKnown(false); };
  }, [at, there, office?.deviceId, gotMe]);
  useEffect(() => {
    if (!known || !api) return;
    void api.warehouses().then((w) => {
      const active = w.filter((x) => x.active);
      setWarehouses(active);
      setWarehouseId((id) => (id && active.some((x) => x.id === id) ? id : active[0]?.id ?? null));
    }).catch(() => {});
  }, [known, api, me?.companyTag]);

  // the safe and the rate a sale is written with, read while the office can be reached: a sale made later without it has
  // them (own-safe.ts)
  const limited = me?.user?.branchLimited === true;
  const sees = useMemo(() => { const f = featuresOf(me); return { sells: f.has('sale') || f.has('collect'), figures: f.has('figures') }; }, [me]);
  useEffect(() => {
    if (known && api && sees.sells) void sellingTerms(api, limited, sees.figures);
  }, [known, api, limited, sees]);

  // what waits goes once the office is there and has said who the phone acts as; and again by itself while it is
  // connected, when a try got no answer in time or found the office busy
  const mine = useMemo(() => items.filter((i) => belongs(i, owner)), [items, owner]);
  const others = useMemo(() => (owner && owner.user !== null ? items.filter((i) => !belongs(i, owner) && !i.result) : []), [items, owner]);
  const tried = mine.find(isPending)?.attempts;
  const greeted = useRef(false);
  useEffect(() => {
    if (!known) { greeted.current = false; return; }
    if (tried === undefined) { greeted.current = true; return; }
    // just connected: at once
    const timer = setTimeout(() => { greeted.current = true; replay(); }, greeted.current ? retryDelay(tried) : 0);
    return () => clearTimeout(timer);
  }, [known, replay, tried, items]);

  // the app in the background: no tries to connect; back on the screen: locked if it was away long enough, connect
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') {
        if (lock?.pin && shouldLock(backgroundSince.current, Date.now(), lock.after)) setLocked(true);
        backgroundSince.current = null;
        // the last PDF shared goes once the app it was handed to has had time to read it
        sweepShared();
        link?.resume();
      } else if (s === 'background') {
        backgroundSince.current = Date.now();
        link?.pause();
      }
    });
    return () => sub.remove();
  }, [link, lock]);

  // Android's back: up the screens, then home, then out of the app
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!canGoBack(nav)) return false;
      dispatch({ type: 'back' });
      return true;
    });
    return () => sub.remove();
  }, [nav]);

  const toast = useCallback((text: string, kind: 'ok' | 'bad' | 'plain' = 'plain') => setToastText({ text, kind }), []);
  useEffect(() => {
    if (!toastText) return;
    // (long enough to read a long one)
    const timer = setTimeout(() => setToastText(null), Math.min(9000, Math.max(2500, toastText.text.length * 55)));
    return () => clearTimeout(timer);
  }, [toastText]);

  /** Unpairing (or a forgotten PIN): the office is told when it can be, then everything the phone keeps is wiped. */
  const unpair = useCallback(async () => {
    await link?.unpair().catch(() => false);
    setLink(null);
    await outbox.wipe();
    await wipePairing();
    startAnew();
    setOffice(null);
    setLockState(NO_LOCK);
    setLocked(false);
    setKey(await phoneKey());
  }, [link, outbox, startAnew]);

  // the office removed this phone: pair again (what waits in the outbox stays, and goes once it is paired again with
  // the same company for the same person)
  useEffect(() => {
    if (detail !== 'unknown_device' || !office) return;
    link?.close();
    setLink(null);
    void outbox.setOwner(null, ownerOf(office, me, lang, by)).catch(() => {});
    setOffice(null);
    startAnew();
    setPairNote(t('unknownDevice'));
    void forgetMe();
    void saveOffice({ ...office, deviceId: null });
  }, [detail, office, link, t, lang, outbox, me, by, startAnew]);

  const setLang = useCallback((l: Lang) => { setLangState(l); void saveLang(l); }, []);
  const features = useMemo(() => featuresOf(me), [me]);
  const can = useCallback((f: Feature) => features.has(f), [features]);

  const ctx: AppCtx | null = useMemo(() => {
    if (!api || !there) return null;
    /** A change for the office: kept (encrypted) before the first try, then sent with its own key; see AppCtx.queueFor. */
    const queueFor = async (kind: OutboxKind, body: unknown, summary: OutboxSummary, target?: string, blob?: string, apart?: () => boolean) => {
      // kept before the first try: nothing is lost if the answer never comes. Whose it is, is as this screen knew it
      const item = await outbox.add(kind, body, summary, target, blob, owner);
      const last: { e: unknown; b?: unknown } = { e: null };
      // not connected, or the PC hasn't said for which company: it goes by itself once it has
      if (!there.ready) {
        link?.resume();
        return { result: 'queued' as const, answer: null };
      }
      const outcome = await outbox.sendOne(item.id, sender(last));
      if (outcome === 'sent') return { result: (kind === 'receipt' || kind === 'expense') && receiptPosted(last.b) ? 'posted' as const : 'sent' as const, answer: last.b };
      if (outcome === 'wait') return { result: 'queued' as const, answer: null };
      // refused at once, on the screen that made it: shown there, not kept (unless that screen holds the next one by now)
      if (!apart?.()) await outbox.remove(item.id);
      throw last.e instanceof OfficeError ? last.e : new OfficeError(400, outcome.refused, null);
    };
    return {
      api, state, via, detail, company: companyName(lang, me?.companyNames, office?.company), me, can, outbox: mine, others,
      async queue(kind: OutboxKind, body: unknown, summary: OutboxSummary, target?: string, apart?: () => boolean) {
        return (await queueFor(kind, body, summary, target, undefined, apart)).result;
      },
      queueFor,
      sendOutbox: () => { link?.resume(); if (known) replay(); },
      retryOutbox: async (id) => {
        const item = mine.find((i) => i.id === id);
        await outbox.retry(id, item && askSafeAgain(item));
        if (known) replay();
      },
      deleteOutbox: (id) => outbox.remove(id),
      deleteOthers: () => outbox.removeAll(others.map((i) => i.id)),
      nav: dispatch,
      go: (route) => dispatch({ type: 'push', route }),
      back: () => dispatch({ type: 'back' }),
      reconnect: () => { link?.resume(); },
      explain, toast, refreshMe
    };
  }, [api, there, state, known, via, detail, lang, office, me, owner, can, mine, others, outbox, sender, link, replay, explain, toast, refreshMe]);

  const prefs: Prefs = {
    theme: themeChoice,
    setTheme: (c) => { setThemeChoice(c); void saveTheme(c); },
    setLang,
    lock: lock ?? NO_LOCK,
    setLock: async (l) => { setLockState(l); await saveLock(l); },
    biometricReady: bioReady,
    unpair,
    version: VERSION
  };

  const held = useRef({ sale, transfer, transferWarehouses });
  useEffect(() => { held.current = { sale, transfer, transferWarehouses }; });
  const lists: Lists = {
    ...sale,
    now: () => held.current,
    setCart: (lines) => setSale((now) => ({ ...now, cart: typeof lines === 'function' ? lines(now.cart) : lines })),
    setCustomer: (customer) => setSale((now) => ({ ...now, customer })),
    setSaleAs: (saleAs) => setSale((now) => ({ ...now, saleAs })),
    saleGone: (gone, whole) => setSale((now) => afterSale(now, gone, whole)),
    saleEmptied: () => setSale(saleEmptied),
    takeUp: (waiting) => setSale((now) => takeUp(now, waiting)),
    newSaleFor: (customer) => setSale((now) => newSaleFor(now, customer)),
    count, setCount, warehouseId, setWarehouseId, warehouses,
    transfer, setTransfer, transferWarehouses, setTransferWarehouses, arrival, setArrival
  };
  const bar = <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />;
  const spinner = <View style={{ flex: 1, justifyContent: 'center', backgroundColor: look.p.bg }}><ActivityIndicator color={look.p.accent} /></View>;

  if (office === undefined || !key || !lock) return <LookCtx.Provider value={look}>{bar}{spinner}</LookCtx.Provider>;

  if (lock.pin && locked) {
    return (
      <LookCtx.Provider value={look}>
        {bar}
        <LockScreen pinHash={lock.pin} length={lock.length} biometric={lock.biometric && bioReady} onUnlock={() => setLocked(false)} onForgot={unpair} />
        <ConfirmHost />
      </LookCtx.Provider>
    );
  }

  // not paired yet (or the office removed this phone): pair with the QR code
  if (!office?.deviceId) {
    return (
      <LookCtx.Provider value={look}>
        {bar}
        <PairScreen
          name={name}
          setName={setName}
          setLang={setLang}
          note={pairNote}
          onCode={async (text) => {
            const code = readPairingCode(text);
            if (!code) throw new Error(t('notPairCode'));
            const info: OfficeInfo = { serverKey: toB64(code.serverPublicKey), addresses: code.addresses, port: code.port, relay: code.relay, deviceId: null, company: code.company };
            const phoneName = name.trim().slice(0, 80) || 'Phone';
            await saveName(phoneName);
            const pairing = makeLink(info, key, phoneName, { id: code.pairingId, secret: code.pairingSecret });
            try {
              await pairing.connect();
              setPairNote(null);
              setDetail(undefined);
            } catch (e) {
              // not paired: this link (and its one-time secret) is dropped, not tried again in the background
              pairing.close();
              setLink((l) => (l === pairing ? null : l));
              throw new Error(explain(e));
            }
          }}
        />
        <ConfirmHost />
      </LookCtx.Provider>
    );
  }

  if (!ctx) return <LookCtx.Provider value={look}>{bar}{spinner}</LookCtx.Provider>;

  const route = current(nav);
  // a phone acting as an admin or a user who sees the figures keeps a PIN: nothing else opens until it has one
  const pinNeeded = lockRequired(me) && !lock.pin;
  const tabs: { tab: Tab; icon: IconName; label: string; badge?: number; on: boolean }[] = [
    { tab: 'home', icon: 'home', label: t('tabHome'), on: true },
    { tab: 'items', icon: 'box', label: t('tabItems'), on: can('lookup') },
    { tab: 'sell', icon: 'cart', label: t('tabSell'), badge: [sale, ...(sale.rest ?? [])].reduce((n, s) => n + s.cart.length, 0), on: can('sale') || can('order') },
    { tab: 'customers', icon: 'users', label: t('tabCustomers'), on: can('statement') || can('collect') },
    { tab: 'more', icon: 'more', label: t('tabMore'), badge: mine.length, on: true }
  ];

  return (
    <LookCtx.Provider value={look}>
      <Ctx.Provider value={ctx}>
        <PrefsCtx.Provider value={prefs}>
          <ListsCtx.Provider value={lists}>
            {bar}
            <View style={{ flex: 1, backgroundColor: look.p.bg }}>
              {pinNeeded ? <View style={{ flex: 1 }}><SecurityScreen required /></View> : <View style={{ flex: 1 }}>
                {route.name === 'home' && <Home />}
                {route.name === 'items' && <ItemsScreen />}
                {route.name === 'scan' && <ScanScreen purpose={route.purpose} />}
                {route.name === 'item' && <ItemScreen key={`${route.code}-${route.itemId ?? ''}`} code={route.code} itemId={route.itemId} purpose={route.purpose} />}
                {route.name === 'newItem' && <NewItemScreen barcode={route.barcode} />}
                {route.name === 'count' && <CountScreen />}
                {route.name === 'cart' && <CartScreen />}
                {route.name === 'customers' && <CustomersScreen pick={route.pick} />}
                {route.name === 'customer' && <CustomerScreen id={route.id} />}
                {route.name === 'statement' && <StatementScreen id={route.id} />}
                {route.name === 'collect' && <CollectScreen id={route.id} />}
                {route.name === 'more' && <MoreScreen />}
                {route.name === 'outbox' && <OutboxScreen />}
                {route.name === 'security' && <SecurityScreen />}
                {route.name === 'about' && <AboutScreen />}
                {/* phone app 1.1, the owner and the managers */}
                {route.name === 'approvals' && <ApprovalsScreen />}
                {route.name === 'approval' && <ApprovalScreen key={route.id} id={route.id} />}
                {route.name === 'rate' && <RateScreen />}
                {route.name === 'dayClose' && <DayCloseScreen />}
                {/* and the staff */}
                {route.name === 'expense' && <ExpenseScreen />}
                {route.name === 'invoices' && <InvoicesScreen partyId={route.partyId} />}
                {route.name === 'invoice' && <InvoiceScreen id={route.id} />}
                {route.name === 'share' && <ShareScreen key={`${route.doc}-${route.id}`} doc={route.doc} id={route.id} from={route.from} />}
                {route.name === 'transfer' && <TransferScreen />}
                {route.name === 'receive' && <ReceiveScreen />}
                {route.name === 'receiveOrder' && <ReceiveOrderScreen key={route.id} id={route.id} />}
                {/* phone app 1.3, a restaurant's waiter */}
                {route.name === 'tables' && <TablesScreen />}
                {route.name === 'tableOrder' && <TableOrderScreen key={route.id} id={route.id} />}
              </View>}
              {route.name !== 'scan' && !pinNeeded && (
                <TabBar tabs={tabs.filter((x) => x.on)} current={nav.tab} onPress={(tab) => dispatch({ type: 'tab', tab })} />
              )}
              {toastText ? <Toast text={toastText.text} kind={toastText.kind} above={route.name !== 'scan'} /> : null}
            </View>
          </ListsCtx.Provider>
        </PrefsCtx.Provider>
      </Ctx.Provider>
      <ConfirmHost />
    </LookCtx.Provider>
  );
}

/** How high the keyboard stands over the bottom of the screen (0: it is closed). */
function useKeyboardHeight(): number {
  const [height, setHeight] = useState(() => (Keyboard.isVisible() ? Keyboard.metrics()?.height ?? 0 : 0));
  useEffect(() => {
    const up = Keyboard.addListener('keyboardDidShow', (e) => setHeight(e.endCoordinates.height));
    const down = Keyboard.addListener('keyboardDidHide', () => setHeight(0));
    return () => { up.remove(); down.remove(); };
  }, []);
  return height;
}

/** A short message over the bottom of the screen, never behind the keyboard (read out by the screen reader). */
function Toast({ text, kind, above = false }: { text: string; kind: 'ok' | 'bad' | 'plain'; above?: boolean }) {
  const { p } = useLook();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardHeight();
  const fade = useRef(new Animated.Value(0)).current;
  useEffect(() => { Animated.timing(fade, { toValue: 1, duration: 160, useNativeDriver: true }).start(); }, [fade]);
  return (
    <Animated.View pointerEvents="none" accessibilityLiveRegion="polite" accessibilityRole="alert"
      style={{ position: 'absolute', start: space.l, end: space.l, bottom: insets.bottom + (keyboard ? keyboard + space.s : above ? 76 : space.l), opacity: fade, backgroundColor: kind === 'bad' ? p.badBg : p.brand, borderRadius: radius.m, paddingHorizontal: space.l, paddingVertical: space.m, borderWidth: 1, borderColor: kind === 'bad' ? p.bad : p.brand }}>
      <Txt v="bodyStrong" tone={kind === 'bad' ? 'bad' : 'onBrand'} style={{ textAlign: 'center' }}>{text}</Txt>
    </Animated.View>
  );
}
