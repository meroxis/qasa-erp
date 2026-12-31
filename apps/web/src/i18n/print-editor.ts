/**
 * The editor of Print design (2.1): the paper itself, where a part is pressed, dragged, added and taken away. Arabic,
 * English and Kurdish (Sorani), in that order, like i18n.ts.
 */
export const PRINT_EDITOR_TEXT = {
  // starting and leaving
  pe_start: ['تعديل على الورقة', 'Edit on the paper', 'دەستکاری لەسەر پەڕە'],
  pe_startHint: [
    'اضغط «تعديل على الورقة» لتحريك أي نص بالماوس، وإضافة ما تريد، وحذف ما لا تريد.',
    'Press “Edit on the paper” to move any text with the mouse, add what you want and take out what you don’t.',
    '«دەستکاری لەسەر پەڕە» دابگرە بۆ ئەوەی هەر نووسینێک بە ماوس بجووڵێنیت، ئەوەی دەتەوێت زیادی بکەیت و ئەوەی ناتەوێت لای ببەیت.'
  ],
  pe_help: [
    'اضغط على أي شيء في الورقة لتعديله، واسحبه لتغيير مكانه. اضغط مرتين على النص للكتابة فيه.',
    'Press anything on the paper to change it, and drag it to move it. Double-click a text to write in it.',
    'هەر شتێکی سەر پەڕەکە دابگرە بۆ گۆڕینی، و ڕایبکێشە بۆ گۆڕینی شوێنی. دوو جار کلیک لە نووسین بکە بۆ نووسین تێیدا.'
  ],
  pe_leave: ['الرجوع إلى الإعدادات البسيطة', 'Back to the simple settings', 'گەڕانەوە بۆ ڕێکخستنە سادەکان'],
  pe_leaveAsk: [
    'سيُحذف ترتيبك على الورقة ويعود التصميم الجاهز. هل تريد المتابعة؟',
    'Your arrangement of the paper will be removed and the ready-made design comes back. Continue?',
    'ڕیزکردنەکەت لەسەر پەڕە دەسڕدرێتەوە و دیزاینە ئامادەکە دەگەڕێتەوە. بەردەوام دەبیت؟'
  ],
  pe_unsavedAsk: [
    'في التصميم تغييرات لم تُحفظ. هل تريد المغادرة من دون حفظها؟',
    'The design has changes that are not saved. Leave without saving them?',
    'دیزاینەکە گۆڕانکاریی پاشەکەوت نەکراوی تێدایە. بەبێ پاشەکەوتکردن دەڕۆیت؟'
  ],
  pe_galleryAsk: [
    'التصميم الجاهز سيحلّ محل ترتيبك على الورقة. هل تريد المتابعة؟',
    'The ready-made design will take the place of your arrangement of the paper. Continue?',
    'دیزاینە ئامادەکە جێی ڕیزکردنەکەت لەسەر پەڕە دەگرێتەوە. بەردەوام دەبیت؟'
  ],
  pe_otherDesign: ['اختيار تصميم جاهز آخر', 'Choose another ready-made design', 'هەڵبژاردنی دیزاینێکی ئامادەی تر'],
  pe_paperOf: ['الورقة', 'The paper', 'پەڕەکە'],

  // the tools above the paper
  pe_tools: ['أدوات التعديل', 'Editing tools', 'ئامرازەکانی دەستکاری'],
  pe_undo: ['تراجع', 'Undo', 'پاشگەزبوونەوە'],
  pe_redo: ['إعادة', 'Redo', 'دووبارەکردنەوە'],
  pe_smaller: ['أصغر', 'Smaller', 'بچووکتر'],
  pe_bigger: ['أكبر', 'Larger', 'گەورەتر'],
  pe_bold: ['خط عريض', 'Bold', 'تۆخ'],
  pe_left: ['إلى اليسار', 'To the left', 'بۆ چەپ'],
  pe_center: ['في الوسط', 'In the middle', 'لە ناوەڕاست'],
  pe_right: ['إلى اليمين', 'To the right', 'بۆ ڕاست'],
  pe_up: ['تحريك إلى الأعلى', 'Move up', 'بردنە سەرەوە'],
  pe_down: ['تحريك إلى الأسفل', 'Move down', 'بردنە خوارەوە'],
  pe_copy: ['نسخة أخرى', 'Another copy', 'کۆپییەکی تر'],
  pe_delete: ['حذف من الورقة', 'Take off the paper', 'لابردن لە پەڕە'],

  // adding
  pe_add: ['إضافة إلى الورقة', 'Add to the paper', 'زیادکردن بۆ پەڕە'],
  pe_addHint: ['اسحب ما تريد إلى مكانه، أو اضغط عليه.', 'Drag what you want to its place, or press it.', 'ئەوەی دەتەوێت ڕایبکێشە بۆ شوێنی خۆی، یان دایبگرە.'],
  pe_grp_own: ['من عندك', 'Your own', 'هی خۆت'],
  pe_grp_paper: ['بيانات الورقة', 'About the paper', 'زانیاریی پەڕە'],
  pe_onPaper: ['موجود على الورقة', 'On the paper', 'لەسەر پەڕەیە'],
  pe_newText: ['اكتب هنا', 'Write here', 'لێرە بنووسە'],

  // the parts
  pe_p_company: ['اسم الشركة', 'Company name', 'ناوی کۆمپانیا'],
  pe_p_companySecond: ['اسم الشركة باللغة الثانية', 'Company name in the second language', 'ناوی کۆمپانیا بە زمانی دووەم'],
  pe_p_title: ['عنوان الورقة', 'Title of the paper', 'سەردێڕی پەڕە'],
  pe_p_number: ['الرقم', 'Number', 'ژمارە'],
  pe_p_barcode: ['باركود الرقم', 'Barcode of the number', 'بارکۆدی ژمارە'],
  pe_p_party: ['اسم الزبون أو المجهز', 'Customer or supplier', 'ناوی کڕیار یان دابینکەر'],
  pe_p_partyPhone: ['هاتف الزبون أو المجهز', 'Customer’s or supplier’s phone', 'تەلەفۆنی کڕیار یان دابینکەر'],
  pe_p_partyAddress: ['عنوان الزبون أو المجهز', 'Customer’s or supplier’s address', 'ناونیشانی کڕیار یان دابینکەر'],
  pe_p_items: ['جدول المواد', 'Table of items', 'خشتەی کاڵاکان'],
  pe_p_accounts: ['جدول الحسابات', 'Table of accounts', 'خشتەی هەژمارەکان'],
  pe_p_tillDetails: ['المدفوع والباقي والدين والنقاط', 'Paid, change, debt and points', 'پارەی دراو، باقی، قەرز و خاڵ'],
  pe_p_thanks: ['عبارة الشكر', 'Thank-you line', 'دێڕی سوپاس'],
  pe_p_signPrepared: ['توقيع المنظِّم', 'Signature: prepared by', 'واژۆی ئامادەکار'],
  pe_p_signReceived: ['توقيع المستلم', 'Signature: received by', 'واژۆی وەرگر'],
  pe_p_text: ['نص', 'Text', 'نووسین'],
  pe_p_line: ['خط', 'Line', 'هێڵ'],
  pe_p_link: ['رمز QR لرابط', 'QR code of a link', 'کۆدی QRی بەستەر'],

  // printed on the till's receipt above a discount
  pe_beforeDiscount: ['قبل الخصم', 'Before discount', 'بەر لە داشکاندن'],

  // the chosen part
  pe_text: ['النص', 'Text', 'نووسین'],
  pe_link: ['الرابط أو النص', 'The link or text', 'بەستەر یان دەق'],
  pe_linkHint: [
    'مثل رابط صفحة المحل، أو رابط واتساب: https://wa.me/9647701234567. يفتحه الزبون بكاميرا هاتفه.',
    'Such as the link of the shop’s page, or a WhatsApp link: https://wa.me/9647701234567. The customer opens it with a phone camera.',
    'وەک بەستەری پەیجی دوکان، یان بەستەری واتساپ: https://wa.me/9647701234567. کڕیار بە کامێرای مۆبایلەکەی دەیکاتەوە.'
  ],
  pe_name: ['الاسم المطبوع', 'Name as printed', 'ناوی چاپکراو'],
  pe_discountName: ['اسم الخصم المطبوع', 'Name of the discount as printed', 'ناوی چاپکراوی داشکاندن'],
  pe_form: ['الشكل', 'How it stands', 'شێوە'],
  pe_form_sides: ['الاسم والقيمة على الجانبين', 'Name and value at the two sides', 'ناو و بەها لە دوو لا'],
  pe_form_inline: ['الاسم: القيمة', 'Name: value', 'ناو: بەها'],
  pe_form_stack: ['الاسم فوق القيمة', 'Name above the value', 'ناو لەسەر بەها'],
  pe_form_value: ['القيمة فقط', 'The value alone', 'تەنها بەها'],
  pe_color: ['اللون', 'Colour', 'ڕەنگ'],
  pe_c_black: ['أسود', 'Black', 'ڕەش'],
  pe_c_grey: ['رمادي', 'Grey', 'خۆڵەمێشی'],
  pe_c_accent: ['لون التصميم', 'The design’s colour', 'ڕەنگی دیزاین'],
  pe_line: ['شكل الخط', 'Kind of line', 'جۆری هێڵ'],
  pe_line_thin: ['رفيع', 'Thin', 'باریک'],
  pe_line_thick: ['سميك', 'Thick', 'ئەستوور'],
  pe_line_dashed: ['متقطع', 'Dashed', 'پچڕپچڕ'],
  pe_line_double: ['مزدوج', 'Double', 'دووانە'],
  pe_gap: ['مسافة فوقه (مم)', 'Space above (mm)', 'بۆشایی لەسەرەوە (ملم)'],
  pe_fill: ['خلفية السطر', 'Behind this row', 'پشتی ئەم ڕیزە'],
  pe_fill_none: ['بلا', 'Nothing', 'هیچ'],
  pe_fill_soft: ['لون فاتح', 'A light ground', 'ڕەنگی کاڵ'],
  pe_fill_accent: ['لون التصميم', 'The design’s colour', 'ڕەنگی دیزاین'],
  pe_fill_box: ['إطار', 'A frame', 'چوارچێوە'],
  pe_width: ['عرض العمود (%)', 'Width of the column (%)', 'پانیی ستوون (%)'],
  pe_fromHeader: ['يأتي هذا النص من «الشعار وترويسة الطباعة» أسفل الصفحة.', 'This comes from “Logo & print header” lower on this page.', 'ئەمە لە «لۆگۆ و سەرپەڕەی چاپ»ی خوارەوەی ئەم پەڕەیە دێت.'],
  pe_fromCompany: ['يأتي اسم الشركة من الإعدادات.', 'The company’s name comes from Settings.', 'ناوی کۆمپانیا لە ڕێکخستنەکانەوە دێت.'],
  pe_openHeader: ['تعديل الترويسة', 'Change the header', 'گۆڕینی سەرپەڕە'],
  pe_nothingNow: ['لا شيء يُطبع هنا الآن؛ يظهر عندما تكون له قيمة.', 'Nothing prints here now; it shows when there is something to print.', 'ئێستا هیچ لێرە چاپ ناکرێت؛ کاتێک شتێک هەبێت دەردەکەوێت.'],

  // the table
  pe_t_form: ['شكل المواد', 'How the items stand', 'شێوەی کاڵاکان'],
  pe_t_table: ['جدول', 'A table', 'خشتە'],
  pe_t_lines: ['اسم ثم الكمية × السعر', 'Name, then quantity × price', 'ناو، پاشان بڕ × نرخ'],
  pe_t_columns: ['الأعمدة', 'Columns', 'ستوونەکان'],
  pe_t_colName: ['اسم العمود', 'Name of the column', 'ناوی ستوون'],
  pe_t_n: ['التسلسل', 'Row number', 'ژمارەی ڕیز'],
  pe_t_earlier: ['تقديم العمود', 'Move the column forward', 'پێشخستنی ستوون'],
  pe_t_later: ['تأخير العمود', 'Move the column back', 'دواخستنی ستوون'],
  pe_t_rules: ['الخطوط', 'Lines', 'هێڵەکان'],
  pe_t_rules_none: ['بلا خطوط', 'None', 'بێ هێڵ'],
  pe_t_rules_rows: ['بين المواد', 'Between the items', 'لە نێوان کاڵاکان'],
  pe_t_rules_dashed: ['متقطعة بين المواد', 'Dashed, between the items', 'پچڕپچڕ لە نێوان کاڵاکان'],
  pe_t_rules_grid: ['حول كل خانة', 'Around every cell', 'بە دەوری هەر خانەیەک'],
  pe_t_head: ['رأس الجدول', 'Heading of the table', 'سەری خشتە'],
  pe_t_head_plain: ['بسيط', 'Plain', 'سادە'],
  pe_t_head_line: ['خط سميك تحته', 'A thick line under it', 'هێڵێکی ئەستوور لە ژێری'],
  pe_t_head_fill: ['ملوّن', 'Coloured', 'ڕەنگین'],
  pe_t_head_soft: ['لون فاتح', 'A light ground', 'ڕەنگی کاڵ'],
  pe_t_stripes: ['صفوف متناوبة اللون', 'Striped rows', 'ڕیزی یەک نا یەک ڕەنگدار'],
  pe_t_currency: ['العملة بجانب كل مبلغ', 'The currency beside every amount', 'دراو لە تەنیشت هەر بڕە پارەیەک'],
  pe_t_centred: ['الأرقام في وسط العمود', 'Numbers in the middle of the column', 'ژمارەکان لە ناوەڕاستی ستوون'],

  pe_notSaved: ['لم يُحفظ التصميم:', 'The design was not saved:', 'دیزاینەکە پاشەکەوت نەکرا:'],

  // what an invoice should not be without
  pe_missing: [
    'هذه الورقة بلا: {list}. يحتاجها الزبون عادةً، ويمكنك إضافتها من القائمة.',
    'This paper is without: {list}. A customer usually needs it; you can add it from the list.',
    'ئەم پەڕەیە ئەمانەی تێدا نییە: {list}. کڕیار زۆرجار پێویستی پێیەتی؛ دەتوانیت لە لیستەکە زیادی بکەیت.'
  ],
  pe_phone: [
    'تطبيق الهاتف يطبع بيانات الفاتورة بترتيبه الخاص، من دون النصوص والرموز والأسماء التي أضفتها هنا.',
    'The phone app prints the invoice’s details in its own arrangement, without the texts, codes and names you add here.',
    'ئەپی مۆبایل زانیاریی پسوولەکە بە ڕیزکردنی خۆی چاپ دەکات، بەبێ ئەو نووسین و کۆد و ناوانەی لێرە زیادیان دەکەیت.'
  ],

  err_pd_rows_empty: ['الورقة فارغة. أضف شيئاً إليها أولاً.', 'The paper is empty. Add something to it first.', 'پەڕەکە بەتاڵە. سەرەتا شتێکی بۆ زیاد بکە.'],
  err_pd_rows_too_many: ['على الورقة أجزاء أو كلمات أكثر من اللازم. احذف بعضها.', 'There are too many parts or words on the paper. Take some off.', 'بەش یان وشەی زۆر لەسەر پەڕەکەیە. هەندێکیان لاببە.'],
  err_pd_rows_table: ['جدول المواد يأتي مرة واحدة وفي سطر وحده.', 'The table of items comes once, in a row of its own.', 'خشتەی کاڵاکان یەک جار دێت، لە ڕیزێکی تەنهای خۆیدا.']
} satisfies Record<string, [string, string, string]>;
