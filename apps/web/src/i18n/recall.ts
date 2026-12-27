/**
 * Batch recall (2.1): one batch, where it is and who has it. "سحب" and "کێشانەوە" are the words for taking a batch
 * back from the market; a sale return is "إرجاع" and "گەڕاندنەوە", so the two are not mixed up. Arabic, English and
 * Kurdish (Sorani), in that order, like i18n.ts.
 */
export const RECALL_TEXT = {
  rcl_title: ['سحب وجبة', 'Batch recall', 'کێشانەوەی وەجبە'],
  rcl_help: [
    'لوجبة واحدة: ما بقي منها وفي أي مخزن، ومن اشتراها وبأي فاتورة، ومن أي مجهز وصلت.',
    'For one batch: what is left of it and in which warehouse, who bought it and on which invoice, and which supplier it came from.',
    'بۆ یەک وەجبە: چەندی ماوە و لە کام کۆگایەدا، کێ کڕیویەتی و بە کام پسوولە، و لە کام دابینکەرەوە هاتووە.'
  ],
  rcl_pick: ['اختر الوجبة', 'Choose the batch', 'وەجبەکە هەڵبژێرە'],
  rcl_pickHelp: [
    'ابحث برقم الوجبة أو باسم المادة، ولو نفدت من المخزن. أو افتح «الصلاحية والوجبات» لترى الوجبات ومخزون كل منها.',
    'Search by the batch number or the item’s name, even when none is left in stock. Or open “Expiry & batches” to see the batches and the stock of each.',
    'بە ژمارەی وەجبە یان ناوی کاڵا بگەڕێ، ئەگەر هیچیشی لە کۆگا نەمابێت. یان «بەسەرچوون و وەجبەکان» بکەرەوە بۆ بینینی وەجبەکان و بڕی هەریەکەیان.'
  ],
  rcl_open: ['سحب', 'Recall', 'کێشانەوە'],
  rcl_search: ['رقم الوجبة، أو اسم المادة أو رمزها…', 'Batch number, or the item’s name or code…', 'ژمارەی وەجبە، یان ناو یان کۆدی کاڵا…'],
  rcl_heldNow: ['الموقوفة الآن', 'On hold now', 'ئەوانەی ئێستا ڕاگیراون'],
  rcl_found: ['الوجبات المطابقة', 'Batches found', 'وەجبە دۆزراوەکان'],
  rcl_noneFound: ['لا توجد وجبة بهذا الرقم أو الاسم.', 'No batch with that number or name.', 'هیچ وەجبەیەک بەو ژمارە یان ناوە نییە.'],
  rcl_left: ['المتبقي', 'Left', 'ماوە'],
  rcl_another: ['وجبة أخرى', 'Another batch', 'وەجبەیەکی تر'],
  // on the screen and on every print: what the page is, and what it is not
  rcl_records: [
    'حسب السجلات: هذا الكشف يعرض ما سُجّل في البرنامج فقط. ما لم يُسجَّل لا يظهر فيه.',
    'According to the records: this list shows what was recorded in the app, and nothing that was not.',
    'بەپێی تۆمارەکان: ئەم لیستە تەنها ئەوە پیشان دەدات کە لە بەرنامەکەدا تۆمار کراوە. ئەوەی تۆمار نەکراوە تێیدا نییە.'
  ],
  rcl_asOf: ['في {d}', 'As of {d}', 'لە {d}'],
  rcl_in: ['وصل من المجهزين', 'From suppliers', 'لە دابینکەرانەوە'],
  rcl_sold: ['بيع', 'Sold', 'فرۆشراوە'],
  rcl_back: ['رجع من الزبائن', 'Back from customers', 'لە کڕیارانەوە گەڕاوەتەوە'],
  rcl_toSupplier: ['أُرجع إلى المجهز', 'Sent back to the supplier', 'بۆ دابینکەر گەڕێنراوەتەوە'],
  rcl_writtenOff: ['شُطب', 'Written off', 'تەلەف کراوە'],
  rcl_other: ['حركات أخرى', 'Other moves', 'جووڵەی تر'],
  rcl_inStock: ['في المخازن', 'In the warehouses', 'لە کۆگاکاندا'],
  rcl_withCustomers: ['عند الزبائن', 'With customers', 'لای کڕیاران'],
  rcl_where: ['أين المتبقي', 'Where the rest is', 'ئەوەی ماوە لە کوێیە'],
  rcl_vanOf: ['سيارة {u}', '{u}’s van', 'ئۆتۆمبێلی {u}'],
  rcl_noneLeft: ['لم يبقَ منها شيء في المخازن.', 'None of it is left in the warehouses.', 'هیچی لێ نەماوە لە کۆگاکاندا.'],
  rcl_who: ['من اشتراها', 'Who bought it', 'کێ کڕیویەتی'],
  rcl_noSales: ['لم يُبَع منها شيء.', 'None of it was sold.', 'هیچی لێ نەفرۆشراوە.'],
  rcl_noName: ['بيع بلا اسم زبون', 'Sales with no customer named', 'فرۆشتن بێ ناوی کڕیار'],
  rcl_returned: ['أُرجع', 'Returned', 'گەڕاوەتەوە'],
  rcl_net: ['بقي عنده', 'Still with them', 'لای ئەو ماوە'],
  rcl_afterHold: ['بعد الإيقاف', 'After the hold', 'دوای ڕاگرتن'],
  rcl_from: ['من أين وصلت', 'Where it came from', 'لە کوێوە هاتووە'],
  rcl_noReceived: ['لا يوجد شراء مسجّل لهذه الوجبة.', 'No purchase of this batch is recorded.', 'هیچ کڕینێکی ئەم وەجبەیە تۆمار نەکراوە.'],
  rcl_kind: ['الحركة', 'Move', 'جووڵە'],
  rcl_gaps: ['ما لا تقوله السجلات', 'What the records can’t say', 'ئەوەی تۆمارەکان نایڵێن'],
  // (a count beside a quantity: said as "label: count", which reads right for one, two and many)
  rcl_gapWalkIn: [
    'فواتير بيع بلا اسم زبون: {n}، وفيها {q}. لا يُعرف من اشتراها.',
    'Sales with no customer named: {n}, with {q} in them. Who bought them is not known.',
    'پسوولەی فرۆشتن بێ ناوی کڕیار: {n}، {q}ی تێدایە. نازانرێت کێ کڕیویەتی.'
  ],
  rcl_gapNoNumber: [
    'هذا المخزون بلا رقم وجبة، فقد يضم بضاعة من أكثر من وجبة.',
    'This stock has no batch number, so it may hold goods of more than one batch.',
    'ئەم کاڵایە ژمارەی وەجبەی نییە، بۆیە لەوانەیە هی زیاتر لە یەک وەجبە بێت.'
  ],
  rcl_gapBefore: [
    'بيع من هذه المادة قبل تتبع وجباتها، ولا يُعرف من أي وجبة كان.',
    'Some of this item was sold before its batches were tracked, and which batch that was is not known.',
    'هەندێک لەم کاڵایە پێش ئەوەی بە وەجبە تۆمار بکرێت فرۆشراوە، و نازانرێت لە کام وەجبە بووە.'
  ],
  rcl_gapHeld: ['بيع منها بعد إيقافها: {q}.', 'Sold after it was put on hold: {q}.', 'دوای ڕاگرتنی فرۆشراوە: {q}.'],
  rcl_partial: [
    'ترى ما جرى في مخازن فرعك فقط. قد تكون هذه الوجبة في فروع أخرى أيضاً.',
    'You see what happened in your own branch’s warehouses only. This batch may be in other branches too.',
    'تەنها ئەوە دەبینیت کە لە کۆگاکانی لقەکەی خۆتدا ڕوویداوە. لەوانەیە ئەم وەجبەیە لە لقەکانی تریشدا هەبێت.'
  ],
  rcl_printList: ['طباعة كشف السحب', 'Print the recall list', 'چاپکردنی لیستی کێشانەوە'],
  rcl_printNote: ['طباعة مذكرة الإرجاع', 'Print return note', 'چاپکردنی یادداشتی گەڕاندنەوە'],
  rcl_note: ['مذكرة إرجاع وجبة', 'Batch return note', 'یادداشتی گەڕاندنەوەی وەجبە'],
  rcl_noteText: [
    'نطلب استرجاع هذه الوجبة. الكميات أدناه حسب السجلات؛ يُكتب بجانبها ما يُسلَّم فعلاً.',
    'We ask for this batch back. The quantities below are according to the records; write beside them what is handed over.',
    'داوای گەڕاندنەوەی ئەم وەجبەیە دەکەین. بڕەکانی خوارەوە بەپێی تۆمارەکانن؛ لە تەنیشتیانەوە ئەوە بنووسرێت کە ڕادەست دەکرێت.'
  ],
  rcl_noteHelp: [
    'المذكرة ورقة للتوقيع فقط. ترجع البضاعة إلى المخزن بمرتجع مبيعات من فاتورتها.',
    'The note is only a paper to sign. The goods come back into stock with a sales return from their invoice.',
    'یادداشتەکە تەنها کاغەزێکە بۆ واژۆکردن. کاڵاکە بە گەڕاوەی فرۆشتن لە پسوولەکەیەوە دەگەڕێتەوە کۆگا.'
  ],
  rcl_invoice: ['الفاتورة', 'Invoice', 'پسوولە'],
  rcl_handed: ['المُسلَّم', 'Handed over', 'ڕادەستکراو'],
  rcl_signCustomer: ['توقيع الزبون', 'Customer’s signature', 'واژۆی کڕیار'],
  rcl_signReceiver: ['توقيع المستلم', 'Receiver’s signature', 'واژۆی وەرگر'],
  // goods on consignment: the documents that brought them and sent them back
  src_consignment_receipt: ['استلام بضاعة أمانة', 'Consignment received', 'وەرگرتنی کاڵای ئەمانەت'],
  src_consignment_receipt_cancel: ['إلغاء استلام بضاعة أمانة', 'Consignment receipt cancelled', 'هەڵوەشاندنەوەی وەرگرتنی کاڵای ئەمانەت'],
  src_consignment_return: ['إرجاع بضاعة أمانة', 'Consignment returned', 'گەڕاندنەوەی کاڵای ئەمانەت'],
  src_consignment_return_cancel: ['إلغاء إرجاع بضاعة أمانة', 'Consignment return cancelled', 'هەڵوەشاندنەوەی گەڕاندنەوەی کاڵای ئەمانەت']
} as const satisfies Record<string, readonly [string, string, string]>;
