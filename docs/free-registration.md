# The Free plan's registration of the PC

After the free month, a company on the Free plan in the official Windows app registers its PC once at
my.qasaerp.com/free. It is free, takes one press with a Google account, and the app never goes online for it again.
Without it, past the deadline, the company is **view only**: read, print, export, back up, sign in, enter a licence,
register. Nothing is locked, hidden or deleted.

Code: `packages/server/src/free-registration.ts` (rules, protocol, routes), `free-registration-days.ts` (what the
books and the PC know about the days: the first one, the days of use, the latest day reached), `activation.ts` (the
sealed records of the PC), `app.ts` (`configureViewOnly`, `VIEW_ONLY_ALLOWED`), `apps/desktop/src/companies.ts`
(`viewOnlyReason`), `apps/web/src/industry/FreeRegistration.tsx` (the card on the Plans page and the bar).

## Who is asked

Only strict mode (the official app), only while the plan is Free (not in the free month, not on a paid plan), and not
a PC on which the portal activated a licence key, one that has ended since included (a known customer): the PC holds
the activation token that names it and the key, or a 0.1.8 key inside its 30 days of grace (nothing is asked while that
grace counts, but its days of use are counted like any Free PC's, and the grace itself ends after 30 days of use and 3
to spare: a clock kept before its last day neither stretches it nor hides a day). A key that is only stored
exempts nobody: never activated on this PC, activated on another PC, its seat freed, or revoked, the PC is asked like
any Free one (else one key passed around would spare every PC it is pasted into). Tests, the website demo, servers run
from the source code and phones are never asked.

| Installation | Last day without a registration | The notice |
|---|---|---|
| Already had books when this version first started | 30 days after that first start | Every day, from the first one |
| New | The last day of its free month; 30 days from the first start when the month was never started | The last 20 days |

A free month started later is never cut short. The notice is one bar, closable for the day (it is back the next day).

The admin also gets the notice as a window (`freeRegistrationPopup`, `FreeRegistrationPopup`): once, the first time the
PC shows the notice, and once a day on the last 3 days, the last day included. It opens as a page opens and never over a
page in use, never on the till or the Plans page, and only after the other windows of the app's start (What's new after
an update, the first question, the welcome tour) are closed. "Register with Google" in it opens the Plans page, whose
card then starts by itself. It counts as shown when somebody closes it, and only its buttons and Esc close it. The bar
stays whatever is pressed. View only and an open till shift have their bar only.

## The first day, and why deleting records gives no new days

The first day is kept in three places, and the earliest one counts:

1. the company file's setting `free_registration_from`, sealed for this PC;
2. this PC's own record, `trial-used.json` in the app's folder, in `%LOCALAPPDATA%\Qasa ERP` and in
   `%PROGRAMDATA%\Qasa ERP` (a copy missing from one is written again from the others). The third is the PC's, not a
   Windows user's: another Windows user, and the app started on a new data folder, find it, with the free month used
   and the registration too. It is shared, so it is only ever evidence, with the limits below: an entry there that
   reads and is sealed for this PC counts, and anything else (a damaged file, another PC's, a link, a file larger than
   64 KB, a file of another Windows user that can't be written, in which case each user keeps one of their own beside
   it) is as if missing;
3. **the books themselves**: an entry in the company file's log (`audit_log`, entity `free_registration`, action
   `first_day`, with the day, whether there were books, the first 8 characters of the PC's hashed id and the app's
   version).

**What the shared folder can and can't do.** Every Windows user of the PC can put files there, and the seal can be made
by any program on the PC, so a record there may be another user's honest one or a forged one. It is asked only where
the company, its books and this Windows user's own two folders have no record of their own:

- it says that the free month was used on this PC, and nothing else about it: a month another Windows user started runs
  for that user and for the books it was started on, not for anyone else, so nothing put there or removed from there
  can start or end one (`ownMarkerHas` in `activation.ts`);
- it never moves a first day already noted;
- a company that already has books starts its 30 days today, with the notice from the first day: a shop that updates in
  March is not view only at once because another Windows user of the PC tried Qasa in January;
- new, empty books get no second free month, and take the PC's first day, moved where needed so that at least 7 days of
  notice are left (`SHARED_NOTICE_DAYS`). That is settled once for this Windows user: their own record then holds the
  day, marked as taken over from there (`<day>|new|shared`), so more new books, a restart or the shared folder emptied
  give no new first day;
- a record marked that way says nothing about books that were there before, and moves no first day a company already
  has. A new Windows account opens an empty company
  first and restores the shop's backup after: those books start their 30 days on that day, which then takes the place
  of the marked record, so it happens once;
- without the compiled module its seals can't be checked, and for a company with books it is then not asked at all.

A registration there is signed by the portal and counts as it does anywhere.

The books' own entry is what holds when the first two are deleted. The log takes new entries only: the database itself refuses
to change or delete one (the triggers `audit_no_update` and `audit_no_delete`), so no screen, no route, no import and
no restore of settings can remove it, and a person who opens the file with a database tool meets the same refusal.
So the marker files deleted, the company file's settings deleted, both, a reinstall, the company copied to a new
folder or another Windows user, a backup restored, another PC: the books still say when a version that asks first
ran on them, and that day counts. The PC's own records are then written again from it.

**Why this is sound for a shop that updates late.** Only a version that asks writes such an entry. 2.0.2 and earlier
write none, so books of any age that come from 2.0.2, whenever the shop updates, hold none and get the full 30 days
with the notice from the first day. Old books are never evidence; only this entry is. (Dates of records would not do:
a shop that used 2.0.2 for months after this version came out has records after `FREE_REGISTRATION_SINCE` too.)

**What entries added by hand can do.** Entries can be added with a database tool (never changed or removed). The
earliest first day, the highest count of days and the earliest doubt about the clock count, so an added entry can
only bring the deadline nearer.

**Books that came from a registered PC.** When the company file holds a registration the portal signed for another
PC (the shop registered its old PC, then bought a new one, or Windows was installed again), the new PC is not
registered (a registration counts on its own PC only), and what that registered PC wrote in the log does not count
for it: it has its own 30 days from its first start with these books, with the notice from the first day, once. Every
other PC's entries count, its own and any PC's before it, so a registration of some other PC put into the company
file gives books that were already used nothing, and changing the PC's id again and again starts no new days.
Books without such a registration keep their first day wherever they are opened.

**The free month is in the books too.** Starting it writes an entry in the same log (`trial`, `start`, with its first
and last day). In the official app the earliest such entry counts whatever the settings and this PC's records say:
with the trial's setting, its seal, the latest time seen and the marker files all deleted, the month is still known
and can't be started again. A running month is never cut short by it (its own entry is its own start).

A restored backup made before the first start of a version that asks holds no entry, as a company file from 2.0.2
does; there the settings and this Windows user's own files (1 and 2) still say the day (what only the shared folder
holds does not count against books, see above).

## Today: the latest day known to have been reached

Setting the clock back does not hold the deadline off. "Today" is the latest of:

- the PC's clock;
- the latest time this PC saw while a version that asks ran (sealed in the setting `free_registration_use`);
- the time of the latest entry the books' log took since such a version first ran on them (what older versions wrote
  says nothing: a clock that was wrong for a day years ago holds nobody to it);
- the portal's signed time, when it was ahead of the clock (the usage ping's answer, signed for that one request:
  `X-Qasa-Time`; a plain `Date` header or an answer played back counts for nothing).

**Days of use are counted without trusting the date.** A day of use is counted when the date is later than the last
one counted, or when the app has run for 25 hours since (a counter of the process that only goes forward, whatever
the clock is set to; written every minute and when the app closes, so closing it often loses nothing; not fewer than
25 hours, because a PC that is never switched off runs 24 hours on every date and would be counted twice a day). A date that went back by more than a day is counted from there on. Each day is an entry in the
books' log (`use_day`) and in the sealed setting, the higher count counting. With a right clock the count never runs
ahead of the calendar (a PC that is never switched off counts one a day; a PC that wakes with an old date every
morning until Windows sets the time counts one a day). When the count passes the days from the first one to the
deadline, with 3 to spare (`FREE_REGISTRATION_USE_SLACK_DAYS`), the count decides whatever the date says, and before
the date and an open till shift are looked at: a clock set to the same day every morning, to the morning after the
deadline with a shift kept open, or kept before the day this version came out, uses its days up like any other. While
the count will run out before the deadline's date (a clock that was wrong for a while counted days the calendar did
not), the notice says the days of use left instead of the date (`useDaysLeft`).
Nothing is counted on a registered PC, on a PC with an activated licence, or outside the official app.

**A clock that was once wrongly far ahead never makes a company view only at once.** Then the records are ahead of
a clock that is right, which looks the same as a clock set back. So: the screen says the PC's date looks wrong, what
to do, and how many days of use are left (`FREE_REGISTRATION_CLOCK_GRACE_DAYS`, 7); nothing is restricted meanwhile.
It is put right by either of:

- the portal's signed time agreeing with the PC's clock (the daily usage ping does this by itself when the PC is
  online): the records start again from now, for good;
- registering the PC, which is free and also works without internet.

After those 7 days of use the day the books saw counts, and the company is view only until the PC is registered. The
day of use on which the doubt began is an entry in the books' log (`clock_doubt`), so deleting a setting or
restarting does not begin the 7 days again.

A clock behind the first day itself, or behind `FREE_REGISTRATION_SINCE` in `activation.ts` (set it to the release
day of the first version that asks, never later) with no first day noted, tells no day at all. It warns with the
days of use left by the count above, and no first day is ever noted under it: an old PC that starts Qasa before
Windows set the time is not view only the moment its clock is right, and its first day is never moved to that old
date.

## Fail safe

These win over everything above:

- **A paid plan and a running free month are never interrupted**, whatever the clock and the records say, and no day
  is counted against a PC with an activated licence.
- **A till shift open when the time runs out** keeps the company working until it is closed: for 24 hours after the
  deadline at most, by the clock and as running time of the app (a clock set to the same hour every morning does not
  hold the second back; removing the sealed count ends it), or for one more day of use when it was the count of days
  or the clock's 7 days that ran out. Once the count of days is passed outright, a shift holds nothing;
  after that the shift can still be closed (`POST /api/pos/shifts/:id/close` is in `VIEW_ONLY_ALLOWED`). A sale is
  refused as a whole or booked as a whole, never half.
- **View only is never a lock**: viewing, printing, export, backup, sign-in, entering a licence key and registering
  always work. Nothing is hidden or deleted.
- **A PC whose Windows id can't be read, a missing compiled module and a portal that is down only warn**, for good,
  where nothing knows a PC: neither the books (no official build ever told a PC on them) nor this PC's own records
  (no first day of any PC in `trial-used.json`). That is a new PC. So does anything that
  can't be read at the moment a change is made.
- **A PC that was told before and can't be told now** (the books' log holds a first day, or this PC's records hold one,
  so an official build did tell a PC here; now `qasa_licence.node` is gone from the installation or Windows gives no id) is not asked to do the
  impossible at once: 7 days of use with a notice that says what to do (close and open Qasa; else install it again,
  which brings the module back, and register), counted from an entry in the log (`pc_doubt`) so that restarting gives
  no second 7. (A registered PC that is told again closes that time with `pc_told`, so the same thing months later
  has its own 7 days; a PC that is not registered gets no new ones by putting the module back and taking it away.) After them the first day the books show and the days of use counted in them decide as for any PC. A
  paid plan and a running free month are not touched, an open till shift goes on as above, and nothing is locked.
  It can't register until it can be told: a registration names its PC. In an official build the id comes from the
  compiled module alone, which reads it through the Windows API: no other program is started and nothing is taken
  from the environment the app was launched with.

## Calls that could get around view only

Every server on a company is built by `buildApp`, whose first hook refuses every request that changes records unless
its route is in `VIEW_ONLY_ALLOWED`: this PC's own server, the office network's (which Qasa Relay also reaches), the
phones' and the website API's (the Pro module builds each of them with `buildApp`). So the Pro routes, imports, the
second company and an office PC that connects to this one all meet it. Nothing posts on a timer (the timers back up,
check the plan and send webhooks). The Windows app turns strict mode on with a fixed `strict: true`; no environment
variable or file switches it off, `QASA_NATIVE_LICENCE` is always set by the app itself, and the sample data exists
only in the website's demo and the source-run server. Nothing was found open. Tests: `view-only.test.ts` (server and
Pro: every route of every method, one by one), `pro/src/phone/phone-view-only.test.ts` (a paired phone),
`free-registration-hardening.test.ts` (each attack and each fail-safe case, with the ones an independent tester ran), `apps/desktop/src/free-registration.test.ts`
(strict mode is fixed).

## Wire protocol 1 (the app's side)

1. `POST /api/plan/free-registration/start` (admin): the app makes a secret, 32 random bytes as base64url without
   padding, and keeps it in the server process's memory only (never stored, logged or sent to the page). It answers
   with the address to open, `https://my.qasaerp.com/free?r=<rid>`, where `rid` is the lowercase hex SHA-256 of
   `"qasa-free|" + secret`, and the check code: the first 8 hex characters of `rid` in capitals, shown as `ABCD-1234`.
   The page opens the address through the app's allowed links (`external-links.ts`).
2. `POST /api/plan/free-registration/claim` (admin), asked by the waiting card about every 3 seconds: at most one call
   to the portal each time, `POST https://my.qasaerp.com/api/v1/free/claim` with
   `{"secret": s, "machine": m, "app": "<version>"}`; `m` is the hashed machine id activation sends. Answers read:
   `200 {"registration": "QREG1.…"}`, `202` waiting (asked again after its `Retry-After` seconds, never sooner than 3
   seconds and a minute at most, so the portal can slow the waiting PCs down), `410` expired, `409 {"error": "pc_limit" | "used"}`, `429` (the
   `Retry-After` seconds, else a minute). Anything else counts as a failure: the next call waits twice as long, up to a
   minute. After 30 minutes (as long as the portal keeps the request), or when the card closes (`…/cancel`), the
   secret is forgotten.
3. The document: `QREG1.<payload base64url>.<Ed25519 signature base64url>`, payload exactly
   `{"v":1,"id":"QF-<year>-<6+ digits>","m":m,"issued":"YYYY-MM-DD"}`. It is checked offline with the public keys
   already in the app (official builds also in the compiled module), must name this PC, and must have exactly these
   fields. A licence key, an activation token or any other signed document is never one, nor the other way round.
4. Without internet: `GET /api/plan/free-registration` gives an admin this PC's code `m`, its check code (the first 8
   hex characters, in capitals, of SHA-256 of `"qasa-free-pc|" + m`) and the address for a phone,
   `https://my.qasaerp.com/free#m=<m>&c=<check>` (after the `#`, so no server is sent it), shown as a QR code. The
   registration text the website then shows is pasted, or opened from a file (plain text that holds the `QREG1.…`
   text), into `POST /api/plan/free-registration/document`.

## Where the registration is kept

It belongs to the PC: `free-registration.json` in the app's folder, in `%LOCALAPPDATA%\Qasa ERP` and in
`%PROGRAMDATA%\Qasa ERP` (keyed by the hashed machine id; the last one is what another Windows user of the PC
finds), and the open company file's setting `free_registration`. Whichever holds a valid one for this PC
counts, and the others get a copy. On another PC it counts for nothing: the document names its PC, the files are
keyed by the PC's hashed id, and every one of the three is checked against this PC's id each time. A registration, a
marker file or a company file copied from another PC gives nothing (`free-registration-hardening.test.ts`).

## What is sent

To my.qasaerp.com, only while the person registers: the secret, the hashed machine id and the app version. The name
and email are the account's on the website; the app never sees them. The first day, the days of use and the doubt
about the clock are written to the company file's own log and settings and are sent nowhere. The anonymous usage ping is not linked to any of
this. See `docs/store-compliance.md`.
