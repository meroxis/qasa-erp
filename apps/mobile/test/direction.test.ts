import { describe, expect, it } from 'vitest';
import { directed, fromTo } from '../src/direction';
import { ltr, money } from '../src/i18n';

// 1.3: a line was laid out by its first letter, whatever the app's language: "بدون بصل · 24,000 IQD" on an English
// screen read "IQD 24,000 · بدون بصل"
const [RLM, LRM, LRI, RLI, PDI] = ['\u200F', '\u200E', '\u2066', '\u2067', '\u2069'];

describe('which way a line reads', () => {
  it('a line put together of parts goes in the app\'s direction, each part in its own', () => {
    const price = money(24_000, 'IQD', 'en');
    expect(directed(`بدون بصل · ${price}`, false)).toBe(`${LRM}${RLI}بدون بصل${PDI} · ${price}`);
    const dinars = money(5_500, 'IQD', 'ar');
    expect(directed(`nosalt · ${dinars}`, true)).toBe(`${RLM}${LRI}nosalt${PDI} · ${dinars}`);
    expect(directed('C0001 · 0750 445 1290', true)).toBe(`${RLM}${LRI}C0001${PDI} · ${LRI}0750 445 1290${PDI}`);
  });

  it('a text that begins with a Latin name reads from the right on an Arabic or Kurdish screen', () => {
    expect(directed('Raz — التوصيل', true)).toBe(`${RLM}Raz — التوصيل`);
    // and an Arabic name on an English screen stays as it is written
    expect(directed('شاي Lipton', false)).toBe('شاي Lipton');
  });

  it('a name of both scripts reads the same inside such a line as on its own', () => {
    const party = 'ABC للتجارة العامة';
    expect(directed(party, true)).toBe(`${RLM}${party}`);
    expect(directed(`سند قبض · ${party}`, true)).toBe(`سند قبض · ${party}`);
    expect(directed(`${party} · ${money(5000, 'IQD', 'ar')}`, true)).toBe(`${RLM}${party} · ${money(5000, 'IQD', 'ar')}`);
    expect(directed(`PO-2026-0004 · ${party}`, true)).toBe(`${RLM}${LRI}PO-2026-0004${PDI} · ${party}`);
  });

  it('"from → to" points the way the app is read, whatever the names are written in', () => {
    for (const [from, to] of [['Main', 'الفرع'], ['المخزن', 'Shop'], ['Main', 'Shop'], ['المخزن', 'الفرع']] as const) {
      expect(directed(fromTo(from, to, true), true)).toBe(`${RLI}${from} ← ${to}${PDI}`);
      expect(directed(fromTo(from, to, false), false)).toBe(`${LRI}${from} → ${to}${PDI}`);
      // inside a line of the waiting list its own marks hold it together
      expect(directed(`نقل · ${fromTo(from, to, true)}`, true)).toContain(`${RLI}${from} ← ${to}${PDI}`);
    }
  });

  it('never turns the groups of a number round', () => {
    expect(directed('04465 33450\nThis item is switched off', false)).toBe('04465 33450\nThis item is switched off');
    expect(directed('Call the driver\n0750 445 1290', false)).toBe('Call the driver\n0750 445 1290');
    expect(directed('هذه المادة متوقفة\n04465 33450', true)).toBe(`هذه المادة متوقفة\n${RLM}${LRI}04465 33450${PDI}`);
  });

  it('a name or a part of nothing but numbers in groups reads from the left on an Arabic or Kurdish screen too', () => {
    // a customer saved under a phone number was shown as "0102 555 0770"
    expect(directed('0770 555 0102', true)).toBe(`${RLM}${LRI}0770 555 0102${PDI}`);
    expect(directed('+9647705550102', true)).toBe(`${RLM}${LRI}+9647705550102${PDI}`);
    expect(directed('سند قبض · 0770 555 0102', true)).toBe(`${RLM}سند قبض · ${LRI}0770 555 0102${PDI}`);
    expect(directed('0770 555 0102 · 04465 33450', true)).toBe(`${RLM}${LRI}0770 555 0102${PDI} · ${LRI}04465 33450${PDI}`);
    // the digits of an Arabic keyboard
    expect(directed('٠٧٧٠ ٥٥٥ ٠١٠٢', true)).toBe(`${RLM}${LRI}٠٧٧٠${LRM} ٥٥٥${LRM} ٠١٠٢${PDI}`);
    expect(directed('٠٧٧٠ ٥٥٥', false)).toBe(`٠٧٧٠${LRM} ٥٥٥`);
    // a period, and an amount, stay as they are
    for (const text of [`${ltr('1/12/2026')} – ${ltr('31/12/2026')}`, '146,500', '12/11/2026']) expect(directed(text, true)).toBe(text);
  });

  it('a phone number behind an Arabic word keeps its order, in every language of the app', () => {
    for (const rtl of [true, false]) {
      expect(directed('هاتف 0770 555 0102', rtl)).toBe(`هاتف ${LRI}0770 555 0102${PDI}`);
      expect(directed('هاتف ٠٧٧٠ ٥٥٥ ٠١٠٢', rtl)).toBe(`هاتف ${LRI}٠٧٧٠${LRM} ٥٥٥${LRM} ٠١٠٢${PDI}`);
      expect(directed('هاتف +964 770 555 0102، بعد الظهر', rtl)).toBe(`هاتف ${LRI}+964 770 555 0102${PDI}، بعد الظهر`);
      // what stands behind the number is no part of it, and stays whole
      expect(directed('هاتف 0770 555 0102 25,000 د.ع', rtl)).toBe(`هاتف ${LRI}0770 555 0102${PDI} 25,000 د.ع`);
      expect(directed('هاتف 0770 555 0102/0750 445 1290', rtl)).toBe(`هاتف ${LRI}0770 555 0102${PDI}/${LRI}0750 445 1290${PDI}`);
      for (const text of ['هاتف 07705550102 25,000 د.ع', 'هاتف 07705550102 12/11/2026', 'هاتف 07705550102 12:30', 'هاتف ٠٧٧٠٥٥٥٠١٠٢ ٢٥٬٠٠٠']) expect(directed(text, rtl)).toBe(text);
      // sizes, amounts and counts beside each other are read in their own order
      for (const text of ['بيبسي 330 24', 'حليب 0.5 12', 'شاي 5,000 2']) expect(directed(text, rtl)).toBe(text);
    }
  });

  it('leaves alone what reads right already', () => {
    for (const text of ['', ' ', 'مصروف جديد', 'بدون بصل · 2 × شاي', `المجموع: ${money(5000, 'IQD', 'ar')}`, 'Kebab (large)', '146,500', `${RLM}PIN دانرا`, `${ltr('12/11/2026')} · نقد`]) expect(directed(text, true), text).toBe(text);
    for (const text of ['', 'New expense', 'no onion · IQD 5,000', 'كباب', '0750 445 1290', `${ltr('12/11/2026')} · Cash`]) expect(directed(text, false), text).toBe(text);
  });

  it('starts every line of a text on the same side', () => {
    expect(directed('Bread\nهذه المادة متوقفة', true)).toBe(`${RLM}${LRI}Bread${PDI}\nهذه المادة متوقفة`);
    expect(directed('خبز\nThis item is switched off', false)).toBe(`${LRM}${RLI}خبز${PDI}\nThis item is switched off`);
    expect(directed('Bread\nThis item is switched off', false)).toBe('Bread\nThis item is switched off');
  });

  it('adds nothing that is drawn', () => {
    for (const rtl of [true, false]) for (const text of ['nosalt · بدون بصل · 5', 'Raz — التوصيل\n12', 'خبز\nBread']) expect(directed(text, rtl).replace(/[\u200E\u200F\u2066-\u2069]/g, '')).toBe(text);
  });
});
