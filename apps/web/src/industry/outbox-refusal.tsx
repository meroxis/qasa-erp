import { useEffect, useState } from 'react';
import type { UnitCode } from '@qasa/core';
import { api, ApiError, type ItemView } from '../api.ts';
import { errorMessages } from '../components.tsx';
import { useI18n, type I18n } from '../i18n.ts';
import type { OutboxEntry } from './outbox.ts';
import { unitLabel } from './units.ts';

/** Why the server refused one, in the reader's words (the same messages as the pages give). */
export function refusalMessages(entry: Pick<OutboxEntry, 'error'>, i18n: I18n): string[] {
  if (!entry.error) return [];
  return errorMessages(new ApiError(entry.error.status, entry.error.code, entry.error.details), i18n);
}

export interface KeptLine { lineNo: number; itemId: string; qtyMilli: number; unit: UnitCode | null; refused: boolean }

/** The lines of a kept till sale, numbered as on its receipt, with those the server refused marked. */
export function keptLines(entry: Pick<OutboxEntry, 'kind' | 'body' | 'error'>): KeptLine[] {
  const lines = entry.kind === 'pos_sale' ? entry.body.lines : null;
  if (!Array.isArray(lines)) return [];
  const details = Array.isArray(entry.error?.details) ? (entry.error.details as { line?: unknown }[]) : [];
  const refused = new Set(details.map((d) => d?.line).filter((n) => typeof n === 'number'));
  return (lines as { itemId?: unknown; qtyMilli?: unknown; unitQtyMilli?: unknown; unit?: unknown }[]).map((l, i) => ({
    lineNo: i + 1,
    itemId: String(l.itemId ?? ''),
    qtyMilli: Number((l.unit ? l.unitQtyMilli : null) ?? l.qtyMilli ?? l.unitQtyMilli ?? 0),
    unit: typeof l.unit === 'string' ? (l.unit as UnitCode) : null,
    refused: refused.has(i + 1)
  }));
}

/** The items of the sales the server refused, by id, read from the server while it is there. */
export function useRefusedItems(entries: readonly OutboxEntry[], online: boolean): ReadonlyMap<string, ItemView> {
  const [items, setItems] = useState<ReadonlyMap<string, ItemView>>(new Map());
  const ids = [...new Set(entries.filter((e) => e.state === 'refused').flatMap(keptLines).map((l) => l.itemId).filter(Boolean))].sort();
  const missing = ids.filter((id) => !items.has(id)).slice(0, 200).join(',');
  useEffect(() => {
    if (!online || !missing) return;
    let alive = true;
    // (without the names the list still says the line and its quantity)
    api.itemsByIds(missing.split(',')).then((found) => {
      if (alive && found.length) setItems((had) => new Map([...had, ...found.map((it) => [it.id, it] as const)]));
    }, () => {});
    return () => { alive = false; };
  }, [missing, online]);
  return items;
}

/**
 * 2.0.3: what a refused sale holds, line by line as on its receipt ("1. Milk × 2"), the refused lines marked and (for an admin) leading
 * to their item, so a person finds what to put right without the receipt in hand.
 */
export function RefusedSaleLines({ entry, items, links }: { entry: OutboxEntry; items: ReadonlyMap<string, ItemView>; links: boolean }) {
  const i18n = useI18n();
  const lines = keptLines(entry);
  if (!lines.length) return null;
  return (
    <ul className="outbox-lines">
      {lines.map((l) => {
        const item = items.get(l.itemId);
        const name = item ? i18n.name(item.name) : i18n.t('ob_unknownItem');
        const unit = l.unit ?? item?.unit;
        return (
          <li key={l.lineNo} className={l.refused ? 'outbox-line-bad' : undefined}>
            <span className="num">{i18n.int(l.lineNo)}.</span>{' '}
            {l.refused && links && item ? <a href={`#/item/${encodeURIComponent(item.id)}`}><bdi>{name}</bdi></a> : <bdi>{name}</bdi>}
            {' × '}<span className="num">{i18n.qty(l.qtyMilli)}</span>{unit ? ` ${unitLabel(i18n, unit)}` : ''}
          </li>
        );
      })}
    </ul>
  );
}
