import { pairBonus, type Names } from '@qasa/core';
import type { ControlledAtPost } from '../api.ts';
import type { useControlledBefore } from './PharmacyPrompts.tsx';

/** A line of a sale, or of the order it is made from, as far as the question about controlled medicines looks at it. */
export interface AskedLine { lineNo: number; itemId: string; itemName: Names; unitPrice: number; qtyMilli: number; unit: string | null }

/**
 * 2.1: asks who a sale's controlled medicines go to, before it is posted: the invoice screen's, a wholesale order's
 * delivery and a shop's delivery order. The line numbers are the ones the answers are sent under. A paid line and its
 * bonus are asked about once, and both get the answer. `rxSeen`: the lines whose "prescription seen" box was ticked in
 * the editor. Null: the question was closed, do not post.
 */
export async function askForLines(
  sale: { lines: readonly AskedLine[]; partyLicenceNo: string | null; buyer: string | null },
  ask: ReturnType<typeof useControlledBefore>['ask'], rxSeen: ReadonlySet<number> = new Set()
): Promise<ControlledAtPost[] | null> {
  // (the pairs the server makes: core/bonus.ts, whatever is written on the free line)
  const rows = pairBonus(sale.lines);
  const answers = await ask({
    lines: rows.map((r) => (r.paid ?? r.free)!).map((l) => ({ lineNo: l.lineNo, itemId: l.itemId, itemName: l.itemName, ...(rxSeen.has(l.lineNo) ? { rxSeen: true } : {}) })),
    partyLicenceNo: sale.partyLicenceNo, buyer: sale.buyer
  });
  if (!answers) return null;
  return [...answers, ...rows.flatMap(({ paid, free }) => {
    const same = paid && free ? answers.find((a) => a.lineNo === paid.lineNo) : undefined;
    return same && !answers.some((a) => a.lineNo === free!.lineNo) ? [{ ...same, lineNo: free!.lineNo }] : [];
  })];
}
