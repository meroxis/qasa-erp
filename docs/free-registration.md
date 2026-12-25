# The Free plan's registration of the PC

After the free month, a company on the Free plan in the official Windows app registers its PC once at
my.qasaerp.com/free. It is free, takes one press with a Google account, and the app never goes online for it again.
Without it, past the deadline, the company is **view only**: read, print, export, back up, sign in, enter a licence,
register. Nothing is locked, hidden or deleted.

Code: `packages/server/src/free-registration.ts` (rules, protocol, routes), `activation.ts` (the sealed records of the
PC), `app.ts` (`configureViewOnly`, `VIEW_ONLY_ALLOWED`), `apps/desktop/src/companies.ts` (`viewOnlyReason`),
`apps/web/src/industry/FreeRegistration.tsx` (the card on the Plans page and the bar).

## Who is asked

Only strict mode (the official app), only while the plan is Free (not in the free month, not on a paid plan), and not
a PC on which the portal activated a licence key, one that has ended since included (a known customer): the PC holds
the activation token that names it and the key, or a 0.1.8 key inside its 30 days of grace. A key that is only stored
exempts nobody: never activated on this PC, activated on another PC, its seat freed, or revoked, the PC is asked like
any Free one (else one key passed around would spare every PC it is pasted into). Tests, the website demo, servers run
from the source code and phones are never asked.

| Installation | Last day without a registration |
|---|---|
| Already had books when this version first started | 60 days after that first start |
| New | The last day of its free month; 30 days from the first start when the month was never started |

A free month started later is never cut short. The first start is sealed for the PC the way the trial start is (the
company file's settings and `trial-used.json` in the app's folder and in `%LOCALAPPDATA%\Qasa ERP`, the earliest one
counting), so a new company file, a restored backup or "start over" gets no new days. A company file that came from
another PC starts that PC's own days. As with the trial, these are the Windows user's own files: someone who deletes
every copy starts the days again. The notice shows in the last 20 days, one bar, closable for the day.

**Fail safe.** A PC whose Windows id can't be read, a missing compiled module, a clock that was turned back or a
portal that is down only warn. A clock turned back is known from the latest time the PC saw, sealed in the company
file; a company file whose record is another PC's says nothing about this PC's clock. A clock behind the day the
first version that asks came out (`FREE_REGISTRATION_SINCE` in `activation.ts`: set it to the release day, never
later) is plainly wrong: no first day is noted under it, so an old PC that starts Qasa before Windows set the time is
not view only the moment its clock is right.

**A till shift open at the deadline** keeps the company working until it is closed, for 24 hours after the deadline at
most; after that the shift can still be closed (`POST /api/pos/shifts/:id/close` is in `VIEW_ONLY_ALLOWED`). A sale is
refused as a whole or booked as a whole, never half.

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
   minute. After 15 minutes, or when the card closes (`…/cancel`), the secret is forgotten.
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

It belongs to the PC: `free-registration.json` in the app's folder and in `%LOCALAPPDATA%\Qasa ERP` (keyed by the
hashed machine id), and the open company file's setting `free_registration`. Whichever holds a valid one for this PC
counts, and the others get a copy. On another PC it counts for nothing.

## What is sent

To my.qasaerp.com, only while the person registers: the secret, the hashed machine id and the app version. The name
and email are the account's on the website; the app never sees them. The anonymous usage ping is not linked to any of
this. See `docs/store-compliance.md`.
