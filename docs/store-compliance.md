# Store compliance answers

> Note for Meroxis: the Microsoft Store answers match what the software does as of 7 November 2026, and what is
> said of the Free plan's registration and of item pictures what 2.0.3 does. The Google Play section was brought up to
> date on 28 December 2026 for phone app 1.3.0 with Qasa ERP 2.1 (neither released yet). Re-check them whenever a release
> changes what the app sends, and have a lawyer licensed in Iraq review the public policies before publishing. The
> public texts are on qasaerp.com: `/privacy/`, `/terms/`, `/eula/`, `/refunds/`, `/acceptable-use/`, `/data/`,
> `/third-party/` (and the same under `/en/` and `/ku/`).

## Microsoft Store (Windows app, Partner Center)

**Privacy policy URL:** https://qasaerp.com/en/privacy/ (Arabic: https://qasaerp.com/privacy/, Kurdish: https://qasaerp.com/ku/privacy/)

**Does the app collect, store or transmit personal information?** Yes, limited (the Store requires a privacy policy
when an app sends anything over the network):

| What | When | Where it goes | Personal? |
|---|---|---|---|
| Anonymous usage ping: random installation number, version, OS, language, plan, business types, number of companies and users, update channel, first report or not, a one-time nonce (not stored; never the licence number) | Daily; switchable off in Settings | my.qasaerp.com | No; never linked to a licence or a portal account |
| Licence activation: licence key, hashed PC ID, PC name, app version, invoice public key | Once per PC, then about monthly | my.qasaerp.com (IP and country kept with the activation) | Yes (PC name, IP) |
| Free plan registration of the PC: a one-time random secret, the hashed PC ID, the app version. The person signs in on my.qasaerp.com in their own browser (Google or email); the app itself never sees or sends the name, the email or a password | Once per PC, only while the person registers (the app asks about every 3 seconds for at most 30 minutes, then never again) | my.qasaerp.com (kept with the customer's account there: the registration number, the hashed PC ID, the date; name and email come from the account) | Yes (linked to the portal account the person chose; IP as for any web request) |
| Cloud backup (optional): encrypted backup files | Daily when connected | The customer's own Google Drive (OneDrive is not switched on in any release yet) | Encrypted; Meroxis never receives it |
| Qasa Relay (optional): encrypted office-network traffic | When switched on | Meroxis relay server (cannot read it) | IP addresses and times |
| Product pictures and names from the barcode (optional): the barcode number of an item, never a shop's own number | When switched on and an item is added or its picture looked for | Open Food Facts and its sister databases (`docs/product-lookup.md`) | No (IP address as for any web request) |
| Item pictures by name (optional, from 2.0.3): the words in the search box, the item's name unless the person changes it | When switched on and somebody presses "Search by name" or "More pictures" | Wikimedia Commons; with "More pictures" Openverse (`docs/product-lookup.md`) | No (IP address as for any web request) |
| Website API (optional): data the customer allows | When the customer creates keys | The customer's own website | Customer's choice |

The company's books stay on the PC (or the company's own database server) and are never sent to Meroxis.

**Free plan registration (from the release that adds it).** After the free month, a company on the Free plan in the
official Windows app registers its PC once at my.qasaerp.com/free: a button in the app opens the default browser, the
person signs in there (Continue with Google, or email) and presses one button; the portal answers the waiting app with
a signed registration for that PC (number, hashed PC ID, date; no name, no email, no expiry), kept on the PC and never
checked online again. The browser's address carries only a one-time request ID (a hash of the app's secret), never the
secret or the PC ID. A PC without internet shows a QR code for a phone (the hashed PC ID after the `#`, which browsers
do not send) and takes the registration as pasted text or a small file. Without a registration past the deadline the
company is view only (read, print, export, back up, sign in, enter a licence, register); nothing is locked, hidden or
deleted. The deadline is 30 days from the first start of that release for an installation that already had books,
with a notice on every one of those days, and the end of the free month (30 days) for a new one, with a notice in
the last 20 days. So that the deadline can't be held off, the app notes the first day and each day of use in the
company file's own log on the PC, and keeps the PC's first day, its used free month and its registration in two small
files in the user's AppData folders and in `%PROGRAMDATA%\Qasa ERP` (so every Windows user of the PC finds them; they
hold a date, sealed for the PC's hashed ID, and the registration, nothing else; nothing of this is sent anywhere).
PCs on which a licence key
was activated (also one that has ended since) are not asked. The anonymous usage ping stays unlinked: it carries neither the registration number nor
the hashed PC ID. Check that the public privacy policy (`/privacy/`) and the terms say this before the release goes out.

**Store listing — data collection declaration (suggested text):**
"Qasa ERP keeps your company's books on your own computer. It sends an anonymous daily usage statistic (which you can
switch off), activates the licence online for paid plans, and, on the Free plan after the free month, asks you to
register your PC once with a free account on my.qasaerp.com (a hashed ID of the PC and the app version are sent; your
books are not). Optional features (cloud backup, office network over the internet, website API, item pictures from free
libraries) send data only when
you turn them on. See qasaerp.com/privacy."

**Account requirement (Store listing and certification notes):** the app works for the first month without any
account. After that the Free plan needs a free account on my.qasaerp.com to register the PC (sign-in happens in the
user's browser, with Google or email; the app has no sign-in screen for it and collects no credentials). Say so in the
listing ("A free account on my.qasaerp.com is needed after the first month") and give the certification testers a
note: registration is free, takes one press, and an unregistered PC stays fully readable.

**Capabilities declared** (apps/desktop/build/appxmanifest.xml): `runFullTrust` (a desktop Electron app) and
`unvirtualizedResources` (the company file stays in %APPDATA%\Qasa ERP, shared with the installer version). Both are
restricted capabilities; the justification for certification: "Qasa ERP is a full-trust desktop accounting app; the
company's books are kept in the user's AppData folder so the Store and installer versions open the same company file."
As a full-trust app it uses the network without separate capability declarations: activation, usage ping, relay,
office network and phone link. Windows asks the user to allow the app on the network the first time the office server
or phone link starts.

**Age rating (IARC questionnaire):** business software; no violence, no user-to-user communication with strangers, no
purchases inside the app (licences are bought on the website), no location sharing → expected rating: 3+ / Everyone.

**In-app purchases:** none in the Store. Licences are sold on my.qasaerp.com; the Store listing should say "Free; Pro
and Business licences are available from qasaerp.com" (licences are not sold through the Store, so Store purchase
policies don't apply).

## Google Play (Qasa phone app, package `iq.qasaerp.mobile`)

The phone app is not in 1.0 (owner decision), and nothing has been submitted to Google Play since: phones get it as a
signed APK from qasaerp.com/phone/ (1.1.0 today; 1.3.0 comes with Qasa ERP 2.1, and 1.2.0 was never built or released).
Keep this section for the day it goes to Google Play; the answers are 1.3.0's.

**Privacy policy URL:** https://qasaerp.com/en/privacy/ (Arabic: https://qasaerp.com/privacy/, Kurdish:
https://qasaerp.com/ku/privacy/), section "The Qasa phone app". The app opens the one of its own language. Its text must
be brought up to date before 1.3.0 is offered: see "The privacy policy's paragraph for phone app 1.3" below.

**What phone app 1.3 adds to what 1.1 handled:**

| What | Where it goes | What stays on the phone |
|---|---|---|
| An item's picture chosen from the gallery (as one taken with the camera since 1.0) | The user's own office PC, with the item. It is drawn anew on the phone (a JPEG at most 800 px wide), without the location or anything else the camera wrote into the original | Nothing: the copy the system's picker gives the app and the small one are deleted once read, and swept at every start |
| A new item's barcode, to find its picture and names | The user's own office PC. The office PC, not the phone, asks open product databases about it when its admin has switched that on: only the barcode number (`docs/product-lookup.md`) | Nothing |
| A restaurant's table orders: the dishes, their notes and the number of guests | The user's own office PC | Dishes picked and not on the order yet: in the app's memory only, gone when the app is closed or unpaired |
| A count of one shelf, added to the warehouse's open count | The user's own office PC | As every count: encrypted in the outbox until it reaches the office |

**Data safety form:**

| Question | Answer |
|---|---|
| Does your app collect or share any of the required user data types? | **No data collected by the developer.** The app sends the user's data only to the user's own office PC (their own Qasa ERP), end-to-end encrypted, directly or through the Qasa Relay which can't read it. Google's definition of "collection" covers data sent off the device to the developer or third parties; data sent to the user's own server under their control is not collected by Meroxis. If Google's reviewer disagrees, declare: Photos (item photos, taken with the camera or, from 1.3, chosen from the gallery; from 1.1 also the photos of expense receipts, sent with the expense to the user's own office), App activity (scans) — "collected, not shared, processed ephemerally: No, required: No, purpose: App functionality". Files and docs (1.1: an invoice or a statement made as a PDF on the phone) are shared only by the user's own action, to the app the user picks in Android's share sheet; nothing is uploaded by the app. A new item's barcode may be looked up in open product databases by the user's own office PC, never by the phone, when the office's admin has switched that on (from 1.3); it is a product's number, not the user's data. **Google ML Kit** (the barcode scanner, run on the phone) is the one exception the form must cover: the codes scanned never go to Google, and ML Kit's own direct usage reports to Google are removed from 1.0.2, but Google Play services may still receive brief scanner usage statistics from it (see the next rows). Declare those as Google's guidance for ML Kit says at the time the form is filled in. |
| Is all data encrypted in transit? | Yes (own end-to-end encryption: X25519 + ChaCha20-Poly1305) |
| Can users request that data be deleted? | Yes — data lives in the user's own Qasa ERP; unpairing deletes the keys on the phone, and queued items are deleted with the app |
| Ads | None |
| Analytics / crash SDKs | No analytics of our own and no crash SDK. Google ML Kit's barcode scanner logs brief usage statistics through Google Play services' client telemetry (the API "mlkit:vision": which API ran, its result, and when it started and ended; never the scanned code), and Google Play services may send them to Google. ML Kit's own direct reports (firebaselogging.googleapis.com, which 1.0.1 still sent) are removed from 1.0.2. See apps/mobile/README.md, "Scanning and Google". |
| Account creation | None in the app (pairing with the office by QR code) |

**Permissions and why:**

| Permission | Why | When requested |
|---|---|---|
| `CAMERA` | Scan barcodes and the pairing QR code; take an item's photo when the user presses "Take a photo", and (1.1) the photo of an expense's paper receipt | When the user opens the scanner or the photo step |
| `INTERNET` | Connect to the office PC (Wi-Fi or the relay) | Install time (normal permission) |
| `VIBRATE` | Short vibration when a code is scanned | Install time (normal permission) |
| `USE_BIOMETRIC` | Unlock the app lock with a fingerprint or the face, when the user turns it on; the phone checks it, the app gets only yes or no | Install time (normal permission) |
| `USE_FINGERPRINT` | The same unlock on older Android versions (declared with `USE_BIOMETRIC` by expo-local-authentication) | Install time (normal permission) |
| `ACCESS_NETWORK_STATE` | Declared by Google's data transport library (transport-runtime), which ML Kit brings in; the app's own code does not read the network state | Install time (normal permission) |

No location, contacts, microphone, storage, photo or background permissions. Choosing a picture from the gallery (1.3)
needs none: it opens Android's own picker, which gives the app only the picture the user picks (`app.json` blocks the
storage permissions the picker's module would declare for old Android versions; the release check prints the permissions
of the APK that was built: compare them with this table before each release). (The APK also lists
`iq.qasaerp.mobile.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`, a signature permission AndroidX declares for the app's
own use: only apps signed with the Qasa release key could hold it, and the user is never asked for it.)

**The privacy policy's paragraph for phone app 1.3** (draft for the website, `/privacy/`, `/en/privacy/` and
`/ku/privacy/`; not published: Meroxis approves it, and it goes live with or before 1.3.0). Today's paragraph says that
nothing the user enters or scans is sent to anyone else. That stays true of the phone, but an office whose admin has
switched product pictures on asks open product databases about a new item's barcode, so the paragraph's first sentence
is replaced by these, and the rest of it stays:

- العربية: «يتصل الموبايل بحاسوب مكتبك فقط (مباشرة عبر Wi-Fi أو عبر خادم الترحيل، مشفّراً من طرف إلى طرف)، ولا يصل إلينا شيء
  مما تُدخله أو تمسحه. وإن فعّل مدير مكتبك صور المواد، يسأل حاسوب المكتب، لا الموبايل، قواعد بيانات المنتجات المفتوحة
  (Open Food Facts ومشاريعه الشقيقة) عن باركود المادة الجديدة: يُرسَل رقم الباركود وحده. وصورة المادة، التي تلتقطها أو
  تختارها من معرض الصور (الإصدار 1.3)، تذهب إلى حاسوب مكتبك فقط بعد أن يعيد الهاتف رسمها أصغر، بلا موقع ولا بيانات أخرى من
  الصورة الأصلية؛ ولا يطلب التطبيق إذناً للوصول إلى صورك، بل يستلم الصورة التي تختارها وحدها. وطلبات الطاولات في المطعم
  (الإصدار 1.3) تذهب إلى حاسوب مكتبك فقط، وما اخترته ولم يُضف إلى الطلب بعد يبقى في ذاكرة التطبيق ويزول بإغلاقه.»
- English: "The phone talks only to your own office PC (directly on your Wi-Fi, or through the relay, end-to-end
  encrypted); nothing you enter or scan is sent to us. If your office's admin has switched on product pictures, the office
  PC, not the phone, asks open product databases (Open Food Facts and its sister projects) about a new item's barcode: only
  the barcode number is sent. An item's picture, taken with the camera or chosen from your gallery (version 1.3), goes only
  to your office PC, after the phone has drawn it again smaller, without the location or anything else from the original;
  the app asks for no permission to your photos and gets only the picture you pick. A restaurant's table orders (version
  1.3) go only to your office PC, and dishes picked but not on the order yet stay in the app's memory and are gone when it
  is closed."
- کوردی: «مۆبایلەکە تەنها لەگەڵ کۆمپیوتەری نووسینگەی خۆت قسە دەکات (ڕاستەوخۆ لەسەر Wi-Fi، یان بە سێرڤەری گواستنەوەدا،
  شفرەکراو لە مۆبایلەکەوە تا کۆمپیوتەری نووسینگە)، و هیچ شتێک لەوەی دەینووسیت یان دەیخوێنیتەوە بۆ ئێمە نانێردرێت. ئەگەر بەڕێوەبەری نووسینگەکەت
  وێنەی کاڵاکانی چالاک کردبێت، کۆمپیوتەری نووسینگە، نەک مۆبایلەکە، بارکۆدی کاڵای نوێ لە بنکەدراوە کراوەکانی بەرهەمەکان
  (Open Food Facts و پڕۆژە خوشکەکانی) دەپرسێت: تەنها ژمارەی بارکۆدەکە دەنێردرێت. وێنەی کاڵا، کە بە کامێرا دەیگریت یان لە
  گالەری هەڵیدەبژێریت (وەشانی 1.3)، تەنها دەچێتە کۆمپیوتەری نووسینگەکەت دوای ئەوەی مۆبایلەکە بە بچووکتری دروستی دەکاتەوە،
  بەبێ شوێن یان هیچ زانیارییەکی تری وێنە ڕەسەنەکە؛ ئەپەکە داوای مۆڵەتی وێنەکانت ناکات و تەنها ئەو وێنەیەی هەڵیدەبژێریت
  وەردەگرێت. داواکاریی مێزەکانی چێشتخانە (وەشانی 1.3) تەنها دەچێتە کۆمپیوتەری نووسینگەکەت، و ئەوەی هەڵتبژاردووە و هێشتا
  نەچووەتە سەر داواکارییەکە لە بیرگەی ئەپەکەدا دەمێنێتەوە و بە داخستنی ئەپەکە نامێنێت.»

The sentence on what waits on the phone (sales, orders, receipts, counts …) stays as it is: a table's picked dishes are
not among them. The table on `/data/` (row "Phone app (Android)") needs the same three things: items' pictures from the
gallery (without location data), a restaurant's table orders, and the barcode an office may look up.

**Content rating questionnaire:** Utility / productivity; no violence, sexual content, gambling, or user-generated
content shared with others; no purchases in the app → expected rating: Everyone / PEGI 3.

**Target audience:** adults (18+), businesses. Not designed for children.

**App access for review:** Google's reviewers need a working office to pair with. Provide in "App access": a short
video of pairing and scanning, and, if requested, a demo office (a Qasa ERP install with the trial, reachable through
the relay) with its office ID and a pairing QR code generated on request.

**Store listing:** Arabic, English and Kurdish (Sorani; Play supports `ckb` only as a custom listing language — use
Arabic as default for Iraq if `ckb` isn't offered). Screenshots: phone 1080×1920 or larger, in each language.
