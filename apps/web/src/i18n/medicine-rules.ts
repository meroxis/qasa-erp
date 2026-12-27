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
  ]
} as const satisfies Record<string, readonly [string, string, string]>;
