/**
 * The medicine warehouse (2.1), a kind of business of its own: medicines sold wholesale to pharmacies, with the
 * wholesale and the pharmacy pages together. Arabic, English and Kurdish (Sorani), in that order, like i18n.ts.
 */
export const MEDICINE_WAREHOUSE_TEXT = {
  bt_medicineWarehouse: ['مذخر أدوية', 'Medicine warehouse', 'کۆگای دەرمان'],
  // (the Arabic line does not use the word for a pharmacy: the search for one on the business cards finds one card)
  bt_medicineWarehouseText: [
    'بيع الأدوية بالجملة: الطلبيات والسيارات، والوجبات وتواريخ انتهائها، وسحب وجبة، وإجازات الزبائن.',
    'Medicines sold wholesale: orders and vans, batches and their expiry dates, batch recall, and customers’ licences.',
    'فرۆشتنی دەرمان بە جوملە: داواکاری و ئۆتۆمبێل، وەجبە و بەرواری بەسەرچوونیان، کێشانەوەی وەجبە، و مۆڵەتی کڕیاران.'
  ]
} as const satisfies Record<string, readonly [string, string, string]>;
