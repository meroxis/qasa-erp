# Tills (2.0, supermarkets)

- **Named tills** (`packages/server/src/pos-tills.ts`, table `pos_tills`, migration 17): a name, the safe and warehouse its
  shifts use, whether the cash drawer opens on a cash sale, whether it has a customer screen. Each PC picks its till once
  (localStorage `qasa.pos.till`); `GET /api/pos/current?tillId=` answers that till's shift only. One active till on every
  plan; more need `multiTill` (Starter, Pro, Business). Registers typed by name keep working as before.
- **Held baskets** (`apps/web/src/industry/till.ts`): kept on the PC per shift (up to 20), so they survive a reload and
  work offline; resumed only on the same shift, warned about and cleared when it closes. Prices are re-read from the
  till's item list on resume.
- **How a sale is paid (2.0)**: cash (dinars, and dollar notes on a dinar sale), on the customer's account (credit) and
  gift vouchers, nothing else. Card and wallet payments (card, FIB, ZainCash, Qi) are switched off in the app by one
  flag, `TILL_CARD_PAYMENTS` in `packages/core/src/till-payments.ts` (the owner's decision for 2.0): no screen sets their
  accounts or offers them. The server's code, accounts and tests for them stay, so turning the flag on later needs no
  migration. A sale may still be split (cash with a part on account, a voucher with cash for the rest).
- **Gift vouchers** (`packages/server/src/gift-vouchers.ts`): sold at the till for cash into the shift's drawer (a receipt
  posted at once: Dr the shift's safe / Cr 263 "Gift vouchers sold", a liability, or the account the company chose);
  paid with later, all at once or in parts, as part of the sale. Dinars only; a code without 0/O or 1/I/L. A cancelled
  sale gives the voucher back what it took; an admin may cancel an unused voucher and writes off the ones past their
  date. Cancelling pays the customer back out of a safe: one sold at a till out of the safe it was paid into (its
  receipt is reversed), one a refund made out of a safe the admin names (`gv_cancel_safe_required` without one). A shift
  open on that safe counts the money going out: the selling shift while it is open (the voucher leaves its voucher
  cash), else the newest shift open on the safe (its "other cash"). The day close and the phone's day close count them apart from cash (a phone app that
  has no word for them gets them under points: `pro/src/phone/owner-routes.ts`).
- **Dinar rounding** (`packages/core/src/cash-rounding.ts`, Settings → Tills and till rules): the cash part of a dinar
  sale to 250, 500 or 1,000 dinars, to the nearest, up or down. Only the cash part; the difference is booked to the
  company's rounding account with the sale (`pos_sales.rounding`) and printed on the receipt. The server works it out;
  the till only previews it.
- **Cashiers without the role after an update (2.0.3)** (`packages/server/src/till-role.ts`): since 1.5.2 the till needs the
  Point of sale role, which no update gives. An admin is shown, once, the active users who sell without it and worked at
  the till within the 30 days before the newest shift, and gives it with one press (`GET`/`POST /api/users/till-role`,
  the same change and log line as in Users). Not asked about: anyone an admin saved in Users since they last sold, or left
  without it here (setting `till_role_left`, so it holds on every PC).
- **Supervisor approvals** (`packages/server/src/till-rules.ts`, `till-settings.ts`): the rules say which actions need a
  supervisor (deleting a line, voiding the basket, a changed price, a discount beyond the limit, opening the drawer
  with no sale, a refund, a credit sale over the customer's limit, seeing a blind shift's figures). A supervisor has a PIN of their own, 6 to 8
  digits, kept as a password is; an approval is for one action at one shift, used once within two minutes, and written
  to the audit log with every PIN that failed. It is held to the very thing approved (`till_approvals`): a refund's
  invoice and lines, a price's item, unit and currency, a discount's basket (never a larger share of a smaller one),
  a customer and amount on account, a dollar rate. Five wrong PINs from one cashier within fifteen minutes of the
  first lock that cashier's approvals for fifteen minutes (a right PIN starts the count again; with sign-in off the
  count is the till's); fifteen in a day from a signed-in cashier lock them until the next day; twenty from everyone
  in ten minutes lock every till's for ten. An admin lifts the locks in Settings (`POST /api/pos/pin-unlock`, in the
  audit log). A refund made on the invoice screens (a return or a cancel there) asks for the supervisor's PIN on that
  screen (`POST /api/refund-approvals`: no shift). Approvals need the server.
- **Returns at the till**: paid back as the sale was paid (`packages/server/src/returns.ts`): from the drawer at most
  what came into it in cash for that sale, less what earlier returns paid out; the part a gift voucher paid goes back
  onto a voucher, the part put on the customer's account comes back as credit, points as points. Rounding comes back
  in proportion. With separate duties on, voiding a till sale or paying one back takes an approver who did not ring
  it up. A clothes shop's exchange is such a return and a new sale in one step (`clothing.ts`).
- **What a shift expects in its drawer** (`pos.ts` `shiftView`): its opening cash, its cash sales (dollar notes as
  notes), the vouchers it sold, less the cash returns it paid (`pos_shift_refunds`: the till's own return names its
  shift, any other cash return belongs to the newest shift open on that safe), and the other cash that moved on its
  safe while it was open (invoice-screen cash sales and their cancels, a return no shift paid that was cancelled, a
  voucher paid back). A closed shift keeps what it was closed with, so nothing may move its money afterwards: a cash
  till sale of a closed shift is not cancelled (`pos_sale_shift_closed`: return it instead), and a cash return a closed
  shift paid is not cancelled either (`pos_return_shift_closed`: sell again instead). Cancelling a return while its
  shift is open puts the money back in that shift, and needs the supervisor a refund needs (for that very return).
  `till-cash-ledger.test.ts` plays random days at three tills on two safes and checks after every step that what the
  shifts expect is what the ledger moved on their safes (fixed seeds; `QASA_CASH_SEEDS=150` for more).
- **Dollar notes on a dinar sale** (`usdCash: { amount, rateX100 }`, `pos_sales.usd_cash/usd_rate_x100`): the books keep the
  sale in dinars; the shift expects those dollars in the drawer instead of their dinars (`usdTaken` on the shift, the X/Z
  report and the day close). The rate is held to the day's (`referenceRate`: today's on the rate board, else the
  company's), as a dollar sale's own rate is: within 3% it passes, to 15% a supervisor approves that very rate, beyond
  it is refused; the till shows the day's rate and checks before it sends or keeps a sale. A sale a cut-off till kept
  is held to two rates: the one of the day it was sold (the board's on that day or the latest before it, `rateOn`) and
  today's; within 3% of both it is taken, anything else (however far) waits for a supervisor to approve that very
  receipt (`offline_sale`, in Waiting to send), so naming an old day buys no better rate and no kept sale is refused
  for good. The dollars may pass what is
  due by less than a 100-dollar note (change in dinars). The accountant may record the exchange.
- **Cash drawer** (`apps/desktop/src/till-desktop.ts`): ESC p 0 25 250 sent RAW through winspool to the receipt printer
  chosen in Settings → Printers, by a fixed PowerShell script with the printer name in its environment. The script's C#
  is compiled once for each run of the app into a helper file in a folder made for that run (loaded only while its
  SHA-256 is the one taken when it was compiled; removed on quit); if the helper cannot be made or run, the kick
  compiles in memory, as before. A PC whose Windows policy blocks PowerShell answers `blocked`, and the till says so.
  Opened after a cash sale when the till says so, and by "Open drawer", which is written to the audit log first
  (`POST /api/pos/shifts/:id/drawer`, counted as "opened with no sale" by till).
- **Customer screen** (`#/customer-display`, `pages/CustomerDisplay.tsx`): a second window of the app's page fed by a
  BroadcastChannel; in the Windows app full screen on the second display, without a bridge. It can be closed from the
  till and from Settings; when its screen is unplugged the window is hidden (never moved over the till) and comes back
  when a second screen is there again (`customerScreenPlan`). A screen on another device (a tablet, a second PC) is
  paired to a till with a code from Settings and reads that till only (`till-rules.ts`, `pos_display_keys`).
- **Weighing scale** (`apps/web/src/pos/scale.ts`, `apps/desktop/src/serial-scale.ts`): an admin chooses the scale's
  serial port for this PC in Settings → Tills and till rules (kept per PC, `scale-port.json`); the app opens that port
  only and never writes to a device nobody chose. A weight is taken from whole lines only, when two readings in a row
  are stable and equal; a frame the scale marks unstable is not a weight, and a scale that does not settle in time
  says so.
- **Scale labels with the price**: prefixes (two digits starting with 2) set in Settings; such a label's five digits are
  dinars and the quantity is the price over the item's dinar price per kg (or g).
- **By till**: `GET /api/pos/tills/summary?from&to` (books keepers all, cashiers their own shifts); the till's opening
  screen shows today's.

## The simple till and the full till (2.0.0-beta.3)

A sale ends in one of two buttons: **Sale** (F9) and **Sale & print** (F10), which prints the receipt as soon as the
sale is made (a sale kept while the office is away prints too). F10 with no basket prints the last receipt again.

The till is **simple** unless the cashier chooses otherwise: the total, cash or credit, and the two buttons. The
customer comes when the sale is on credit; the discount (F8), the customer (F3), the cash handed over with its change,
a gift voucher and Hold are under **More**, and each stays on screen for that sale only. **More → All the tools on
screen** gives the full till, which keeps them in sight. The choice is this PC's own (`qasa.pos.prefs`, with touch mode
and the beep). No amounts are suggested for the cash handed over on either till.

The cash drawer opens on a cash sale unless the till was told it has none (Settings → Tills; a new till starts on
"opens on a cash sale", and a PC with no till set up opens it too). It opens through the receipt printer chosen in
Settings → Printers on that PC; where none is chosen nothing happens and nothing is said at every sale. A receipt or
label printer chosen for the first time prints without the print window (the box can be unticked).

## The tiles and the 3D pictures (2.0.x)

A tile (`PosTile` in `apps/web/src/pos/Tiles.tsx`) shows the item's picture or its first letters, its name, price and
stock, and on its corner how many of it this sale has already (`cartCounts` in `pos/shared.ts`, said to screen readers
too).

With **3D pictures** (Settings → Sales and point of sale, beside the big pictures, and More in the till; this PC only,
`qasa.pos.pictures3d`, on by default) the product stands in front of its tile, casts a shadow and leans towards the
mouse:

- `industry/picture-cut.ts` takes the plain white off, on the numbers of a small copy: what is almost white and joined
  to the picture's edges. White inside the product stays, and a white top or side the cut went into a little is made
  whole again. A picture whose edges are not one plain almost-white colour, a white product nobody could tell from the
  white behind it, and a pack the cut would tear (a medicine box or a milk pack with a white front: what is left lies in
  parts, or a straight side of it stops at a square corner and is open) is shown uncut, as a card. When in doubt it is a
  card. A picture with its own transparency keeps it, also when it is added in the app (`shrinkPicture` in
  `industry/ItemImage.tsx` saves it as WebP with its transparency; every place that shows an item's picture flat puts
  white behind it). The stored picture never changes. White goods photographed on pure white look best with a light grey
  line or shadow around them, or saved with a transparent background.
- A product too dark to be seen on a dark tile (`lostInTheDark`: most of its outline) stands before a lighter panel in
  the dark theme (`.pos-stand.cut.dark`, `--stand-back`).
- `industry/standing-pictures.ts` makes each picture once per visit, only for tiles on screen, one at a time and only
  when the browser is free, and keeps the last 240 by item, picture date and size. They are `data:` addresses: the app's
  security policy (`img-src 'self' data:`) shows no `blob:` ones, and it stays that way.
- `industry/till-pictures.ts` has the switch and the leaning: only with a mouse, only where motion is welcome
  (`prefers-reduced-motion`), and not when graphics acceleration is off.

Switched off, the pictures are flat, as they were.
