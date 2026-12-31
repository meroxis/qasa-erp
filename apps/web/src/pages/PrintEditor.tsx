import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as Press, type ReactNode } from 'react';
import {
  changePart, changeRow, changeWidth, columnApplies, hasTable, insertPart, LANGS, LINE_STYLES, mayPlace, missingEssentials, movePart, newPart, PART_FORMS, partApplies, partAt,
  partHasForm, partHasLabel, partHasLetters, partHasText, PRINT_FONT_SIZES, PRINT_LIMITS, PRINT_PAPERS, removePart, ROW_LIMITS, showOfRows, stepPart, TABLE_COLUMNS, TABLE_FORMS, TABLE_HEADS, TABLE_RULES, widthsOf,
  type Lang, type PartAlign, type PartColor, type PartPath, type PartTarget, type PrintDesign, type PrintDoc, type PrintFontSizeName, type PrintPart, type PrintPartKind,
  type PrintRow, type PrintTable, type RowFill, type TableColumn
} from '@qasa/core';
import { Icon } from '../components.tsx';
import { makeI18n, useI18n, type I18n, type Key } from '../i18n.ts';
import { columnLabelKey, partLabelKey, type PaperEditing } from '../industry/PrintRows.tsx';
import { dropAt, readBoxes, type Box } from '../industry/print-drop.ts';
import type { PrintModel } from '../industry/print-model.ts';

/**
 * The editor of Print design (2.1): the paper in the middle, what can be added on one side and the chosen part on the
 * other. A part is pressed to choose it, dragged to move it, and changed with the tools above the paper; everything can
 * be undone. It works on the design's rows only (core's print-rows.ts), which the server checks again when it is saved.
 */

/** What can be added, in the groups the list shows (each part once). */
export const PART_GROUPS: readonly { title: Key; parts: readonly PrintPartKind[] }[] = [
  { title: 'pe_grp_own', parts: ['text', 'line', 'link'] },
  { title: 'pd_grp_company', parts: ['logo', 'company', 'companySecond', 'companyAddress', 'companyPhone', 'companyTax', 'footer', 'thanks'] },
  { title: 'pe_grp_paper', parts: ['title', 'number', 'date', 'validUntil', 'preparedBy', 'exchangeRate', 'barcode', 'qr'] },
  { title: 'pd_grp_party', parts: ['party', 'partyPhone', 'partyAddress', 'previousBalance', 'partyBalance'] },
  { title: 'pd_grp_totals', parts: ['items', 'subtotal', 'total', 'amountWords', 'usdEquivalent', 'tillDetails'] },
  { title: 'pd_grp_foot', parts: ['notes', 'terms', 'bankDetails', 'signPrepared', 'signReceived', 'stamp'] }
];

const PART_NAME: Partial<Record<PrintPartKind, Key>> = {
  logo: 'pd_f_logo', companyAddress: 'pd_f_companyAddress', companyPhone: 'pd_f_companyPhone', companyTax: 'pd_f_companyTax', footer: 'pp_footer', date: 'pd_h_date',
  validUntil: 'pd_h_validUntil', exchangeRate: 'pd_f_exchangeRate', qr: 'pd_f_qr', previousBalance: 'pd_h_previousBalance', subtotal: 'pd_f_subtotal', total: 'pd_h_total',
  amountWords: 'pd_f_amountWords', usdEquivalent: 'pd_f_usdEquivalent', notes: 'pd_f_notes', terms: 'pd_f_terms', bankDetails: 'pd_f_bankDetails', stamp: 'pd_f_stamp'
};
/** A part's name in the editor (the paper prints partLabelKey's words, which a design may rename). */
export function partNameKey(kind: PrintPartKind, doc: PrintDoc): Key {
  if (kind === 'preparedBy') return doc === 'pos' ? 'pos_cashier' : 'pd_h_preparedBy';
  // (a voucher's table is the accounts it moves)
  if (kind === 'items' && doc === 'voucher') return 'pe_p_accounts';
  if (kind === 'partyBalance') return doc === 'voucher' ? 'pd_h_remainingBalance' : doc === 'quote' ? 'pd_h_currentBalance' : 'pd_h_balance';
  return PART_NAME[kind] ?? (`pe_p_${kind}` as Key);
}

// ('link' in quotes: route-targets.test.tsx reads a bare one as a link to a page)
const PART_ICON: Partial<Record<PrintPartKind, string>> = {
  text: 'edit', line: 'line', 'link': 'globe', logo: 'picture', items: 'rows', barcode: 'barcode', qr: 'barcode', company: 'building', companySecond: 'building', party: 'contact', total: 'dollar', date: 'cal', number: 'hash'
};

/** A column's name in the list of columns. */
export const columnNameKey = (key: TableColumn, doc: PrintDoc): Key => (key === 'n' ? 'pe_t_n' : key === 'image' ? 'pd_f_itemImage' : columnLabelKey(key, doc)!);

const samePath = (a: PartPath, b: PartPath) => a.row === b.row && a.col === b.col && a.part === b.part;
/**
 * The chosen part after Undo or Redo changed the rows: where it stands now, or none when it is gone, so that Delete
 * never takes off another part that came to stand in its place.
 */
export function chosenAfter(before: readonly PrintRow[], path: PartPath, after: readonly PrintRow[]): PartPath | null {
  const all = (rows: readonly PrintRow[]) => rows.flatMap((r, row) => r.cols.flatMap((c, col) => c.parts.map((x, part) => ({ path: { row, col, part }, kind: x.kind, is: JSON.stringify(x) }))));
  const [was, is] = [all(before), all(after)];
  const mine = was.find((x) => samePath(x.path, path));
  if (!mine) return null;
  const alike = is.filter((x) => x.is === mine.is);
  // moved: the same part, as many of it as before
  if (alike.length === was.filter((x) => x.is === mine.is).length) return alike.find((x) => samePath(x.path, path))?.path ?? (alike.length === 1 ? alike[0]!.path : null);
  // only changed (its size, its words): every part stands where it stood
  const places = (list: typeof was) => list.map((x) => `${x.path.row}.${x.path.col}.${x.path.part}.${x.kind}`).join();
  return places(was) === places(is) ? path : null;
}

const SIZE_STEP = 10;
const clampTo = (v: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, v));
/** Text typed or pasted into a design: a tab becomes a space, other control characters go (the check refuses them). */
export const cleanText = (s: string, max: number): string => s.replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').slice(0, max);

export interface PrintEditorProps {
  /** a design with rows */
  design: PrintDesign;
  doc: PrintDoc;
  model: PrintModel;
  /** the language the paper is shown in */
  lang: Lang;
  zoom: number;
  /** key: changes with the same key close together are one step of Undo (typing a word) */
  onChange(design: PrintDesign, key?: string): void;
  onUndo: (() => void) | null;
  onRedo: (() => void) | null;
  onLeave(): void;
  onHeader(): void;
  /** the page's Save, at the end of the tools, and what went wrong, under them */
  save: ReactNode;
  problems: ReactNode;
  /** true once when the editor was opened by a press: it comes into view */
  start: { current: boolean };
  /** the paper, drawn with the editor's hold on it */
  paper(editing: PaperEditing): ReactNode;
}

interface Dragging { x: number; y: number; name: string; mark: Box | null }

export function PrintEditor({ design, doc, model, lang, zoom, onChange, onUndo, onRedo, onLeave, onHeader, save, problems, start, paper }: PrintEditorProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const rows = design.rows!;
  const roll = design.paper === '80mm';
  const rtl = lang !== 'en';
  const paperWords = useMemo(() => makeI18n(lang, i18n.digits, () => {}, () => {}), [lang, i18n.digits]);
  const [selected, setSelected] = useState<PartPath | null>(null);
  const [typing, setTyping] = useState(false);
  const [drag, setDrag] = useState<Dragging | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const side = useRef<HTMLDivElement>(null);
  // the state as the window's listeners need it while a part is being dragged
  const now = useRef({ rows, design, rtl });
  now.current = { rows, design, rtl };
  const stopDrag = useRef<(() => void) | null>(null);
  const dragged = useRef(false);
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // (all of it when the window is high enough for it, else from its tools on)
    if (start.current) { start.current = false; frame.current?.scrollIntoView?.({ block: frame.current.offsetHeight > window.innerHeight - 140 ? 'start' : 'end' }); }
    return () => stopDrag.current?.();
  }, []);

  const chosen = selected ? partAt(rows, selected) : undefined;
  // Undo and Redo: the part that was chosen is followed to where it stands now, or nothing is chosen
  const back = useRef<{ rows: PrintRow[]; path: PartPath } | null>(null);
  useEffect(() => {
    const was = back.current;
    back.current = null;
    if (!was) return;
    const path = chosenAfter(was.rows, was.path, rows);
    setTyping(false);
    setSelected(path);
    if (path && !samePath(path, was.path) && host.current?.contains(document.activeElement)) focusPart(path);
  }, [design]);
  const going = (run: (() => void) | null) => run && (() => { back.current = selected ? { rows, path: selected } : null; run(); });
  useEffect(() => { if (selected && !partAt(rows, selected)) { setSelected(null); setTyping(false); } }, [rows, selected]);
  useEffect(() => { side.current?.scrollTo?.({ top: 0 }); }, [selected?.row, selected?.col, selected?.part]);

  const setRows = (next: PrintRow[], key?: string) => {
    if (next !== now.current.rows && JSON.stringify(next) !== JSON.stringify(now.current.rows)) {
      const of = now.current.design;
      // the switches follow the parts at once: what the paper looks up and prints (the words, the balances, the batches) reads them
      onChange({ ...of, rows: next, show: showOfRows(next, of.show) }, key);
    }
  };
  const choose = (path: PartPath | null) => { setSelected(path); setTyping(false); };
  const focusPart = (path: PartPath) => requestAnimationFrame(() => {
    const el = host.current?.querySelector<HTMLElement>(`[data-row="${path.row}"] [data-col="${path.col}"] [data-part="${path.part}"]`);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView?.({ block: 'nearest' });
  });
  const patch = (change: { [K in keyof PrintPart]?: PrintPart[K] | undefined }, key?: string) => { if (selected) setRows(changePart(rows, selected, change), key && `${key}-${selected.row}-${selected.col}-${selected.part}`); };

  function add(kind: PrintPartKind, target?: PartTarget) {
    const at: PartTarget = target ?? { at: 'row', row: selected ? selected.row + 1 : rows.length };
    if (!mayPlace(rows, kind, at) || (kind === 'items' && rows.some(hasTable))) return;
    const done = insertPart(rows, newPart(kind, roll, kind === 'text' ? paperWords.t('pe_newText') : ''), at);
    setRows(done.rows);
    setSelected(done.path);
    setTyping(kind === 'text');
    if (kind !== 'text') focusPart(done.path);
  }
  function remove() {
    if (!selected) return;
    setRows(removePart(rows, selected));
    choose(null);
    host.current?.focus({ preventScroll: true });
  }
  function duplicate() {
    if (!selected || !chosen || chosen.kind === 'items') return;
    const inColumn = rows[selected.row]!.cols.length > 1 || rows[selected.row]!.cols[0]!.parts.length > 1;
    const target: PartTarget = inColumn ? { at: 'in', row: selected.row, col: selected.col, part: selected.part + 1 } : { at: 'row', row: selected.row + 1 };
    if (!mayPlace(rows, chosen.kind, target)) return;
    const done = insertPart(rows, structuredClone(chosen), target);
    setRows(done.rows);
    setSelected(done.path);
    focusPart(done.path);
  }
  function step(way: 'up' | 'down' | 'back' | 'forward') {
    if (!selected || (still && (way === 'back' || way === 'forward') && rows[selected.row]!.cols.length === 1)) return;
    const done = stepPart(rows, selected, way);
    setRows(done.rows);
    setSelected(done.path);
    focusPart(done.path);
  }
  const resize = (by: number) => { if (chosen && chosen.kind !== 'line') patch({ size: clampTo((chosen.size ?? 100) + by, ROW_LIMITS.size) }); };
  /** a tool pressed with the mouse gives the keys back to the part (Delete, the arrows); with the keyboard, the tool keeps them */
  const backToPart = (e: { detail: number }) => { if (e.detail > 0 && selected) focusPart(selected); };
  /** parts that fill their line, or stand at its two sides: they have no left, middle or right of their own */
  const still = !!chosen && (['line', 'items', 'tillDetails', 'signPrepared', 'signReceived'].includes(chosen.kind) || (roll && chosen.kind === 'barcode') || (partHasForm(chosen.kind) && (chosen.form ?? 'sides') === 'sides'));

  /** Follows the pointer from a press on a part (or on one of the list) until it is let go over the paper. */
  function startDrag(e: Press, what: { from: PartPath } | { kind: PrintPartKind }) {
    if (e.button !== 0 || !e.isPrimary) return;
    const kind = 'from' in what ? partAt(rows, what.from)!.kind : what.kind;
    const from = 'from' in what ? what.from : undefined;
    const start = { x: e.clientX, y: e.clientY };
    const pointer = e.pointerId;
    let on = false;
    let target: PartTarget | null = null;
    let last = start;
    let scrolling: number | undefined;
    dragged.current = false;
    const find = (x: number, y: number) => {
      const boxes = host.current && readBoxes(host.current);
      // let go where something else is seen (the tools over the paper's top, a list, the line at the bottom): nowhere
      if (!boxes || !host.current!.contains(document.elementFromPoint(x, y))) return null;
      const drop = dropAt(boxes.rows, boxes.paper, x, y, now.current.rtl);
      return drop && mayPlace(now.current.rows, kind, drop.target, from) ? drop : null;
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return;
      if (!on && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 5) return;
      on = true;
      dragged.current = true;
      ev.preventDefault();
      last = { x: ev.clientX, y: ev.clientY };
      follow();
      scrolling ??= window.setInterval(() => { if (scrollAlong()) follow(); }, 30);
    };
    const follow = () => {
      const drop = find(last.x, last.y);
      target = drop?.target ?? null;
      setDrag({ x: last.x, y: last.y, name: t(partNameKey(kind, doc)), mark: drop?.mark ?? null });
    };
    /** held near the top or the bottom of what is seen, the paper scrolls along, for as long as it is held there */
    const scrollAlong = () => {
      const el = host.current;
      const box = el?.getBoundingClientRect();
      if (!el || !box || last.x < box.left || last.x > box.right) return false;
      // (the page itself may be scrolled: the tools then stand over the paper's top, or its bottom is under the window's)
      const top = Math.max(box.top, frame.current?.querySelector('.pe-tools')?.getBoundingClientRect().bottom ?? 0);
      const bottom = Math.min(box.bottom, el.closest('.content')?.getBoundingClientRect().bottom ?? window.innerHeight);
      if (last.y < top || last.y > bottom) return false;
      const was = el.scrollTop;
      if (last.y < top + 36) el.scrollTop -= 9;
      else if (last.y > bottom - 36) el.scrollTop += 9;
      return el.scrollTop !== was;
    };
    /** the wheel turned while it is held: the place under the pointer is another one */
    const scrolled = () => { if (on) follow(); };
    const end = () => {
      window.clearInterval(scrolling);
      window.removeEventListener('scroll', scrolled, true);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('keydown', escape, true);
      stopDrag.current = null;
      setDrag(null);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return;
      last = { x: ev.clientX, y: ev.clientY };
      if (on) follow();
      end();
      if (!on || !target) return;
      if (from) {
        const done = movePart(now.current.rows, from, target);
        setRows(done.rows);
        setSelected(done.path);
        focusPart(done.path);
      } else add(kind, target);
    };
    const escape = (ev: globalThis.KeyboardEvent) => { if (ev.key === 'Escape') { ev.stopPropagation(); end(); } };
    stopDrag.current?.();
    stopDrag.current = end;
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', up);
    window.addEventListener('scroll', scrolled, true);
    window.addEventListener('pointercancel', end);
    window.addEventListener('keydown', escape, true);
  }

  const editing: PaperEditing = {
    selected, typing,
    partName: (kind) => t(partNameKey(kind, doc)),
    onDown: (e, path) => { e.stopPropagation(); if (!(selected && selected.row === path.row && selected.col === path.col && selected.part === path.part)) choose(path); startDrag(e, { from: path }); },
    onOpen: (path) => { setSelected(path); if (partAt(rows, path)?.kind === 'text') setTyping(true); else side.current?.querySelector<HTMLElement>('input, textarea, select')?.focus(); },
    onFocus: (path) => { if (!selected || selected.row !== path.row || selected.col !== path.col || selected.part !== path.part) choose(path); },
    onText: (text) => patch({ text: cleanText(text, ROW_LIMITS.text) }, 'text'),
    fresh: (text) => text === paperWords.t('pe_newText'),
    onTyped: (byKey) => { setTyping(false); if (byKey && selected) focusPart(selected); }
  };

  // Undo and Redo work wherever the page's focus is (a part that Undo moves loses it), but for a field being typed in.
  // By the key's place: with an Arabic or Kurdish keyboard Ctrl+Z is another letter.
  const undo = going(onUndo);
  const redo = going(onRedo);
  const history = useRef({ undo, redo });
  history.current = { undo, redo };
  useEffect(() => {
    const keys = (e: globalThis.KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || (e.code !== 'KeyZ' && e.code !== 'KeyY')) return;
      if (e.target instanceof HTMLElement && e.target.matches('textarea, input:not([type=checkbox]):not([type=radio]):not([type=color])')) return;
      e.preventDefault();
      if (e.code === 'KeyY' || e.shiftKey) history.current.redo?.(); else history.current.undo?.();
    };
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  }, []);

  function onKey(e: KeyboardEvent) {
    const el = e.target as HTMLElement;
    const field = /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
    const ctrl = e.ctrlKey || e.metaKey;
    if (field || !selected || !host.current?.contains(el)) return;
    if (ctrl && e.code === 'KeyD') { e.preventDefault(); duplicate(); return; }
    const act: Record<string, () => void> = {
      Delete: remove, Backspace: remove, Escape: () => choose(null),
      ArrowUp: () => step('up'), ArrowDown: () => step('down'), ArrowLeft: () => step(rtl ? 'forward' : 'back'), ArrowRight: () => step(rtl ? 'back' : 'forward'),
      Enter: () => editing.onOpen(selected)
    };
    const run = !ctrl && !e.altKey ? act[e.key] : undefined;
    if (run) { e.preventDefault(); run(); }
  }

  const alignOf = (real: 'left' | 'center' | 'right'): PartAlign => (real === 'center' ? 'center' : (real === 'right') === rtl ? 'start' : 'end');
  const letters = !!chosen && partHasLetters(chosen.kind);
  const missing = missingEssentials(rows).filter((k) => partApplies(k, doc) && !(k === 'items' && doc === 'voucher'));

  const tool = (icon: string, name: Key, run: ((e: { detail: number }) => void) | null, pressed?: boolean) => (
    <button key={name} type="button" className="btn icon small" title={t(name)} aria-label={t(name)} aria-pressed={pressed} disabled={!run} onClick={(e) => run?.(e)}><Icon name={icon} size={16} tone={icon === 'trash' ? 'red' : 'grey'} /></button>
  );
  return (
    <div className="pe" ref={frame} onKeyDown={onKey}>
      <div className="pe-tools" role="toolbar" aria-label={t('pe_tools')}>
        {tool('undo', 'pe_undo', undo)}{tool('redo', 'pe_redo', redo)}
        <span className="pe-sep" />
        <button type="button" className="btn icon small pe-letter" title={t('pe_smaller')} aria-label={t('pe_smaller')} disabled={!chosen || chosen.kind === 'line'} onClick={(e) => { resize(-SIZE_STEP); backToPart(e); }}>A−</button>
        <span className="pe-size num" aria-hidden={!chosen}>{chosen && chosen.kind !== 'line' ? `${i18n.int(chosen.size ?? 100)}%` : '—'}</span>
        <button type="button" className="btn icon small pe-letter" title={t('pe_bigger')} aria-label={t('pe_bigger')} disabled={!chosen || chosen.kind === 'line'} onClick={(e) => { resize(SIZE_STEP); backToPart(e); }}>A+</button>
        <button type="button" className="btn icon small pe-letter" title={t('pe_bold')} aria-label={t('pe_bold')} aria-pressed={!!chosen?.bold} disabled={!letters} onClick={(e) => { patch({ bold: chosen?.bold ? undefined : true }); backToPart(e); }}><b>B</b></button>
        <span className="pe-sep" />
        {(i18n.dir === 'rtl' ? ['right', 'center', 'left'] as const : ['left', 'center', 'right'] as const).map((real) => tool(`align${real[0]!.toUpperCase()}${real.slice(1)}`, `pe_${real}`, chosen && !still ? (e) => { patch({ align: alignOf(real) }); backToPart(e); } : null, !still && !!chosen?.align && chosen.align === alignOf(real)))}
        <span className="pe-sep" />
        {tool('arrowUp', 'pe_up', chosen ? () => step('up') : null)}{tool('arrowDown', 'pe_down', chosen ? () => step('down') : null)}
        <span className="pe-sep" />
        {tool('copy', 'pe_copy', chosen && chosen.kind !== 'items' ? duplicate : null)}{tool('trash', 'pe_delete', chosen ? remove : null)}
        <span className="spacer" />
        {save}
      </div>
      {problems}

      <div className="pe-body">
        <div className="pe-list" role="group" aria-label={t('pe_add')}>
          <h3>{t('pe_add')}</h3>
          <p className="muted small">{t('pe_addHint')}</p>
          {PART_GROUPS.map((g) => {
            const parts = g.parts.filter((k) => partApplies(k, doc));
            return parts.length > 0 && (
              <div key={g.title} className="pe-group">
                <div className="pd-group-title muted">{t(g.title)}</div>
                {parts.map((k) => {
                  const there = !partHasText(k) && k !== 'line' && rows.some((r) => r.cols.some((c) => c.parts.some((x) => x.kind === k)));
                  return (
                    <button key={k} type="button" className="pe-add" disabled={k === 'items' && there} title={there ? t('pe_onPaper') : undefined}
                      onPointerDown={(e) => startDrag(e, { kind: k })}
                      // (a click that ends a drag adds nothing; the keyboard's has no presses to count)
                      onClick={(e) => { const drop = dragged.current && e.detail > 0; dragged.current = false; if (!drop) add(k); }}>
                      <Icon name={PART_ICON[k] ?? 'doc'} size={15} tone="grey" /><span>{t(partNameKey(k, doc))}</span>{there && <Icon name="check" size={13} />}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>

        <div className="pe-paper" ref={host} tabIndex={-1} onDragStart={(e) => e.preventDefault()} onPointerDown={(e) => { if (e.target === e.currentTarget || !(e.target as Element).closest('[data-part]')) choose(null); }}>
          {/* the program's own marks stay out of the zoom, so the paper alone is enlarged */}
          <div style={{ zoom }} className={drag ? 'pe-dragging' : undefined}>{paper(editing)}</div>
        </div>

        <div className="pe-side" ref={side}>
          {chosen && selected
            ? <PartPanel key={`${selected.row}.${selected.col}.${selected.part}.${chosen.kind}`} part={chosen} path={selected} rows={rows} design={design} doc={doc} model={model} roll={roll} words={paperWords} patch={patch} setRows={setRows} onChange={onChange} onHeader={onHeader} />
            : <PaperPanel design={design} roll={roll} doc={doc} onChange={onChange} onLeave={onLeave} />}
          {missing.length > 0 && <div className="alert info small" role="status">{t('pe_missing', { list: missing.map((k) => t(partNameKey(k, doc))).join(i18n.lang === 'en' ? ', ' : '، ') })}</div>}
        </div>
      </div>

      {drag && (
        <>
          {drag.mark && <div className={'pe-mark' + (drag.mark.left === drag.mark.right ? ' pe-mark-down' : '')} style={{ left: drag.mark.left, top: drag.mark.top, width: drag.mark.right - drag.mark.left, height: drag.mark.bottom - drag.mark.top }} />}
          <div className="pe-ghost" style={{ left: drag.x, top: drag.y }}>{drag.name}</div>
        </>
      )}
    </div>
  );
}

function Choice<T extends string>({ name, value, options, label, onPick }: { name: string; value: T; options: readonly T[]; label(v: T): string; onPick(v: T): void }) {
  return (
    <label className="field"><span>{name}</span>
      <select className="input" value={value} onChange={(e) => onPick(e.target.value as T)}>{options.map((o) => <option key={o} value={o}>{label(o)}</option>)}</select>
    </label>
  );
}

function NumberField({ name, value, range, step = 1, onPick }: { name: string; value: number; range: readonly [number, number]; step?: number; onPick(v: number): void }) {
  // what is being typed stays as typed ("1" on the way to "12") and counts once it is a number in the range
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <label className="field"><span>{name}</span>
      <input className="input num" type="number" min={range[0]} max={range[1]} step={step} value={typed ?? value} onBlur={() => setTyped(null)}
        onChange={(e) => {
          setTyped(e.target.value);
          const v = Math.round(Number(e.target.value) / step) * step;
          if (e.target.value.trim() && Number.isFinite(v) && v >= range[0] && v <= range[1]) onPick(v);
        }} />
    </label>
  );
}

/** Nothing chosen: the paper's own settings. */
function PaperPanel({ design, roll, doc, onChange, onLeave }: { design: PrintDesign; roll: boolean; doc: PrintDoc; onChange: PrintEditorProps['onChange']; onLeave(): void }) {
  const { t } = useI18n();
  const size = (Object.keys(PRINT_FONT_SIZES) as PrintFontSizeName[]).find((k) => PRINT_FONT_SIZES[k] === design.fontSize);
  return (
    <div className="stack pe-panel">
      <p className="muted small" style={{ margin: 0 }}>{t('pe_help')}</p>
      <h3>{t('pe_paperOf')}</h3>
      {!roll && <Choice name={t('pd_paper')} value={design.paper} options={PRINT_PAPERS.filter((p) => p !== '80mm')} label={(p) => p} onPick={(p) => onChange({ ...design, paper: p })} />}
      <label className="field"><span>{t('pd_textSize')}</span>
        <select className="input" value={size ?? 'custom'} onChange={(e) => { if (e.target.value in PRINT_FONT_SIZES) onChange({ ...design, fontSize: PRINT_FONT_SIZES[e.target.value as PrintFontSizeName] }); }}>
          {(Object.keys(PRINT_FONT_SIZES) as PrintFontSizeName[]).map((k) => <option key={k} value={k}>{t(`pd_size_${k}` as Key)}</option>)}
          {!size && <option value="custom">{t('pd_size_custom', { n: String(design.fontSize) })}</option>}
        </select>
      </label>
      <NumberField name={t('pd_margin')} value={design.marginMm} range={PRINT_LIMITS.marginMm} onPick={(v) => onChange({ ...design, marginMm: v }, 'margin')} />
      <label className="field"><span>{t('pd_accent')}</span>
        <input className="input" type="color" value={design.accent} onChange={(e) => onChange({ ...design, accent: e.target.value.toLowerCase() }, 'accent')} />
      </label>
      <label className="field"><span>{t('pd_secondLang')}</span>
        <select className="input" value={design.secondLang ?? ''} onChange={(e) => onChange({ ...design, secondLang: (e.target.value || null) as Lang | null })}>
          <option value="">{t('pd_none')}</option>
          {LANGS.map((l) => <option key={l} value={l}>{({ ar: 'عربي', en: 'English', ku: 'کوردی' })[l]}</option>)}
        </select>
      </label>
      {!roll && <label className="row small" style={{ gap: 8 }}><input type="checkbox" checked={design.show.pageNumbers} onChange={(e) => onChange({ ...design, show: { ...design.show, pageNumbers: e.target.checked } })} />{t('pd_f_pageNumbers')}</label>}
      {doc === 'sale' && <p className="muted small" style={{ margin: 0 }}>{t('pe_phone')}</p>}
      <div><button type="button" className="btn small" onClick={onLeave}><Icon name="undo" size={14} tone="grey" />{t('pe_leave')}</button></div>
    </div>
  );
}

const FROM_HEADER: readonly PrintPartKind[] = ['logo', 'companyAddress', 'companyPhone', 'companyTax', 'footer'];

function PartPanel({ part, path, rows, design, doc, model, roll, words, patch, setRows, onChange, onHeader }: {
  part: PrintPart; path: PartPath; rows: PrintRow[]; design: PrintDesign; doc: PrintDoc; model: PrintModel; roll: boolean; words: I18n;
  patch(change: { [K in keyof PrintPart]?: PrintPart[K] | undefined }, key?: string): void;
  setRows(rows: PrintRow[], key?: string): void;
  onChange: PrintEditorProps['onChange'];
  onHeader(): void;
}) {
  const { t } = useI18n();
  const row = rows[path.row]!;
  const kind = part.kind;
  const usual = partLabelKey(kind, model);
  const words2 = kind === 'terms' ? { key: 'pd_termsText' as const, value: design.terms, max: PRINT_LIMITS.terms, set: (v: string) => onChange({ ...design, terms: v }, 'terms') }
    : kind === 'bankDetails' ? { key: 'pd_bankText' as const, value: design.bankDetails, max: PRINT_LIMITS.bankDetails, set: (v: string) => onChange({ ...design, bankDetails: v }, 'bank') } : null;
  return (
    <div className="stack pe-panel">
      <h3>{t(partNameKey(kind, doc))}</h3>
      {kind === 'text' && (
        <label className="field"><span>{t('pe_text')}</span>
          <textarea className="input" dir="auto" rows={3} maxLength={ROW_LIMITS.text} value={part.text ?? ''} onChange={(e) => patch({ text: cleanText(e.target.value, ROW_LIMITS.text) }, 'text')} />
        </label>
      )}
      {kind === 'link' && (
        <label className="field"><span>{t('pe_link')}</span>
          <input className="input" dir="auto" maxLength={ROW_LIMITS.text} value={part.text ?? ''} onChange={(e) => patch({ text: cleanText(e.target.value, ROW_LIMITS.text).replace(/\n/g, ' ') }, 'text')} />
          <small className="muted small">{t('pe_linkHint')}</small>
        </label>
      )}
      {words2 && (
        <label className="field"><span>{t(words2.key)}</span>
          <textarea className="input" dir="auto" rows={3} maxLength={words2.max} value={words2.value} onChange={(e) => words2.set(cleanText(e.target.value, words2.max))} />
        </label>
      )}
      {FROM_HEADER.includes(kind) && (
        <div className="muted small">{t('pe_fromHeader')} <button type="button" className="link-btn" onClick={onHeader}>{t('pe_openHeader')}</button></div>
      )}
      {kind === 'company' && <div className="muted small">{t('pe_fromCompany')}</div>}
      {partHasLabel(kind) && usual && part.form !== 'value' && (
        <label className="field"><span>{t('pe_name')}</span>
          <input className="input" dir="auto" maxLength={ROW_LIMITS.label} value={part.label ?? ''} placeholder={words.t(usual)} onChange={(e) => patch({ label: cleanText(e.target.value, ROW_LIMITS.label).replace(/\n/g, ' ') || undefined }, 'label')} />
        </label>
      )}
      {kind === 'subtotal' && (
        <label className="field"><span>{t('pe_discountName')}</span>
          <input className="input" dir="auto" maxLength={ROW_LIMITS.label} value={design.labels.discount ?? ''} placeholder={words.t('pd_h_discount')}
            onChange={(e) => { const { discount: _was, ...labels } = design.labels; const v = cleanText(e.target.value, ROW_LIMITS.label).replace(/\n/g, ' '); onChange({ ...design, labels: v ? { ...labels, discount: v } : labels }, 'discount'); }} />
        </label>
      )}
      {partHasForm(kind) && <Choice name={t('pe_form')} value={part.form ?? 'sides'} options={PART_FORMS} label={(f) => t(`pe_form_${f}`)} onPick={(form) => patch({ form })} />}
      {kind === 'line' && <Choice name={t('pe_line')} value={part.line ?? 'thin'} options={LINE_STYLES} label={(l) => t(`pe_line_${l}`)} onPick={(line) => patch({ line })} />}
      {(partHasLetters(kind) || kind === 'line') && (
        <Choice<PartColor | 'black'> name={t('pe_color')} value={part.color ?? 'black'} options={['black', 'grey', 'accent']} label={(c) => t(`pe_c_${c}`)} onPick={(c) => patch({ color: c === 'black' ? undefined : c })} />
      )}
      {part.table && <TablePanel table={part.table} doc={doc} roll={roll} words={words} set={(table, key) => patch({ table }, key)} />}
      <div className="grid-2">
        <NumberField name={t('pe_gap')} value={row.gap ?? (roll ? 1.5 : 2.5)} range={ROW_LIMITS.gap} step={0.5} onPick={(gap) => setRows(changeRow(rows, path.row, { gap }), `gap-${path.row}`)} />
        {row.cols.length > 1 && <NumberField name={t('pe_width')} value={Math.round(widthsOf(row)[path.col]!)} range={[ROW_LIMITS.width[0], 100 - ROW_LIMITS.width[0] * (row.cols.length - 1)]} onPick={(w) => setRows(changeWidth(rows, path.row, path.col, w), `width-${path.row}-${path.col}`)} />}
      </div>
      {kind !== 'items' && <Choice<RowFill | 'none'> name={t('pe_fill')} value={row.fill ?? 'none'} options={['none', 'soft', 'accent', 'box']} label={(f) => t(`pe_fill_${f}`)} onPick={(f) => setRows(changeRow(rows, path.row, { fill: f === 'none' ? undefined : f }))} />}
    </div>
  );
}

function TablePanel({ table, doc, roll, words, set }: { table: PrintTable; doc: PrintDoc; roll: boolean; words: I18n; set(table: PrintTable, key?: string): void }) {
  const { t } = useI18n();
  // a voucher's table is its accounts: its columns are always the same four
  const voucher = doc === 'voucher';
  const on = table.columns.filter((c) => columnApplies(c.key, doc, roll));
  const off = TABLE_COLUMNS.filter((k) => columnApplies(k, doc, roll) && !table.columns.some((c) => c.key === k));
  const move = (key: TableColumn, by: number) => {
    const shown = on.map((c) => c.key);
    const other = shown[shown.indexOf(key) + by];
    if (!other) return;
    const next = [...table.columns];
    const a = next.findIndex((c) => c.key === key);
    const b = next.findIndex((c) => c.key === other);
    [next[a], next[b]] = [next[b]!, next[a]!];
    set({ ...table, columns: next });
  };
  const tick = (key: 'stripes' | 'batch' | 'currency' | 'centred', name: Key) => (
    <label key={key} className="row small" style={{ gap: 8 }}><input type="checkbox" checked={table[key]} onChange={(e) => set({ ...table, [key]: e.target.checked })} />{t(name)}</label>
  );
  return (
    <>
      {!voucher && <Choice name={t('pe_t_form')} value={table.form} options={TABLE_FORMS} label={(f) => t(`pe_t_${f}`)} onPick={(form) => set({ ...table, form })} />}
      {!voucher && (
        <div className="pe-columns" role="group" aria-label={t('pe_t_columns')}>
          <div className="pd-group-title muted">{t('pe_t_columns')}</div>
          {on.map((c, i) => {
            const key = columnNameKey(c.key, doc);
            const usual = columnLabelKey(c.key, doc);
            return (
              <div key={c.key} className="pe-column">
                <input type="checkbox" checked disabled={c.key === 'name'} aria-label={t(key)} onChange={() => set({ ...table, columns: table.columns.filter((x) => x.key !== c.key) })} />
                {usual && table.form === 'table'
                  ? <input className="input" dir="auto" maxLength={ROW_LIMITS.label} aria-label={`${t('pe_t_colName')}: ${t(key)}`} value={c.label ?? ''} placeholder={words.t(usual)}
                    onChange={(e) => { const label = cleanText(e.target.value, ROW_LIMITS.label).replace(/\n/g, ' '); set({ ...table, columns: table.columns.map((x) => (x.key === c.key ? { key: x.key, ...(label ? { label } : {}) } : x)) }, `col-${c.key}`); }} />
                  : <span className="pe-column-name">{t(key)}</span>}
                {table.form === 'table' && <button type="button" className="btn icon small" disabled={i === 0} title={t('pe_t_earlier')} aria-label={`${t('pe_t_earlier')}: ${t(key)}`} onClick={() => move(c.key, -1)}><Icon name="arrowUp" size={14} tone="grey" /></button>}
                {table.form === 'table' && <button type="button" className="btn icon small" disabled={i === on.length - 1} title={t('pe_t_later')} aria-label={`${t('pe_t_later')}: ${t(key)}`} onClick={() => move(c.key, 1)}><Icon name="arrowDown" size={14} tone="grey" /></button>}
              </div>
            );
          })}
          {off.map((k) => (
            <label key={k} className="pe-column muted"><input type="checkbox" checked={false} onChange={() => set({ ...table, columns: [...table.columns, { key: k }] })} /><span className="pe-column-name">{t(columnNameKey(k, doc))}</span></label>
          ))}
        </div>
      )}
      <Choice name={t('pe_t_rules')} value={table.rules} options={TABLE_RULES} label={(r) => t(`pe_t_rules_${r}`)} onPick={(rules) => set({ ...table, rules })} />
      {(table.form === 'table' || voucher) && <Choice name={t('pe_t_head')} value={table.head} options={TABLE_HEADS} label={(h) => t(`pe_t_head_${h}`)} onPick={(head) => set({ ...table, head })} />}
      {(table.form === 'table' || voucher) && tick('stripes', 'pe_t_stripes')}
      {(table.form === 'table' || voucher) && tick('centred', 'pe_t_centred')}
      {!voucher && tick('currency', 'pe_t_currency')}
      {!voucher && doc !== 'quote' && tick('batch', 'pd_f_batch')}
    </>
  );
}
