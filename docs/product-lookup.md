# Product pictures: from the barcode, and by name

Two ways to a picture that somebody else made free to use, each with a switch of its own, both off until an admin
switches them on: by the **barcode** (this part and the next four) and, since 2.0.3, by **name** ("Search by name in the
free picture libraries" below). The window that goes through the items without a picture uses both ("Items without a
picture").

## By the barcode

When an item is added by its barcode, Qasa ERP can look for its picture and name in the open product databases:
[Open Food Facts](https://world.openfoodfacts.org) and its sister projects Open Beauty Facts, Open Products Facts
and Open Pet Food Facts. It is free, needs no account, and is **off until an admin switches it on**. On every plan.

## What is sent, and to whom

- **When:** an item is added by its barcode; "Find a picture" is pressed; an item is shown in the window "Items without a
  picture" (the first one as soon as the window opens, then each next one, scanned or not); and for every item without a
  picture when an admin starts "Find them all automatically". The setting says so in the same words.
- **Only the barcode number.** Not the company's name, not a user, not a price, a quantity or anything about
  customers. The request names the app ("QasaERP", its version, and Meroxis' contact address), as the databases ask of
  every program that reads them.
- **Only a number that can be a manufacturer's barcode.** Never sent: a scale's label and every
  number in the ranges kept for use inside a shop (EAN-13 starting with 2, 02 or 04, which is where the app numbers
  its own variants), anything shorter than 8 digits, anything with letters, and a code whose check digit is wrong.
  The number is all there is to judge by: a number the shop made up itself, 8, 12, 13 or 14 digits long, is sent when
  it is outside those ranges and its check digit happens to fit (about one in ten). The setting says that too.
- **Only to those four databases**, over https: `world.openfoodfacts.org`, `world.openbeautyfacts.org`,
  `world.openproductsfacts.org`, `world.openpetfoodfacts.org`, and their picture hosts (`images.…`). A redirect
  anywhere else is refused.
- **Only the office's own server asks.** The pages of the app, the till and the phone app talk to nobody but the
  office; a phone sends the barcode to its office through the encrypted phone link, and the office asks.
- Like any web request, the database sees the internet address the request comes from.

## What comes back, and what is kept

- Name suggestions (Arabic, English, Kurdish when the database has them, and the size) and the front picture of the
  product. A name is filled in only when its button is pressed; the picture is used unless the person unticks
  "Use this picture" or adds a photo or a file of their own.
- Nothing is saved for an item until the person saves the item. The answer itself is kept in the company's database
  for a while (a product for 30 days, a "not found" for 7) so the same barcode is not asked about twice.
- A picture saved from a database keeps where it came from (the credit of a picture found by name is under "Search by
  name in the free picture libraries"). Wherever such a picture is shown to people outside the
  shop (the price checker's screen, a printed document that shows item pictures) the credit
  "Images: Open Food Facts contributors, CC BY-SA" is shown, as the pictures' licence asks. The data is under the Open
  Database License, the pictures under Creative Commons Attribution-ShareAlike; pictures of packaging may show
  trademarks that belong to their owners. Replacing the picture with the shop's own photo removes the credit.

## Turning it on and off

- **Settings → Sales and point of sale → Product pictures and names from the barcode** (an admin).
- The first time an admin adds an item with a manufacturer's barcode, the form asks once, in plain words; "Not now"
  leaves it off and the question does not come back.
- Off, or without internet, everything works as before: the form never waits for the lookup, and the picture is
  added by hand ("Take a photo" on a phone or tablet, "Choose a file", "Remove").
- **Items → Items without a picture → Find them all automatically** (an admin, with the setting on) goes through the
  items that have a manufacturer's barcode and no picture, about six a minute, in the background. It can be stopped,
  and it never replaces a picture that is there. It asks by barcode only, never by name.
- **Find a picture** under the picture of one item (its page and its edit form; whoever may add items, with the setting
  on) asks about that one barcode when the button is pressed. What comes back is shown first and saved only with
  **Use this picture**, so a picture the shop chose is never replaced by itself.

## Limits the app keeps

The databases allow 15 product reads a minute from one internet address. The app asks at most 10 a minute, for each
company and for the whole office server (what one company is refused is not counted for the server), gives up on a
request after three seconds, takes a picture only when its bytes really are a JPEG, PNG or WebP that fits an item's
picture, and stops the search over every item when the databases do not answer three times in a row.

## Items without a picture (2.0.3)

**Items → Items without a picture (number)**, for whoever may add items, on every plan. The window has a scan box that
always has the focus, the list of items without a picture, and the item being done with the pictures found for it.

1. Scan the item (any barcode it has: its own, a unit's, a scale label, or type its code) or pick it from the list.
2. The pictures the open product databases have for its barcode are shown at once, one of them chosen.
3. **Use this picture** or Enter saves it and goes to the next item. Or **Choose a file**, **Take a photo** (on a phone or
   tablet), or **Skip**. Enter saves only a picture that has been on the screen for half a second, and a key held down
   saves nothing more: no picture is confirmed that nobody could see.

A scan works in every box of the window. A scanner types like a keyboard, so a barcode scanned into "Search the list" or
into the words of "Search by name" is told from typing by its speed, or by a number at the end of the text that is a
barcode: the scanned item opens, and nothing is sent to a library. After Enter in either box the cursor is in the scan
box again.

An item that has a picture already is shown with it, and only **Replace the picture** goes on. A barcode nobody has
offers **New item**. The number and the list come from the server a page at a time, active items only, and are quick with
100,000 items; a switched-off item that is scanned opens all the same, says that it is not counted, and changes no
number. The window works without internet and with both switches off: then the photo and the file are there.

An answer that comes late never lands on the next item: every picture found is kept on the server under a random
number for the item it was looked for, and is refused for any other. If someone else has given the item a picture
meanwhile, the app says so instead of replacing it.

## Search by name in the free picture libraries (2.0.3)

For goods without a manufacturer's barcode, and for the many the product databases do not have. **Settings → Sales and
point of sale → Search for item pictures by name** (an admin; off by default; it can also be switched on in the window).

### What is sent, and to whom

- **Only the words in the search box, and only when somebody presses "Search by name" or "More pictures".** The app puts
  the item's name there (the English one when there is one, because the libraries are mostly written in English) and the
  person can change it first. Letters and digits only, at most 80 characters; a number alone is never sent, and the
  server takes out every number of seven digits or more (a barcode, a phone number), also one stuck to a word, and any
  shorter one from four digits on that is the barcode of an item in this company. Not the company, a user, a price, a
  customer or anything else of the item.
- **"Search by name" asks [Wikimedia Commons](https://commons.wikimedia.org)** (`commons.wikimedia.org`, its pictures from
  `upload.wikimedia.org` and `thumb.wikimedia.org`). **"More pictures" asks [Openverse](https://openverse.org)**
  (`api.openverse.org`, its pictures through the same address, never from the site it points at). Over https only; a
  redirect anywhere else is refused.
- **Only the office's own server asks**, as with the barcode. The library sees the server's internet address, the words
  and the app's name with Meroxis' contact address, never the PC or the phone of the person who searches.

### Which pictures are shown

Only pictures whose own machine-readable licence fields say, all of them alike, **CC0, public domain or CC BY** (any
version). ShareAlike, NonCommercial, NoDerivatives, "fair use", GFDL, a missing or unknown licence, and fields that
contradict each other are left out.

On Commons the fields alone are not enough. For a photo of an old bottle or a painting they describe **the old object**
("Public domain"), while the photo itself may be CC BY-SA. So the app also asks which licence templates are on the file's
page, and shows it only when they bear the fields out: the layout template of CC BY, the one of CC0, or, for public
domain, one that says the maker of the file gave it away (`PD-self`, `PD-user`, `PD-author`) or that a United States
government office made it. A file that carries a ShareAlike, GFDL, Free Art or "attribution only" template as well, or one
for a photo of somebody else's work (`Art Photo`, `Licensed-PD…`), is left out, whatever else it says; an answer in which
the templates are not complete is not used at all. Some good pictures are lost to this, and that is the safe side. The
lists are in `picture-library.ts`.

Also left out are pictures with a person's or an emblem's own rights noted, pictures Openverse marks as not for
everybody, very small pictures, strips, and a CC BY picture whose author field names nobody.

The libraries do not promise that what a contributor wrote is right. The person looks at the picture before using it,
and "Replace the picture" is always there.

### The author's name

CC BY asks that the author and the licence are named wherever the picture is shown. So with a picture found by name the app
keeps the library, the licence, the page and the author, as the library gave them (a client can't write them), and
shows for example "Picture: Mer, CC BY 4.0 (Wikimedia Commons)":

- on the item's page and in the window, before and after it is saved;
- wherever the picture leaves the shop: the price checker's screen, a printed document that shows item pictures, and
  the website API (`imageCredit` and `imageSource` of an item, Pro: `pro/integrations/README.md`). **A shop's website must
  show `imageCredit` beside the picture.** The customer's screen at the till shows no item pictures.

CC0 and public-domain pictures need no name; none is shown outside the shop. The shop's own photo has no credit, and
replacing a picture with one removes it.

The author is kept in the picture's address, after a `#` (`…/File:Tea.jpg#author=Mer`, percent-encoded): no new column, so
the company file stays at schema 22. 2.0.2 opens such a file without trouble, but does not know these two libraries and
shows no credit for their pictures: an office that uses the search by name should update all its PCs.

### The libraries' rules, and how the app keeps them

Read on 26 December 2026.

| Rule | Where | In the app |
|---|---|---|
| A User-Agent with the app's name, version and a contact | [Wikimedia's User-Agent policy](https://foundation.wikimedia.org/wiki/Policy:Wikimedia_Foundation_User-Agent_Policy) | `QasaERP/<version> (info@qasaerp.com; https://qasaerp.com)` |
| Requests one after another; after an answer that took more than a second, 5 seconds of rest; wait when told "later" (`Retry-After`, else at least 5 seconds) | [API:Etiquette](https://www.mediawiki.org/wiki/API:Etiquette), [Robot policy](https://wikitech.wikimedia.org/wiki/Robot_policy) | One search at a time for the whole server, 5 seconds of rest after a slow one; at 429 or 503 the wait it names; at "too busy" up to four more tries, 5 to 10 seconds apart, a minute in all |
| At most 200 requests a minute with such a User-Agent | [Rate limits](https://www.mediawiki.org/wiki/Wikimedia_APIs/Rate_limits) | 10 searches a minute for a company, 20 for the server; what one company is refused is not counted for the server |
| Pictures: at most two at once, in the widths Commons keeps ready | [Robot policy](https://wikitech.wikimedia.org/wiki/Robot_policy), [Common thumbnail sizes](https://www.mediawiki.org/wiki/Common_thumbnail_sizes) | Two at once, 250 to 500 wide (a file that is itself narrower comes as it is, from `upload.wikimedia.org`); kept in memory for an hour, not fetched twice |
| The licence is in the file's own fields; name the author and the licence | [CommonsMetadata](https://www.mediawiki.org/wiki/Extension:CommonsMetadata), [Reusing content](https://commons.wikimedia.org/wiki/Commons:Reusing_content_outside_Wikimedia) | As above |
| Openverse: keep to its limits, no copying of the collection, name the authors, say plainly that the app uses Openverse and is not endorsed or certified by it | [Terms of service](https://docs.openverse.org/terms_of_service.html) | A search only when a person presses the button, one page of results; the sentence is in the window and in About & legal |
| Openverse without an account: a small number of searches a day for one internet address | [Throttling](https://docs.openverse.org/api/reference/authentication_and_throttling.html), the answer's own `x-ratelimit` headers | The window says how many are left; at none it says "try again tomorrow" and asks no more that day |

**The search of Commons is often busy.** It then answers "too busy", or takes half a minute (on 26 December 2026 more than
half of the searches made by hand did). The app keeps trying for up to a minute; after six seconds the
window says so, and "More pictures" (Openverse) can be pressed meanwhile or afterwards. The next item can be scanned at
any time: a late answer never lands on it.

**Openverse's daily number is small (about ten when this was written) and belongs to the internet address.** Many Iraqi
providers put many customers behind one address, and those share it. That is why Commons is asked first and Openverse only
on "More pictures". Its terms also allow it to charge for commercial or heavy use. Registering the app with Openverse
raises the number, but the key would have to be a secret on every shop's PC, so the app does not do it.

## For developers

- Items without a picture: `packages/server/src/item-pictures.ts` (`/api/item-pictures/missing`, `scan`, `look`, `search`,
  `found/:id`, `use`; "add items" permission, all through the office's server), reading the libraries' answers and their
  licences `packages/server/src/picture-library.ts`, the credit line and the names of the libraries
  `packages/core/src/product-lookup.ts`, where a picture came from `packages/server/src/media.ts`. Web:
  `apps/web/src/industry/MissingPictures.tsx` (the window), `picture-desk.ts` (what it does, without drawing) and
  `scan-burst.ts` (a scanner's keys told from a person's).
- The website demo talks to nobody: `apps/web/src/demo/sample-pictures.ts` draws made-up packets and bottles in place of
  found pictures, and says "Sample picture".
- Server: `packages/server/src/product-lookup.ts` (`POST /api/items/lookup`, the setting, the search over every
  item), schema 20 (`product_lookups`, `item_image_sources`), the barcode rule in `packages/core/src/product-lookup.ts`.
- Web: `apps/web/src/industry/ProductLookup.tsx`. Phone: `apps/mobile/src/item-lookup.ts` (phone app 1.2.0, with an
  office whose phone link offers `itemLookup`: the Pro module's `src/phone/staff-routes.ts`).
- Tests use recorded answers (`packages/server/src/fixtures/product-lookup` and `fixtures/item-pictures`): no test talks to
  the internet.
- The product databases' rules, as read in November 2026: https://openfoodfacts.github.io/openfoodfacts-server/api/ (the
  User-Agent, the rate limits, the licences) and https://world.openfoodfacts.org/terms-of-use (attribution).
