# Medicine warehouses (2.1)

Business type `medicineWarehouse` (مذخر أدوية, کۆگای دەرمان): a company that sells medicines wholesale to pharmacies. It
has no pages of its own: it brings the wholesale and the pharmacy pages together (`BUSINESS_BRINGS`,
`packages/core/src/plans.ts`), so it needs the features `wholesale` and `pharmacy` (Starter, Pro and Business; never
Free; the free month has both). Company file version 24 (`packages/server/src/db.ts`, mirrored for MariaDB/MySQL) adds
empty columns and indexes only: a batch's hold, a customer's licence, and two columns of the controlled register.

Everything here says what was typed into the app. The app never says that a licence is genuine, that a sale is allowed by
law, or how a medicine is used.

| What | Where in the menu | Code |
|---|---|---|
| Orders, vans, visits, collections, the licence rule | Industry → Wholesale | `packages/server/src/wholesale.ts`, `medicine-rules.ts` |
| Medicine cards, the controlled log and register, the controlled rule | Industry → Pharmacy | `pro/src/pharmacy` |
| Near expiry, expired, batch stock, Hold and Release | Inventory → Expiry & batches (every company) | `packages/server/src/batches.ts` |
| Batch recall | Inventory → Batch recall (medicine warehouses, pharmacies and wholesale) | `packages/server/src/batch-recall.ts` |
| Bonus and Supplier prices | Reports → Management reports | `packages/server/src/bonus-reports.ts` |

A sample company for trying it: the browser demo opened with `?medicine` (`seedMedicineWarehouseDemo` in
`packages/server/src/demo-samples.ts`).

## Batches and expiry

- **Which batch goes out.** The earliest expiry date first, or the batch chosen: on an invoice line, a van's load and
  each line of an order's delivery (left at Automatic, the earliest goes). A line that comes from two batches is
  delivered as two invoice lines.
- **Past its date.** Selling expired stock is not allowed, or allowed after a confirmation that is recorded: the
  company's setting (Settings, Expiry & batches). A van's load that would take expired or nearly expired stock asks first
  and lists it.
- **Near expiry** also names the supplier the batch was last bought from, to those who read the books, with **Return to
  this supplier**. **Write off expired** makes a stock adjustment as a draft.

## A batch on hold

- **What it stops.** The batch is not sold and not loaded into a rep's van, from any warehouse, until it is released. A
  sale that needs held stock is refused with what is free without it (`batch_held`), whatever made it: the till, an
  invoice, an order's delivery, a restaurant's or a delivery order.
- **What it leaves alone.** The stock and the books: nothing moves, no entry is written. The batch can still be moved to
  another warehouse, sent back to its supplier, counted and written off; where the batch is not chosen, those take held
  stock last. Issuing goods to a job or for internal use refuses it.
- **Holding** (`POST /api/batches/:id/hold`) asks for a reason, kept in the audit log with who and when. A held batch keeps
  its number and date, and its item goes on keeping batches, until it is released (`batch_on_hold`).
- **Stock with no batch number** is held by its item and expiry date: all of it, and what arrives later with the same
  date. The window says so before it is done.
- **Releasing** (`POST /api/batches/:id/release`) needs `entries.approve` and a reason, and somebody else than the person
  who held it, while there is somebody else who can sign in, may approve entries and has the batch's branches (`409
  batch_same_person`). A manager who is alone can release it, and so can anybody on a PC without sign-in, where the app
  can't tell people apart. A user limited to branches releases only a batch that was in their own warehouses alone.
- **The plan.** Placing a hold needs the pharmacy or the wholesale feature. What is held stays held after a licence ends,
  and is released without one.
- **A till that was cut off** may have sold a batch that was put on hold meanwhile. The goods are gone, but the server
  does not take held stock on a till's word: the kept sale is refused with `pos_offline_supervisor` (reason `batch_held`),
  stays in **Waiting to send**, and is booked once a supervisor approves that receipt after the hold was placed. The audit
  log then names both (`sell_held`).

## Batch recall

One batch: where it is, who bought it and where it came from (`GET /api/batches/find`, `GET /api/batches/:id/recall`).

- **Finding it:** by batch number, or by the item's name, code or barcode, also when nothing is left. With nothing typed
  it lists the batches on hold.
- **What it shows:** what came in, was sold, came back, went to the supplier or was written off, and what is left in each
  warehouse and van; each customer with their phone, their invoices and what is still with them; the purchases that
  brought it; and what was sold after the hold.
- **What the records can't say** stands on the page and on the paper: sales with no customer named, stock with no batch
  number, and sales from before the item kept batches.
- **On paper:** the recall list, and a **batch return note** for a customer to sign. The note moves nothing: the goods
  come back with a sales return from their invoice.
- **Which batch a return goes to:** a line that took more than one batch puts what comes back into those on hold first,
  then the last taken, so called-back goods never become free stock of another batch. The return window lets the person
  choose the batch instead (`batchId` on the return's line: one the line took, and no more than it took).
- It reads posted documents only, changes nothing, shows no cost, and tells no authority and no customer by itself. A
  user limited to branches sees their own warehouses, and the page says that there may be more.

## A customer's licence

- **On the customer's card:** a number (60 characters at most) and its last day, shown on the invoice, the order and the
  printed paper. It counts through its last day; a number with no date counts.
- **The rule** (Wholesale → Settings, an admin; `customer_licence_policy`): off, warn, or block. Until somebody chooses, it
  is **warn** for a company whose main business is a medicine warehouse and **off** for every other company, so nothing
  changes for a shop that updates.
- **Warn** shows it on the screen and writes `licence_warning` to the audit log; the sale goes on.
- **Block** refuses to post the invoice, or to approve a wholesale order, of a customer with no number or a date gone by
  (`409 customer_licence_blocked`), and an invoice that names no customer. An admin cannot override it: the customer's
  card is put right, or the rule changed.
- **Never looked at:** a sale at the till with no customer named, returns, purchases and cancellations. A sale a cut-off
  till made is booked and written down, not refused.
- An order is judged by its own date, or by today when it is older and still open.

## Controlled medicines

- **The mark** is on the medicine's card, and the generic name is required with it. It works with the pharmacy feature.
- **Who it goes to is asked before the sale is posted**, at the till, on the sale invoice, and when a wholesale order or a
  shop's delivery order is delivered (each posts a sale; `controlled` on both requests, by the order's own line): the
  patient, who prescribed it, the prescription's number and "prescription seen". A customer with a licence number on
  their card is not asked: that number is kept with the sale. A free quantity takes the record of the line it goes with.
- **The rule** (Pharmacy → controlled medicines, an admin; `controlled_policy`): **warn** (as it is until changed) lets
  the sale go with "Later", and the line shows as **Missing** in the log until it is recorded; **block** does not post
  the sale (`ph_patient_required`). A sale made while the till was cut off is booked under both, and shows as Missing.
- **The register** of one medicine (`GET /api/pharmacy/controlled/register`): what there was at the start, each move with
  who it went to, and what is left. A record is corrected by an admin only.
- **Where patients' names are:** in the register, and in the audit log that only admins read, which keeps every version of
  a corrected record. Nowhere else: not in the files a till keeps while it is cut off, not in program logs, and not in
  the details copied for support.

## Bonus ("10 + 2")

- **How it is written.** The box beside the quantity, on sale and purchase invoices (every company's, on every plan) and
  on wholesale orders. The free quantity is a line of its own at price 0 right after the paid one
  (`packages/core/src/bonus.ts`); on paper and on the screen the two read as one: 10 + 2.
- **Given:** it leaves the stock and adds nothing to the amount, so the cost of sales rises and that line shows a loss.
  **Received:** it enters the stock and lowers the cost of a unit. On a purchase order it is no part of what was ordered:
  10 + 2 received of 20 leaves 10 to come, unless the order itself has a free line, which is then waited for.
- **Bonus** (`GET /api/bonus/report`): what was given to customers and received from suppliers in a period, less what came
  back, with its cost. **Supplier prices** (`GET /api/bonus/supplier-prices`): one item on every purchase invoice: paid,
  free, the price, and what a unit came to after the discount and the bonus.

## Who does what

| Action | Who |
|---|---|
| Put a batch on hold; batch recall and its papers | `stock` (or admin) |
| Release a batch | `entries.approve`, not the person who held it while somebody else may |
| See which batches are on hold, and why | everyone who reads the batches |
| The licence rule and the controlled rule | admin |
| A medicine's card (generic name, prescription, controlled) | `stock` (or admin); taking the prescription or controlled mark off a medicine already sold: admin |
| The controlled log and register | `sales` (or admin) |
| Correct a record in the register | admin |
| The Bonus and Supplier prices reports | those who read the books |
| Take a wholesale order, deliver it | `sales`; a rep only for the shops on their own route, from their own van |
| Approve a wholesale order | `sales` with an entries permission (or admin), never a rep; when the company separates duties, not whoever took it (an admin may) |
| Load a rep's van | `stock`, never a rep |

## The phone app (1.3)

A phone shows prices and stock, and an order made on it arrives as a quotation. Holding, releasing and the recall are on
the PC only, and so are a rep's route, visits, collections and van. A transfer to a rep's van that needs held stock is
refused, and the phone says why in the PC's words.

## Not in 2.1 (ideas for later)

A bonus box at the till, on quotations and on purchase orders; letting an admin sell past a blocked licence with a
reason; a page of every hold there was (the audit log has them); and new phone screens for a warehouse's reps.
