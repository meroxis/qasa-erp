/**
 * Bonus (2.1): goods given or received free beside the ones paid for ("10 + 2"). The base words are بونص, Bonus and
 * بۆنەس; a salary's bonus has its own text (pay_bonus). Arabic, English and Kurdish (Sorani), in that order, like
 * i18n.ts. The customer's licence, on their card, on the invoice and on paper, has its words here too: always written
 * as the customer's (the app's own licence is another thing), and only what is recorded, never that it is genuine.
 */
export const BONUS_TEXT = {
  // the two report tabs (pages/tabs.ts)
  bns_tab: ['البونص', 'Bonus', 'بۆنەس'],
  bns_tabSupplierPrices: ['أسعار المجهزين', 'Supplier prices', 'نرخی دابینکەران'],

  // the invoice: the box beside the quantity, and a free line in the return window
  bns_plus: ['+ بونص', '+ bonus', '+ بۆنەس'],
  bns_freeQty: ['الكمية المجانية (بونص)', 'Free quantity (bonus)', 'بڕی بەخۆڕایی (بۆنەس)'],
  bns_freeSale: [
    'تُعطى مجاناً مع الكمية المدفوعة: تخرج من المخزون ولا تزيد المبلغ.',
    'Given free with the paid quantity: it leaves the stock and adds nothing to the amount.',
    'لەگەڵ بڕی پارەدراودا بەخۆڕایی دەدرێت: لە کۆگا دەردەچێت و هیچ ناخاتە سەر بڕی پارەکە.'
  ],
  bns_freePurchase: [
    'تصل مجاناً مع الكمية المدفوعة: تدخل المخزون وتخفض كلفة الوحدة.',
    'Comes free with the paid quantity: it enters the stock and lowers the cost of a unit.',
    'لەگەڵ بڕی پارەدراودا بەخۆڕایی دێت: دەچێتە کۆگا و تێچووی یەکە کەم دەکاتەوە.'
  ],
  bns_freeLine: [
    'مجاني (بونص): إرجاعه لا يغيّر المبلغ.',
    'Free (bonus): returning it does not change the amount.',
    'بەخۆڕایی (بۆنەس): گەڕاندنەوەی بڕی پارەکە ناگۆڕێت.'
  ],
  bns_notPosted: [
    'لم يُرحَّل البيع. بقي مسودة.',
    'The sale was not posted. It is kept as a draft.',
    'فرۆشتنەکە پۆست نەکرا. وەک ڕەشنووس مایەوە.'
  ],

  // the customer's licence: on the customer's card, on the invoice (the chip) and on paper
  bns_licenceNo: ['رقم إجازة الزبون', 'Customer’s licence number', 'ژمارەی مۆڵەتی کڕیار'],
  bns_licenceExpiry: ['تنتهي إجازة الزبون في', 'Customer’s licence ends on', 'مۆڵەتی کڕیار کۆتایی دێت لە'],
  bns_licencePaper: ['رقم الإجازة', 'Licence no.', 'ژمارەی مۆڵەتی کڕیار'],
  bns_licenceEnds: ['تنتهي في {d}', 'ends {d}', 'کۆتایی: {d}'],
  bns_licenceMissing: ['لا رقم إجازة في بطاقة الزبون', 'No licence number on the customer’s card', 'ژمارەی مۆڵەتی کڕیار لە کارتەکەیدا نییە'],
  bns_licenceEnded: ['انتهت إجازة الزبون في {d}', 'The customer’s licence ended on {d}', 'مۆڵەتی کڕیار لە {d} کۆتایی هاتووە'],
  bns_licenceBlock: [
    'حسب إعداد شركتك لا يُرحَّل البيع حتى تُصحَّح بطاقة الزبون.',
    'By your company’s setting the sale is not posted until the customer’s card is put right.',
    'بەپێی ڕێکخستنی کۆمپانیاکەت فرۆشتنەکە پۆست ناکرێت تا کارتی کڕیارەکە ڕاست نەکرێتەوە.'
  ],

  // the bonus report
  bns_help: [
    'البضاعة المجانية تُكتب في الفاتورة بسعر صفر. ما تعطيه منها يزيد كلفة المبيعات بلا إيراد، فتظهر سطوره في تقارير الأرباح بخسارة. وما يصلك منها يخفض كلفة الوحدة.',
    'Free goods are written on the invoice at price 0. What you give raises the cost of sales with no revenue, so the profit reports show those lines at a loss. What you receive lowers the cost of a unit.',
    'کاڵای بەخۆڕایی لە پسوولەکەدا بە نرخی سفر دەنووسرێت. ئەوەی دەیدەیت تێچووی فرۆشتن زیاد دەکات بێ داهات، بۆیە ڕاپۆرتەکانی قازانج ئەو ڕیزانە بە زیان پیشان دەدەن. ئەوەی پێت دەگات تێچووی یەکە کەم دەکاتەوە.'
  ],
  bns_given: ['أُعطي للزبائن', 'Given to customers', 'دراوە بە کڕیاران'],
  bns_received: ['وصل من المجهزين', 'Received from suppliers', 'لە دابینکەرانەوە هاتووە'],
  bns_free: ['مجاني', 'Free', 'بەخۆڕایی'],
  bns_net: ['الصافي', 'Net', 'پوختە'],
  bns_noneGiven: ['لم يُعطَ بونص في هذه الفترة.', 'No bonus was given in this period.', 'لەم ماوەیەدا هیچ بۆنەسێک نەدراوە.'],
  bns_noneReceived: ['لم يصل بونص في هذه الفترة.', 'No bonus was received in this period.', 'لەم ماوەیەدا هیچ بۆنەسێک نەهاتووە.'],

  // the suppliers' prices of one item
  bns_pricesHelp: [
    'اختر مادة لترى كم كلّفت في كل فاتورة شراء بعد الخصم والبونص، ومن أي مجهز.',
    'Choose an item to see what it came to on each purchase invoice after discount and bonus, and from which supplier.',
    'کاڵایەک هەڵبژێرە تا ببینیت لە هەر پسوولەیەکی کڕیندا دوای داشکاندن و بۆنەس چەندی تێچووە، و لە کام دابینکەرەوە.'
  ],
  bns_allDates: ['اترك التاريخين فارغين لكل الفترات.', 'Leave both dates empty for all dates.', 'هەردوو بەروارەکە بە بەتاڵی بهێڵەرەوە بۆ هەموو کاتەکان.'],
  bns_noPrices: ['لا توجد فاتورة شراء مُرحّلة لهذه المادة.', 'There is no posted purchase invoice for this item.', 'هیچ پسوولەیەکی کڕینی پۆستکراو بۆ ئەم کاڵایە نییە.'],
  bns_paid: ['مدفوع', 'Paid', 'پارەدراو'],
  bns_price: ['السعر', 'Price', 'نرخ'],
  bns_per: ['لكل {u}', 'per {u}', 'بۆ هەر {u}'],
  bns_priceUnit: ['وحدة السعر', 'Price per', 'یەکەی نرخ'],
  bns_costIqd: ['الكلفة بعد الخصم', 'Cost after discount', 'تێچوو دوای داشکاندن'],
  bns_costPerUnit: ['كلفة الوحدة بعد البونص', 'Unit cost after bonus', 'تێچووی یەکە دوای بۆنەس'],
  bns_newest: ['تظهر أحدث الفواتير فقط (الحد {max}). اختر تاريخين لما قبلها.', 'Only the newest invoices are shown (limit {max}). Choose dates for earlier ones.', 'تەنها نوێترین پسوولەکان پیشان دەدرێن (سنوور {max}). بۆ پێشتر بەروار هەڵبژێرە.']
} as const satisfies Record<string, readonly [string, string, string]>;
