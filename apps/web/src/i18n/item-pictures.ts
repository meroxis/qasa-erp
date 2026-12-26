/**
 * Items without a picture (2.0.3): the window that goes through them, and the search by name in the free picture
 * libraries. Arabic, English and Kurdish (Sorani), in that order, like i18n.ts. The libraries' names, the authors and
 * the licences ("CC BY 4.0") are proper names and stay as they are.
 */
export const ITEM_PICTURES_TEXT = {
  mp_title: ['مواد بلا صورة', 'Items without a picture', 'کاڵای بێ وێنە'],
  mp_done: ['أُنجز {n} من {total}', '{n} of {total} done', '{n} لە {total} تەواو بوو'],
  mp_scan: ['امسح باركود المادة: تُجلب صورتها وتظهر فوراً', 'Scan the item’s barcode: its picture is found and shown at once', 'بارکۆدی کاڵاکە سکان بکە: وێنەکەی دەستبەجێ دەدۆزرێتەوە و پیشان دەدرێت'],
  mp_scanOnly: ['امسح باركود المادة لفتحها هنا', 'Scan the item’s barcode to open it here', 'بارکۆدی کاڵاکە سکان بکە بۆ ئەوەی لێرە بکرێتەوە'],
  mp_scanLabel: ['باركود المادة', 'The item’s barcode', 'بارکۆدی کاڵاکە'],
  mp_searchList: ['ابحث في القائمة', 'Search the list', 'لە لیستەکەدا بگەڕێ'],
  mp_more: ['أظهر المزيد', 'Show more', 'زیاتر پیشان بدە'],
  mp_noneInList: ['لا توجد مادة بلا صورة بهذه الكلمات.', 'No item without a picture matches these words.', 'هیچ کاڵایەکی بێ وێنە لەگەڵ ئەم وشانە ناگونجێت.'],
  mp_allDone: ['كل المواد لها صور.', 'Every item has a picture.', 'هەموو کاڵاکان وێنەیان هەیە.'],
  mp_next: ['امسح المادة التالية، أو اختر واحدة من القائمة.', 'Scan the next item, or choose one from the list.', 'کاڵای داهاتوو سکان بکە، یان یەکێک لە لیستەکە هەڵبژێرە.'],
  mp_searching: ['جارٍ البحث عن المادة…', 'Finding the item…', 'گەڕان بەدوای کاڵاکەدا…'],
  // the mark beside an item in the list
  mp_added: ['أُضيفت', 'Added', 'زیادکرا'],
  mp_found: ['وُجد {n}', 'Found {n}', '{n} دۆزرایەوە'],
  mp_skipped: ['تُركت', 'Skipped', 'تێپەڕێنرا'],
  mp_noBarcode: ['بلا باركود', 'No barcode', 'بێ بارکۆد'],
  // the item chosen
  mp_choose: ['اختر الصورة', 'Choose the picture', 'وێنەکە هەڵبژێرە'],
  mp_byBarcode: ['بالباركود', 'By barcode', 'بە بارکۆد'],
  mp_byName: ['بالاسم', 'By name', 'بە ناو'],
  mp_sample: ['صورة تجريبية', 'Sample picture', 'وێنەی نموونە'],
  mp_skip: ['تخطَّ', 'Skip', 'تێپەڕاندن'],
  mp_enterHint: ['أو اضغط Enter', 'or press Enter', 'یان Enter دابگرە'],
  mp_photoNote: [
    'صورتك الخاصة تبقى في شركتك فقط. والصورة من مكتبة مجانية تحتفظ باسم صاحبها.',
    'Your own photo is kept in your company only. A picture from a free library keeps its author’s name.',
    'وێنەی خۆت تەنها لە کۆمپانیاکەتدا دەمێنێتەوە. وێنەی کتێبخانەیەکی بێبەرامبەریش ناوی خاوەنەکەی لەگەڵدا دەمێنێتەوە.'
  ],
  mp_has: ['هذه المادة لها صورة.', 'This item already has a picture.', 'ئەم کاڵایە وێنەی هەیە.'],
  mp_inactive: ['هذه المادة موقوفة، فلا تُحسب هنا.', 'This item is switched off, so it is not counted here.', 'ئەم کاڵایە ناچالاکە، بۆیە لێرە ناژمێردرێت.'],
  mp_replace: ['استبدل الصورة', 'Replace the picture', 'وێنەکە بگۆڕە'],
  mp_saved: ['حُفظت صورة {name}', 'The picture of {name} is saved', 'وێنەی {name} پاشەکەوت کرا'],
  mp_notSaved: ['لم تُحفظ صورة {name}.', 'The picture of {name} was not saved.', 'وێنەی {name} پاشەکەوت نەکرا.'],
  mp_unknown: ['لا توجد مادة بهذا الباركود:', 'No item has this barcode:', 'هیچ کاڵایەک ئەم بارکۆدەی نییە:'],
  mp_unknownHelp: [
    'تحقق من الرقم وامسح مرة أخرى، أو أضف المادة.',
    'Check the number and scan again, or add the item.',
    'ژمارەکە بپشکنە و دووبارە سکان بکە، یان کاڵاکە زیاد بکە.'
  ],
  // the search by name
  mp_words: ['كلمات البحث', 'Words to search for', 'وشەکانی گەڕان'],
  mp_searchName: ['ابحث بالاسم', 'Search by name', 'بە ناو بگەڕێ'],
  mp_morePictures: ['صور أكثر', 'More pictures', 'وێنەی زیاتر'],
  mp_sent: [
    'تُرسَل هذه الكلمات فقط: إلى Wikimedia Commons، ومع «صور أكثر» إلى Openverse. يستخدم البرنامج Openverse لكنه غير معتمد ولا مُصادَق عليه منها.',
    'Only these words are sent: to Wikimedia Commons, and with “More pictures” to Openverse. The app uses Openverse but is not endorsed or certified by Openverse.',
    'تەنها ئەم وشانە دەنێردرێن: بۆ Wikimedia Commons، و بە «وێنەی زیاتر» بۆ Openverse. بەرنامەکە Openverse بەکاردەهێنێت، بەڵام لەلایەن Openverse پەسەند نەکراوە و بڕوانامەی پێنەدراوە.'
  ],
  mp_sentSample: [
    'في النسخة التجريبية لا يُرسَل شيء: تظهر صور تجريبية يرسمها البرنامج.',
    'In the demo nothing is sent: sample pictures drawn by the app are shown.',
    'لە نموونەکەدا هیچ شتێک نانێردرێت: وێنەی نموونە پیشان دەدرێن کە بەرنامەکە خۆی دەیانکێشێت.'
  ],
  mp_left: ['ما بقي من بحث Openverse لهذا اليوم: {n}', 'Openverse searches left today: {n}', 'گەڕانی ماوەی Openverse بۆ ئەمڕۆ: {n}'],
  // nothing found, and why
  mp_noneByName: [
    'لم توجد صورة مسموح استخدامها بهذه الكلمات. جرّب كلمات أخرى.',
    'No picture you may use was found for these words. Try other words.',
    'بەم وشانە هیچ وێنەیەک نەدۆزرایەوە کە بتوانیت بەکاری بهێنیت. وشەی تر تاقی بکەرەوە.'
  ],
  mp_own: [
    'باركود هذه المادة من صنع محلك، فلا يُرسَل إلى أي مكان.',
    'This item’s barcode is your shop’s own, so it is never sent anywhere.',
    'بارکۆدی ئەم کاڵایە دوکانەکەت خۆی دروستی کردووە، بۆیە هەرگیز بۆ هیچ شوێنێک نانێردرێت.'
  ],
  mp_noCode: ['ليس لهذه المادة باركود.', 'This item has no barcode.', 'ئەم کاڵایە بارکۆدی نییە.'],
  mp_offBarcode: ['البحث عن الصور بالباركود مطفأ.', 'Finding pictures by barcode is switched off.', 'دۆزینەوەی وێنە بە بارکۆد کوژاوەتەوە.'],
  mp_offName: ['البحث عن الصور بالاسم مطفأ.', 'Searching for pictures by name is switched off.', 'گەڕان بەدوای وێنە بە ناو کوژاوەتەوە.'],
  mp_askAdmin: ['يمكن للمدير تشغيله من الإعدادات.', 'An admin can switch it on in Settings.', 'بەڕێوەبەر دەتوانێت لە ڕێکخستنەکان چالاکی بکات.'],
  mp_commonsBusy: [
    'مكتبة Wikimedia Commons مشغولة الآن. حاول بعد دقيقة، أو اضغط «صور أكثر» للبحث في Openverse.',
    'Wikimedia Commons is busy just now. Try again in a minute, or press “More pictures” to look in Openverse.',
    'Wikimedia Commons ئێستا سەرقاڵە. دوای خولەکێک هەوڵ بدەرەوە، یان «وێنەی زیاتر» دابگرە بۆ گەڕان لە Openverse.'
  ],
  mp_stillLooking: [
    'المكتبة مشغولة الآن وما زلنا نحاول، حتى دقيقة واحدة. يمكنك في الأثناء أن تضغط «صور أكثر» أو تمسح المادة التالية.',
    'The library is busy just now. Still trying, for up to a minute. Meanwhile you can press “More pictures” or scan the next item.',
    'کتێبخانەکە ئێستا سەرقاڵە و هێشتا هەوڵ دەدەین، تا یەک خولەک. لەم ماوەیەدا دەتوانیت «وێنەی زیاتر» دابگریت یان کاڵای داهاتوو سکان بکەیت.'
  ],
  mp_libraryBusy: ['المكتبة مشغولة الآن. حاول بعد دقيقة.', 'The library is busy just now. Try again in a minute.', 'کتێبخانەکە ئێستا سەرقاڵە. دوای خولەکێک هەوڵ بدەرەوە.'],
  mp_usedUp: [
    'انتهت عمليات البحث المجانية في Openverse لهذا اليوم. حاول غداً من جديد.',
    'Openverse’s free searches for today are used up. Try again tomorrow.',
    'گەڕانە بێبەرامبەرەکانی Openverse بۆ ئەمڕۆ تەواو بوون. سبەی دووبارە هەوڵ بدەرەوە.'
  ],
  mp_unreachable: [
    'تعذّر الوصول إلى المكتبة (تحقق من الإنترنت). يمكنك دائماً اختيار ملف أو التقاط صورة.',
    'The library could not be reached (check the internet). A photo or a file always works.',
    'نەتوانرا بگەینە کتێبخانەکە (ئینتەرنێتەکە بپشکنە). هەمیشە دەتوانیت فایلێک هەڵبژێریت یان وێنە بگریت.'
  ],
  mp_noWords: ['اكتب ما هي المادة، بكلمة واحدة على الأقل.', 'Write what the item is, in at least one word.', 'بنووسە کاڵاکە چییە، لانیکەم بە یەک وشە.'],
  // every one of them, in the background (an admin)
  mp_bulk: ['ابحث عنها كلها تلقائياً', 'Find them all automatically', 'هەموویان خۆکارانە بدۆزەرەوە'],
  // the setting (Settings → Sales and point of sale)
  mp_set: ['البحث عن صور المواد بالاسم', 'Search for item pictures by name', 'گەڕان بەدوای وێنەی کاڵا بە ناو'],
  mp_setExplain: [
    'حين لا توجد صورة بالباركود، يمكن البحث بالاسم في مكتبتَي الصور المجانية Wikimedia Commons وOpenverse. تُرسَل إليهما الكلمات الموجودة في خانة البحث، وفقط حين يضغط أحدهم «ابحث بالاسم» أو «صور أكثر». يضع البرنامج اسم المادة في الخانة، ويمكن تغييره قبل الضغط. لا يُرسَل اسم الشركة ولا الأسعار ولا أي شيء عن زبائنك. لا تظهر إلا الصور المسموح استخدامها في المحلات، ويُحفظ اسم صاحب الصورة معها.',
    'When there is no picture for the barcode, you can search by name in the free picture libraries Wikimedia Commons and Openverse. The words in the search box are sent to them, and only when someone presses “Search by name” or “More pictures”. The app puts the item’s name in the box; it can be changed before pressing. Your company’s name, your prices and anything about your customers are not sent. Only pictures a shop may use are shown, and the author’s name is kept with the picture.',
    'کاتێک بە بارکۆد وێنە نەدۆزرێتەوە، دەتوانیت بە ناو بگەڕێیت لە کتێبخانە بێبەرامبەرەکانی وێنە Wikimedia Commons و Openverse. وشەکانی ناو خانەی گەڕان بۆیان دەنێردرێن، و تەنها کاتێک کەسێک «بە ناو بگەڕێ» یان «وێنەی زیاتر» دابگرێت. بەرنامەکە ناوی کاڵاکە دەخاتە ناو خانەکە و پێش داگرتن دەتوانرێت بگۆڕدرێت. ناوی کۆمپانیاکەت و نرخەکانت و هیچ شتێک دەربارەی کڕیارەکانت نانێردرێن. تەنها ئەو وێنانە پیشان دەدرێن کە دوکان بۆی هەیە بەکاریان بهێنێت، و ناوی خاوەنی وێنەکەش لەگەڵیدا هەڵدەگیرێت.'
  ],
  // the credit a library's picture carries wherever it is shown to people outside the shop
  mp_credit: ['الصورة:', 'Picture:', 'وێنە:'],
  mp_credits: ['الصور:', 'Pictures:', 'وێنەکان:'],
  lg_pictureLibraries: [
    'الصور التي يُبحث عنها بالاسم مصدرها Wikimedia Commons وOpenverse، وتُستخدم فقط إن كانت من الملك العام أو بترخيص CC0 أو CC BY؛ يظهر اسم صاحبها حيث يطلب الترخيص ذلك. يستخدم البرنامج Openverse لكنه غير معتمد ولا مُصادَق عليه منها.',
    'Pictures searched for by name come from Wikimedia Commons and Openverse, and are used only when they are in the public domain or under CC0 or CC BY; the author is named where the licence asks for it. The app uses Openverse but is not endorsed or certified by Openverse.',
    'ئەو وێنانەی بە ناو بەدوایاندا دەگەڕێیت سەرچاوەکەیان Wikimedia Commons و Openverse یە، و تەنها کاتێک بەکاردەهێنرێن کە موڵکی گشتی بن یان بە مۆڵەتی CC0 یان CC BY بن؛ ناوی خاوەنەکەی لەو شوێنانە پیشان دەدرێت کە مۆڵەتەکە داوای دەکات. بەرنامەکە Openverse بەکاردەهێنێت، بەڵام لەلایەن Openverse پەسەند نەکراوە و بڕوانامەی پێنەدراوە.'
  ],
  err_picture_gone: ['لم تعد هذه الصورة محفوظة هنا. ابحث عنها من جديد.', 'That picture is no longer kept here. Look for it again.', 'ئەو وێنەیە چیتر لێرە نەماوە. دووبارە بەدوایدا بگەڕێ.'],
  err_picture_other_item: ['وُجدت هذه الصورة لمادة أخرى. ابحث عن صورة هذه المادة.', 'That picture was found for another item. Look for this item’s own picture.', 'ئەو وێنەیە بۆ کاڵایەکی تر دۆزرایەوە. بەدوای وێنەی ئەم کاڵایەدا بگەڕێ.'],
  err_picture_there: [
    'صارت لهذه المادة صورة: أضافها شخص آخر الآن. لتغييرها اضغط «استبدل الصورة».',
    'This item has a picture now: someone else has just added it. To change it, press “Replace the picture”.',
    'ئێستا ئەم کاڵایە وێنەی هەیە: کەسێکی تر هەر ئێستا زیادی کرد. بۆ گۆڕینی، «وێنەکە بگۆڕە» دابگرە.'
  ]
};
