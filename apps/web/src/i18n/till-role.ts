/**
 * 2.0.3: the window that shows an admin which cashiers can't sell since an update, and gives them the till.
 * Arabic, English and Kurdish (Sorani), in that order, like i18n.ts.
 */
export const TILL_ROLE_TEXT = {
  trl_title: ['من يبيع بنقطة البيع؟', 'Who sells at the till?', 'کێ بە خاڵی فرۆشتن دەفرۆشێت؟'],
  trl_text: [
    'في الإصدارات الجديدة يحتاج البيع بنقطة البيع إلى دور «نقطة البيع (الكاشير)». هؤلاء باعوا بها من قبل وليس لديهم هذا الدور بعد، فلا يستطيعون البيع الآن:',
    'In newer versions, selling at the till needs the “Point of sale” role. These people sold there before and don’t have the role yet, so they can’t sell now:',
    'لە وەشانە نوێکاندا، فرۆشتن بە خاڵی فرۆشتن پێویستی بە ڕۆڵی «خاڵی فرۆشتن (کاشێر)» هەیە. ئەم کەسانە پێشتر پێی فرۆشتوویانە و هێشتا ئەو ڕۆڵەیان نییە، بۆیە ئێستا ناتوانن بفرۆشن:'
  ],
  trl_give: ['امنحهم نقطة البيع', 'Give them the till', 'خاڵی فرۆشتنیان پێ بدە'],
  trl_notNow: ['ليس الآن', 'Not now', 'ئێستا نا'],
  trl_never: ['لا تسأل مرة أخرى', 'Don’t ask again', 'جارێکی تر مەپرسە'],
  trl_unticked: [
    'من تتركه بلا علامة يبقى كما هو ولا نسأل عنه مرة أخرى. يمكنك تغيير ذلك في أي وقت من «المستخدمون».',
    'Anyone you leave unticked stays as they are, and we won’t ask about them again. You can change this any time in Users.',
    'ئەوەی بێ نیشانە جێی دەهێڵیت وەک خۆی دەمێنێتەوە و جارێکی تر لەبارەیەوە ناپرسین. هەر کاتێک بتەوێت دەتوانیت لە «بەکارهێنەران» بیگۆڕیت.'
  ],
  trl_given: ['يستطيعون البيع بنقطة البيع الآن.', 'They can sell at the till now.', 'ئێستا دەتوانن بە خاڵی فرۆشتن بفرۆشن.'],
  trl_answered: ['تم الجواب عن هذا من حاسوب آخر.', 'This was already answered on another PC.', 'پێشتر لە کۆمپیوتەرێکی ترەوە وەڵامی ئەمە دراوەتەوە.'],
  err_till_role_changed: [
    'تغيّر المستخدمون في هذه الأثناء، فلم يتغير شيء. راجع القائمة ثم اضغط مرة أخرى.',
    'The users changed meanwhile, so nothing was changed. Look at the list and press again.',
    'لەم کاتەدا بەکارهێنەرەکان گۆڕان، بۆیە هیچ شتێک نەگۆڕدرا. سەیری لیستەکە بکە و دووبارە دایبگرە.'
  ]
} as const satisfies Record<string, readonly [string, string, string]>;
