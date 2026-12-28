import type { ErrorText } from '../explain';
import { qty } from '../i18n';

/**
 * The office's refusals of the staff's 1.1 work, in the user's words (explain.ts): by the office's error code, or by the
 * code of a detail of a 400 validation answer. A text with numbers in it takes them from the detail; without them, it is
 * not used.
 */

const count = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null);

/** The line it is about and how much there is (thousandths): what a refusal over stock or a batch says. */
const lineAndAvailable = (d: Record<string, unknown>) =>
  (count(d.line) !== null && count(d.available) !== null ? { n: count(d.line)!, a: qty(count(d.available)!) } : null);

export const STAFF_ERRORS: Record<string, ErrorText> = {
  // the PC's own words (apps/web/src/i18n/branches.ts)
  branch_forbidden: 'errBranchForbidden',
  // switched off or removed on the PC after it was put on the list
  item_invalid: 'errItemInvalid',
  line_item_invalid: 'errItemInvalid',
  photo_invalid: 'errPhotoInvalid',
  photo_too_large: 'errPhotoTooLarge',
  date_future: 'errDateFuture',
  expense_date_too_old: { key: 'errExpenseTooOld', vars: (d) => (count(d.days) !== null ? { d: count(d.days)! } : null) },
  cash_account_invalid: 'errCashAccount',
  stock_insufficient: { key: 'errStockInsufficient', vars: lineAndAvailable },
  // stock with batches (Qasa ERP 2.1): what the office says when goods to be moved are in a batch that is short, past its
  // expiry date, another item's or on hold; the phone chooses no batch and can't take one off hold
  batch_insufficient: { key: 'errBatchInsufficient', vars: lineAndAvailable },
  batch_expired: { key: 'errBatchExpired', vars: lineAndAvailable },
  batch_held: { key: 'errBatchHeld', vars: lineAndAvailable },
  batch_invalid: { key: 'errBatchInvalid', vars: (d) => (count(d.line) !== null ? { n: count(d.line)! } : null) },
  same_warehouse: 'errSameWarehouse',
  item_not_stock: { key: 'errItemNotStock', vars: (d) => (count(d.line) !== null ? { n: count(d.line)! } : null) },
  po_receipt_pending: 'errPoPending',
  po_over_remaining: 'errPoOver',
  po_line_unknown: 'rcvNotOnOrder',
  // phone app 1.3, a waiter: what the office can say of a table's order
  rs_table_busy: 'errRsTableBusy',
  rs_order_closed: 'errRsOrderClosed',
  rs_line_sent: 'errRsLineSent',
  rs_too_many_lines: 'errRsTooMany'
};
