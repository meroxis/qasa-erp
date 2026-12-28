import { OWNER_T } from './owner/i18n';
import { STAFF_T } from './staff/i18n';

/** Every text of the phone app in Arabic, English and Kurdish (Sorani), in that order, like the desktop app. */
export type Lang = 'ar' | 'en' | 'ku';
export const LANGS: Lang[] = ['ar', 'en', 'ku'];
export const isRtl = (lang: Lang) => lang !== 'en';
/** Each language's own name, for the language switch. */
export const LANG_NAMES: Record<Lang, string> = { ar: 'العربية', en: 'English', ku: 'کوردی' };

/** The website's privacy policy in the app's language (Arabic is the site's own; English and Kurdish have a folder each). */
export const privacyUrl = (lang: Lang) => `https://qasaerp.com/${lang === 'ar' ? '' : `${lang}/`}privacy/`;

const BASE = {
  appName: ['قاصة ERP', 'Qasa ERP', 'قاسە ERP'],
  welcome: ['امسح، اعرف السعر والمخزون، وبِع واستلم — من هاتفك.', 'Scan, check prices and stock, sell and collect — from your phone.', 'بارکۆد بخوێنەوە، نرخ و ماوەی کۆگا ببینە، بفرۆشە و پارە وەربگرە — لە مۆبایلەکەتەوە.'],

  // ——— pairing ———
  pairTitle: ['اربط الهاتف بمكتبك', 'Pair the phone with your office', 'مۆبایلەکە بە نووسینگەکەتەوە ببەستەوە'],
  // the PC's own words for where phones are paired (apps/web: settings, netTitle, ph_title, ph_add; a test checks them)
  pairStep1: [
    'على حاسوب قاصة: الإعدادات ← شبكة المكتب ← الهواتف (تطبيق قاصة) ← «إضافة هاتف».',
    'On the Qasa PC: Settings → Office network → Phones (Qasa app) → "Add a phone".',
    'لەسەر کۆمپیوتەری قاسە: ڕێکخستنەکان ← تۆڕی نووسینگە ← مۆبایلەکان (ئەپی قاسە) ← «زیادکردنی مۆبایل».'
  ],
  pairStep2: ['امسح الرمز الظاهر على الحاسوب بهذا الهاتف.', 'Scan the code shown on the PC with this phone.', 'ئەو کۆدەی لەسەر کۆمپیوتەرەکە دەردەکەوێت بەم مۆبایلە بخوێنەوە.'],
  pairStep3: [
    'بعدها يتصل الهاتف وحده: على شبكة Wi-Fi المكتب، أو من أي مكان عبر Qasa Relay إن كان مفعّلاً على الحاسوب.',
    'From then on the phone connects by itself: on the office Wi-Fi, or from anywhere through Qasa Relay when the PC has it on.',
    'دواتر مۆبایلەکە خۆی پەیوەندی دەکات: لەسەر وایفایی نووسینگە، یان لە هەر شوێنێکەوە لە ڕێگەی Qasa Relay ئەگەر لەسەر کۆمپیوتەرەکە چالاک بێت.'
  ],
  // not "nothing goes to anyone else": an office whose admin switched product pictures on asks the open databases about
  // the barcode of an item being added (packages/server/src/product-lookup.ts), so that is said where it matters
  pairPrivacy: [
    'الاتصال مشفّر من هذا الهاتف إلى حاسوب المكتب، وما تُدخله يصل إليه وحده. وإن فعّل المدير صور المواد، يسأل حاسوب المكتب قواعد بيانات المنتجات المفتوحة عن باركود المادة التي تضيفها، ولا يرسل غيره.',
    'The link is encrypted from this phone to your office PC, and what you enter goes only there. If your admin has switched on product pictures, the office PC asks open product databases about the barcode of an item you add, and sends nothing else.',
    'پەیوەندییەکە لەم مۆبایلەوە تا کۆمپیوتەری نووسینگە شفرەکراوە، و ئەوەی دەینووسیت تەنها دەگاتە ئەوێ. ئەگەر بەڕێوەبەر وێنەی کاڵاکانی چالاک کردبێت، کۆمپیوتەری نووسینگە بارکۆدی ئەو کاڵایەی زیادی دەکەیت لە بنکەدراوە کراوەکانی بەرهەمەکان دەپرسێت و هیچی تر نانێرێت.'
  ],
  pair: ['امسح رمز الربط', 'Scan the pairing code', 'کۆدی بەستنەوە بخوێنەوە'],
  pairing: ['جارٍ الربط…', 'Pairing…', 'بەستنەوە دەکرێت…'],
  scanPairCode: ['وجّه الكاميرا إلى الرمز على شاشة الحاسوب', 'Point the camera at the code on the PC\'s screen', 'کامێرا ئاراستەی کۆدەکەی سەر شاشەی کۆمپیوتەر بکە'],
  notPairCode: ['هذا ليس رمز ربط من قاصة.', 'That isn\'t a Qasa pairing code.', 'ئەمە کۆدی بەستنەوەی قاسە نییە.'],
  phoneName: ['اسم هذا الهاتف', 'This phone\'s name', 'ناوی ئەم مۆبایلە'],
  phoneNameHint: ['يظهر في قائمة الهواتف على الحاسوب.', 'Shown in the list of phones on the PC.', 'لە لیستی مۆبایلەکان لەسەر کۆمپیوتەر دەردەکەوێت.'],

  // ——— connection ———
  connecting: ['جارٍ الاتصال…', 'Connecting…', 'پەیوەندی دەکرێت…'],
  online: ['متصل', 'Connected', 'پەیوەستە'],
  viaLan: ['متصل على شبكة Wi-Fi المكتب', 'Connected on the office Wi-Fi', 'پەیوەستە لەسەر وایفایی نووسینگە'],
  viaRelay: ['متصل عبر Qasa Relay', 'Connected through Qasa Relay', 'پەیوەستە لە ڕێگەی Qasa Relay'],
  offline: ['غير متصل — تأكد من الإنترنت ومن تشغيل حاسوب قاصة. يعيد الهاتف المحاولة وحده.', 'Not connected — check the internet and that the Qasa PC is on. The phone keeps trying.', 'پەیوەست نییە — ئینتەرنێت و هەڵکردنی کۆمپیوتەری قاسە بپشکنە. مۆبایلەکە خۆی هەوڵ دەداتەوە.'],
  offlineShort: ['غير متصل', 'Offline', 'پەیوەست نییە'],
  retry: ['إعادة المحاولة', 'Try again', 'دووبارە هەوڵ بدەرەوە'],

  // ——— tabs and common ———
  tabHome: ['الرئيسية', 'Home', 'سەرەکی'],
  tabItems: ['المواد', 'Items', 'کاڵاکان'],
  tabSell: ['البيع', 'Sell', 'فرۆشتن'],
  tabCustomers: ['الزبائن', 'Customers', 'کڕیاران'],
  tabMore: ['المزيد', 'More', 'زیاتر'],
  back: ['رجوع', 'Back', 'گەڕانەوە'],
  close: ['إغلاق', 'Close', 'داخستن'],
  cancel: ['إلغاء', 'Cancel', 'پاشگەزبوونەوە'],
  yes: ['نعم', 'Yes', 'بەڵێ'],
  no: ['لا', 'No', 'نەخێر'],
  save: ['حفظ', 'Save', 'پاشەکەوت'],
  saved: ['تم الحفظ', 'Saved', 'پاشەکەوت کرا'],
  remove: ['حذف', 'Remove', 'لابردن'],
  change: ['تغيير', 'Change', 'گۆڕین'],
  loading: ['جارٍ التحميل…', 'Loading…', 'باردەکرێت…'],
  loadFailed: ['تعذّر التحميل.', 'Couldn\'t load this.', 'نەتوانرا باربکرێت.'],
  updatedAt: ['آخر تحديث {t}', 'Updated {t}', 'دوایین نوێکردنەوە {t}'],
  increase: ['زيادة', 'Increase', 'زیادکردن'],
  decrease: ['إنقاص', 'Decrease', 'کەمکردنەوە'],

  // ——— home ———
  quickActions: ['إجراءات سريعة', 'Quick actions', 'کردارە خێراکان'],
  scan: ['مسح باركود', 'Scan a barcode', 'خوێندنەوەی بارکۆد'],
  newSale: ['بيع جديد', 'New sale', 'فرۆشتنی نوێ'],
  collect: ['قبض من زبون', 'Collect', 'وەرگرتنی پارە'],
  statement: ['كشف حساب', 'Statement', 'کەشفی هەژمار'],
  todaySales: ['مبيعات اليوم', 'Today\'s sales', 'فرۆشتنی ئەمڕۆ'],
  invoicesN: ['{n} فاتورة', '{n} invoices', '{n} پسوولە'],
  vsLastWeek: ['اليوم نفسه من الأسبوع الماضي: {v}', 'Same day last week: {v}', 'هەمان ڕۆژی هەفتەی ڕابردوو: {v}'],
  monthSales: ['مبيعات الشهر', 'This month\'s sales', 'فرۆشتنی ئەم مانگە'],
  // the safes and the banks together, in the PC's words (apps/web/src/i18n/brief.ts)
  cashTotal: ['النقد في القاصات والمصارف', 'Cash in safes and banks', 'پارەی نەقد لە قاسە و بانکەکان'],
  receivables: ['ديون الزبائن', 'Customers owe', 'قەرزی کڕیاران'],
  lateCustomers: ['زبائن متأخرون (أكثر من 30 يوماً)', 'Late customers (over 30 days)', 'کڕیارانی دواکەوتوو (زیاتر لە 30 ڕۆژ)'],
  daysLate: ['{n} يوماً', '{n} days', '{n} ڕۆژ'],
  lowStock: ['مواد قاربت على النفاد', 'Running low', 'کاڵا کەمبووەکان'],
  approvals: ['بانتظار التدقيق: {c} · بانتظار المصادقة: {a}', 'Waiting to be checked: {c} · to be approved: {a}', 'چاوەڕێی وردبینی: {c} · چاوەڕێی پەسەندکردن: {a}'],
  hello: ['مرحباً، {n}', 'Hello, {n}', 'سڵاو، {n}'],

  // ——— items ———
  items: ['المواد', 'Items', 'کاڵاکان'],
  searchItems: ['الاسم أو الرمز أو الباركود', 'Name, code or barcode', 'ناو، کۆد یان بارکۆد'],
  typeTwo: ['اكتب حرفين على الأقل، أو امسح باركوداً.', 'Type at least two letters, or scan a barcode.', 'لانیکەم دوو پیت بنووسە، یان بارکۆدێک بخوێنەوە.'],
  nothing: ['لا شيء', 'Nothing found', 'هیچ نەدۆزرایەوە'],
  cameraNeeded: ['نحتاج إذن الكاميرا لمسح الباركود.', 'We need the camera to scan barcodes.', 'بۆ خوێندنەوەی بارکۆد پێویستمان بە کامێرایە.'],
  allowCamera: ['السماح بالكاميرا', 'Allow the camera', 'ڕێگەدان بە کامێرا'],
  torch: ['المصباح', 'Torch', 'ڕووناکی'],
  pointCamera: ['وجّه الكاميرا إلى الباركود', 'Point the camera at a barcode', 'کامێرا ئاراستەی بارکۆد بکە'],
  notFound: ['لا توجد مادة بهذا الرمز:', 'No item with this code:', 'هیچ کاڵایەک بەم کۆدە نییە:'],
  addItem: ['إضافة مادة جديدة', 'Add a new item', 'زیادکردنی کاڵای نوێ'],
  price: ['السعر', 'Price', 'نرخ'],
  wholesale: ['سعر الجملة', 'Wholesale', 'نرخی جوملە'],
  stock: ['المخزون', 'Stock', 'بڕی کۆگا'],
  inStock: ['المتوفر', 'In stock', 'بەردەست'],
  shelf: ['الرف', 'Shelf', 'ڕەف'],
  addToCart: ['أضف إلى البيع', 'Add to the sale', 'زیادکردن بۆ فرۆشتن'],
  addedToCart: ['أضيفت إلى البيع', 'Added to the sale', 'زیادکرا بۆ فرۆشتن'],
  addToCount: ['أضف إلى الجرد', 'Add to the count', 'زیادکردن بۆ جەرد'],
  scanNext: ['مسح التالي', 'Scan the next', 'خوێندنەوەی داهاتوو'],
  name: ['الاسم', 'Name', 'ناو'],
  barcode: ['الباركود', 'Barcode', 'بارکۆد'],
  unit: ['الوحدة', 'Unit', 'یەکە'],
  currency: ['العملة', 'Currency', 'دراو'],
  takePhoto: ['التقاط صورة', 'Take a photo', 'وێنە گرتن'],
  retake: ['صورة أخرى', 'Retake', 'وێنەی تر'],
  // ——— phone app 1.2: a new item's picture and names by its barcode (item-lookup.ts), and a picture from the gallery ———
  chooseFromGallery: ['اختيار من المعرض', 'Choose from gallery', 'هەڵبژاردن لە گالەری'],
  removePhoto: ['إزالة الصورة', 'Remove the picture', 'لابردنی وێنەکە'],
  lookingPicture: ['جارٍ البحث عن صورة…', 'Looking for a picture…', 'گەڕان بەدوای وێنەدا…'],
  noPictureFound: ['لم توجد صورة — أضف واحدة.', 'No picture found — add one.', 'وێنە نەدۆزرایەوە — یەکێک زیاد بکە.'],
  useThisPicture: ['استخدم هذه الصورة', 'Use this picture', 'ئەم وێنەیە بەکاربهێنە'],
  pictureFrom: ['الصورة من {s} · CC BY-SA', 'Picture from {s} · CC BY-SA', 'وێنە لە {s} · CC BY-SA'],
  suggestedNames: ['أسماء مقترحة (اضغط للاستخدام)', 'Suggested names (tap to use)', 'ناوە پێشنیارکراوەکان (دەست لێبدە بۆ بەکارهێنان)'],
  piece: ['قطعة', 'piece', 'دانە'],
  service: ['خدمة', 'service', 'خزمەتگوزاری'],
  kg: ['كغم', 'kg', 'کگم'],
  m: ['متر', 'm', 'مەتر'],
  box: ['علبة', 'box', 'قوتوو'],
  carton: ['كارتون', 'carton', 'کارتۆن'],
  qty: ['الكمية', 'Quantity', 'بڕ'],
  iqdShort: ['د.ع', 'IQD', 'د.ع'],

  // ——— sell ———
  cart: ['البيع', 'Sale', 'فرۆشتن'],
  cartEmpty: ['لا شيء في البيع بعد. امسح مادة أو ابحث عنها لإضافتها.', 'Nothing in the sale yet. Scan or search for an item to add it.', 'هێشتا هیچ لە فرۆشتنەکەدا نییە. بارکۆدی کاڵایەک بخوێنەوە یان بۆی بگەڕێ تا زیادی بکەیت.'],
  searchToAdd: ['ابحث عن مادة', 'Find an item', 'کاڵایەک بدۆزەوە'],
  customer: ['الزبون', 'Customer', 'کڕیار'],
  walkIn: ['زبون نقدي', 'Walk-in customer (cash)', 'کڕیاری نەقد'],
  chooseCustomer: ['اختر زبوناً', 'Choose a customer', 'کڕیارێک هەڵبژێرە'],
  warehouse: ['المخزن', 'Warehouse', 'کۆگا'],
  total: ['المجموع', 'Total', 'کۆ'],
  modeSale: ['فاتورة (مسودة)', 'Invoice (draft)', 'پسوولە (ڕەشنووس)'],
  modeOrder: ['طلبية (عرض سعر)', 'Order (quote)', 'داواکاری (عەرزی نرخ)'],
  sendDraft: ['إرسال كمسودة فاتورة', 'Send as a draft invoice', 'ناردن وەک ڕەشنووسی پسوولە'],
  sendOrder: ['إرسال الطلبية', 'Send the order', 'ناردنی داواکاری'],
  draftSent: ['أُرسلت مسودة الفاتورة. يرحّلها المحاسب من الحاسوب.', 'The draft invoice was sent. The accountant posts it on the PC.', 'ڕەشنووسی پسوولە نێردرا. ژمێریار لەسەر کۆمپیوتەر پۆستی دەکات.'],
  // one way for the whole sale, as the desktop's till and invoice (1.4): the desktop's own words (payMode, payCash, payCredit)
  payment: ['طريقة الدفع', 'Payment', 'شێوازی پارەدان'],
  payCash: ['نقداً', 'Cash', 'نەقد'],
  payCredit: ['آجل', 'On credit', 'قەرز'],
  creditNeedsCustomer: ['اختر الزبون — مطلوب للبيع الآجل.', 'Choose the customer — needed for a sale on credit.', 'کڕیار هەڵبژێرە — بۆ فرۆشتنی قەرز پێویستە.'],
  orderSent: ['أُرسلت الطلبية كعرض سعر. يحوّلها المكتب إلى فاتورة عند التسليم.', 'The order was sent as a quote. The office turns it into an invoice on delivery.', 'داواکارییەکە وەک عەرزی نرخ نێردرا. نووسینگە لە کاتی ڕادەستکردن دەیکاتە پسوولە.'],
  orderNeedsCustomer: ['الطلبية تحتاج زبوناً.', 'An order needs a customer.', 'داواکاری پێویستی بە کڕیارە.'],
  oneCurrency: ['البيع الواحد بعملة واحدة: تُرسل مواد {c} وحدها.', 'One sale is in one currency: the {c} items go on their own.', 'هەر فرۆشتنێک بە یەک دراوە: کاڵاکانی {c} بە تەنها دەنێردرێن.'],
  saleWaits: ['بيع آخر لم يُرسل بعد، الزبون {c}: {a}', 'Another sale is still to be sent, for {c}: {a}', 'فرۆشتنێکی تر هێشتا نەنێردراوە، بۆ {c}: {a}'],
  emptyCart: ['إفراغ البيع', 'Empty the sale', 'بەتاڵکردنەوەی فرۆشتن'],
  linesN: ['{n} سطر', '{n} lines', '{n} دێڕ'],
  phoneNote: ['من تطبيق قاصة على الهاتف', 'From the Qasa phone app', 'لە ئەپی قاسەی مۆبایلەوە'],

  // ——— customers ———
  customers: ['الزبائن', 'Customers', 'کڕیاران'],
  searchCustomers: ['اسم الزبون أو هاتفه', 'Customer name or phone', 'ناو یان تەلەفۆنی کڕیار'],
  owes: ['عليه', 'Owes', 'قەرزارە'],
  owesNothing: ['لا شيء عليه', 'Owes nothing', 'هیچی لەسەر نییە'],
  inCredit: ['له رصيد', 'In credit', 'ڕەسیدی هەیە'],
  creditLimit: ['حد الائتمان', 'Credit limit', 'سنووری قەرز'],

  // ——— statement ———
  thisMonth: ['هذا الشهر', 'This month', 'ئەم مانگە'],
  threeMonths: ['3 أشهر', '3 months', '3 مانگ'],
  thisYear: ['هذه السنة', 'This year', 'ئەمساڵ'],
  opening: ['الرصيد الافتتاحي', 'Opening balance', 'ڕەسیدی سەرەتا'],
  closing: ['الرصيد', 'Balance', 'ڕەسید'],
  debit: ['مدين', 'Debit', 'قەرزدار'],
  credit: ['دائن', 'Credit', 'قەرزدەر'],
  noLines: ['لا قيود في هذه الفترة.', 'No entries in this period.', 'هیچ قەیدێک لەم ماوەیەدا نییە.'],

  // ——— collect ———
  collectTitle: ['قبض من زبون', 'Receipt from a customer', 'وەرگرتنی پارە لە کڕیار'],
  amount: ['المبلغ', 'Amount', 'بڕی پارە'],
  note: ['ملاحظة (اختيارية)', 'Note (optional)', 'تێبینی (ئارەزوومەندانە)'],
  collectSend: ['تسجيل القبض', 'Record the receipt', 'تۆمارکردنی وەرگرتن'],
  collectSent: [
    'أُرسل سند القبض. يُحتسب في رصيد الزبون بعد المصادقة عليه على الحاسوب.',
    'The receipt voucher was sent. It counts in the customer\'s balance once it is approved on the PC.',
    'سەنەدی وەرگرتن نێردرا. دوای پەسەندکردنی لەسەر کۆمپیوتەر لە ڕەسیدی کڕیار دەژمێردرێت.'
  ],
  collectPosted: ['رُحّل سند القبض ونزل المبلغ من حساب الزبون.', 'The receipt voucher is posted: the amount came off the customer\'s account.', 'سەنەدی وەرگرتن پۆست کرا: بڕی پارەکە لە قەرزی کڕیار کەم بووەوە.'],
  receiptDescription: ['قبض من {c} — تطبيق الهاتف', 'Received from {c} — phone app', 'وەرگیرا لە {c} — ئەپی مۆبایل'],
  amountInvalid: ['أدخل مبلغاً أكبر من صفر.', 'Enter an amount above zero.', 'بڕێکی سەرووی سفر بنووسە.'],
  noAccount: ['لا حساب لهذا الزبون في الدليل.', 'This customer has no account in the chart.', 'ئەم کڕیارە هیچ هەژمارێکی لە ڕێبەری هەژمارەکاندا نییە.'],

  // ——— count ———
  count: ['جرد المخزن', 'Count stock', 'جەردی کۆگا'],
  countEmpty: ['لم يُجرد شيء بعد. امسح مادة وأدخل الكمية.', 'Nothing counted yet. Scan an item and enter the quantity.', 'هێشتا هیچ جەرد نەکراوە. بارکۆدی کاڵایەک بخوێنەوە و بڕەکەی بنووسە.'],
  sendCount: ['إرسال الجرد إلى الحاسوب', 'Send the count to the PC', 'ناردنی جەرد بۆ کۆمپیوتەر'],
  countSent: [
    'أُرسل الجرد؛ يجده المسؤول في الإعدادات ← شبكة المكتب ← الهواتف (تطبيق قاصة).',
    'The count was sent; the admin finds it in Settings → Office network → Phones (Qasa app).',
    'جەردەکە نێردرا؛ بەڕێوەبەر لە ڕێکخستنەکان ← تۆڕی نووسینگە ← مۆبایلەکان (ئەپی قاسە) دەیبینێت.'
  ],
  openCountNote: ['هناك جرد مفتوح لهذا المخزن على الحاسوب: تدخل الكميات فيه مباشرة.', 'A count is open for this warehouse on the PC: the quantities go straight into it.', 'جەردێکی کراوە بۆ ئەم کۆگایە لەسەر کۆمپیوتەر هەیە: بڕەکان ڕاستەوخۆ دەچنە ناوی.'],
  countSessionSent: ['أُدخلت الكميات في الجرد المفتوح على الحاسوب.', 'The quantities were entered into the open count on the PC.', 'بڕەکان خرانە ناو جەردە کراوەکەی سەر کۆمپیوتەر.'],
  // 2.1: a count a shelf at a time
  openCountAddNote: [
    'هناك جرد مفتوح لهذا المخزن على الحاسوب: تُضاف كمياتك إلى ما عُدّ فيه، فيمكن عدّ المادة رفاً رفاً ومن أكثر من هاتف.',
    'A count is open for this warehouse on the PC: your quantities add to what it already has, so an item can be counted a shelf at a time, and on more than one phone.',
    'جەردێکی کراوە بۆ ئەم کۆگایە لەسەر کۆمپیوتەر هەیە: بڕەکانت دەخرێنە سەر ئەوەی تێیدا ژمێردراوە، بۆیە کاڵا دەتوانرێت ڕەفە بە ڕەفە و لە زیاتر لە مۆبایلێکەوە بژمێردرێت.'
  ],
  countAgain: ['بيعت أثناء الجرد: أعِد عدّها كلها', 'Sold during the count: count all of it again', 'لە کاتی جەرددا فرۆشرا: هەمووی دووبارە بژمێرە'],
  countAgainN: [
    'تغيّر مخزون هذه المواد بين رف وآخر؛ أعِد عدّ كل منها كاملة: {c}',
    'The stock of these changed between one shelf and the next; count all of each again: {c}',
    'بڕی ئەمانە لە نێوان ڕەفێک و ڕەفێکی تردا گۆڕا؛ هەر یەکەیان بە تەواوی دووبارە بژمێرە: {c}'
  ],
  countedSoFar: ['عُدّ حتى الآن: {n}', 'Counted so far: {n}', 'تا ئێستا ژمێردراوە: {n}'],
  inYourList: ['في قائمتك: {n} (تُضاف الكمية الجديدة إليها)', 'In your list: {n} (the new quantity adds to it)', 'لە لیستەکەتدا: {n} (بڕە نوێیەکە دەخرێتە سەری)'],

  // ——— outbox ———
  outbox: ['بانتظار الإرسال', 'Waiting to send', 'چاوەڕێی ناردن'],
  outboxEmpty: ['لا شيء بانتظار الإرسال.', 'Nothing is waiting to be sent.', 'هیچ شتێک چاوەڕێی ناردن نییە.'],
  queued: ['محفوظ على الهاتف، يُرسل عند الاتصال ({n})', 'Kept on the phone, sent when connected ({n})', 'لەسەر مۆبایل پاشەکەوتە، کاتی پەیوەندی دەنێردرێت ({n})'],
  queuedOne: ['محفوظ على الهاتف، يُرسل وحده عند الاتصال.', 'Kept on the phone; it goes by itself once connected.', 'لەسەر مۆبایل پاشەکەوتە؛ کاتی پەیوەندی خۆی دەنێردرێت.'],
  sendNow: ['أرسل الآن', 'Send now', 'ئێستا بنێرە'],
  refusedBy: ['رفضه الحاسوب: {r}', 'Refused by the PC: {r}', 'کۆمپیوتەرەکە ڕەتی کردەوە: {r}'],
  refusedApart: [
    '{w}: رفضه الحاسوب، وبقي وحده في «بانتظار الإرسال».\n{r}',
    '{w}: refused by the PC, and kept apart under Waiting to send.\n{r}',
    '{w}: کۆمپیوتەرەکە ڕەتی کردەوە، و بە جیا لە «چاوەڕێی ناردن» ماوەتەوە.\n{r}'
  ],
  refusedN: ['رفض الحاسوب {n} — افتحها لمعرفة السبب.', 'The PC refused {n} — open them to see why.', 'کۆمپیوتەرەکە {n} دانەی ڕەتکردەوە — بیانکەرەوە بۆ زانینی هۆکار.'],
  deleteItem: ['حذف من الهاتف', 'Delete from the phone', 'سڕینەوە لە مۆبایل'],
  deleteConfirm: ['حذف هذا من الهاتف؟ لم يصل إلى المكتب ولا يمكن استرجاعه.', 'Delete this from the phone? It has not reached the office, and it can\'t be brought back.', 'ئەمە لە مۆبایل بسڕدرێتەوە؟ نەگەیشتووەتە نووسینگە و ناگەڕێندرێتەوە.'],
  kindSale: ['بيع', 'Sale', 'فرۆشتن'],
  kindOrder: ['طلبية', 'Order', 'داواکاری'],
  kindReceipt: ['سند قبض', 'Receipt voucher', 'سەنەدی وەرگرتن'],
  kindCount: ['جرد', 'Count', 'جەرد'],
  triesN: ['المحاولات: {n}', 'Tries: {n}', 'هەوڵەکان: {n}'],
  // receipts that waited on the phone and went later: what the office made of them
  receiptsSent: ['سندات قبض أُرسلت لاحقاً', 'Receipts sent later', 'سەنەدی وەرگرتنی دواتر نێردراو'],
  clearResult: ['إزالة من القائمة', 'Clear from the list', 'لابردن لە لیستەکە'],
  receiptsSentWaiting: [
    'أُرسلت سندات قبض كانت بانتظار الإرسال؛ {n} منها تُحتسب بعد المصادقة على الحاسوب. التفاصيل في «بانتظار الإرسال».',
    'Receipts that were waiting were sent; {n} of them count once approved on the PC. See Waiting to send.',
    'ئەو سەنەدانەی وەرگرتن کە چاوەڕێ بوون نێردران؛ {n} دانەیان دوای پەسەندکردن لەسەر کۆمپیوتەر دەژمێردرێن. «چاوەڕێی ناردن» ببینە.'
  ],
  receiptsSentPosted: [
    'أُرسلت {n} من سندات القبض التي كانت بانتظار الإرسال ورُحّلت.',
    '{n} receipts that were waiting were sent and posted.',
    '{n} سەنەدی وەرگرتن کە چاوەڕێ بوون نێردران و پۆست کران.'
  ],

  // ——— more, settings ———
  more: ['المزيد', 'More', 'زیاتر'],
  settings: ['الإعدادات', 'Settings', 'ڕێکخستنەکان'],
  language: ['اللغة', 'Language', 'زمان'],
  theme: ['المظهر', 'Appearance', 'ڕووکار'],
  themeSystem: ['مثل الهاتف', 'As the phone', 'وەک مۆبایلەکە'],
  themeLight: ['فاتح', 'Light', 'ڕووناک'],
  themeDark: ['داكن', 'Dark', 'تاریک'],
  about: ['حول التطبيق', 'About', 'دەربارە'],
  version: ['الإصدار {v}', 'Version {v}', 'وەشانی {v}'],
  company: ['الشركة', 'Company', 'کۆمپانیا'],
  connection: ['الاتصال', 'Connection', 'پەیوەندی'],
  actsAs: ['يعمل باسم', 'Works as', 'کار دەکات بە ناوی'],
  owner: ['المالك', 'The owner', 'خاوەن'],
  privacy: ['سياسة الخصوصية', 'Privacy policy', 'سیاسەتی تایبەتێتی'],
  credits: [
    'الخطوط: Noto Sans Arabic © The Noto Project Authors، وIBM Plex Sans © IBM Corp.\u200E، بترخيص SIL Open Font License 1.1.',
    'Fonts: Noto Sans Arabic © The Noto Project Authors and IBM Plex Sans © IBM Corp., under the SIL Open Font License 1.1.',
    'فۆنتەکان: Noto Sans Arabic © The Noto Project Authors و IBM Plex Sans © IBM Corp.\u200E، بە مۆڵەتی SIL Open Font License 1.1.'
  ],
  unpair: ['فك الربط بهذا الحاسوب', 'Unpair from this PC', 'هەڵوەشاندنەوەی بەستنەوە'],
  unpairConfirm: [
    'سيتوقف الهاتف عن الاتصال بهذا الحاسوب ويُمسح ما يحفظه منه، ومنه ما لم يُرسل بعد. متأكد؟',
    'The phone stops connecting to this PC and wipes what it keeps from it, including anything not sent yet. Sure?',
    'مۆبایلەکە چیتر پەیوەندی بەم کۆمپیوتەرەوە ناکات و ئەوەی لێی هەڵیگرتووە دەسڕێتەوە، تەنانەت ئەوەی هێشتا نەنێردراوە. دڵنیایت؟'
  ],
  unpairQueued: ['انتباه: {n} لم تُرسل بعد وستُحذف.', 'Careful: {n} not sent yet will be deleted.', 'ئاگاداربە: {n} هێشتا نەنێردراون و دەسڕدرێنەوە.'],

  // ——— app lock ———
  // (a Kurdish text that begins with "PIN" begins with a right-to-left mark: else the whole line is laid out left to right)
  security: ['قفل التطبيق', 'App lock', 'قفڵی ئەپ'],
  securityHelp: ['رمز PIN يحمي التطبيق إن وقع الهاتف في يد غيرك.', 'A PIN keeps the app closed if the phone is in someone else\'s hands.', '\u200FPIN ئەپەکە دەپارێزێت ئەگەر مۆبایلەکە کەوتە دەستی کەسێکی تر.'],
  setPin: ['تعيين رمز PIN', 'Set a PIN', 'دانانی PIN'],
  changePin: ['تغيير رمز PIN', 'Change the PIN', 'گۆڕینی PIN'],
  removePin: ['إيقاف رمز PIN', 'Turn the PIN off', 'ناچالاککردنی PIN'],
  newPin: ['رمز PIN جديد (4 إلى 8 أرقام)', 'New PIN (4 to 8 digits)', '\u200FPIN ی نوێ (4 تا 8 ژمارە)'],
  confirmPin: ['أعد إدخاله', 'Enter it again', 'دووبارە بینووسەوە'],
  pinMismatch: ['الرمزان غير متطابقين.', 'The two PINs are not the same.', 'هەردوو PIN وەک یەک نین.'],
  pinWeak: ['سهل التخمين. اختر رمزاً آخر.', 'Too easy to guess. Choose another.', 'زۆر ئاسانە بۆ تەخمین. یەکێکی تر هەڵبژێرە.'],
  pinSet: ['تم تعيين رمز PIN', 'The PIN is set', '\u200FPIN دانرا'],
  // a phone that acts as an admin or sees the company's figures keeps a PIN: asked for before anything else, never turned off
  pinRequired: ['هذا الهاتف يعرض أرقام الشركة، فيحتاج رمز PIN يحميه إن ضاع أو أخذه أحد.', 'This phone shows the company\'s figures, so it needs a PIN that protects it if it is lost or taken.', 'ئەم مۆبایلە ژمارەکانی کۆمپانیا پیشان دەدات، بۆیە پێویستی بە PIN ێکە کە بیپارێزێت ئەگەر ون بوو یان کەسێک بردی.'],
  biometric: ['البصمة أو الوجه', 'Fingerprint or face', 'پەنجەمۆر یان ڕوخسار'],
  biometricNone: ['لا بصمة ولا وجه مسجّلان على هذا الهاتف.', 'This phone has no fingerprint or face set up.', 'هیچ پەنجەمۆر یان ڕوخسارێک لەسەر ئەم مۆبایلە تۆمار نەکراوە.'],
  autoLock: ['القفل بعد', 'Lock after', 'قفڵکردن دوای'],
  lockNow: ['فوراً', 'At once', 'دەستبەجێ'],
  lock1m: ['دقيقة', '1 minute', '1 خولەک'],
  lock5m: ['5 دقائق', '5 minutes', '5 خولەک'],
  lockTitle: ['أدخل رمز PIN', 'Enter your PIN', '\u200FPIN بنووسە'],
  lockWrong: ['رمز PIN غير صحيح.', 'Wrong PIN.', '\u200FPIN هەڵەیە.'],
  lockWait: ['محاولات كثيرة. حاول بعد {s} ثانية.', 'Too many tries. Try again in {s} seconds.', 'هەوڵی زۆر. دوای {s} چرکە هەوڵ بدەرەوە.'],
  useBiometric: ['استخدم البصمة أو الوجه', 'Use fingerprint or face', 'پەنجەمۆر یان ڕوخسار بەکاربهێنە'],
  unlockPrompt: ['افتح قاصة', 'Unlock Qasa', 'قاسە بکەرەوە'],
  forgotPin: ['نسيت رمز PIN؟', 'Forgot the PIN?', '\u200FPIN لەبیرت چووە؟'],
  forgotPinConfirm: [
    'سيُفك ربط الهاتف ويُمسح كل ما يحفظه، ومنه ما لم يُرسل بعد. اربطه من جديد من الحاسوب.',
    'This unpairs the phone and wipes everything it keeps, including anything not sent yet. Pair it again from the PC.',
    'مۆبایلەکە لە بەستنەوە دەردەچێت و هەموو ئەوەی هەڵیگرتووە دەسڕێتەوە، تەنانەت ئەوەی نەنێردراوە. لە کۆمپیوتەرەوە دووبارە بیبەستەوە.'
  ],
  digitKey: ['الرقم {d}', 'Digit {d}', 'ژمارە {d}'],
  deleteDigit: ['حذف رقم', 'Delete a digit', 'سڕینەوەی ژمارەیەک'],

  // ——— refusals ———
  forbidden: ['ليس لديك صلاحية لهذا. اطلبها من مدير قاصة.', 'You don\'t have permission for this. Ask the Qasa admin.', 'دەسەڵاتی ئەمەت نییە. لە بەڕێوەبەری قاسە داوای بکە.'],
  gone: ['لم يعد موجوداً. حدّث الشاشة.', 'It is no longer there. Refresh the screen.', 'چیتر نەماوە. شاشەکە نوێ بکەرەوە.'],
  planLimit: ['تطبيق الهاتف من مزايا Starter وPro وBusiness.', 'The phone app is part of Starter, Pro and Business.', 'ئەپی مۆبایل بەشێکە لە Starter، Pro و Business.'],
  phoneLimit: [
    'وصل الحاسوب إلى عدد الهواتف المسموح به. احذف هاتفاً من الإعدادات ← شبكة المكتب ← الهواتف (تطبيق قاصة).',
    'The PC has as many phones as its plan allows. Remove one in Settings → Office network → Phones (Qasa app).',
    'کۆمپیوتەرەکە گەیشتۆتە ژمارەی مۆبایلی ڕێگەپێدراو. یەکێک لە ڕێکخستنەکان ← تۆڕی نووسینگە ← مۆبایلەکان (ئەپی قاسە) لاببە.'
  ],
  pairingInvalid: ['انتهت صلاحية الرمز أو استُخدم. اطلب رمزاً جديداً من الحاسوب.', 'The code expired or was used. Ask the PC for a new one.', 'کۆدەکە بەسەرچوو یان بەکارهات. داوای کۆدێکی نوێ لە کۆمپیوتەر بکە.'],
  unknownDevice: ['حُذف هذا الهاتف من الحاسوب. اربطه من جديد.', 'This phone was removed on the PC. Pair it again.', 'ئەم مۆبایلە لە کۆمپیوتەرەکەوە لابرا. دووبارە بیبەستەوە.'],
  stale: ['ساعة الهاتف غير مضبوطة. صحّح الوقت والتاريخ.', 'The phone\'s clock is off. Fix the time and date.', 'کاتژمێری مۆبایل ڕێک نییە. کات و بەروار ڕاست بکەرەوە.'],
  tampered: ['لم يثبت الحاسوب هويته بمفتاحه المسجّل. تأكد أنك على شبكة المكتب الصحيحة.', 'The PC did not prove itself with its paired key. Make sure this is the right office network.', 'کۆمپیوتەرەکە بە کلیلە تۆمارکراوەکەی خۆی نەسەلماند. دڵنیابە کە ئەمە تۆڕی ڕاستی نووسینگەیە.'],
  error: ['حدث خطأ:', 'Something went wrong:', 'هەڵەیەک ڕوویدا:'],
  validation: ['رفض الحاسوب البيانات. تحقق منها وحاول مجدداً.', 'The PC refused the details. Check them and try again.', 'کۆمپیوتەرەکە زانیارییەکانی ڕەتکردەوە. بیانپشکنە و دووبارە هەوڵ بدەرەوە.'],

  // ——— phone app 1.1: what the office offers, its refusals (explain.ts), and what every 1.1 screen shares ———
  officeOld: ['لا يقبل حاسوب المكتب هذا من الهاتف. قد يحتاج تحديث قاصة على ذلك الحاسوب.', 'The office PC doesn\'t take this from a phone. Qasa ERP on that PC may need an update.', 'کۆمپیوتەری نووسینگە ئەمە لە مۆبایلەوە وەرناگرێت. لەوانەیە قاسە لەسەر ئەو کۆمپیوتەرە پێویستی بە نوێکردنەوە هەبێت.'],
  phoneRefused: ['لا يقبل حاسوب المكتب هذا من هذا الهاتف.', 'The office PC doesn\'t take this from this phone.', 'کۆمپیوتەری نووسینگە ئەمە لەم مۆبایلەوە وەرناگرێت.'],
  tooLarge: ['هذا أكبر من أن يُعرض على الهاتف. افتحه على الحاسوب.', 'This is too much to show on a phone. Open it on the PC.', 'ئەمە زۆرە بۆ پیشاندان لەسەر مۆبایل. لەسەر کۆمپیوتەر بیکەرەوە.'],
  officeUpdate: ['حدّث قاصة على حاسوب المكتب إلى آخر إصدار لتستخدم من الهاتف: {f}', 'Update Qasa ERP on the office PC to the latest version to use from the phone: {f}', 'قاسە لەسەر کۆمپیوتەری نووسینگە بۆ دوایین وەشان نوێ بکەرەوە بۆ ئەوەی لە مۆبایلەوە ئەمانە بەکاربهێنیت: {f}'],
  stillMaking: ['ما زال حاسوب المكتب يعمل على هذا. أعد المحاولة بعد لحظات.', 'The office PC is still working on this. Try again in a moment.', 'کۆمپیوتەری نووسینگە هێشتا کار لەسەر ئەمە دەکات. کەمێکی تر هەوڵ بدەرەوە.'],
  needsOnline: ['يحتاج هذا اتصالاً بحاسوب المكتب.', 'This needs a connection to the office PC.', 'ئەمە پێویستی بە پەیوەندی لەگەڵ کۆمپیوتەری نووسینگە هەیە.'],
  today: ['اليوم', 'Today', 'ئەمڕۆ'],
  yesterday: ['أمس', 'Yesterday', 'دوێنێ'],
  date: ['التاريخ', 'Date', 'بەروار'],
  featApprovals: ['الموافقة على السندات', 'approving vouchers', 'پەسەندکردنی سەنەدەکان'],
  featRate: ['سعر الدولار', 'the dollar rate', 'نرخی دۆلار'],
  featDayClose: ['إغلاق اليوم', 'the end of day', 'داخستنی ڕۆژ'],
  featExpense: ['المصاريف مع صورة الوصل', 'expenses with a photo of the receipt', 'خەرجی لەگەڵ وێنەی وەسڵ'],
  featShare: ['إرسال الفواتير وكشوف الحساب', 'sending invoices and statements', 'ناردنی پسوولە و کەشفی هەژمار'],
  featTransfer: ['المناقلة بين المخازن', 'moving stock between warehouses', 'گواستنەوەی کاڵا لە نێوان کۆگاکان'],
  featReceive: ['استلام البضاعة', 'receiving goods', 'وەرگرتنی کاڵا'],
  featItemLookup: ['صور وأسماء المواد من الباركود', 'item pictures and names from the barcode', 'وێنە و ناوی کاڵا لە بارکۆدەوە'],
  featCountAdd: ['الجرد رفاً رفاً ومن أكثر من هاتف', 'counting a shelf at a time, on several phones', 'جەرد ڕەفە بە ڕەفە و لە چەند مۆبایلێکەوە'],
  featWaiter: ['طلبات الطاولات', 'table orders', 'داواکاریی مێزەکان']
} as const satisfies Record<string, readonly [string, string, string]>;

/**
 * Every text: the app's own, then phone app 1.1's in a file of its own for the owner and the managers (owner/i18n.ts)
 * and for the staff (staff/i18n.ts). A key is in one of them only (a test).
 */
const T = { ...BASE, ...OWNER_T, ...STAFF_T } as const;
/** The parts the texts are made of, for the test that no key is in two. */
export const TEXT_PARTS: Record<string, Record<string, readonly [string, string, string]>> = { base: BASE, owner: OWNER_T, staff: STAFF_T };

export type Key = keyof typeof T;
export const KEYS = Object.keys(T) as Key[];

/** English for exactly one of what a text counts ("1 line", not "1 lines"); Arabic and Kurdish write the same for both. */
export const ONE_EN: Partial<Record<Key, string>> = {
  linesN: '{n} line',
  invoicesN: '{n} invoice',
  daysLate: '{n} day',
  dayLowStock: '{n} item at its reorder level or out',
  refusedN: 'The PC refused {n} — open it to see why.',
  receiptsSentWaiting: 'Receipts that were waiting were sent; {n} of them counts once approved on the PC. See Waiting to send.',
  receiptsSentPosted: '{n} receipt that was waiting was sent and posted.',
  expSentN: '{n} expense that was waiting has been sent. See Waiting to send.',
  mvConfirm: 'Move {n} line from {f} to {t}?',
  rsGuestsN: '{n} guest',
  othersText: '{n} not sent yet, made on this phone while it was paired for: {w}. It goes by itself once the phone is paired there again for the same person, and never from here.',
  othersConfirm: 'Delete {n} from the phone? It has not reached any office, and can’t be brought back.',
  errExpenseTooOld: 'This expense is dated more than {d} day ago. Enter it on the PC.',
  lockWait: 'Too many tries. Try again in {s} second.'
};

export function translate(lang: Lang, key: Key, vars?: Record<string, string | number>): string {
  const one = lang === 'en' && Number(vars?.n ?? vars?.s ?? vars?.d) === 1 ? ONE_EN[key] : undefined;
  let text: string = one ?? T[key][LANGS.indexOf(lang)] ?? T[key][1];
  for (const [k, v] of Object.entries(vars ?? {})) text = text.replace(`{${k}}`, String(v));
  return text;
}

/** An item's name in the app's language, falling back to the other two. */
export function nameIn(lang: Lang, names: { ar?: string; en?: string; ku?: string } | undefined): string {
  if (!names) return '';
  return names[lang] || names.ar || names.en || names.ku || '';
}

/** The company's name in the app's language; from an office that doesn't send the three names, the one it gave when paired. */
export const companyName = (lang: Lang, names: Parameters<typeof nameIn>[1], paired: string | undefined): string => nameIn(lang, names) || paired || '';

// ——— numbers as the desktop shows them: Western digits, grouped, the sign and "$" kept with the digits ———

/** Left-to-right isolate: "$1,500.00" keeps its "$" on the left inside Arabic and Kurdish text. */
export const ltr = (text: string) => `⁦${text}⁩`;

/** A phone number kept on one line: no-break spaces between its groups of digits. */
export const onePhone = (phone: string) => phone.trim().replace(/\s+/g, '\u00A0');

const group = (whole: string) => whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** Money in minor units: dinars whole, dollars with cents. */
export function money(amountMinor: number, currency: 'IQD' | 'USD', lang: Lang = 'en'): string {
  const negative = amountMinor < 0;
  const abs = Math.abs(Math.round(amountMinor));
  const text = currency === 'USD' ? `${group(String(Math.floor(abs / 100)))}.${String(abs % 100).padStart(2, '0')}` : group(String(abs));
  if (currency === 'USD') return ltr(`${negative ? '-' : ''}$${text}`);
  return `${ltr((negative ? '-' : '') + text)} ${translate(lang, 'iqdShort')}`;
}

/** A quantity in thousandths: up to three decimals, none when whole. */
export function qty(milli: number): string {
  const negative = milli < 0;
  const abs = Math.abs(Math.round(milli));
  const fraction = String(abs % 1000).padStart(3, '0').replace(/0+$/, '');
  return ltr(`${negative ? '-' : ''}${group(String(Math.floor(abs / 1000)))}${fraction ? `.${fraction}` : ''}`);
}

/** A date (YYYY-MM-DD) in the desktop's order, day first: 11/11/2026. */
export const dateText = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split('-');
  return ltr(`${d}/${m}/${y}`);
};

/** Typed numbers: Arabic-Indic and Persian digits, Arabic separators, as plain digits ("١٬٢٥٠٫٥" → "1250.5"). */
export function parseNumber(text: string): number {
  const western = text
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٬,\s]/g, '')
    .replace(/٫/g, '.');
  return /^\d+(\.\d+)?$/.test(western) ? Number(western) : NaN;
}
