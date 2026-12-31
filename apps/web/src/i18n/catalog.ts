/** Subcategories, brands and starter lists (1.1). Arabic, English and Kurdish (Sorani), in that order. */
export const CATALOG_TEXT = {
  cat_parent: ['التصنيف الرئيسي', 'Parent category', 'پۆلی سەرەکی'],
  cat_topLevel: ['— تصنيف رئيسي —', '— Top-level category —', '— پۆلی سەرەکی —'],
  cat_newSub: ['تصنيف فرعي', 'Subcategory', 'پۆلی لاوەکی'],
  cat_subs: ['الفرعية', 'Subcategories', 'لاوەکییەکان'],
  err_category_parent_invalid: [
    'لا يصلح هذا التصنيف رئيسياً: يجب أن يكون تصنيفاً رئيسياً فعّالاً (مستويان فقط).',
    'That parent can’t be used: it must be an active top-level category (two levels only).',
    'ئەو پۆلە ناکرێتە سەرەکی: دەبێت پۆلێکی سەرەکیی چالاک بێت (تەنها دوو ئاست).'
  ],
  err_category_has_subcategories: [
    'لهذا التصنيف تصنيفات فرعية، فيبقى تصنيفاً رئيسياً.',
    'This category has subcategories, so it stays a top-level category.',
    'ئەم پۆلە پۆلی لاوەکیی هەیە، بۆیە پۆلی سەرەکی دەمێنێتەوە.'
  ],
  err_too_many: ['بلغت القائمة حدها الأعلى.', 'The list has reached its limit.', 'لیستەکە گەیشتووەتە سنووری خۆی.'],
  bnd_title: ['الماركات', 'Brands', 'براندەکان'],
  bnd_brand: ['الماركة', 'Brand', 'براند'],
  bnd_none: ['بلا ماركة', 'No brand', 'بێ براند'],
  bnd_all: ['كل الماركات', 'All brands', 'هەموو براندەکان'],
  bnd_new: ['ماركة جديدة', 'New brand', 'براندی نوێ'],
  bnd_help: [
    'ماركات المواد: قائمة واحدة لكل المواد، ومنها قطع السيارات. يُكتب اسم الماركة كما هو، ويمكن إضافة كتابته بالعربية والكردية.',
    'The brands of your items: one list for every item, car parts included. A brand is written as it is; an Arabic and a Kurdish spelling can be added.',
    'براندی کاڵاکان: یەک لیست بۆ هەموو کاڵاکان، بە پارچەی ئۆتۆمبێلیشەوە. ناوی براند وەک خۆی دەنووسرێت؛ دەتوانیت نووسینی عەرەبی و کوردیشی بۆ زیاد بکەیت.'
  ],
  bnd_name: ['اسم الماركة', 'Brand name', 'ناوی براند'],
  bnd_nameAr: ['الكتابة بالعربية (اختياري)', 'Arabic spelling (optional)', 'نووسینی عەرەبی (ئارەزوومەندانە)'],
  bnd_nameKu: ['الكتابة بالكردية (اختياري)', 'Kurdish spelling (optional)', 'نووسینی کوردی (ئارەزوومەندانە)'],
  bnd_country: ['بلد المنشأ', 'Country of origin', 'وڵاتی بەرهەمهێنان'],
  bnd_saved: ['حُفظت الماركة', 'Brand saved', 'براندەکە پاشەکەوت کرا'],
  bnd_add: ['إضافة ماركة', 'Add a brand', 'زیادکردنی براند'],
  err_brand_exists: ['توجد ماركة بهذا الاسم.', 'A brand with that name exists already.', 'براندێک بەو ناوە هەیە.'],
  err_brand_invalid: ['الماركة غير موجودة أو متوقفة.', 'That brand doesn’t exist or is switched off.', 'ئەو براندە نییە یان ناچالاکە.'],
  err_brand_name_too_long: ['اسم الماركة أطول من 100 حرف.', 'The brand name is longer than 100 characters.', 'ناوی براندەکە لە 100 پیت درێژترە.'],
  err_country_invalid: ['اختر البلد من القائمة.', 'Choose the country from the list.', 'وڵاتەکە لە لیستەکە هەڵبژێرە.'],
  st_add: ['إضافة قائمة جاهزة', 'Add a starter list', 'زیادکردنی لیستی ئامادە'],
  st_help: [
    'تصنيفات وتصنيفات فرعية وماركات معروفة لنوع تجارتك، تعدّلها بعد ذلك كما تشاء. ما هو موجود بالاسم نفسه لا يُضاف، فالإضافة مرتين لا تكرر شيئاً.',
    'Categories, subcategories and well-known brands for your trade, to change as you like afterwards. Anything already there by name is skipped, so adding it twice adds nothing twice.',
    'پۆل و پۆلی لاوەکی و براندی ناسراو بۆ جۆری بازرگانییەکەت، دواتر چۆنت بوێت دەیانگۆڕیت. ئەوەی بە هەمان ناو هەیە زیاد ناکرێتەوە، بۆیە دووجار زیادکردن هیچ دووبارە ناکاتەوە.'
  ],
  st_trade: ['نوع التجارة', 'Trade', 'جۆری بازرگانی'],
  st_added: ['أُضيف: تصنيفات {c}، تصنيفات فرعية {s}، ماركات {b}.', 'Added — categories: {c}, subcategories: {s}, brands: {b}.', '{c} پۆل و {s} پۆلی لاوەکی و {b} براند زیاد کران.'],
  ro_title: ['مواد للطلب', 'Reorder', 'کاڵا بۆ داواکردنەوە'],
  ro_count: ['{n} مادة عند حدها الأدنى أو تحته', '{n} items at or below their minimum', '{n} کاڵا گەیشتوونەتە کەمترین بڕی خۆیان یان لەوە کەمترن'],
  ro_help: [
    'المواد التي بلغ مخزونها حدها الأدنى أو نزل عنه: حد المادة نفسها، أو حد تصنيفها إن لم يكن لها حد.',
    'Items whose stock is at or below their minimum: the item’s own, or its category’s when it has none.',
    'ئەو کاڵایانەی بڕی کۆگایان گەیشتووەتە کەمترین بڕ یان لەوە کەمترە: هی خودی کاڵاکە، یان هی پۆلەکەی ئەگەر خۆی نەیبێت.'
  ],
  ro_none: ['لا توجد مادة عند حدها الأدنى.', 'No item is at its minimum.', 'هیچ کاڵایەک لە کەمترین بڕی خۆیدا نییە.'],
  ro_short: ['الناقص', 'Short by', 'کەمی'],
  ro_categoryMinimum: ['الحد الأدنى لمواد التصنيف', 'Minimum for its items', 'کەمترین بڕ بۆ کاڵاکانی'],
  ro_categoryHelp: ['يُستعمل للمواد التي ليس لها حد أدنى خاص بها.', 'Used for items that have no minimum of their own.', 'بۆ ئەو کاڵایانە بەکاردێت کە کەمترین بڕی خۆیان نییە.'],
  err_reorder_invalid: ['الحد الأدنى غير صحيح.', 'The minimum isn’t valid.', 'کەمترین بڕەکە دروست نییە.'],
  ro_minimum: ['الحد الأدنى للمخزون', 'Minimum stock', 'کەمترین بڕی کۆگا'],
  cat_filterItems: ['عرض مواد التصنيف', 'Show items of a category', 'پیشاندانی کاڵاکانی پۆلێک'],
  cat_back: ['رجوع', 'Back', 'گەڕانەوە'],
  rp_byCategory: ['المبيعات حسب التصنيف', 'Sales by category', 'فرۆشتن بەپێی پۆل'],
  rp_byBrand: ['المبيعات حسب الماركة', 'Sales by brand', 'فرۆشتن بەپێی براند'],
  rp_uncategorised: ['بلا تصنيف', 'Uncategorised', 'بێ پۆل'],
  rp_noBrand: ['بلا ماركة', 'No brand', 'بێ براند'],
  rp_direct: ['في التصنيف نفسه', 'In the category itself', 'لە خودی پۆلەکەدا'],
  md_fCategory: ['التصنيف', 'Category', 'پۆل'],
  md_fSubcategory: ['التصنيف الفرعي', 'Subcategory', 'پۆلی لاوەکی'],
  md_fBrand: ['الماركة', 'Brand', 'براند'],
  md_fPurchasePrice: ['سعر الشراء (بعملة الصف)', 'Purchase price (in the row’s currency)', 'نرخی کڕین (بە دراوی ڕیزەکە)'],
  md_fOpeningQty: ['كمية أول المدة', 'Opening quantity', 'بڕی سەرەتای کۆگا'],
  err_md_subcategory_without_category: ['الصف {n}: تصنيف فرعي بلا تصنيف رئيسي.', 'Row {n}: a subcategory without its category.', 'ڕیزی {n}: پۆلی لاوەکی بێ پۆلی سەرەکی.'],
  err_md_item_has_moves: [
    'الصف {n}: لهذه المادة حركات مخزنية، فلا تُضاف لها كمية أول المدة.',
    'Row {n}: this item has stock moves already, so no opening quantity is added to it.',
    'ڕیزی {n}: ئەم کاڵایە جووڵەی کۆگای هەیە، بۆیە بڕی سەرەتای بۆ زیاد ناکرێت.'
  ],
  so_title: ['البدء من جديد بدفاتر فارغة', 'Start over with empty books', 'دەستپێکردنەوە بە دەفتەری بەتاڵ'],
  so_help: [
    'يحفظ نسخة احتياطية أولاً، ثم يضع ملف الشركة الحالي جانباً في مجلد البيانات (لا يُحذف) ويفتح شركة فارغة لإعدادها من البداية. يبقى الترخيص وتفعيل هذا الحاسوب.',
    'Saves a backup first, then keeps the current company file aside in the data folder (it is never deleted) and opens an empty company to set up from the start. The licence and this PC’s activation stay.',
    'سەرەتا باکئەپێک پاشەکەوت دەکات، پاشان فایلی ئێستای کۆمپانیا لە بوخچەی داتادا هەڵدەگرێت (هەرگیز ناسڕدرێتەوە) و کۆمپانیایەکی بەتاڵ دەکاتەوە بۆ ڕێکخستن لە سەرەتاوە. مۆڵەتی بەرنامە و چالاککردنی ئەم کۆمپیوتەرە دەمێننەوە.'
  ],
  so_button: ['البدء من جديد', 'Start over', 'دەستپێکردنەوە'],
  so_warning: [
    'ستبدأ الشركة فارغة: لا حسابات ولا مواد ولا فواتير. لإرجاع الدفاتر القديمة استرجع النسخة الاحتياطية من الإعدادات ← النسخ الاحتياطي.',
    'The company will start empty: no accounts, items or invoices. To get the old books back, restore the backup in Settings → Backups.',
    'کۆمپانیاکە بەتاڵ دەست پێدەکات: نە هەژمار، نە کاڵا، نە پسوولە. بۆ گەڕاندنەوەی دەفتەرە کۆنەکان، باکئەپەکە لە ڕێکخستنەکان ← باکئەپ بگەڕێنەوە.'
  ],
  so_username: ['اسم مستخدم المدير', 'Admin user name', 'ناوی بەکارهێنەری بەڕێوەبەر'],
  so_password: ['كلمة مرور المدير', 'Admin password', 'وشەی نهێنیی بەڕێوەبەر'],
  so_confirm: ['اكتب اسم الشركة للتأكيد', 'Type the company’s name to confirm', 'ناوی کۆمپانیاکە بنووسە بۆ دڵنیابوونەوە'],
  so_working: ['يحفظ النسخة الاحتياطية…', 'Saving the backup…', 'باکئەپ پاشەکەوت دەکرێت…'],
  so_done: ['حُفظت النسخة الاحتياطية؛ يُعاد تشغيل البرنامج بشركة فارغة.', 'The backup is saved; the app restarts with an empty company.', 'باکئەپەکە پاشەکەوت کرا؛ بەرنامەکە بە کۆمپانیایەکی بەتاڵ دەست پێدەکاتەوە.'],
  so_err_invalid_login: [
    'اسم المستخدم أو كلمة المرور غير صحيحة. يلزم مدير له كلمة مرور (الإعدادات ← المستخدمون).',
    'The user name or password is wrong. An admin with a password is needed (Settings → Users).',
    'ناوی بەکارهێنەر یان وشەی نهێنی هەڵەیە. بەڕێوەبەرێک بە وشەی نهێنی پێویستە (ڕێکخستنەکان ← بەکارهێنەران).'
  ],
  so_err_not_admin: ['هذا المستخدم ليس مديراً.', 'This user isn’t an admin.', 'ئەم بەکارهێنەرە بەڕێوەبەر نییە.'],
  so_err_confirmation: ['الاسم المكتوب ليس اسم الشركة.', 'What you typed isn’t the company’s name.', 'ئەوەی نووسیت ناوی کۆمپانیاکە نییە.'],
  so_err_backup_failed: [
    'تعذّر حفظ النسخة الاحتياطية، فلم يتغير شيء. راجع الإعدادات ← النسخ الاحتياطي.',
    'The backup could not be saved, so nothing was changed. See Settings → Backups.',
    'باکئەپەکە پاشەکەوت نەکرا، بۆیە هیچ نەگۆڕا. ڕێکخستنەکان ← باکئەپ ببینە.'
  ],
  so_err_too_many_attempts: ['محاولات كثيرة؛ أعد المحاولة بعد {s} ثانية.', 'Too many tries; try again in {s} seconds.', 'هەوڵی زۆر؛ دوای {s} چرکە دووبارە هەوڵ بدەوە.'],
  so_err_office_client: [
    'هذا الحاسوب متصل بخادم المكتب؛ يُبدأ من جديد على الحاسوب الذي يحفظ الدفاتر فقط.',
    'This PC is connected to an office server; starting over is done only on the PC that keeps the books.',
    'ئەم کۆمپیوتەرە بە ڕاژەکاری نووسینگەوە بەستراوە؛ دەستپێکردنەوە تەنها لەسەر ئەو کۆمپیوتەرە دەکرێت کە دەفتەرەکان هەڵدەگرێت.'
  ],
  so_err_start_over_on_server: [
    'الدفاتر على خادم قاعدة بيانات؛ أعدها أولاً إلى ملف شركة (الإعدادات ← قاعدة البيانات).',
    'The books are on a database server; move them back to a company file first (Settings → Database).',
    'دەفتەرەکان لەسەر ڕاژەکاری داتابەیسن؛ سەرەتا بیانگەڕێنەوە بۆ فایلی کۆمپانیا (ڕێکخستنەکان ← داتابەیس).'
  ],
  so_err_error: ['حدث خطأ، فلم يتغير شيء.', 'Something went wrong, so nothing was changed.', 'هەڵەیەک ڕوویدا، بۆیە هیچ نەگۆڕا.'],
  cs_limit: ['حصر جزء من المخزن:', 'Count part of the stock:', 'جەردی بەشێکی کۆگا:'],
  cs_limitHelp: [
    'اختر تصنيفات (مع فرعياتها) أو ماركات قبل البدء؛ لا تُعدّ ولا تُسوّى إلا موادها.',
    'pick categories (with their subcategories) or brands before you start; only their items are counted and adjusted.',
    'پێش دەستپێکردن پۆل (لەگەڵ لاوەکییەکانیان) یان براند هەڵبژێرە؛ تەنها کاڵاکانیان دەژمێردرێن و ڕاست دەکرێنەوە.'
  ],
  cs_addCategory: ['+ تصنيف', '+ Category', '+ پۆل'],
  cs_addBrand: ['+ ماركة', '+ Brand', '+ براند'],
  cs_limited: ['هذا الجرد محصور في: {s}. المواد الأخرى لا تتغير.', 'This count covers only: {s}. Other items are left as they are.', 'ئەم جەردە تەنها ئەمانە دەگرێتەوە: {s}. کاڵاکانی تر وەک خۆیان دەمێننەوە.'],
  err_item_outside_count: ['السطر {n}: هذه المادة ليست ضمن هذا الجرد.', 'Line {n}: that item is not part of this count.', 'ڕیزی {n}: ئەو کاڵایە بەشێک نییە لەم جەردە.'],
  err_count_scope_invalid: ['حدود الجرد غير صحيحة.', 'The count’s limits aren’t valid.', 'سنووری جەردەکە دروست نییە.'],
  rn_title: ['تجديد الترخيص', 'Licence renewal', 'نوێکردنەوەی مۆڵەتی بەرنامە'],
  rn_days: ['ينتهي ترخيصك بعد {n} يوم.', 'Your licence ends in {n} days.', 'مۆڵەتی بەرنامەکەت {n} ڕۆژی تر کۆتایی دێت.'],
  rn_today: ['اليوم آخر يوم في ترخيصك.', 'Today is the last day of your licence.', 'ئەمڕۆ دوا ڕۆژی مۆڵەتی بەرنامەکەتە.'],
  rn_grace: [
    'انتهى ترخيصك؛ يبقى يعمل {n} يوم آخر، ثم تعود الشركة إلى الخطة المجانية (تبقى البيانات كما هي).',
    'Your licence has ended; it keeps working for {n} more days, then the company goes back to Free (the data stays as it is).',
    'مۆڵەتی بەرنامەکەت کۆتایی هات؛ {n} ڕۆژی تر هەر کار دەکات، پاشان کۆمپانیاکە دەگەڕێتەوە بۆ پلانی بەخۆڕایی (داتاکان وەک خۆیان دەمێننەوە).'
  ],
  rn_renew: ['تجديد', 'Renew', 'نوێکردنەوە'],
  rn_later: ['ذكّرني لاحقاً', 'Remind me later', 'دواتر بیرم بخەرەوە'],
  bc_onClose: ['نسخة احتياطية عند إغلاق قاصة ERP', 'Back up when I close Qasa ERP', 'باکئەپ کاتێک قاسە ERP دادەخەم'],
  bc_help: [
    'إذا تغيرت الدفاتر منذ آخر مرة، يحفظ الإغلاق نسخة احتياطية (مشفّرة إن وُضعت كلمة مرور)، ويرسلها إلى النسخ السحابي إن كان موصولاً. دقيقة على الأكثر، ويمكن تخطيها؛ لا تُحفظ عند إطفاء Windows.',
    'When the books changed since the last time, closing saves a backup (encrypted when a password is set) and sends it to the cloud backup when one is connected. A minute at most, and it can be skipped; none is made while Windows shuts down.',
    'ئەگەر دەفتەرەکان لە دوایین جارەوە گۆڕابن، داخستن باکئەپێک پاشەکەوت دەکات (شفرەکراو ئەگەر وشەی نهێنی دانرابێت) و دەینێرێت بۆ باکئەپی هەور ئەگەر پەیوەست کرابێت. ئەوپەڕی خولەکێک دەخایەنێت و دەتوانیت بازی بدەیت؛ لە کاتی کوژاندنەوەی Windows باکئەپ ناکرێت.'
  ],
  bc_folder: ['ونسخة منها إلى مجلد', 'And a copy to a folder', 'و کۆپییەک بۆ بوخچەیەک'],
  bc_noFolder: ['لا شيء', 'None', 'هیچ'],
  bc_noFolderButton: ['بلا مجلد', 'No folder', 'بێ بوخچە'],
  bc_folderHelp: [
    'قرص USB أو مجلد OneDrive أو Dropbox أو iCloud؛ لا تُنسخ نسخة غير مشفّرة إلى مجلد مُزامَن مع الإنترنت.',
    'A USB disk, or a OneDrive, Dropbox or iCloud folder; a copy that isn’t encrypted is never copied to a folder synced to the internet.',
    'دیسکی USB، یان بوخچەی OneDrive یان Dropbox یان iCloud؛ کۆپیی شفرەنەکراو هەرگیز ناخرێتە بوخچەیەکەوە کە لەگەڵ ئینتەرنێت هاوکات دەکرێت.'
  ],
  bc_failed: ['تعذّرت النسخة عند آخر إغلاق: {e}', 'The backup at the last closing failed: {e}', 'باکئەپی دوایین داخستن سەرکەوتوو نەبوو: {e}'],
  st_nothing: ['القائمة موجودة كلها؛ لم يُضف شيء.', 'Everything in the list is there already; nothing was added.', 'هەموو لیستەکە هەیە؛ هیچ زیاد نەکرا.']
} as const;
