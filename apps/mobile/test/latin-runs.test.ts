import { describe, expect, it } from 'vitest';
import { ltr, money } from '../src/i18n';
import { latinRuns } from '../src/latin-runs';

// 1.3: bold Arabic and Kurdish text drew its Latin letters and digits thin (the Arabic font has none of them)
const latin = (text: string) => latinRuns(text).filter((r) => r.latin).map((r) => r.text);

describe('the Latin stretches of an Arabic or Kurdish text', () => {
  it('are its Latin words and numbers, without the spaces round them', () => {
    expect(latinRuns('قاصة ERP')).toEqual([{ text: 'قاصة ', latin: false }, { text: 'ERP', latin: true }]);
    expect(latin('سعر الدولار: 146,500 د.ع')).toEqual([': 146,500', '.']);
    expect(latin('PIN دانرا')).toEqual(['PIN']);
  });

  it('keep together what stands between two Latin parts, so the order of the words is the text\'s own', () => {
    for (const whole of ['0750 445 1290', '0750\u00A0445\u00A01290', 'INV-2026-0005', '146,500', 'Samsung A15 (128 GB)']) {
      expect(latin(`زبون ${whole} نقد`)).toEqual([whole]);
      expect(latin(whole)).toEqual([whole]);
    }
  });

  it('leave the direction marks round a number outside', () => {
    expect(latinRuns(`المجموع ${ltr('-1,250')}`)).toEqual([{ text: 'المجموع \u2066', latin: false }, { text: '-1,250', latin: true }, { text: '\u2069', latin: false }]);
    expect(latin('\u200FPIN هەڵەیە')).toEqual(['PIN']);
    expect(latin(money(125_000, 'USD', 'ar'))).toEqual(['$1,250.00']);
  });

  it('are none in a text the Arabic font can draw', () => {
    for (const text of ['', '   ', 'مصروف جديد', 'خەرجی نوێ؟', '١٢٣٫٥']) expect(latin(text), text).toEqual([]);
  });

  it('put together again are the text, character for character', () => {
    for (const text of ['قاصة ERP', ' ERP ', '\u200FPIN دانرا', `${ltr('12/11/2026')} · ${money(5000, 'IQD', 'ku')}`, 'a\nب\nc', '😀 مر 😀', '«Mer» و(Las)، Raz!']) {
      const runs = latinRuns(text);
      expect(runs.map((r) => r.text).join('')).toBe(text);
      // and no two of a kind side by side
      expect(runs.every((r, i) => !i || r.latin !== runs[i - 1]!.latin)).toBe(true);
    }
  });
});
