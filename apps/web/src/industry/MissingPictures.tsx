import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { PICTURE_SOURCE_NAMES } from '@qasa/core';
import { ErrorBox, Icon, Modal, useMay, useToast } from '../components.tsx';
import { useI18n, type Key } from '../i18n.ts';
import { href } from '../router.ts';
import { hasCamera, ItemImage, MAX_PICTURE_FILE_BYTES, pictureSaved, preparePicture, usePicturesChange } from './ItemImage.tsx';
import { itemPicturesApi, type FoundPicture, type NoPictureReason, type PictureItem } from './item-pictures-api.ts';
import { ItemPictureCredit } from './LibraryCredit.tsx';
import { mediaApi } from './media-api.ts';
import { PictureDesk, type Asked, type Chosen, type DeskApi } from './picture-desk.ts';
import { FindAllPictures, saveLookupSetting, useLookupSettings } from './ProductLookup.tsx';
import { QuickItemForm } from './QuickItemForm.tsx';
import { ScanBurst } from './scan-burst.ts';
import './missing-pictures.css';

/**
 * "Items without a picture" (2.0.3): a button on the Items page with their number, and the window that goes through
 * them. Scan a barcode, see its picture, press Enter: the scan box always has the focus back, so a person with a
 * scanner never touches the mouse. What happens is in picture-desk.ts; here it is only drawn.
 */

/** A picture is confirmed by Enter only after it has been on the screen this long: nobody has looked at it before. */
export const SEEN_MS = 500;

/**
 * What Enter in the scan box means: a code is scanned; the box empty, the picture on the screen (for `seenFor` ms) is
 * used. Not by a key that is held down (`held`), nor by the second Enter some scanners end a code with.
 */
export function enterMeans(text: string, seenFor: number, held: boolean): 'scan' | 'use' | 'nothing' {
  if (text.trim()) return 'scan';
  return !held && seenFor >= SEEN_MS ? 'use' : 'nothing';
}

/** Why a question brought no picture, in plain words. */
export function whyText(why: NoPictureReason, asked: Asked | null): Key {
  switch (why) {
    case 'off': return asked === 'barcode' ? 'mp_offBarcode' : 'mp_offName';
    case 'no_barcode': return 'mp_noCode';
    case 'own': return 'mp_own';
    case 'words': return 'mp_noWords';
    case 'busy': return 'plk_busyOne';
    case 'library_busy': return asked === 'commons' ? 'mp_commonsBusy' : 'mp_libraryBusy';
    case 'used_up': return 'mp_usedUp';
    case 'unreachable': return 'mp_unreachable';
    default: return asked === 'barcode' ? 'plk_noneForItem' : 'mp_noneByName';
  }
}

/** A search that takes longer than this is told to be a long one. */
const LONG_MS = 6_000;

const deskApi: DeskApi = {
  missing: (q, after) => itemPicturesApi.missing(q, after), scan: itemPicturesApi.scan, look: itemPicturesApi.look, search: itemPicturesApi.search,
  found: itemPicturesApi.found, use: itemPicturesApi.use,
  saveOwn: (itemId, data, replace) => mediaApi.setImage(itemId, data, undefined, !replace)
};

/** The button on the Items page, for whoever may change an item's picture. `again`: counts once more when it changes. */
export function MissingPicturesButton({ again }: { again?: unknown }) {
  const { t, int } = useI18n();
  const may = useMay()('itemPicture');
  const pictures = usePicturesChange();
  const [open, setOpen] = useState(false);
  const [total, setTotal] = useState<number | null>(null);
  useEffect(() => {
    if (!may || open) return;
    let live = true;
    // an office server from before 2.0.3 has no such list: the button is not there
    itemPicturesApi.missing('', null, 0).then((page) => { if (live) setTotal(page.total); }, () => { if (live) setTotal(null); });
    return () => { live = false; };
  }, [may, open, pictures, again]);
  if (!may || total === null) return null;
  return (
    <>
      <button type="button" className="btn" onClick={() => setOpen(true)}><Icon name="picture" size={16} />{t('mp_title')}<span className="count">{int(total)}</span></button>
      {open && <MissingPicturesDialog onClose={() => setOpen(false)} />}
    </>
  );
}

export function MissingPicturesDialog({ onClose }: { onClose(): void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const toast = useToast();
  const [desk] = useState(() => new PictureDesk(deskApi, (item, saved) => {
    pictureSaved(item.id, saved);
    toast(t('mp_saved', { name: i18n.name(item.name) }));
  }));
  // the barcode no item has, while the small "New item" form is open for it
  const [adding, setAdding] = useState<string | null>(null);
  useEffect(() => { void desk.open(); return () => desk.close(); }, [desk]);
  return (
    <>
      <Modal title={t('mp_title')} onClose={adding === null ? onClose : () => {}}>
        <MissingPicturesView desk={desk} paused={adding !== null} onNewItem={setAdding} onClose={onClose} />
      </Modal>
      {adding !== null && (
        <QuickItemForm typed={adding} onClose={() => setAdding(null)}
          onDone={() => { const code = adding; setAdding(null); void desk.load(desk.get().q); void desk.scan(code); }} />
      )}
    </>
  );
}

const isTyping = (el: Element | null): boolean =>
  el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el instanceof HTMLInputElement && !['radio', 'checkbox', 'button', 'file'].includes(el.type));

/** The window's content. `paused`: another form is open over it, and gets the keys. */
export function MissingPicturesView({ desk, paused = false, onNewItem, onClose }: { desk: PictureDesk; paused?: boolean; onNewItem(code: string): void; onClose(): void }) {
  const { t, int } = useI18n();
  const can = useMay();
  const lookup = useLookupSettings();
  const s = useSyncExternalStore(desk.subscribe, desk.get, desk.get);
  const box = useRef<HTMLInputElement>(null);
  const [listKeys] = useState(() => new ScanBurst());
  const [bulk, setBulk] = useState(false);
  const focusBox = () => box.current?.focus({ preventScroll: true });
  // (on a phone or a tablet that would bring the keyboard up over the pictures after every tap: there the first digit
  // of a scan moves the focus instead, below)
  const [touch] = useState(hasCamera);
  const toBox = () => { if (!touch) focusBox(); };

  // the scan box has the focus when the window opens and after every step
  useEffect(() => { if (!paused) toBox(); }, [paused, s.chosen?.item.id, s.unknown]);
  // a scan while a button has the focus (or nothing has): its digits go into the scan box, the first one too
  useEffect(() => {
    if (paused) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.altKey && !e.metaKey && !isTyping(document.activeElement)) focusBox();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [paused]);

  const scan = (code: string) => { void desk.scan(code); toBox(); };
  const onScanKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    // read from the box itself: a scanner is faster than the page is drawn
    const text = e.currentTarget.value;
    const means = enterMeans(text, desk.seenFor(), e.repeat);
    if (means === 'scan') { e.currentTarget.value = ''; scan(text); }
    if (means === 'use') void desk.use();
  };
  // the cursor is in the list's search box and the next item is scanned: its code goes there, and is a scan all the same
  const onListKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    const scanned = listKeys.key(e);
    if (e.key !== 'Enter') return;
    e.preventDefault();
    void desk.enterInList(e.currentTarget.value, scanned);
    toBox();
  };

  const rows = desk.rows();
  const of = s.total === null ? null : s.total + s.added;
  return (
    <div className="missing-pictures">
      <div className="mp-progress">
        <strong role="status">{of !== null && t('mp_done', { n: int(s.added), total: int(of) })}</strong>
        <progress value={s.added} max={Math.max(1, of ?? 1)} aria-label={t('mp_title')} />
      </div>
      <label className="mp-scan">
        <Icon name="barcode" size={22} />
        <input ref={box} className="input ltr" type="text" inputMode="numeric" autoComplete="off" spellCheck={false} maxLength={64}
          aria-label={t('mp_scanLabel')} placeholder={t(s.can.barcode ? 'mp_scan' : 'mp_scanOnly')} onKeyDown={onScanKey} />
      </label>
      <ErrorBox error={s.error} />
      {s.lost && <LostPicture item={s.lost.item} error={s.lost.error} />}

      <div className="mp-body">
        <div className="mp-list">
          <input className="input" type="search" placeholder={t('mp_searchList')} aria-label={t('mp_searchList')} value={s.q}
            onKeyDown={onListKey} onChange={(e) => void desk.load(e.target.value)} />
          <ul aria-label={t('mp_title')}>
            {rows.map((item) => (
              <li key={item.id}>
                <ListRow item={item} here={s.chosen?.item.id === item.id} mark={s.marks[item.id] ?? null} found={s.found[item.id] ?? 0}
                  onChoose={() => { desk.choose(item); toBox(); }} />
              </li>
            ))}
          </ul>
          {!s.loading && !s.error && rows.length === 0 && <p className="muted" role="status">{t(s.q.trim() ? 'mp_noneInList' : 'mp_allDone')}</p>}
          {s.next && <button type="button" className="btn small" disabled={s.loading} onClick={() => void desk.more()}>{t('mp_more')}</button>}
        </div>

        <div className="mp-item">
          {s.scanning !== null && <p className="mp-quiet" role="status">{t('mp_searching')} <bdi className="ltr num">{s.scanning}</bdi></p>}
          {s.unknown !== null && (
            <div className="stack mp-unknown" role="status">
              <strong>{t('mp_unknown')} <bdi className="ltr num">{s.unknown}</bdi></strong>
              <span className="muted">{t('mp_unknownHelp')}</span>
              {can('item') && <div><button type="button" className="btn primary" onClick={() => onNewItem(s.unknown!)}><Icon name="plus" size={16} />{t('newItem')}</button></div>}
            </div>
          )}
          {s.scanning === null && s.unknown === null && !s.chosen && !s.loading && (rows.length > 0 || s.q.trim() !== '') && <p className="mp-quiet" role="status">{t('mp_next')}</p>}
          {s.chosen && <ItemPane key={s.chosen.item.id} desk={desk} chosen={s.chosen} toBox={toBox} onScan={scan} />}
        </div>
      </div>

      <div className="mp-foot">
        <span className="muted small">{t('mp_photoNote')}</span>
        {lookup?.available && lookup.enabled && can('productLookupAll') && (
          <button type="button" className="btn small" aria-expanded={bulk} onClick={() => setBulk((v) => !v)}><Icon name="search" size={14} />{t('mp_bulk')}</button>
        )}
        <button type="button" className="btn small" onClick={onClose}>{t('plk_close')}</button>
      </div>
      {bulk && <div className="mp-bulk"><FindAllPictures onAdded={() => void desk.load(desk.get().q)} /></div>}
    </div>
  );
}

function LostPicture({ item, error }: { item: PictureItem; error: unknown }) {
  const i18n = useI18n();
  return <div className="stack" style={{ gap: 4 }}><strong role="alert">{i18n.t('mp_notSaved', { name: i18n.name(item.name) })}</strong><ErrorBox error={error} /></div>;
}

function ListRow({ item, here, mark, found, onChoose }: { item: PictureItem; here: boolean; mark: 'added' | 'skipped' | null; found: number; onChoose(): void }) {
  const i18n = useI18n();
  const { t, int } = i18n;
  const name = i18n.name(item.name);
  return (
    <button type="button" className="mp-row" aria-current={here ? 'true' : undefined} onClick={onChoose}>
      <ItemImage itemId={item.id} name={name} size={36} />
      <span className="mp-row-text">
        <span className="mp-row-name" dir="auto">{name}</span>
        <span className="muted small ltr num">{item.barcode ?? item.code}</span>
      </span>
      {mark === 'added' ? <span className="chip ok">{t('mp_added')}</span>
        : found > 0 ? <span className="chip info">{t('mp_found', { n: int(found) })}</span>
        : mark === 'skipped' ? <span className="chip">{t('mp_skipped')}</span>
        : !item.barcode && <span className="chip">{t('mp_noBarcode')}</span>}
    </button>
  );
}

/** One picture found: how it was found, whose it is, and the choice between them (arrow keys, as radio buttons do). */
function PictureCard({ picture, url, selected, onSelect, onPointer }: { picture: FoundPicture; url: string | undefined; selected: boolean; onSelect(): void; onPointer(): void }) {
  const { t } = useI18n();
  // a licence that asks for no credit: its name and where the picture is from; no source at all: drawn by the demo
  const whose = picture.credit ?? (picture.source ? `${picture.licence} (${PICTURE_SOURCE_NAMES[picture.source]})` : t('mp_sample'));
  return (
    <label className="mp-card" onPointerUp={onPointer}>
      <input type="radio" name="mp-picture" checked={selected} onChange={onSelect} />
      <span className="mp-shot">{url ? <img src={url} alt={picture.title ?? t('mp_choose')} /> : <span className="spinner small" aria-label={t('plk_looking')} />}</span>
      <span className="mp-tick" aria-hidden="true"><Icon name="check" size={14} /></span>
      <span className="mp-how">{t(picture.by === 'barcode' ? 'mp_byBarcode' : 'mp_byName')}</span>
      <span className="muted small mp-whose"><bdi>{whose}</bdi></span>
    </label>
  );
}

/** A switch that is off: an admin turns it on right here, after reading what is sent; anybody else is told whom to ask. */
function SwitchedOff({ which, onTurnedOn }: { which: 'barcode' | 'name'; onTurnedOn(): void }) {
  const { t } = useI18n();
  const admin = useMay()('productLookupSetup');
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const turnOn = async () => {
    setBusy(true);
    setError(null);
    try { await saveLookupSetting(which === 'barcode' ? { enabled: true } : { byName: true }); onTurnedOn(); } catch (e) { setError(e); } finally { setBusy(false); }
  };
  return (
    <div className="mp-off">
      <span className="muted">{t(which === 'barcode' ? 'mp_offBarcode' : 'mp_offName')}{!admin && <> {t('mp_askAdmin')}</>}</span>
      {admin && !reading && <button type="button" className="btn small" onClick={() => setReading(true)}>{t('plk_turnOn')}…</button>}
      {admin && reading && (
        <div className="alert info stack" style={{ gap: 8 }}>
          <span className="small">{t(which === 'barcode' ? 'plk_explain' : 'mp_setExplain')}</span>
          <span className="muted small">{t('plk_changeLater')} <a href={href('settings/sales')}>{t('settings')}</a></span>
          <div className="row">
            <button type="button" className="btn small primary" disabled={busy} onClick={() => void turnOn()}>{t('plk_turnOn')}</button>
            <button type="button" className="btn small" disabled={busy} onClick={() => setReading(false)}>{t('plk_notNow')}</button>
          </div>
        </div>
      )}
      <ErrorBox error={error} />
    </div>
  );
}

function ItemPane({ desk, chosen, toBox, onScan }: { desk: PictureDesk; chosen: Chosen; toBox(): void; onScan(code: string): void }) {
  const i18n = useI18n();
  const { t, int } = i18n;
  const { can } = desk.get();
  const name = i18n.name(chosen.item.name);
  const [touch] = useState(hasCamera);
  const [preparing, setPreparing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const cards = useRef<HTMLFieldSetElement>(null);
  const [wordKeys] = useState(() => new ScanBurst());
  // the first library can be busy for a while: after a few seconds the person is told, and may ask the other one
  const { looking } = chosen;
  const [long, setLong] = useState(false);
  useEffect(() => {
    setLong(false);
    if (looking !== 'commons') return;
    const timer = window.setTimeout(() => setLong(true), LONG_MS);
    return () => window.clearTimeout(timer);
  }, [looking]);
  // the chosen picture is always one the person sees: Enter would take it
  const { selected } = chosen;
  const shown = selected !== null && !!chosen.previews[selected];
  useEffect(() => { if (shown) cards.current?.querySelector('label:has(input:checked)')?.scrollIntoView({ block: 'nearest' }); }, [selected, shown]);
  // the item the photo or file is for: the one on the screen when its button was pressed
  const own = useRef<{ item: PictureItem; replace: boolean } | null>(null);
  const pick = (input: HTMLInputElement | null) => { own.current = { item: chosen.item, replace: chosen.replacing }; input?.click(); };
  const picked = async (input: HTMLInputElement) => {
    const chosenFile = input.files?.[0];
    const target = own.current;
    if (!chosenFile || !target) return;
    setProblem(null);
    setPreparing(true);
    try {
      const picture = await preparePicture(chosenFile);
      if ('refused' in picture) setProblem(picture.refused === 'too_big' ? t('it_pictureTooBig', { n: MAX_PICTURE_FILE_BYTES / (1024 * 1024) }) : t('md_imageUnreadable'));
      else await desk.useOwn(target.item, picture.data, target.replace);
    } finally {
      setPreparing(false);
      input.value = '';
      toBox();
    }
  };
  // after the click has done its own: the next scan or Enter goes to the scan box
  const boxAfterPointer = () => window.setTimeout(toBox, 0);
  const search = (library: 'commons' | 'openverse') => { void desk.search(library); toBox(); };
  // the next item scanned while the cursor is in the words: its code is no words, and is sent nowhere
  const onWordKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    const scanned = wordKeys.key(e);
    if (scanned) { e.preventDefault(); onScan(scanned); }
  };
  // the second click of a double click is for the picture before, not for the next item's
  const use = (e: ReactMouseEvent) => { if (e.detail < 2) void desk.use(); toBox(); };
  const busy = chosen.saving || preparing;
  const byName = chosen.asked === 'commons' || chosen.asked === 'openverse' || chosen.pictures.some((p) => p.by === 'name');

  const head = (
    <div className="mp-head">
      <strong dir="auto">{name}</strong>
      <span className="muted small ltr num">{chosen.item.code}{chosen.item.barcode && ` · ${chosen.item.barcode}`}</span>
    </div>
  );
  const switchedOff = !chosen.active && <span className="muted small">{t('mp_inactive')}</span>;
  if (chosen.hasPicture && !chosen.replacing) {
    return (
      <div className="stack">
        {head}
        {switchedOff}
        <ErrorBox error={chosen.error} />
        <div className="mp-has">
          <ItemImage itemId={chosen.item.id} name={name} size={150} />
          <div className="stack" style={{ gap: 8 }}>
            <span role="status">{t('mp_has')}</span>
            <ItemPictureCredit itemId={chosen.item.id} />
            <div className="row">
              <button type="button" className="btn" onClick={() => { desk.replace(); toBox(); }}><Icon name="picture" size={16} />{t('mp_replace')}</button>
              <button type="button" className="btn ghost" onClick={() => { desk.skip(); toBox(); }}>{t('mp_skip')}</button>
            </div>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="stack">
      {head}
      {switchedOff}
      {chosen.pictures.length > 0 && (
        <fieldset className="mp-pictures" ref={cards}>
          <legend className="visually-hidden">{t('mp_choose')}</legend>
          {chosen.pictures.map((p) => (
            <PictureCard key={p.id} picture={p} url={chosen.previews[p.id]} selected={chosen.selected === p.id} onSelect={() => desk.select(p.id)} onPointer={boxAfterPointer} />
          ))}
        </fieldset>
      )}
      <div role="status" className="mp-status">
        {looking && <><span className="spinner small" aria-hidden="true" /> {t(long ? 'mp_stillLooking' : 'plk_looking')}</>}
        {!looking && chosen.why && chosen.why !== 'off' && <span className="muted">{t(whyText(chosen.why, chosen.asked))}</span>}
      </div>
      {!looking && chosen.why === 'off' && chosen.asked === 'barcode' && <SwitchedOff which="barcode" onTurnedOn={() => { void desk.switchedOn(true); toBox(); }} />}
      <ErrorBox error={chosen.error} />
      <div className="row mp-actions">
        <button type="button" className="btn primary" disabled={busy || !desk.ready()} onClick={use}><Icon name="check" size={16} />{t('plk_useThis')}</button>
        {desk.ready() && !touch && <span className="muted small">{t('mp_enterHint')}</span>}
        {touch && <button type="button" className="btn" disabled={busy} onClick={() => pick(camera.current)}><Icon name="camera" size={16} />{t('plk_takePhoto')}</button>}
        <button type="button" className="btn" disabled={busy} onClick={() => pick(file.current)}><Icon name="upload" size={16} />{t('plk_chooseFile')}</button>
        <button type="button" className="btn ghost" disabled={busy} onClick={() => { desk.skip(); toBox(); }}>{t('mp_skip')}</button>
        <input ref={file} type="file" accept="image/jpeg,image/png,image/webp,image/*" hidden onChange={(e) => void picked(e.currentTarget)} />
        <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={(e) => void picked(e.currentTarget)} />
      </div>
      {problem && <div className="alert bad" role="alert">{problem}</div>}
      {can.name ? (
        <form className="mp-search" onSubmit={(e) => { e.preventDefault(); search('commons'); }}>
          <label className="field">
            <span>{t('mp_words')}</span>
            <input className="input" type="text" dir="auto" maxLength={80} autoComplete="off" value={chosen.words}
              onKeyDown={onWordKey} onChange={(e) => desk.setWords(e.target.value)} />
          </label>
          <button type="submit" className="btn" disabled={!!looking}><Icon name="search" size={16} />{t('mp_searchName')}</button>
          {byName && !can.sample && <button type="button" className="btn" disabled={!!looking && !long} onClick={() => search('openverse')}>{t('mp_morePictures')}</button>}
          <span className="muted small mp-sent">
            {t(can.sample ? 'mp_sentSample' : 'mp_sent')}{chosen.left !== null && <> {t('mp_left', { n: int(chosen.left) })}</>}
          </span>
        </form>
      ) : <SwitchedOff which="name" onTurnedOn={() => { void desk.switchedOn(false); toBox(); }} />}
    </div>
  );
}
