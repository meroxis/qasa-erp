import { randomUUID } from 'node:crypto';
import {
  allocateDiscount, fromBaseQty, isIsoDate, remainingShare, returnKindOf, roundHalfUp,
  type EntryInput, type LineInput, type PaymentMode, type UnitCode
} from '@qasa/core';
import type { Db } from './db.ts';
import { transaction } from './db.ts';
import { audit } from './audit.ts';
import { conflict, invalid } from './errors.ts';
import { withItems } from './line-items.ts';
import { loadAccounts } from './accounts.ts';
import { assertValid, insertEntry, nextNumber } from './journal.ts';
import { getParty } from './parties.ts';
import { addStockMove, stockOf } from './items.ts';
import { getPostingAccounts, isPeriodLocked } from './settings.ts';
import { assertMayUndoPosSale, fromBase, getInvoice, returnedByLine, returnedTotals, type InvoiceView } from './invoices.ts';
import type { Actor } from './auth.ts';
import { addTaken, batchTracking, ensureBatch, purchaseReturnPicks, saleReturnPicks, writeBatchMoves, type BatchError, type BatchMove } from './batches.ts';
import { loyaltyAccount, loyaltyPaidFor, recordReturnLoyalty, returnLoyalty } from './loyalty.ts';
import { roundingAccount } from './till-settings.ts';
import { giveBackToVoucher, planVoucherBack, type VoucherBack } from './gift-vouchers.ts';

export interface ReturnInput {
  date: string;
  /** cash = the money goes back through a safe or bank; credit = the customer's or supplier's balance changes */
  payment: PaymentMode;
  cashAccountCode?: string;
  notes?: string;
  /**
   * Lines of the original invoice and how much of each comes back. `batchId` (2.1, a sale's line that took more than
   * one batch): the batch the goods are of. Not named: those on hold first (goods called back from customers are on
   * hold, and must not end up as free stock of another batch), then the last taken.
   */
  lines: { lineNo: number; qtyMilli: number; batchId?: string | undefined }[];
}

interface ReturnLine {
  sourceLine: number;
  itemId: string;
  trackStock: boolean;
  qtyMilli: number;
  unitPrice: number;
  amount: number;
  discountShare: number;
  /** IQD value of the goods: back into stock (sales return) or out of stock (purchase return). */
  cost: number | null;
  /** the original line's unit, when the quantity is a whole number of thousandths of it (else the base unit) */
  unit: UnitCode | null;
  unitFactorMilli: number | null;
  unitQtyMilli: number | null;
}

/**
 * Returns goods from a posted invoice (مردودات المبيعات / مردودات المشتريات) and posts it at once.
 * Prices and the discount follow the original invoice, so partial returns never give back more than was charged.
 * Sales return:    Dr sales (42) / Cr customer or safe;   Dr warehouse / Cr cost of sales (35), at the original cost.
 * Purchase return: Dr supplier or safe / Cr warehouse at the purchase cost; any difference goes to cost of sales.
 */
/**
 * A sale that recorded how it was paid (the POS: cash, card, a wallet, on account) is paid back the same way: a cash
 * refund into a safe or bank gives back at most what came into that account for the sale, less what was already paid
 * back from it. A card sale is never paid back from the drawer (that would take cash out of it that never came in);
 * what went on the customer's account comes back as credit.
 */
const currency_ = (inv: { currency: string }) => inv.currency;

function assertPaidBackAsPaid(db: Db, originalId: string, accountCode: string, cashOut: number): void {
  const parts = db.prepare("SELECT account_code, amount FROM invoice_payments WHERE invoice_id = ? AND kind = 'pos'").all(originalId) as { account_code: string; amount: number }[];
  // 2.0: every till sale is held to it, also one that kept no parts (all its money then went into its own safe, less
  // what points and gift vouchers paid, with the dinar rounding)
  const till = db.prepare('SELECT voucher_paid, rounding FROM pos_sales WHERE invoice_id = ?').get(originalId) as { voucher_paid: number | null; rounding: number | null } | undefined;
  if (!parts.length && !till) return;
  let paidIn: number;
  if (parts.length) paidIn = parts.filter((p) => p.account_code === accountCode).reduce((s, p) => s + Number(p.amount), 0);
  else {
    const inv = db.prepare('SELECT total, payment, cash_account FROM invoices WHERE id = ?').get(originalId) as { total: number; payment: string; cash_account: string | null };
    paidIn = inv.payment === 'cash' && inv.cash_account === accountCode
      ? Number(inv.total) - (loyaltyPaidFor(db, [originalId]).get(originalId) ?? 0) - Number(till!.voucher_paid ?? 0) + Number(till!.rounding ?? 0)
      : 0;
  }
  // what earlier returns paid out of that account: their entries' credits to it (never points or vouchers given back)
  const paidBack = Number((db.prepare(`SELECT COALESCE(SUM(l.credit), 0) AS t FROM entry_lines l JOIN invoices i ON i.entry_id = l.entry_id
                                       WHERE i.return_of = ? AND i.status = 'posted' AND l.account_code = ?`)
    .get(originalId, accountCode) as { t: number }).t);
  if (paidBack + cashOut > paidIn) throw invalid([{ code: 'refund_more_than_paid', available: Math.max(0, paidIn - paidBack) }]);
}

/**
 * `opts.shiftId`: the till shift that pays a cash return of a sale back out of its drawer (the till's own return, an
 * exchange). Without it, a cash return out of a safe a shift is open on belongs to that shift (the newest, when two
 * share the safe). Kept in pos_shift_refunds, so each shift's expected cash counts its own refunds only.
 */
export function createReturn(db: Db, originalId: string, input: ReturnInput, user: string, actor?: Pick<Actor, 'name' | 'permissions'>, opts: { shiftId?: string | undefined } = {}): InvoiceView {
  const original = getInvoice(db, originalId);
  if ((original.kind !== 'sale' && original.kind !== 'purchase') || original.status !== 'posted') {
    throw conflict('action_not_allowed', { status: original.status, action: 'return' });
  }
  if (original.installmentContract) throw conflict('invoice_has_contract', { contract: original.installmentContract.number });
  // a property unit's sale is undone by cancelling it, so the unit goes back on sale with the books (a return would
  // leave the unit sold)
  if (original.kind === 'sale' && db.prepare('SELECT 1 FROM re_units WHERE invoice_id = ?').get(originalId)) throw conflict('invoice_has_unit');
  const kind = returnKindOf(original.kind);
  // money back in cash from a till sale leaves the drawer: with separate duties, an approver pays it (invoices.ts)
  if (original.kind === 'sale' && input.payment === 'cash') assertMayUndoPosSale(db, originalId, original.postedBy, actor);
  const errors: { code: string; line?: number; period?: string; available?: number }[] = [];
  if (!isIsoDate(input.date)) errors.push({ code: 'date_invalid' });
  else {
    if (input.date < original.date) errors.push({ code: 'return_before_invoice' });
    if (isPeriodLocked(db, input.date)) errors.push({ code: 'period_locked', period: input.date.slice(0, 7) });
  }
  if (input.payment === 'credit' && !original.partyId) errors.push({ code: 'party_required' });
  if (input.payment === 'cash') {
    const account = input.cashAccountCode?.startsWith('18') ? loadAccounts(db).find((a) => a.code === input.cashAccountCode) : undefined;
    if (!account || !account.postable) errors.push({ code: 'cash_account_invalid' });
  }

  const wanted = new Map<number, number>();
  input.lines.forEach((l, i) => {
    if (!Number.isSafeInteger(l.qtyMilli) || l.qtyMilli < 0) errors.push({ code: 'line_qty_invalid', line: i + 1 });
    else if (l.qtyMilli > 0) wanted.set(l.lineNo, (wanted.get(l.lineNo) ?? 0) + l.qtyMilli);
  });
  // (a purchase's line goes back out of the batch it brought in: there is none to choose)
  if (kind === 'purchase_return') for (const l of input.lines) if (l.batchId) errors.push({ code: 'batch_invalid', line: l.lineNo });
  if (wanted.size === 0 && !errors.some((e) => e.code === 'line_qty_invalid')) errors.push({ code: 'lines_required' });

  const returned = returnedByLine(db, originalId);
  const byLine = new Map(original.lines.map((l, index) => [l.lineNo, { line: l, index }]));
  for (const [lineNo, qty] of wanted) {
    const found = byLine.get(lineNo);
    if (!found) { errors.push({ code: 'item_invalid', line: lineNo }); continue; }
    const left = found.line.qtyMilli - (returned.get(lineNo)?.qtyMilli ?? 0);
    if (qty > left) errors.push({ code: 'return_qty_exceeded', line: lineNo, available: Math.max(0, left) });
  }
  if (errors.length) throw invalid(errors);

  // a sale whose discount is kept line by line (1.7, offers) gives back each line's own; else the discount is shared out
  const shares = original.lines.length && original.lines.every((l) => l.discountShare !== null)
    ? original.lines.map((l) => l.discountShare ?? 0)
    : allocateDiscount(original.lines.map((l) => l.amount), original.discount);
  const lines: ReturnLine[] = [...wanted.entries()].sort((a, b) => a[0] - b[0]).map(([lineNo, qty]) => {
    const { line: ol, index } = byLine.get(lineNo)!;
    const prev = returned.get(lineNo) ?? { qtyMilli: 0, amount: 0, discount: 0, cost: 0 };
    const share = shares[index] ?? 0;
    if (prev.amount > ol.amount || prev.discount > share || prev.discount > prev.amount) throw conflict('return_totals_invalid');
    const amount = remainingShare(ol.amount, prev.amount, qty, prev.qtyMilli, ol.qtyMilli);
    const discountLeft = share - prev.discount;
    // Keep both this refund and the remaining refund non-negative, even on a one-cent line.
    const discountShare = Math.max(0, discountLeft - (ol.amount - prev.amount - amount),
      Math.min(amount, remainingShare(share, prev.discount, qty, prev.qtyMilli, ol.qtyMilli)));
    // a line typed in boxes comes back in boxes when the quantity is whole thousandths of a box; else in the base unit,
    // its price per base unit (the amount is worked out from the original line either way)
    const inUnit = ol.lineUnit && ol.unitFactorMilli ? fromBaseQty(qty, ol.unitFactorMilli) : null;
    const unitPriceKept = ol.lineUnit && ol.unitFactorMilli && inUnit === null ? roundHalfUp((ol.unitPrice * 1000) / ol.unitFactorMilli) : ol.unitPrice;
    return {
      sourceLine: lineNo, itemId: ol.itemId, trackStock: ol.trackStock, qtyMilli: qty, unitPrice: unitPriceKept,
      amount, discountShare,
      // (2.1: a dish's cost was its recipe's ingredients, which a return doesn't bring back: no cost to reverse)
      cost: ol.cost === null || !ol.trackStock ? null : remainingShare(ol.cost, prev.cost, qty, prev.qtyMilli, ol.qtyMilli),
      unit: inUnit !== null ? ol.lineUnit : null,
      unitFactorMilli: inUnit !== null ? ol.unitFactorMilli : null,
      unitQtyMilli: inUnit
    };
  });

  const subtotal = lines.reduce((s, l) => s + l.amount, 0);
  const discount = lines.reduce((s, l) => s + l.discountShare, 0);
  const total = subtotal - discount;
  if (total < 0 || lines.some((l) => l.discountShare > l.amount)) throw conflict('return_totals_invalid');
  // 1.2 (Pro): what loyalty points paid of the goods coming back goes back as points, not money; what they earned goes too
  const points = kind === 'sale_return' ? returnLoyalty(db, original, returnedTotals(db, originalId).total, total) : null;
  const pointsBack = points?.valueBack ?? 0;
  // 2.0: a till sale's gift vouchers and dinar rounding come back in proportion to what is returned (to the dinar,
  // summing to exactly what the sale had once everything is back): the voucher share onto a gift voucher, never as
  // money, and the rounding with the money (a sale rounded down gives back the rounded cash)
  let voucherBack = 0, roundingBack = 0;
  const tillSale = kind === 'sale_return' && currency_(original) === 'IQD'
    ? db.prepare('SELECT voucher_paid, rounding FROM pos_sales WHERE invoice_id = ?').get(originalId) as { voucher_paid: number | null; rounding: number | null } | undefined
    : undefined;
  if (tillSale && original.total > 0) {
    const before = returnedTotals(db, originalId).total;
    const share = (x: number) => roundHalfUp((x * (before + total)) / original.total) - roundHalfUp((x * before) / original.total);
    voucherBack = Math.min(Math.max(0, total - pointsBack), share(Number(tillSale.voucher_paid ?? 0)));
    roundingBack = share(Number(tillSale.rounding ?? 0));
    if (total - pointsBack - voucherBack + roundingBack < 0) roundingBack = -(total - pointsBack - voucherBack);
  }
  // each voucher its own share (never more than it paid on this sale, less what already came back)
  const voucherPlan: VoucherBack[] = voucherBack > 0 ? planVoucherBack(db, originalId, voucherBack) : [];
  if (voucherPlan.reduce((sum, v) => sum + v.amount, 0) !== voucherBack) throw conflict('return_totals_invalid');
  if (kind === 'sale_return' && input.payment === 'cash') assertPaidBackAsPaid(db, originalId, input.cashAccountCode!, total - pointsBack - voucherBack + roundingBack);
  const accounts = getPostingAccounts(db);
  const warehouseAccount = (db.prepare('SELECT account_code FROM warehouses WHERE id = ?').get(original.warehouseId) as { account_code: string }).account_code;
  const party = original.partyId ? getParty(db, original.partyId) : null;
  const counterAccount = input.payment === 'cash' ? input.cashAccountCode! : party!.accountCode;
  const counterParty = input.payment === 'credit' && party ? { partyId: party.id } : {};
  const { currency, rateX100 } = original;
  const refunded = returnedTotals(db, originalId);
  if (refunded.total > original.total || (currency !== 'IQD' && refunded.baseTotal > original.baseTotal)) throw conflict('return_totals_invalid');
  // (a dinar invoice's base is its own amount: its settlement figure leaves out what vouchers paid and the rounding)
  const baseTotal = currency === 'IQD' ? total : remainingShare(original.baseTotal, refunded.baseTotal, total, refunded.total, original.total);
  const entryLines: LineInput[] = [];
  const moves: { itemId: string; qtyMilli: number; value: number }[] = [];
  const batchMoves: BatchMove[] = [];
  // a sale return goes back into the batches the line took (those sold before tracking: into the batch with no number)
  const backInto: { lineNo: number; itemId: string; qtyMilli: number; sourceLine: number }[] = [];

  if (kind === 'sale_return') {
    if (total > 0) {
      entryLines.push({ accountCode: accounts.sales, debit: total, credit: 0, baseDebit: baseTotal, baseCredit: 0 });
      // points are only ever used on dinar sales, so their value is the same in both columns
      const money = total - pointsBack - voucherBack + roundingBack;
      if (money > 0) entryLines.push({ accountCode: counterAccount, debit: 0, credit: money, baseDebit: 0, baseCredit: baseTotal - pointsBack - voucherBack + roundingBack, ...counterParty });
      if (pointsBack > 0) entryLines.push({ accountCode: points!.accountCode ?? loyaltyAccount(db), debit: 0, credit: pointsBack, baseDebit: 0, baseCredit: pointsBack });
      const byAccount = new Map<string, number>();
      for (const v of voucherPlan) byAccount.set(v.accountCode, (byAccount.get(v.accountCode) ?? 0) + v.amount);
      for (const [accountCode, back] of byAccount) entryLines.push({ accountCode, debit: 0, credit: back, baseDebit: 0, baseCredit: back });
      if (roundingBack < 0) entryLines.push({ accountCode: roundingAccount(db, Number(tillSale!.rounding)), debit: 0, credit: -roundingBack, baseDebit: 0, baseCredit: -roundingBack });
      if (roundingBack > 0) entryLines.push({ accountCode: roundingAccount(db, Number(tillSale!.rounding)), debit: roundingBack, credit: 0, baseDebit: roundingBack, baseCredit: 0 });
    }
    const totalCost = lines.reduce((s, l) => s + (l.trackStock ? l.cost ?? 0 : 0), 0);
    if (totalCost > 0) {
      const cost = fromBase(totalCost, currency, rateX100);
      entryLines.push({ accountCode: warehouseAccount, debit: cost, credit: 0, baseDebit: totalCost, baseCredit: 0 });
      entryLines.push({ accountCode: accounts.costOfSales, debit: 0, credit: cost, baseDebit: 0, baseCredit: totalCost });
    }
    lines.forEach((l, i) => {
      if (l.trackStock && l.cost !== null) moves.push({ itemId: l.itemId, qtyMilli: l.qtyMilli, value: l.cost });
      if (l.trackStock && batchTracking(db, l.itemId).batches) backInto.push({ lineNo: i + 1, itemId: l.itemId, qtyMilli: l.qtyMilli, sourceLine: l.sourceLine });
    });
  } else {
    // the goods must still be in the warehouse; they leave at their purchase cost, never more than the stock is worth
    const stock = new Map<string, { qtyMilli: number; value: number }>();
    const stockErrors: { code: string; line: number; available: number }[] = [];
    for (const l of lines) {
      if (!l.trackStock) continue;
      const s = stock.get(l.itemId) ?? stockOf(db, l.itemId, original.warehouseId);
      if (s.qtyMilli < l.qtyMilli) { stockErrors.push({ code: 'stock_insufficient', line: l.sourceLine, available: Math.max(0, s.qtyMilli) }); continue; }
      const value = s.qtyMilli === l.qtyMilli ? s.value : Math.max(0, Math.min(l.cost ?? 0, s.value));
      l.cost = value;
      stock.set(l.itemId, { qtyMilli: s.qtyMilli - l.qtyMilli, value: s.value - value });
      moves.push({ itemId: l.itemId, qtyMilli: -l.qtyMilli, value: -value });
    }
    if (stockErrors.length) throw invalid(withItems(db, stockErrors, (line) => lines.find((l) => l.sourceLine === line)?.itemId));
    // batch items leave from the batch the purchase line brought in
    const taken = new Map<string, number>();
    const batchErrors: BatchError[] = [];
    lines.forEach((l, i) => {
      if (!l.trackStock || !batchTracking(db, l.itemId).batches) return;
      const r = purchaseReturnPicks(db, originalId, l.sourceLine, original.warehouseId, l.itemId, l.qtyMilli, l.sourceLine, taken);
      if ('code' in r) { batchErrors.push(r); return; }
      addTaken(taken, r);
      for (const p of r) batchMoves.push({ batchId: p.batchId, itemId: l.itemId, warehouseId: original.warehouseId, qtyMilli: -p.qtyMilli, lineNo: i + 1 });
    });
    if (batchErrors.length) throw invalid(withItems(db, batchErrors, (line) => lines.find((l) => l.sourceLine === line)?.itemId));
    const totalOut = lines.reduce((s, l) => s + (l.trackStock ? l.cost ?? 0 : 0), 0);
    const diff = baseTotal - totalOut;
    // amounts in the invoice currency split in the same proportion, so the entry balances in both currencies
    const warehouseCur = currency === 'IQD' ? totalOut : baseTotal > 0 ? roundHalfUp((total * totalOut) / baseTotal) : fromBase(totalOut, currency, rateX100);
    const diffCur = total - warehouseCur;
    if (total > 0) entryLines.push({ accountCode: counterAccount, debit: total, credit: 0, baseDebit: baseTotal, baseCredit: 0, ...counterParty });
    if (totalOut > 0) entryLines.push({ accountCode: warehouseAccount, debit: 0, credit: warehouseCur, baseDebit: 0, baseCredit: totalOut });
    if (diff > 0) entryLines.push({ accountCode: accounts.costOfSales, debit: 0, credit: diffCur, baseDebit: 0, baseCredit: diff });
    if (diff < 0) entryLines.push({ accountCode: accounts.costOfSales, debit: -diffCur, credit: 0, baseDebit: -diff, baseCredit: 0 });
  }

  const id = randomUUID();
  transaction(db, () => {
    const number = nextNumber(db, kind, input.date);
    const now = new Date().toISOString();
    // written as a draft first: posted invoices accept no new lines
    db.prepare(`INSERT INTO invoices (id, kind, status, date, party_id, warehouse_id, currency, rate_x100, payment, cash_account, discount, subtotal, total, notes, return_of,
                                      created_by, created_at, updated_at)
                VALUES (?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, kind, input.date, original.partyId, original.warehouseId, currency, rateX100, input.payment, input.payment === 'cash' ? input.cashAccountCode! : null,
        discount, subtotal, total, input.notes?.trim() || null, originalId, user, now, now);
    const insert = db.prepare(`INSERT INTO invoice_lines (invoice_id, line_no, item_id, description, qty_milli, unit_price, amount, cost, source_line, discount_share,
                                                          unit, unit_factor_milli, unit_qty_milli)
                               VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    lines.forEach((l, i) => insert.run(id, i + 1, l.itemId, l.qtyMilli, l.unitPrice, l.amount, l.cost, l.sourceLine, l.discountShare,
      l.unit, l.unitFactorMilli, l.unitQtyMilli));

    let entryId: string | null = null;
    if (entryLines.length >= 2) {
      const entry: EntryInput = {
        type: kind, date: input.date, currency, rateX100, lines: entryLines,
        description: [party?.name, `↩ ${original.number}`, input.notes?.trim()].filter(Boolean).join(' — '),
        ...(party ? { party: party.name } : {})
      };
      assertValid(db, entry);
      entryId = insertEntry(db, entry, user, input.payment === 'cash' ? input.cashAccountCode! : null);
      db.prepare(`UPDATE entries SET status = 'approved', number = ?, checked_by = ?, checked_at = ?, approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?`)
        .run(number, user, now, user, now, now, entryId);
    }
    for (const m of moves) addStockMove(db, { ...m, warehouseId: original.warehouseId, date: input.date, sourceType: kind, sourceId: id });
    for (const b of backInto) {
      const named = input.lines.flatMap((l) => (l.lineNo === b.sourceLine && l.batchId && l.qtyMilli > 0 ? [{ batchId: l.batchId, qtyMilli: l.qtyMilli }] : []));
      const picks = saleReturnPicks(db, originalId, b.sourceLine, b.qtyMilli, named);
      if ('code' in picks) throw invalid(withItems(db, [picks], () => b.itemId));
      const placed = picks.reduce((s, p) => s + p.qtyMilli, 0);
      for (const p of picks) batchMoves.push({ batchId: p.batchId, itemId: b.itemId, warehouseId: original.warehouseId, qtyMilli: p.qtyMilli, lineNo: b.lineNo });
      if (placed < b.qtyMilli) batchMoves.push({ batchId: ensureBatch(db, b.itemId, '', null), itemId: b.itemId, warehouseId: original.warehouseId, qtyMilli: b.qtyMilli - placed, lineNo: b.lineNo });
    }
    writeBatchMoves(db, batchMoves, input.date, kind, id);
    db.prepare(`UPDATE invoices SET status = 'posted', number = ?, entry_id = ?, posted_by = ?, posted_at = ?, updated_at = ? WHERE id = ?`)
      .run(number, entryId, user, now, now, id);
    recordReturnLoyalty(db, { invoiceId: id, partyId: original.partyId, date: input.date, warehouseId: original.warehouseId }, points, user);
    if (voucherPlan.length) giveBackToVoucher(db, { returnId: id, entryId, plan: voucherPlan }, user);
    // cash paid back out of a till's drawer: the shift it belongs to
    if (kind === 'sale_return' && input.payment === 'cash') {
      const shift = opts.shiftId
        ?? (db.prepare("SELECT id FROM pos_shifts WHERE status = 'open' AND cash_account = ? ORDER BY opened_at DESC, id DESC LIMIT 1").get(input.cashAccountCode!) as { id: string } | undefined)?.id;
      if (shift) db.prepare('INSERT INTO pos_shift_refunds (invoice_id, shift_id, created_at) VALUES (?, ?, ?)').run(id, shift, now);
    }
    audit(db, user, 'post', 'invoice', id, { kind, number, returnOf: original.number });
  });
  return getInvoice(db, id);
}
