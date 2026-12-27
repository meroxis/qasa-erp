# Offline outbox and offline till (1.2, brought up to date for 2.0)

PCs connected to an office server (over the office network or through Qasa Relay) used to be online only: a save that
could not reach the server failed. From 1.2 they keep what the counter can't lose and send it when the link is back.
The office server PC itself is unchanged: it keeps its own books.

## How a document is never booked twice

Every posting route a client may send again takes an idempotency key in the header `x-qasa-idempotency` (a UUID v4,
the same format the phone app uses): `POST /api/pos/shifts/:id/sales`, `POST /api/invoices`,
`POST /api/invoices/:id/post`, `POST /api/invoices/:id/returns`, `POST /api/vouchers`, `POST /api/stock-docs`,
`POST /api/stock-docs/:id/post`, `POST /api/adjustments` and `POST /api/adjustments/:id/post`
(`packages/server/src/idempotency.ts`); from 2.0 also bank transfers and cheques (`POST /api/banking/transfers`,
`POST /api/banking/cheques`) and a clothes shop's exchange (`POST /api/clothing/shifts/:id/exchange`). The app window
sends each of these with a key it holds until the answer comes (`sendOnce`, `apps/web/src/industry/send-once.ts`), so a
second press or a lost answer makes nothing twice.

How long the app window holds such a key (`sendOnce`):

- Until the server answers, yes or no. A lost answer keeps it for ten minutes from the last try (`HOLD_MS`), so a
  retry goes with the same key and the server answers with the document made the first time.
- The keys held are also kept in the tab's session storage (`qasa.sendOnce`), so a page loaded again after a lost
  answer (F5, an update of the page) still retries with the same key. They go on a definite answer, after the ten
  minutes, and when the person signs out.
- What remains, on purpose: the same document sent again more than ten minutes after a try whose answer was lost goes
  with a new key. If that first try did reach the server, it is booked a second time. The ten minutes are a choice
  between two mistakes: held longer, the key would turn a genuine second document (the same customer paying the same
  amount again that afternoon) into a silent replay of the first, answered as made and never booked. Whoever retries
  that late checks the list first. Closing the tab or the app also drops the keys (session storage is the tab's);
  the till's own sales do not depend on this: they wait in the outbox with their key until the server has them.

- The key is written in the same transaction as the document, so a power cut keeps both or neither.
- The same key again answers with the document made the first time (header `x-qasa-idempotent-replay: 1`) and makes
  nothing, also when two requests with it arrive at once.
- A key belongs to the company books it was used in and to the user who sent it. The same key from another user, for
  another route or with another body is refused (`idempotency_key_reused`, 409). A malformed key is refused before
  anything is made.
- A request that was refused (a rule, stock) keeps no key: once the cause is fixed, the same key books it, once.
- Keys are kept 90 days (at least 30 were asked for), then cleared a few at a time.
- What a PC keeps also names the company books it was made for (`x-qasa-books`, from `GET /api/outbox/books`); other
  books (the server PC opened another company, or started over) refuse it with `other_books`.

Schema 12 adds `idempotency_keys` and `pos_offline_sales` in the block `V12_OUTBOX` (`packages/server/src/db.ts`).

## The outbox on the PC

`apps/desktop/src/outbox.ts`, kept by the Windows app's main process, one list per office server (by its pinned
certificate):

- encrypted at rest with the app's own secret key (AES-256-GCM, the key protected by Windows for this user, as
  `secrets.ts` does for other secrets);
- written durably: a new file is written and flushed to the disk, then renamed over the old one. A cut while writing
  leaves the last complete list; a newer complete copy not yet renamed is taken at the next start. A file that can't be
  read is kept aside, never written over, and the app says so;
- at most 5000 entries; each sale or receipt at most 256 KB.

The app window (`apps/web/src/industry/outbox.ts`) sends what waits, oldest first, with the same key, as the person who
made it (another person's entries wait until they sign in on that PC). While the server can't be reached it tries
again after 2 s, 5 s, 10 s, 30 s, 1 min, 2 min, then every 5 minutes. A refusal that isn't about the link (validation,
stock, a closed shift, other books) stays in the list marked for a person, and the next ones go on. A server error
(5xx) is tried again, and after 8 tries waits for a person. Nothing is dropped silently.

The bar at the top says "Offline — N waiting to send" while the server can't be reached, "Sending…" while what waited
goes, and how many the server refused. **Waiting to send** (`#/outbox`) lists them: everyone sees their own and can
send again; an admin sees everyone's on that PC and can discard one after a confirmation. The discard is written to
the company's audit log on the office server first (`POST /api/outbox/discarded`, admins only), with what it held and
why, and only then removed from the PC, so discarding needs the server.

## The offline till: the rules

- **Cash sales go on** (dinars, and dollar notes on a dinar sale). The till sells from what it last had from the server
  in this window's memory (never on disk): items, prices, units, barcodes, categories, the stock last known, customers,
  the offers and the till's rules as last known, and the open shift. (2.0: the till takes cash, credit and gift
  vouchers only; card and wallet payments are switched off in the app, see tills.md.)
- **Online only, because the server must check them**: a sale on a customer's account (credit: the live credit-limit
  check, `pos_offline_on_account`), paying with loyalty points (`pos_offline_loyalty`) or with a gift voucher (its
  balance, `pos_offline_voucher`), selling a gift voucher, and any sale that needs a supervisor's approval (a discount
  beyond the limit, a typed price: `pos_offline_supervisor`; a PIN is never checked on the cashier's PC). The till
  hides these or holds the basket until the server answers, and the server refuses them from a till that was offline.
- **A batch put on hold meanwhile** (2.1): the kept sale waits with that reason and is booked once a supervisor approves it.
  **A controlled medicine** is not asked about while the till is cut off, and no patient's name is ever kept on the till: the
  line shows as Missing in the pharmacy log until it is recorded there.
- **Dinar rounding** is applied by the rule the till last had from the server; the server works it out again when the
  sale arrives.
- **Stock** is checked against the stock last known, less what was sold offline since. A sale beyond it is not
  blocked; the till says which items are short, and the office server checks it when the sale arrives. If it refuses,
  the sale stays in the list for a person (fix the stock, then Send now; or discard it and record it by hand).
- **The receipt** carries a temporary reference per register, `OFF-<register>-0001` (letters and digits of the
  register's name, any script; the count is kept on the PC and never reused). The sale gets its invoice number when it
  is booked; the invoice keeps the reference, and the invoice search finds it by either.
- **The date** is the till's date when it was sold, never before the shift was opened and never after the server's
  today.
- **The till's rules** (2.0: the dinar rounding, what needs a supervisor) are kept with the rest of what the till last
  had from the server. The cash is rounded by one shared function (`cashToTake`, core) at the till and on the server, so
  a kept sale is booked for exactly the cash that was taken (never rounded down to nothing).
- **A supervisor's approval needs the server.** A basket that needs one (a price below the list, a discount over the
  limit) is held until the link is back. A kept sale below today's list price is taken without a supervisor only when
  its price was the item's list price at some time between the shift's opening and the sale (the till's cached price:
  `item_price_history`), and is written to the audit log for review (`offline_price_review`); a sale stamped before
  its shift opened or in the future gets no allowance. Anything lower is refused (`pos_offline_supervisor`) and waits
  in **Waiting to send** with the reason: a supervisor types their PIN there for that receipt ("Supervisor's
  approval") and the sale is sent again as it was kept (audit: `offline_sale_accepted`, with both names), or an admin
  discards it.
- **Also online only**: opening and closing a shift, returns and exchanges, opening the drawer with no sale (it is
  written to the audit log first), batch picking by hand (the server picks by expiry when the
  sale arrives), the controlled-medicine prompt (afterwards from the pharmacy log). A shift can't be closed while sales
  of it still wait on that PC, so the expected cash is right.
- Receipt vouchers (new ones) are kept the same way; payment vouchers and other documents stay online only.
- While this person has sales waiting, new sales go behind them, so they reach the books in the order they were made.

## Limits

- The window's page comes from the office server. The till keeps working while the app stays open; a PC restarted
  while the server can't be reached shows the existing "office server doesn't answer" dialog (now with the number of
  sales and receipts kept safe on the PC) and sends them once it connects.
- A sale sent after its shift was closed on the server (an admin closed it from another PC) is refused and waits for a
  person.
