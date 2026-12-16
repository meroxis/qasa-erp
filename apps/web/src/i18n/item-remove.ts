/**
 * 2.0.0: removing an item that can't be deleted (an admin's: hidden from new work, kept in the books) and restoring it.
 * Arabic, English and Kurdish (Sorani), in that order, like i18n.ts.
 */
export const ITEM_REMOVE_TEXT = {
  // ——— remove and restore ———
  ir_delete: ['حذف المادة', 'Delete item', 'سڕینەوەی کاڵا'],
  ir_deleteQ: ['حذف المادة {c} نهائياً؟ لا يمكن التراجع عن ذلك.', 'Delete item {c} for good? This can’t be undone.', 'کاڵای {c} بە یەکجاری بسڕدرێتەوە؟ ناگەڕێتەوە.'],
  ir_deleted: ['حُذفت المادة', 'Item deleted', 'کاڵاکە سڕایەوە'],
  ir_remove: ['إزالة المادة', 'Remove item', 'لابردنی کاڵا'],
  ir_removeTitle: ['إزالة المادة {c}', 'Remove item {c}', 'لابردنی کاڵای {c}'],
  ir_removeText: [
    'للمادة حركات أو مستندات، فلا تُحذف. إزالتها تخفيها من قائمة المواد والفواتير والصندوق ومسح الباركود ومدقق الأسعار، وتبقى كما هي في الفواتير القديمة والتقارير وكشوف الحساب وبطاقة المادة. يمكن للمدير إرجاعها لاحقاً من «المواد المزالة».',
    'The item has moves or documents, so it can’t be deleted. Removing it hides it from the item list, invoices, the till, barcode scans and the price checker; it stays as it is in old invoices, reports, statements and its stock card. An admin can restore it later from “Removed items”.',
    'کاڵاکە جووڵە یان بەڵگەی هەیە، بۆیە ناسڕدرێتەوە. لابردنی لە لیستی کاڵاکان، پسوولەکان، سندووق، خوێندنەوەی بارکۆد و پشکنەری نرخ دەیشارێتەوە؛ لە پسوولە کۆنەکان، ڕاپۆرتەکان، کەشفەکان و کارتی کاڵاکەدا وەک خۆی دەمێنێتەوە. بەڕێوەبەر دەتوانێت دواتر لە «کاڵا لابراوەکان» بیگەڕێنێتەوە.'
  ],
  ir_removeStock: [
    'تنبيه: للمادة رصيد {q} {u} قيمته {v}. يبقى هذا الرصيد وقيمته في الدفاتر بعد الإزالة. إن لم يكن موجوداً فعلاً فصحّح المخزون أولاً.',
    'Warning: the item still has {q} {u} in stock, worth {v}. That stock and its value stay in the books after removing it. If it is not really there, correct the stock first.',
    'ئاگاداری: کاڵاکە هێشتا {q} {u} بڕی لە کۆگا هەیە بە بەهای {v}. ئەم بڕە و بەهاکەی دوای لابردن لە دەفتەرەکاندا دەمێنێتەوە. ئەگەر بەڕاستی نییە، سەرەتا بڕی کۆگا ڕاست بکەرەوە.'
  ],
  ir_removed: ['أُزيلت المادة', 'Item removed', 'کاڵاکە لابرا'],
  ir_restore: ['إرجاع المادة', 'Restore item', 'گەڕاندنەوەی کاڵا'],
  ir_restored: ['أُرجعت المادة', 'Item restored', 'کاڵاکە گەڕێندرایەوە'],
  ir_removedChip: ['مُزالة', 'Removed', 'لابراو'],
  ir_removedList: ['المواد المزالة', 'Removed items', 'کاڵا لابراوەکان'],
  ir_removedBanner: [
    'أزال المدير هذه المادة: لا تظهر في العمل الجديد، وتبقى في المستندات والتقارير القديمة.',
    'An admin removed this item: it is hidden from new work and stays in old documents and reports.',
    'بەڕێوەبەر ئەم کاڵایەی لابردووە: لە کاری نوێدا دەرناکەوێت و لە بەڵگە و ڕاپۆرتە کۆنەکاندا دەمێنێتەوە.'
  ],
  ir_removedEmpty: ['لا توجد مواد مزالة.', 'No removed items.', 'هیچ کاڵایەکی لابراو نییە.'],
  err_item_removed: ['أُزيلت هذه المادة؛ يجب أن يرجعها المدير أولاً.', 'This item was removed; an admin must restore it first.', 'ئەم کاڵایە لابراوە؛ سەرەتا دەبێت بەڕێوەبەر بیگەڕێنێتەوە.'],
  err_item_not_removed: ['المادة ليست مزالة.', 'The item isn’t removed.', 'کاڵاکە لانەبراوە.'],
  err_item_on_open_document: [
    'المادة في مستندات مفتوحة أو في وصفة طبق؛ أكمل المستندات أو احذفها، وأخرج المادة من الوصفة، قبل إزالتها.',
    'The item is on open documents or in a dish’s recipe; finish or delete the documents, and take it out of the recipe, before removing it.',
    'کاڵاکە لە بەڵگەی کراوە یان لە ڕەچەتەی خواردنێکدایە؛ پێش لابردنی بەڵگەکان تەواو بکە یان بیانسڕەوە، و لە ڕەچەتەکە دەریبهێنە.'
  ],
  a_reinstate: ['إرجاع', 'Restored', 'گەڕێندرایەوە']
} as const;
