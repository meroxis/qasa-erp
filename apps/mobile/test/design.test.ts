import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { companyName, dateText, KEYS, LANGS, ltr, money, parseNumber, privacyUrl, qty, translate, type Lang } from '../src/i18n';
import { contrast, PALETTES, type Palette } from '../src/theme';

const root = join(__dirname, '..');

describe('colours', () => {
  // text colours and the surfaces they are used on
  const pairs: [keyof Palette, keyof Palette][] = [
    ['ink', 'bg'], ['ink', 'surface'], ['ink', 'surface2'], ['ink2', 'surface'], ['ink3', 'surface'], ['ink3', 'bg'],
    ['onBrand', 'brand'], ['onBrand2', 'brand'], ['onAccent', 'accent'], ['accentText', 'surface'], ['accentText', 'accentSoft'],
    ['onHighlight', 'highlight'], ['ok', 'okBg'], ['warn', 'warnBg'], ['bad', 'badBg'], ['info', 'infoBg'], ['bad', 'surface'], ['ok', 'surface']
  ];
  for (const scheme of ['light', 'dark'] as const) {
    it(`every text meets WCAG AA (4.5:1) on its surface, ${scheme}`, () => {
      const p = PALETTES[scheme];
      for (const [fg, bg] of pairs) expect(contrast(p[fg], p[bg]), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    });
  }
  it('measures contrast as WCAG does', () => {
    expect(contrast('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
    expect(contrast('#777777', '#FFFFFF')).toBeCloseTo(4.48, 2);
  });
});

describe('the reading side', () => {
  const sources = ['App.tsx', ...readdirSync(join(root, 'src'), { recursive: true }).map((f) => join('src', String(f))).filter((f) => f.endsWith('.tsx'))];

  // in a screen drawn right to left React Native turns a text's 'left' and 'right' over (1.3: every Arabic and Kurdish
  // text stood on the left, away from its icon); a text field takes them as they are
  it('is said as start and end on every text; only a text field names a side', () => {
    const sides = sources.flatMap((f) => [...readFileSync(join(root, f), 'utf8').matchAll(/textAlign: ([^,}\r\n]+)/g)].map((m) => ({ f, value: m[1]!.trim() })));
    expect(sides.filter((s) => !["'start'", "'end'", "'center'"].includes(s.value))).toEqual([{ f: join('src', 'ui.tsx'), value: "rtl ? 'right' : 'left'" }]);
    const ui = readFileSync(join(root, 'src/ui.tsx'), 'utf8');
    expect(ui).toMatch(/startAlign = \(rtl: boolean\): TextStyle => \(\{ textAlign: 'start'/);
    const field = ui.slice(ui.indexOf('export function Field('), ui.indexOf('/** Two to four choices'));
    expect(field).toContain("textAlign: rtl ? 'right' : 'left'");
  });
});

describe('the company\'s name', () => {
  const names = { ar: 'شركة النخلة', en: 'Palm Company', ku: 'کۆمپانیای دارخورما' };
  it('is the one of the app\'s language, from an office that sends the three', () => {
    for (const lang of LANGS) expect(companyName(lang, names, 'شركة النخلة')).toBe(names[lang]);
    expect(companyName('en', { ar: 'شركة النخلة', en: '', ku: '' }, 'x')).toBe('شركة النخلة');
  });
  it('is the one given when paired, from an older office or before the first answer', () => {
    expect(companyName('en', undefined, 'شركة النخلة')).toBe('شركة النخلة');
    expect(companyName('en', { ar: '', en: '', ku: '' }, 'شركة النخلة')).toBe('شركة النخلة');
    expect(companyName('en', undefined, undefined)).toBe('');
    expect(readFileSync(join(root, 'App.tsx'), 'utf8')).toContain('company: companyName(lang, me?.companyNames, office?.company)');
  });
});

describe('texts', () => {
  const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

  it('every text is in Arabic, English and Kurdish, with the same {placeholders}', () => {
    for (const key of KEYS) {
      const [ar, en, ku] = LANGS.map((l) => translate(l, key));
      for (const [lang, text] of [['ar', ar], ['en', en], ['ku', ku]] as const) expect(text?.trim(), `${key} ${lang}`).toBeTruthy();
      expect(vars(ar!), key).toEqual(vars(en!));
      expect(vars(ku!), key).toEqual(vars(en!));
    }
  });

  it('Kurdish is written with Sorani letters, Arabic with Arabic ones, English with neither', () => {
    for (const key of KEYS) {
      // Sorani has ی and ک, not Arabic ي and ك
      expect(translate('ku', key), `${key} ku`).not.toMatch(/[يك]/);
      // Sorani-only letters (ڕ ڵ ێ ۆ ە) and Persian ی ک don't belong in Arabic
      expect(translate('ar', key), `${key} ar`).not.toMatch(/[ڕڵێۆەیک]/);
      expect(translate('en', key), `${key} en`).not.toMatch(/[؀-ۿ]/);
    }
  });

  // the desktop's Kurdish words (apps/web/src/i18n): قەید an entry, ڕەسید a balance, پۆست posting, جەرد a count,
  // قەرزدار/قەرزدەر the two sides (from 1.6.0; «تەرحیل»، «مەدین»/«دائین» were 1.4 to 1.5.2), نەقد cash, قەرز credit as a way of paying, قاسە a safe, سەنەد a voucher, پسوولە an invoice, بڕ a
  // quantity and بڕی پارە an amount, کۆگا a warehouse and بڕی کۆگا what is in it
  it('Kurdish uses the desktop\'s accounting words', () => {
    const ku = (key: Parameters<typeof translate>[1]) => translate('ku', key);
    expect(ku('qty')).toBe('بڕ');
    expect(ku('amount')).toBe('بڕی پارە');
    expect(ku('warehouse')).toBe('کۆگا');
    expect(ku('stock')).toBe('بڕی کۆگا');
    expect(ku('debit')).toBe('قەرزدار');
    expect(ku('credit')).toBe('قەرزدەر');
    expect(ku('closing')).toBe('ڕەسید');
    expect(ku('payCash')).toBe('نەقد');
    expect(ku('payCredit')).toBe('قەرز');
    expect(ku('count')).toContain('جەرد');
    expect(ku('noLines')).toContain('قەید');
    expect(ku('cashTotal')).toContain('قاسە');
    expect(ku('kindReceipt')).toBe('سەنەدی وەرگرتن');
    expect(ku('modeSale')).toContain('پسوولە');
    // posting is پۆست; the words an older pass used are gone
    expect(ku('draftSent')).toContain('پۆست');
    expect(ku('collectPosted')).toContain('پۆست');
    for (const key of KEYS) {
      expect(ku(key), key).not.toMatch(/باڵانس|نەختینە|سندوق|تەرحیل|مەدین|دائین|تایبەتمەندی/);
      const en = translate('en', key);
      if (/\bposts?\b|\bposted\b|\bentr(y|ies)\b/i.test(en)) expect(ku(key), key).not.toMatch(/تۆمار/);
    }
  });

  it('the plans the phone app is part of: Starter, Pro and Business', () => {
    for (const lang of LANGS) expect(translate(lang, 'planLimit'), lang).toMatch(/Starter.*Pro.*Business/);
  });

  // 1.0.2: where phones are paired on the PC, in the PC's own words (1.0.1 said "Settings → Phones", which the PC's
  // settings do not have: the phones are under Office network)
  it('names the PC\'s own way to pairing: Settings → Office network → Phones (Qasa app) → "Add a phone"', () => {
    expect(translate('en', 'pairStep1')).toBe('On the Qasa PC: Settings → Office network → Phones (Qasa app) → "Add a phone".');
    for (const key of KEYS) {
      for (const lang of LANGS) expect(translate(lang, key), `${key} ${lang}`).not.toMatch(/(Settings|الإعدادات|ڕێکخستنەکان) (→|←) (Phones|الهواتف|مۆبایلەکان)/);
    }
    // the desktop's own texts, when the monorepo is here (apps/web: settings, netTitle, ph_title, ph_add)
    const web = join(root, '..', 'web', 'src');
    if (!existsSync(web)) return;
    const words = (file: string, key: string) => {
      const m = new RegExp(`^\\s*${key}: \\['([^']*)', '([^']*)', '([^']*)'\\]`, 'm').exec(readFileSync(join(web, file), 'utf8'));
      if (!m) throw new Error(`${key} is not in ${file}`);
      return { ar: m[1]!, en: m[2]!, ku: m[3]! } as Record<Lang, string>;
    };
    const [settings, network, phones, add] = [words('i18n.ts', 'settings'), words('i18n.ts', 'netTitle'), words('i18n/phone.ts', 'ph_title'), words('i18n/phone.ts', 'ph_add')];
    const path = (lang: Lang) => (lang === 'en' ? [settings.en, network.en, phones.en].join(' → ') : [settings[lang], network[lang], phones[lang]].join(' ← '));
    for (const lang of LANGS) {
      expect(translate(lang, 'pairStep1'), lang).toContain(lang === 'en' ? `${path(lang)} → "${add.en}"` : `${path(lang)} ← «${add[lang]}»`);
      for (const key of ['countSent', 'phoneLimit'] as const) expect(translate(lang, key), `${key} ${lang}`).toContain(path(lang));
    }
  });

  it('money and quantities read as on the desktop, digits kept left to right inside Arabic and Kurdish', () => {
    expect(money(1_250_000, 'IQD', 'ar')).toBe(`${ltr('1,250,000')} د.ع`);
    expect(money(1_250_000, 'IQD', 'en')).toBe(`${ltr('1,250,000')} IQD`);
    expect(money(150_075, 'USD', 'ku')).toBe(ltr('$1,500.75'));
    expect(money(-5_000, 'IQD', 'ku')).toBe(`${ltr('-5,000')} د.ع`);
    expect(money(-5, 'USD')).toBe(ltr('-$0.05'));
    expect(qty(12_500)).toBe(ltr('12.5'));
    expect(qty(3_000)).toBe(ltr('3'));
    expect(qty(1_234_567)).toBe(ltr('1,234.567'));
    expect(dateText('2026-11-09')).toBe(ltr('09/11/2026'));
  });

  it('reads numbers typed with Arabic-Indic or Persian digits', () => {
    expect(parseNumber('١٬٢٥٠٫٥')).toBe(1250.5);
    expect(parseNumber('۲۵۰۰')).toBe(2500);
    expect(parseNumber('1,250')).toBe(1250);
    expect(parseNumber('12.5')).toBe(12.5);
    expect(parseNumber('')).toBeNaN();
    expect(parseNumber('-5')).toBeNaN();
    expect(parseNumber('1e5')).toBeNaN();
  });
});

/** The characters a TrueType font has (its cmap: format 4, and format 12 when present). */
function cmap(file: string): Set<number> {
  const b = readFileSync(file);
  const tables = b.readUInt16BE(4);
  let offset = -1;
  for (let i = 0; i < tables; i++) if (b.toString('latin1', 12 + i * 16, 16 + i * 16) === 'cmap') offset = b.readUInt32BE(12 + i * 16 + 8);
  const out = new Set<number>();
  const count = b.readUInt16BE(offset + 2);
  for (let i = 0; i < count; i++) {
    const sub = offset + b.readUInt32BE(offset + 4 + i * 8 + 4);
    const format = b.readUInt16BE(sub);
    if (format === 4) {
      const segs = b.readUInt16BE(sub + 6) / 2;
      for (let s = 0; s < segs; s++) {
        const end = b.readUInt16BE(sub + 14 + s * 2);
        const start = b.readUInt16BE(sub + 16 + segs * 2 + s * 2);
        for (let c = start; c <= end && c !== 0xffff; c++) out.add(c);
      }
    } else if (format === 12) {
      const groups = b.readUInt32BE(sub + 12);
      for (let g = 0; g < groups; g++) for (let c = b.readUInt32BE(sub + 16 + g * 12); c <= b.readUInt32BE(sub + 20 + g * 12); c++) out.add(c);
    }
  }
  return out;
}

describe('fonts', () => {
  const fonts = join(root, 'assets', 'fonts');
  const chars = (lang: Lang) => new Set([...KEYS.map((k) => translate(lang, k)).join('')].map((c) => c.codePointAt(0)!));

  it('Noto Sans Arabic has every Arabic-script letter of the Arabic and Kurdish texts, in each weight', () => {
    const needed = [...chars('ar'), ...chars('ku')].filter((c) => c >= 0x0600 && c <= 0x06ff);
    expect(needed.length).toBeGreaterThan(40);
    for (const weight of ['Regular', 'SemiBold', 'Bold']) {
      const have = cmap(join(fonts, `NotoSansArabic-${weight}.ttf`));
      expect(needed.filter((c) => !have.has(c)).map((c) => c.toString(16)), weight).toEqual([]);
    }
  });

  it('IBM Plex Sans has every letter and digit of the English texts and the numbers', () => {
    const needed = [...chars('en'), ...'0123456789,.$-/'.split('').map((c) => c.charCodeAt(0))].filter((c) => /[\p{L}\p{N}$,./-]/u.test(String.fromCodePoint(c)));
    for (const weight of ['Regular', 'SemiBold', 'Bold']) {
      const have = cmap(join(fonts, `IBMPlexSans-${weight}.ttf`));
      expect(needed.filter((c) => !have.has(c)).map((c) => String.fromCodePoint(c)), weight).toEqual([]);
    }
  });

  it('ships with the fonts\' licence', () => {
    expect(readFileSync(join(fonts, 'NotoSansArabic-OFL.txt'), 'utf8')).toMatch(/SIL Open Font License/);
    expect(readFileSync(join(fonts, 'IBMPlexSans-OFL.txt'), 'utf8')).toMatch(/SIL Open Font License/);
  });
});

describe('what the phone says about privacy', () => {
  it('names the one thing an office may ask others about: the barcode of an item being added', () => {
    const said = (lang: Lang) => translate(lang, 'pairPrivacy');
    // (1.0 to 1.2 said that nothing goes to anyone else, which is not whole once product pictures are switched on)
    expect(said('ar')).not.toMatch(/لا يصل شيء إلى أي جهة/);
    expect(said('en')).not.toMatch(/Nothing goes to anyone/i);
    expect(said('ku')).not.toMatch(/هیچ شتێک ناگاتە/);
    expect(said('ar')).toMatch(/قواعد بيانات المنتجات المفتوحة عن باركود المادة/);
    expect(said('en')).toMatch(/open product databases about the barcode of an item/);
    expect(said('ku')).toMatch(/بارکۆدی ئەو کاڵایەی[^.]*بنکەدراوە کراوەکانی بەرهەمەکان/);
    // short enough to be read before pairing
    for (const lang of LANGS) expect(said(lang).length, lang).toBeLessThan(260);
  });

  it('opens the website\'s privacy policy in the app\'s language', () => {
    expect(LANGS.map(privacyUrl)).toEqual(['https://qasaerp.com/privacy/', 'https://qasaerp.com/en/privacy/', 'https://qasaerp.com/ku/privacy/']);
    expect(readFileSync(join(root, 'src/screens/more.tsx'), 'utf8')).toContain('Linking.openURL(privacyUrl(lang))');
  });

  it('sends an item\'s picture drawn anew and small, and leaves no copy of the original in the phone\'s cache', () => {
    const screen = readFileSync(join(root, 'src/screens/items.tsx'), 'utf8');
    const keep = screen.slice(screen.indexOf('async function keepSmall'), screen.indexOf('async function shoot'));
    // both ways to a picture go through it: the camera's, and one chosen from the gallery
    expect(screen.match(/await keepSmall\(/g)).toHaveLength(2);
    expect(keep).toContain('picture.resize({ width: 800 })');
    expect(keep).toContain('format: SaveFormat.JPEG');
    expect(keep).toMatch(/deleteTemporary\(saved\.uri\);[\s\S]*finally \{\s*deleteTemporary\(uri\);/);
    expect(screen).not.toContain('uri: saved.uri');
    // what a stopped app left behind goes at the next start: the camera's, the gallery picker's and the small copies
    expect(readFileSync(join(root, 'src/staff/files.ts'), 'utf8')).toContain("const TEMP_DIRS = ['Camera', 'ImagePicker', 'ImageManipulator', 'Print'];");
  });
});

describe('privacy in the code', () => {
  const files = [join(root, 'App.tsx'), ...readdirSync(join(root, 'src'), { recursive: true }).map(String).filter((f) => /\.tsx?$/.test(f)).map((f) => join(root, 'src', f))];

  it('writes nothing to the log (no names, amounts or keys in a phone\'s logs)', () => {
    for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toMatch(/\bconsole\.(log|info|warn|error|debug)\b/);
  });

  it('keeps nothing in plain storage, and talks to nothing but the office and the relay', () => {
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      expect(text, f).not.toMatch(/AsyncStorage|localStorage/);
      expect(text, f).not.toMatch(/\bfetch\(/);
    }
  });
});
