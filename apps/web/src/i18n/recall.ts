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
    'افتح «الصلاحية والوجبات» لترى الوجبات ومخزون كل منها.',
    'Open “Expiry & batches” to see the batches and the stock of each.',
    '«بەسەرچوون و وەجبەکان» بکەرەوە بۆ بینینی وەجبەکان و بڕی هەریەکەیان.'
  ]
} as const satisfies Record<string, readonly [string, string, string]>;
