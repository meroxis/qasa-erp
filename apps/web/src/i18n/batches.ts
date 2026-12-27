/** Batches and expiry dates (1.1). Arabic, English and Kurdish (Sorani), in that order, like i18n.ts. */
export const BATCH_TEXT = {
  ex_title: ['الصلاحية والوجبات', 'Expiry & batches', 'بەسەرچوون و وەجبەکان'],
  ex_help: [
    'المواد التي تتبع الوجبات: ما قارب انتهاء صلاحيته، وما انتهت صلاحيته، ومخزون كل وجبة في كل مخزن.',
    'Items that track batches: what is near its expiry date, what is past it, and the stock of each batch in each warehouse.',
    'ئەو کاڵایانەی بە وەجبە تۆمار دەکرێن: ئەوەی نزیکە لە بەسەرچوون، ئەوەی بەسەرچووە، و بڕی هەر وەجبەیەک لە هەر کۆگایەکدا.'
  ],
  ex_near: ['قريبة الانتهاء', 'Near expiry', 'نزیک لە بەسەرچوون'],
  ex_expired: ['منتهية الصلاحية', 'Expired', 'بەسەرچووە'],
  ex_stock: ['مخزون الوجبات', 'Batch stock', 'بڕی وەجبەکان'],
  ex_batch: ['الوجبة', 'Batch', 'وەجبە'],
  ex_noNumber: ['بدون رقم', 'No number', 'بێ ژمارە'],
  ex_expiry: ['تاريخ الانتهاء', 'Expiry date', 'بەرواری بەسەرچوون'],
  ex_daysLeft: ['الأيام المتبقية', 'Days left', 'ڕۆژی ماوە'],
  ex_daysAgo: ['منذ {n} يوم', '{n} days ago', 'پێش {n} ڕۆژ'],
  ex_none: ['لا توجد وجبات هنا.', 'No batches here.', 'هیچ وەجبەیەک لێرە نییە.'],
  ex_writeOff: ['شطب المنتهي', 'Write off expired', 'تەلەفکردنی بەسەرچوو'],
  ex_writeOffHelp: [
    'تُنشأ تسوية مخزنية بسبب «منتهية الصلاحية» كمسودة، بأسطر مثبتة على هذه الوجبات؛ راجعها ثم رحّلها.',
    'A stock adjustment for "Expired" is made as a draft, with lines pinned to these batches; check it, then post it.',
    'ڕاستکردنەوەیەکی کۆگا بە هۆکاری «بەسەرچوو» وەک ڕەشنووس دروست دەکرێت، بە ڕیزی بەستراو بەم وەجبانەوە؛ پێیدا بچۆرەوە و پاشان پۆستی بکە.'
  ],
  ex_writeOffMade: ['أُنشئت مسودة الشطب', 'Write-off draft made', 'ڕەشنووسی تەلەفکردن دروست کرا'],
  ex_trackBatches: ['تتبع الوجبات', 'Track batches', 'تۆمارکردن بە وەجبە'],
  ex_trackExpiry: ['تتبع تاريخ الانتهاء', 'Track expiry date', 'تۆمارکردنی بەرواری بەسەرچوون'],
  ex_trackHelp: [
    'تُحفظ الكمية لكل رقم وجبة؛ مع تاريخ الانتهاء يُطلب التاريخ عند الشراء ويُباع الأقرب انتهاءً أولاً.',
    'Quantities are kept per batch number; with expiry dates the date is asked on the way in and the earliest expiry sells first.',
    'بڕ بۆ هەر ژمارەی وەجبەیەک بە جیا تۆمار دەکرێت؛ لەگەڵ بەرواری بەسەرچوون، بەروارەکە لە کاتی کڕیندا داوا دەکرێت و ئەوەی زووتر بەسەردەچێت یەکەم جار دەفرۆشرێت.'
  ],
  ex_arrivesExpired: [
    'تاريخ الانتهاء {date} قبل تاريخ المستند: تصل هذه البضاعة منتهية الصلاحية.',
    'The expiry date {date} is before the document date: these goods arrive already expired.',
    'بەرواری بەسەرچوونی {date} پێش بەرواری بەڵگەنامەکەیە: ئەم کاڵایە بەسەرچوو دەگات.'
  ],
  ex_backAuto: ['الوجبة: تلقائي (الموقوفة أولاً، ثم آخر ما بيع)', 'Batch: automatic (on hold first, then the last sold)', 'وەجبە: خۆکار (یەکەم ئەوەی ڕاگیراوە، پاشان دوایین فرۆشراو)'],
  ex_gone: ['الوجبة المختارة لم تعد في هذا المخزن', 'The chosen batch is no longer in this warehouse', 'وەجبە هەڵبژێردراوەکە چیتر لەم کۆگایەدا نییە'],
  ex_auto: ['تلقائي (الأقرب انتهاءً)', 'Automatic (earliest expiry)', 'خۆکار (نزیکترین بەسەرچوون)'],
  ex_batchNo: ['رقم الوجبة', 'Batch no.', 'ژمارەی وەجبە'],
  ex_confirmExpired: [
    'في الفاتورة مواد منتهية الصلاحية. هل تريد بيعها رغم ذلك؟ يُسجَّل ذلك في سجل التدقيق.',
    'This sale takes stock that is past its expiry date. Sell it anyway? This is written to the audit log.',
    'لەم پسوولەیەدا کاڵای بەسەرچوو هەیە. هەر دەیفرۆشیت؟ ئەمە لە تۆماری وردبینیدا دەنووسرێت.'
  ],
  ex_sellAnyway: ['بِع رغم ذلك', 'Sell anyway', 'هەر بیفرۆشە'],
  // two counts in one line: said as "label: count", which reads right for one, two and many (1.4.1)
  ex_alert: ['وجبات منتهية: {e}، وتنتهي خلال {d} يوماً: {n}', 'Batches expired: {e}; expiring within {d} days: {n}', 'وەجبەی بەسەرچوو: {e}، ئەوانەی لە ماوەی {d} ڕۆژدا بەسەردەچن: {n}'],
  ex_settings: ['الصلاحية والوجبات', 'Expiry & batches', 'بەسەرچوون و وەجبەکان'],
  ex_nearDays: ['أيام التنبيه قبل الانتهاء', 'Days of warning before expiry', 'ڕۆژانی ئاگادارکردنەوە پێش بەسەرچوون'],
  ex_policy: ['بيع المنتهي الصلاحية', 'Selling expired stock', 'فرۆشتنی کاڵای بەسەرچوو'],
  ex_policyBlock: ['ممنوع', 'Not allowed', 'ڕێگەپێنەدراو'],
  ex_policyWarn: ['بعد التأكيد (يُسجَّل)', 'After a confirmation (recorded)', 'دوای پشتڕاستکردنەوە (تۆمار دەکرێت)'],
  ex_defaultExpiry: ['المواد الجديدة تتبع تاريخ الانتهاء', 'New items track expiry dates', 'بۆ کاڵا نوێیەکان بەرواری بەسەرچوون تۆمار بکرێت'],
  ex_state_expired: ['منتهية', 'Expired', 'بەسەرچووە'],
  ex_state_near: ['قريبة', 'Near', 'نزیکە'],
  ex_state_ok: ['سليمة', 'Good', 'باشە'],
  src_batch_start: ['بدء تتبع الوجبات', 'Batches switched on', 'دەستپێکردنی وەجبە'],
  err_expiry_required: ['السطر {n}: اكتب تاريخ الانتهاء.', 'Line {n}: enter the expiry date.', 'ڕیزی {n}: بەرواری بەسەرچوون بنووسە.'],
  err_expiry_invalid: ['السطر {n}: تاريخ الانتهاء غير صحيح.', 'Line {n}: the expiry date isn’t valid.', 'ڕیزی {n}: بەرواری بەسەرچوون دروست نییە.'],
  err_batch_expiry_differs: [
    'السطر {n}: رقم الوجبة هذا موجود بتاريخ انتهاء آخر.',
    'Line {n}: this batch number already has another expiry date.',
    'ڕیزی {n}: ئەم ژمارەی وەجبەیە پێشتر بەرواری بەسەرچوونی تری هەیە.'
  ],
  err_batch_expired: [
    'السطر {n}: المتوفر من غير المنتهي {a} فقط؛ الباقي منتهي الصلاحية.',
    'Line {n}: only {a} is within its expiry date; the rest has expired.',
    'ڕیزی {n}: تەنها {a} بەسەرنەچووە؛ ئەوانی تر بەسەرچوون.'
  ],
  err_batch_insufficient: ['السطر {n}: لا تكفي الكمية في الوجبة (المتوفر {a}).', 'Line {n}: not enough in the batch ({a} available).', 'ڕیزی {n}: بڕی وەجبەکە بەس نییە ({a} هەیە).'],
  err_batch_invalid: ['السطر {n}: الوجبة ليست لهذه المادة.', 'Line {n}: that batch isn’t this item’s.', 'ڕیزی {n}: ئەو وەجبەیە هی ئەم کاڵایە نییە.'],
  err_batch_no_invalid: ['السطر {n}: رقم الوجبة أطول من 40 حرفاً.', 'Line {n}: the batch number is longer than 40 characters.', 'ڕیزی {n}: ژمارەی وەجبە لە 40 پیت درێژترە.'],
  err_batch_no_invalid_number: ['رقم الوجبة أطول من 40 حرفاً.', 'The batch number is longer than 40 characters.', 'ژمارەی وەجبە لە 40 پیت درێژترە.'],
  err_batch_in_use: ['خرجت كمية من هذه الوجبة؛ لا يتغير رقمها ولا تاريخها.', 'Stock has left this batch; its number and date no longer change.', 'بڕێک لەم وەجبەیە دەرچووە؛ ژمارە و بەروارەکەی ناگۆڕێن.'],
  err_batch_number_taken: ['رقم الوجبة موجود لهذه المادة.', 'That batch number is already used for this item.', 'ئەو ژمارەی وەجبەیە بۆ ئەم کاڵایە هەیە.'],
  err_batch_expiry_taken: ['للمخزون بلا رقم وجبة هذا التاريخ من قبل.', 'Stock with no batch number already has that expiry date.', 'کاڵای بێ ژمارەی وەجبە پێشتر ئەم بەروارەی هەیە.'],
  // 2.1: a batch on hold ("ڕاگرتن" / "إيقاف"): kept from being sold until someone else releases it
  ex_held: ['موقوفة', 'On hold', 'ڕاگیراوە'],
  ex_heldSince: ['موقوفة منذ {d} ({u})', 'On hold since {d} ({u})', 'لە {d}ـەوە ڕاگیراوە ({u})'],
  ex_hold: ['إيقاف', 'Hold', 'ڕاگرتن'],
  ex_release: ['رفع الإيقاف', 'Release', 'لابردنی ڕاگرتن'],
  ex_holdTitle: ['إيقاف وجبة عن البيع', 'Put a batch on hold', 'ڕاگرتنی فرۆشتنی وەجبەیەک'],
  ex_holdHelp: [
    'الوجبة الموقوفة لا تُباع ولا تُحمَّل في سيارة مندوب، من أي مخزن، إلى أن يُرفع الإيقاف. يبقى ممكناً نقلها إلى مخزن آخر وإرجاعها إلى المجهز وشطبها. لا تتغير كمية المخزن ولا القيود.',
    'A batch on hold can’t be sold or loaded into a rep’s van, from any warehouse, until it is released. It can still be moved to another warehouse, sent back to the supplier or written off. The stock and the books don’t change.',
    'وەجبەی ڕاگیراو لە هیچ کۆگایەکەوە نافرۆشرێت و لە ئۆتۆمبێلی نوێنەر بار ناکرێت، تا ڕاگرتنەکەی لادەبرێت. هێشتا دەتوانرێت بگوازرێتەوە بۆ کۆگایەکی تر، بگەڕێنرێتەوە بۆ دابینکەر یان تەلەف بکرێت. بڕی کۆگا و قەیدەکان ناگۆڕێن.'
  ],
  ex_holdNoNumber: [
    'هذا المخزون بلا رقم وجبة: يُوقف كل ما في المخازن من هذه المادة بلا رقم وبتاريخ الانتهاء نفسه، وكذلك ما يصل منه لاحقاً.',
    'This stock has no batch number: all stock of this item with no number and the same expiry date goes on hold, and so does what arrives later.',
    'ئەم کاڵایە ژمارەی وەجبەی نییە: هەموو ئەوەی لەم کاڵایە بێ ژمارەیە و هەمان بەرواری بەسەرچوونی هەیە ڕادەگیرێت، و ئەوەش کە دواتر دەگات.'
  ],
  ex_releaseTitle: ['رفع الإيقاف عن وجبة', 'Release a batch', 'لابردنی ڕاگرتنی وەجبەیەک'],
  ex_releaseHelp: [
    'بعد رفع الإيقاف تُباع الوجبة كغيرها. إذا كان فريقك يدخل بأسماء المستخدمين، فلا يرفع الإيقاف من وضعه ما دام هناك شخص آخر له صلاحية المصادقة.',
    'Once released, the batch sells like any other. When your team signs in, the person who put it on hold can’t release it while someone else may approve entries.',
    'دوای لابردنی ڕاگرتن، وەجبەکە وەک ئەوانی تر دەفرۆشرێت. ئەگەر تیمەکەت بە ناوی بەکارهێنەر دەچنە ژوورەوە، ئەوەی ڕایگرتووە ناتوانێت لایببات تا کەسێکی تر هەبێت دەسەڵاتی پەسەندکردنی هەبێت.'
  ],
  ex_holdReason: ['السبب (يُكتب في سجل التدقيق)', 'Reason (written to the audit log)', 'هۆکار (لە تۆماری وردبینیدا دەنووسرێت)'],
  ex_why: ['سبب الإيقاف', 'Reason for the hold', 'هۆکاری ڕاگرتن'],
  ex_holdDone: ['أُوقفت الوجبة', 'The batch is on hold', 'وەجبەکە ڕاگیرا'],
  ex_releaseDone: ['رُفع الإيقاف عن الوجبة', 'The batch is released', 'ڕاگرتنی وەجبەکە لابرا'],
  ex_returnSupplier: ['إرجاع إلى هذا المجهز', 'Return to this supplier', 'گەڕاندنەوە بۆ ئەم دابینکەرە'],
  err_batch_held: [
    'السطر {n}: إحدى وجبات هذه المادة موقوفة. المتوفر من دونها {a}.',
    'Line {n}: a batch of this item is on hold. {a} is available without it.',
    'ڕیزی {n}: وەجبەیەکی ئەم کاڵایە ڕاگیراوە. بەبێ ئەو {a} هەیە.'
  ],
  err_batch_on_hold: [
    'هناك وجبة موقوفة. ارفع الإيقاف عنها أولاً، ثم غيّر هذا.',
    'There is a batch on hold. Release it first, then change this.',
    'وەجبەیەک ڕاگیراوە. سەرەتا ڕاگرتنەکەی لاببە، پاشان ئەمە بگۆڕە.'
  ],
  err_batch_already_held: ['هذه الوجبة موقوفة من قبل.', 'This batch is already on hold.', 'ئەم وەجبەیە پێشتر ڕاگیراوە.'],
  err_batch_not_held: ['هذه الوجبة ليست موقوفة.', 'This batch isn’t on hold.', 'ئەم وەجبەیە ڕانەگیراوە.'],
  err_batch_same_person: [
    'أنت من أوقف هذه الوجبة: يرفع الإيقاف شخص آخر له صلاحية المصادقة.',
    'You put this batch on hold: someone else who may approve entries releases it.',
    'تۆ ئەم وەجبەیەت ڕاگرتووە: کەسێکی تر کە دەسەڵاتی پەسەندکردنی هەیە لایدەبات.'
  ],
  err_value_invalid: ['القيمة غير صحيحة.', 'The value isn’t valid.', 'بەهاکە دروست نییە.']
} as const;
