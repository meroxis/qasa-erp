# Restaurants and cafés (2.1)

Business type `restaurant`, plan feature `restaurant` (Starter, Pro and Business; never Free; the free month has it).
Server: `packages/server/src/restaurant.ts` (schema 23: `rs_areas`, `rs_tables`, `rs_orders`, `rs_order_lines`,
`rs_paid`, `rs_prints`, mirrored for MariaDB/MySQL). Pages: `apps/web/src/pages/Restaurant.tsx` (menu: Industry → Restaurant).

## The room

- **Areas and tables.** An admin makes the room once: a hall with its tables (1, 2, 3 …) and a family section (F1,
  F2 …) in one step, then renames, adds or switches off areas and tables in **Set up the room**. A table's name is
  unique in its area. An area or a table with an open order can't be switched off.
- **The floor** shows each area's tables: free, or with their order (what is left to pay, guests, minutes since it
  opened, dishes not sent to the kitchen yet, and a dashed border once the bill is printed). The side list has the open
  takeaway and delivery orders, also where there are no tables (a café that only sells to take away). Every PC reads it
  again every 10 seconds. **Closed today** under it lists the orders closed on the shop's own day
  (`GET /api/restaurant/orders?status=closed&from=&to=`: days on the office PC's clock), to open one and reopen it.
- **Without the plan** the page shows what it does and how to get it, with the orders still open below (reading needs no
  plan).

## Orders

- **One open order a table.** Opening a table that someone opened a moment ago goes to their order
  (`409 rs_table_busy` with its id). Takeaway and delivery orders have no table; a delivery has a phone and an address.
- **Dishes** are the company's items (real items: sold, counted and reported on as any item). Their price is the item's
  price in dinars when the dish is added (a dollar price at the company's rate, as the till reckons it). Each line may
  carry a note for the kitchen ("no onion"). An item on an open order can't be removed, nor its base unit changed; one
  switched off meanwhile leaves the menu and is still paid on the orders that have it.
- The menu is the items with a price. What has none (rice, meat, oil) is what the kitchen cooks with: it is not on the
  Restaurant page, the waiters' phones or the till's grid (at the till it is still found by its name or barcode).
- On the order screen, tapping the menu builds the new dishes on this PC; **Send to the kitchen** saves them and sends
  everything not sent yet (others' too). Leaving the screen saves them without sending.

## The kitchen

- **Tickets.** Sending gives the unsent lines the order's next ticket number (1, 2, 3 …), each line goes to its
  category's **station** (the kitchen, the grill or the drinks bar: **Kitchen settings** on the room page; a category
  not set goes to the kitchen), and each station's part prints on the printer chosen for that station's tickets in
  Settings → Printers (an 80 mm roll; it prints without the print window, as receipts do; the three rows show for a
  restaurant only). A ticket can be printed again. The station is kept on the line when it is sent.
- **A ticket waits until it is printed** (`rs_prints`, only while the kitchen works on paper). It is kept in the same
  transaction as the sending (or cancelling), and leaves once a PC says it went to the printer.
  - The PC that sends holds its tickets from the start and puts them in a queue that stays on the page whatever page is
    open (`industry/kitchen-queue.ts`, `KitchenQueue.tsx` in `App.tsx`). While the printer is busy the queue waits and
    tries again without a word. A ticket that failed stays on the page with **Print the ticket again** and **I told the
    kitchen**.
  - A hold lasts 2 minutes and is renewed every 40 seconds (15 minutes while the print window may be open, or a failed
    ticket waits for a person). `POST /api/restaurant/prints/claim` gives a free ticket to one PC in one conditional
    `UPDATE`, so two PCs never get the same one; a hold that ran out (the PC was switched off) is free again. A PC whose
    hold ran out is told so before it prints, and drops the ticket.
  - **Orders from phones** are held by nobody. An admin ticks **This PC prints the orders waiters send by phone** in
    Kitchen settings on a PC (off everywhere at first; several PCs may): that PC asks every 5 seconds while orders are open,
    every 15 otherwise, every minute while the kitchen works from its screen only. It also picks up tickets whose own PC
    never printed them. The answer to Send says who prints (`printing`: `pc`, `none`, `screen`), and the phone tells the
    waiter when nobody does (no chosen PC asked in the last minute).
  - A ticket that prints late prints as things stand: the table the guests are at now, what was cancelled crossed out,
    nothing at all once everything on it is cancelled, and never after an hour.
  - What remains: a PC that loses power after the paper came out and before it said so leaves a ticket that another PC
    prints once more (twice rather than never).
- **Paper or the screen only.** Kitchen settings: printed tickets (and the kitchen screen), or the kitchen screen only.
- **The kitchen screen** (Restaurant → Kitchen screen, `GET /api/restaurant/kitchen?station=`): a station's tickets (or
  all), the oldest first, read every 5 seconds, amber after 15 minutes and red after 25, a beep for a new one. **Ready**
  marks a station's part of a ticket ready; it moves to "made ready in the last half hour", where **Not yet** takes it
  back while nobody has taken it. A dish cancelled while it cooks stays on its ticket, crossed out; a ticket cancelled
  whole (its every dish, or the order) stays 5 minutes the same way, unless it had left the kitchen. Only the last 12
  hours are read (`rs_order_lines(sent_at)`): a kitchen that works on paper never marks anything ready.
- **Ready and served.** A table with dishes ready shows a bell; **Served what is ready** on the order (or the waiter's
  phone) takes the bell away.
- **A sent line is cooking**: it can't be changed or taken off. A supervisor (`posSupervise`, or an admin) cancels it,
  in part or whole, with a reason: the line is crossed out, counts for nothing, and the kitchen gets a cancel ticket.
  Cancelling a whole order gives a cancel ticket per station for everything sent and not cancelled before.

## Recipes

- **What a dish takes** (Restaurant → Recipes, `recipes.ts`): a dish is an item that keeps no stock of its own; its
  ingredients are items kept in stock, without batches, each in its own unit (250 g of lamb is 0.25 of a kg). A dish
  with a recipe, or sold once at its ingredients' cost, can't be switched to keep stock (a cancelled sale would bring
  back plates that never were in stock). An ingredient can't be removed, nor its base unit changed, while a recipe has it.
- **Selling a dish** (any sale: the till, an invoice, a restaurant order) takes its ingredients out of the sale's
  warehouse at their average cost, and that cost is the line's cost, so every profit report shows the plate's profit.
  A sale never waits for stock: what there is comes out, never below none; a count puts it right. An ingredient also
  sold on its own on the same sale comes out for those lines first, whatever their order.
- **A cancelled sale** gives each ingredient back at what it took (`invoice_recipe_moves`). A return of a dish gives
  nothing back: food that went out is not stock again.
- Whoever keeps the items (`stock`, or an admin) writes recipes; the cost columns show to those who see cost only.

## The bill and paying

- **The sum** is worked out by the server as the sale will be (`POST …/orders/:id/preview`, `previewPay`): the offers on
  now, the discount, the dinar rounding of the cash. The bill prints it and the pay window shows it. Paying sends exactly
  the lines shown and that sum (`expected`): a dish added meanwhile stays unpaid, and a sale that would book another sum
  (an offer began or ended) is refused with both sums (`rs_total_changed`), nothing booked.
- **The bill** prints what is left to pay on the receipt roll under the company's own header, shared evenly by the guests
  if asked (to the dinar: `rsEvenShares`). It is not a receipt. The table shows the bill was printed, never when printing
  failed. It is in the customer's language when the order's customer has one, else in the screen's; **Bill language** in
  the print window picks another for that bill (kept nowhere). Kitchen tickets are in the language of the PC that prints
  them.
- **Paying is the till's own sale** (`pos.ts sell`) on the cashier's open shift, in the same transaction as the order
  noting what it paid (`rs_paid`): the drawer, the receipt, discounts and credit over the limit (the till's own PIN
  window where its rules ask for a supervisor), the shift's expected cash and the books are the till's. Cash, or on the
  account of the customer chosen in Order details. A line is paid at the price it was ordered at: an item's price raised
  since asks for no supervisor.
- **Split by items:** "Pay a part" takes some lines and quantities (each guest what they had); the order stays open
  until nothing is left, then closes and frees the table. Lines not sent yet that are paid (a café's counter) go to the
  kitchen with the payment.
- **Safe to retry:** creating an order, adding dishes and paying are sent with an idempotency key; a payment whose answer
  was lost and is sent again is the same sale.
- **A cancelled sale** leaves its lines unpaid again; a supervisor reopens the closed order to take the money again.

## Who does what

| Action | Who |
|---|---|
| See the room and orders | everyone signed in (a user limited to branches: their warehouses' orders) |
| Open orders, add dishes, send to the kitchen, bill, move, join tables | `pos` or `sales` |
| Cancel a sent line, cancel an order the kitchen has something of, reopen | `posSupervise` (or admin) |
| Pay | `pos`, on their own open shift |
| The kitchen screen: Ready, Not yet; Served on an order | `pos` or `sales` (the screen is read by everyone signed in) |
| Kitchen settings (paper or screen, stations) | admin |
| Recipes | `stock` (or admin) |
| Set up the room | admin |

Moving to a free table is for any open order; joining two tables (the lines move to the other order, with the history of
a payment cancelled since) and cancelling with a reason are for open orders with nothing paid.

A cashier never reads what a dish cost (`cost-view.ts`), and one who closes blind gets no expected cash in the pay answer
and no sums on closed orders in the list.

## Waiters' phones (phone app 1.3)

An office of 2.1 offers `waiter` on the phone link to a restaurant or café only (Settings → Business type), to whoever
has `pos` or `sales`. The phone shows the tables (read every 10 seconds), opens a table's order (or a takeaway), adds
dishes with notes and sends them to the kitchen, changes or takes off what is not sent yet, and marks what is ready as
served. Paying, cancelling what the kitchen has, moving and joining tables, and delivery orders stay at the till. The
phone link lets through only those routes and those keys (`pro/src/phone/staff-routes.ts`); creating an order and
adding dishes carry a key, so an answer lost and sent again is made once: the very same dishes go again with the same key,
and what is picked after that goes with its own (`putPicks` in `apps/mobile/src/staff/waiter.ts`). Leaving a table puts
its picked dishes on the order without sending them, as on the PC. When the link is lost they stay on the phone, for the
table's next opening, only while the app stays open (they are in memory and in no file): closing the app or unpairing the
phone drops them. The kitchen's tickets for a phone's order print on the PC an admin chose (see The kitchen).

## Not in 2.1 (ideas for later)

A table plan drawn to the room's shape, waste recorded for a dish cancelled after it was cooked, and recipes inside
recipes (a sauce made in the kitchen and used in several dishes).
