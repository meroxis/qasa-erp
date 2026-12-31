/**
 * What a company checks when it sells medicines (2.1): the customer's licence, and who a controlled medicine goes to.
 * The words say what is recorded in the app and nothing more: never that a licence is genuine, or a sale allowed by
 * law. "The customer's licence" is always written in full: the app's own licence is ترخيص in Arabic and مۆڵەت alone in
 * Kurdish. Arabic, English and Kurdish (Sorani), in that order, like i18n.ts.
 */
export const MEDICINE_RULES_TEXT = {
  /** 409: the company's rule is "refuse"; one text for no number, a date gone by and an order with no customer */
  err_customer_licence_blocked: [
    'لم تتم العملية، حسب إعداد شركتك: لا يوجد رقم إجازة مسجّل للزبون، أو مضى تاريخ إجازته المسجّل، أو لم يُختر زبون. راجع بطاقة الزبون ثم أعد المحاولة.',
    'This was not approved or posted, by your company’s setting: the customer has no licence number recorded, the recorded licence date has passed, or no customer is chosen. Check the customer’s card, then try again.',
    'ئەمە پەسەند یان پۆست نەکرا، بەپێی ڕێکخستنی کۆمپانیاکەت: ژمارەی مۆڵەتی کڕیار تۆمار نەکراوە، یان بەرواری تۆمارکراوی مۆڵەتەکەی تێپەڕیوە، یان کڕیار هەڵنەبژێردراوە. کارتی کڕیارەکە بپشکنە و دووبارە هەوڵ بدەرەوە.'
  ],
  err_licence_no_invalid: [
    'رقم إجازة الزبون طويل: 60 حرفاً على الأكثر.',
    'The customer’s licence number is too long: 60 characters at most.',
    'ژمارەی مۆڵەتی کڕیار درێژە: زۆرترین 60 پیت.'
  ],
  err_licence_expiry_invalid: [
    'تاريخ إجازة الزبون غير صحيح. اختره من التقويم أو اتركه فارغاً.',
    'The customer’s licence date is not a date. Pick it from the calendar, or leave it empty.',
    'بەرواری مۆڵەتی کڕیار دروست نییە. لە ڕۆژژمێرەکە هەڵیبژێرە یان بە بەتاڵی بەجێی بهێڵە.'
  ],
  // The company's rule for a controlled medicine sold with nobody named (Pharmacy → controlled medicines, an admin):
  // one plain sentence for each choice, about what the app then does.
  ph_policyTitle: ['عند بيع دواء خاضع للرقابة بلا اسم مريض', 'When a controlled medicine is sold with no patient named', 'کاتێک دەرمانێکی ژێر چاودێری بەبێ ناوی نەخۆش دەفرۆشرێت'],
  ph_policy_warn: ['اسأل، واسمح بـ«لاحقاً»', 'Ask, and allow “Later”', 'بپرسە، و ڕێگە بە «دواتر» بدە'],
  ph_policy_warnText: [
    'تسأل شاشة البيع عن المريض قبل الترحيل. «لاحقاً» يرحّل البيع بلا تسجيل، ويظهر السطر «ناقصة» في هذا السجل حتى يُسجَّل.',
    'The sale screen asks for the patient before the sale is posted. “Later” posts it without a record, and the line shows as Missing in this log until it is recorded.',
    'شاشەی فرۆشتن پێش پۆستکردن ناوی نەخۆش دەپرسێت. «دواتر» فرۆشتنەکە بەبێ تۆمار پۆست دەکات، و ڕیزەکە لەم تۆمارەدا بە «ناتەواوە» دەردەکەوێت تا تۆمار دەکرێت.'
  ],
  ph_policy_block: ['لا ترحّل البيع', 'Do not post the sale', 'فرۆشتنەکە پۆست مەکە'],
  ph_policy_blockText: [
    'لا يُرحَّل البيع إلا إذا كُتب اسم المريض لكل دواء خاضع للرقابة، أو كان في بطاقة الزبون رقم إجازة. البيع الذي تم والكاشير غير متصل يُسجَّل ويظهر «ناقصة».',
    'The sale is posted only when the patient’s name is typed for each controlled medicine, or the customer’s card has a licence number. A sale made while the till was cut off is still booked, and shows as Missing.',
    'فرۆشتنەکە تەنها کاتێک پۆست دەکرێت کە ناوی نەخۆش بۆ هەر دەرمانێکی ژێر چاودێری نووسرابێت، یان کارتی کڕیار ژمارەی مۆڵەتی تێدابێت. ئەو فرۆشتنەی کاتێک کاشێر بێ پەیوەندی بوو کراوە هەر تۆمار دەکرێت و بە «ناتەواوە» دەردەکەوێت.'
  ],
  // The question before a sale that has a controlled medicine (the till and the sale invoice)
  ph_askTitle: ['لمن هذا الدواء الخاضع للرقابة؟', 'Who is this controlled medicine for?', 'ئەم دەرمانە ژێر چاودێرییە بۆ کێیە؟'],
  ph_askHelpWarn: [
    'اكتب اسم المريض لكل دواء خاضع للرقابة قبل ترحيل البيع. «لاحقاً» يرحّل البيع بلا تسجيل، ويظهر السطر «ناقصة» في سجل الصيدلية.',
    'Type the patient’s name for each controlled medicine before the sale is posted. “Later” posts the sale without a record, and the line shows as Missing in the pharmacy log.',
    'پێش پۆستکردنی فرۆشتنەکە ناوی نەخۆش بۆ هەر دەرمانێکی ژێر چاودێری بنووسە. «دواتر» فرۆشتنەکە بەبێ تۆمار پۆست دەکات، و ڕیزەکە لە تۆماری دەرمانخانەدا بە «ناتەواوە» دەردەکەوێت.'
  ],
  ph_askHelpBlock: [
    'حسب إعداد شركتك، لا يُرحَّل هذا البيع إلا بعد كتابة اسم المريض لكل دواء خاضع للرقابة.',
    'By your company’s setting, this sale is posted only after the patient’s name is typed for each controlled medicine.',
    'بەپێی ڕێکخستنی کۆمپانیاکەت، ئەم فرۆشتنە تەنها دوای نووسینی ناوی نەخۆش بۆ هەر دەرمانێکی ژێر چاودێری پۆست دەکرێت.'
  ],
  ph_askNeedsAll: ['اكتب اسم المريض لكل دواء.', 'Type the patient’s name for each medicine.', 'ناوی نەخۆش بۆ هەر دەرمانێک بنووسە.'],
  ph_sameForAll: ['نفس المريض لباقي الأدوية', 'Same patient for the other medicines', 'هەمان نەخۆش بۆ دەرمانەکانی تر'],
  ph_backToSale: ['رجوع إلى البيع', 'Back to the sale', 'گەڕانەوە بۆ فرۆشتن']
} as const satisfies Record<string, readonly [string, string, string]>;
