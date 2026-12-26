import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { licenceUrl, needsCredit, pictureCredit } from '@qasa/core';
import { splitAuthor, withAuthor } from './media.ts';
import {
  commonsLicence, commonsSearchUrl, htmlToText, imageSize, LIBRARY_HOSTS, openverseLicence, openverseSearchUrl, readCommonsAnswer, readOpenverseAnswer, searchWords
} from './picture-library.ts';

// The answers are the ones recorded in fixtures/item-pictures (see its README); nothing here talks to the internet.
const fixture = (name: string) => readFileSync(new URL(`./fixtures/item-pictures/${name}`, import.meta.url), 'utf8');
const TEA = fixture('commons-tea.json');
const PIPE = fixture('openverse-copper-pipe.json');
const meta = (fields: Record<string, unknown>) => Object.fromEntries(Object.entries(fields).map(([k, value]) => [k, { value }]));

describe('what Wikimedia Commons answered', () => {
  it('offers the pictures whose licence may be used, in the order of the search, with author, licence and page', () => {
    expect(readCommonsAnswer(200, TEA)).toEqual({
      kind: 'pictures',
      pictures: [
        {
          source: 'commons', title: 'Green tea leaves', licence: 'CC BY 4.0', author: '© Mer', page: 'https://commons.wikimedia.org/wiki/File:Green_tea_leaves.jpg',
          file: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a0/Green_tea_leaves.jpg/500px-Green_tea_leaves.jpg'
        },
        expect.objectContaining({ title: 'Tea glass old', licence: 'Public domain' }),
        expect.objectContaining({ title: 'Tea glass with tea', licence: 'CC0 1.0', author: 'Las' }),
        expect.objectContaining({ title: 'Tall tea glass', licence: 'CC BY 2.0', author: 'Raz' }),
        expect.objectContaining({ title: 'Pitcher of iced tea', licence: 'CC BY 2.0', author: 'Raz from Erbil, Iraq' }),
        // the trade mark on a product's box is what its picture shows anyway
        expect.objectContaining({ title: 'Tea box with a trade mark', licence: 'Public domain', author: 'Las' })
      ]
    });
    // left out: share alike, nobody to credit, and a person's own rights
    const titles = JSON.stringify(readCommonsAnswer(200, TEA));
    for (const out of ['share alike', 'without an author', 'Tea seller']) expect(TEA).toContain(out);
    for (const out of ['share alike', 'without an author', 'Tea seller']) expect(titles).not.toContain(out);
  });

  it('“too busy” comes as an ordinary answer and is not taken for “nothing found”', () => {
    expect(readCommonsAnswer(200, fixture('commons-too-busy.json'))).toEqual({ kind: 'busy' });
    expect(readCommonsAnswer(429, '')).toEqual({ kind: 'busy' });
    expect(readCommonsAnswer(503, '<html>')).toEqual({ kind: 'busy' });
    expect(readCommonsAnswer(200, '{"batchcomplete":true}')).toEqual({ kind: 'pictures', pictures: [] });
    for (const bad of ['', '<html>', '[]', 'null', '{"query":{"pages":{}}}', '{"error":{"code":"badvalue"}}']) expect(readCommonsAnswer(200, bad), bad).toEqual({ kind: 'unreadable' });
    expect(readCommonsAnswer(500, TEA)).toEqual({ kind: 'unreadable' });
  });

  it('a file, a small picture or a page somewhere else is left out, and so is what is no photo', () => {
    const change = (from: string, to: string) => {
      const text = TEA.replaceAll(from, to);
      expect(text, from).not.toBe(TEA);
      return (readCommonsAnswer(200, text) as { pictures: unknown[] }).pictures.length;
    };
    expect(change('https://thumb.wikimedia.org/', 'https://thumb.wikimedia.org.evil.example/')).toBe(0);
    expect(change('https://thumb.wikimedia.org/', 'http://thumb.wikimedia.org/')).toBe(0);
    expect(change('https://thumb.wikimedia.org/', 'https://169.254.169.254/')).toBe(0);
    expect(change('/wikipedia/commons/thumb/', '/wikipedia/en/thumb/')).toBe(0);
    expect(change('https://commons.wikimedia.org/wiki/File:', 'javascript:alert(1)//File:')).toBe(0);
    expect(change('https://commons.wikimedia.org/wiki/File:', 'https://evil.example/wiki/File:')).toBe(0);
    expect(change('"image/jpeg"', '"image/svg+xml"')).toBe(0);
    // a strip, and one too small to be of use
    expect(change('"height": 2622', '"height": 5000')).toBe(5);
    expect(change('"width": 1526', '"width": 150')).toBe(5);
  });
});

describe('which licences may be used (a list of what may, never of what may not)', () => {
  const by4 = { License: 'cc-by-4.0', LicenseShortName: 'CC BY 4.0', LicenseUrl: 'https://creativecommons.org/licenses/by/4.0', Copyrighted: 'True', Restrictions: '' };
  const cc0 = { License: 'cc0', LicenseShortName: 'CC0', LicenseUrl: 'http://creativecommons.org/publicdomain/zero/1.0/deed.en', Copyrighted: 'True' };
  const pd = { License: 'pd', LicenseShortName: 'Public domain', Copyrighted: 'False' };

  it('CC BY of any version, CC0 and the public domain', () => {
    expect(commonsLicence(meta(by4))).toBe('CC BY 4.0');
    expect(commonsLicence(meta({ ...by4, License: 'cc-by-3.0-de', LicenseShortName: 'CC BY 3.0 de', LicenseUrl: 'https://creativecommons.org/licenses/by/3.0/de/deed.en' }))).toBe('CC BY 3.0 de');
    for (const v of ['1.0', '2.0', '2.5', '3.0']) expect(commonsLicence(meta({ ...by4, License: `cc-by-${v}`, LicenseShortName: `CC BY ${v}`, LicenseUrl: `https://creativecommons.org/licenses/by/${v}/` }))).toBe(`CC BY ${v}`);
    expect(commonsLicence(meta(cc0))).toBe('CC0 1.0');
    expect(commonsLicence(meta(pd))).toBe('Public domain');
    expect(commonsLicence(meta({ ...pd, License: 'pd-self' }))).toBe('Public domain');
  });

  it('nothing else: share alike, non-commercial, no derivatives, GFDL, fair use, unknown, missing, or fields that disagree', () => {
    const no: Record<string, unknown>[] = [
      {}, { License: '' }, { License: 'cc-by-4.0' }, { LicenseShortName: 'CC BY 4.0' }, { ...by4, LicenseUrl: '' },
      { ...by4, License: 'cc-by-sa-4.0', LicenseShortName: 'CC BY-SA 4.0', LicenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0' },
      { ...by4, License: 'cc-by-nc-4.0' }, { ...by4, License: 'cc-by-nd-4.0' }, { ...by4, License: 'cc-by-sa-4.0' },
      // the word says one licence, the address another
      { ...by4, LicenseUrl: 'https://creativecommons.org/licenses/by-nc/4.0' }, { ...by4, LicenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0' }, { ...by4, LicenseUrl: 'https://creativecommons.org/licenses/by/3.0' },
      { ...by4, LicenseUrl: 'https://creativecommons.org.evil.example/licenses/by/4.0' }, { ...by4, LicenseShortName: 'CC BY-SA 4.0' }, { ...by4, LicenseShortName: 'CC BY 4.0 and GFDL' },
      { ...by4, License: 'cc-by-9.9', LicenseShortName: 'CC BY 9.9', LicenseUrl: 'https://creativecommons.org/licenses/by/9.9' },
      { License: 'gfdl', LicenseShortName: 'GFDL', Copyrighted: 'True' }, { License: 'fal', LicenseShortName: 'FAL', Copyrighted: 'True' },
      { ...by4, NonFree: 'true' }, { ...pd, NonFree: true }, { License: 'fair use', LicenseShortName: 'Fair use', NonFree: 'true' },
      { ...pd, Copyrighted: 'True' }, { ...pd, LicenseShortName: 'Public domain in the United States only' }, { License: 'pdq', LicenseShortName: 'Public domain', Copyrighted: 'False' },
      { ...cc0, LicenseUrl: 'https://creativecommons.org/licenses/by-nc/4.0' }, { ...by4, Restrictions: 'personality' }, { ...by4, Restrictions: 'trademarked|insignia' }, { ...pd, Restrictions: 'nazi' }
    ];
    for (const fields of no) expect(commonsLicence(meta(fields)), JSON.stringify(fields)).toBeNull();
    expect(commonsLicence(meta({ ...by4, Restrictions: 'trademarked' }))).toBe('CC BY 4.0');
  });

  it('Openverse’s three fields must say the same', () => {
    const by = { license: 'by', license_version: '2.0', license_url: 'https://creativecommons.org/licenses/by/2.0/' };
    expect(openverseLicence(by)).toBe('CC BY 2.0');
    expect(openverseLicence({ license: 'cc0', license_version: '1.0', license_url: 'https://creativecommons.org/publicdomain/zero/1.0/' })).toBe('CC0 1.0');
    expect(openverseLicence({ license: 'pdm', license_version: '1.0', license_url: 'https://creativecommons.org/publicdomain/mark/1.0/' })).toBe('Public domain');
    for (const bad of [
      { ...by, license: 'by-sa' }, { ...by, license: 'by-nc' }, { ...by, license_version: '4.0' }, { ...by, license_url: 'https://creativecommons.org/licenses/by-nc/2.0/' }, { ...by, license_url: null },
      { license: 'cc0', license_version: '1.0', license_url: 'https://creativecommons.org/licenses/by-nc/2.0/' }, { license: 'pdm', license_version: '1.0', license_url: 'https://creativecommons.org/publicdomain/zero/1.0/' },
      { license: 'sampling+', license_version: '1.0', license_url: 'https://creativecommons.org/licenses/sampling+/1.0/' }, {}
    ]) expect(openverseLicence(bad), JSON.stringify(bad)).toBeNull();
  });
});

describe('what Openverse answered', () => {
  it('offers its own small picture, never the site it points at; Commons’ own are left to Commons', () => {
    expect(readOpenverseAnswer(200, PIPE)).toEqual({
      kind: 'pictures',
      pictures: [
        {
          source: 'openverse', title: 'Copper pipes and joints', licence: 'CC BY 2.0', author: 'Mer', page: 'https://www.flickr.com/photos/sample/1',
          file: 'https://api.openverse.org/v1/images/00000001-0b55-4154-8243-90397cfafaa4/thumb/'
        },
        expect.objectContaining({ title: 'Copper pipe roll', author: 'Raz' }),
        expect.objectContaining({ title: 'Copper pipe, given to everybody', licence: 'CC0 1.0', author: 'Las' })
      ]
    });
  });

  it('leaves out what is marked as not for everybody, and what does not say', () => {
    const count = (text: string) => (readOpenverseAnswer(200, text) as { pictures: unknown[] }).pictures.length;
    expect(count(PIPE.replaceAll('"mature": false', '"mature": true'))).toBe(0);
    expect(count(PIPE.replaceAll('"mature": false', '"mature": null'))).toBe(0);
    expect(count(PIPE.replaceAll('"unstable__sensitivity": []', '"unstable__sensitivity": ["sensitive_text"]'))).toBe(0);
    expect(count(PIPE.replaceAll('"foreign_landing_url": "https:', '"foreign_landing_url": "http:'))).toBe(0);
    expect(count(PIPE.replace(/"id": "[^"]+"/g, '"id": "../../../../admin"'))).toBe(0);
    expect(count(PIPE.replace(/"creator": "[^"]*"/g, '"creator": null'))).toBe(1);
    expect(readOpenverseAnswer(429, '{}')).toEqual({ kind: 'busy' });
    for (const bad of ['', '<html>', '{}', '{"results":{}}']) expect(readOpenverseAnswer(200, bad), bad).toEqual({ kind: 'unreadable' });
  });
});

describe('the words, and what is asked', () => {
  it('only letters and digits go out, and nothing the libraries take for a command', () => {
    expect(searchWords('  Solar  Panel 550W ')).toBe('solar panel 550w');
    expect(searchWords('tea -green "exact" insource:/x/ haslicense:none AND (a|b)')).toBe('tea green exact insource x haslicense none and a b');
    expect(searchWords('شاي أخضر ٥٠٠ غم')).toBe('شاي أخضر ٥٠٠ غم');
    expect(searchWords('شیری تازە')).toBe('شیری تازە');
    expect([...searchWords('ab '.repeat(100))!].length).toBeLessThanOrEqual(80);
    // a number alone (a barcode, a price, a phone number) is never searched for
    for (const none of ['', '   ', '6291041500213', '0750 123 4567', '٢٥٠٠٠', '---', '5 x']) expect(searchWords(none), none).toBeNull();
  });

  it('asks each library for the allowed licences only, over https, and adds nothing of the company', () => {
    const commons = new URL(commonsSearchUrl('green tea'));
    expect(commons.origin).toBe('https://commons.wikimedia.org');
    expect(commons.searchParams.get('gsrsearch')).toBe('green tea filetype:bitmap haslicense:attribution|unrestricted');
    const openverse = new URL(openverseSearchUrl('green tea'));
    expect(`${openverse.origin}${openverse.pathname}`).toBe('https://api.openverse.org/v1/images/');
    expect(Object.fromEntries(openverse.searchParams)).toEqual({ q: 'green tea', license: 'cc0,pdm,by', page_size: '20', mature: 'false' });
    expect([...LIBRARY_HOSTS].sort()).toEqual(['api.openverse.org', 'commons.wikimedia.org', 'thumb.wikimedia.org', 'upload.wikimedia.org']);
  });
});

describe('the author as plain text', () => {
  it('HTML becomes words: tags, scripts, hidden copies and escaped tags leave nothing that is markup', () => {
    expect(htmlToText('<a href="//x" onmouseover="alert(1)">Mer</a> &amp; <b>Las</b>')).toBe('Mer & Las');
    expect(htmlToText('Raz<br>Erbil')).toBe('Raz Erbil');
    expect(htmlToText('<script>alert(1)</script>Mer<style>a{}</style>')).toBe('Mer');
    expect(htmlToText('Mer<span style="display: none;">Unknown author</span>')).toBe('Mer');
    expect(htmlToText('&lt;img src=x onerror=alert(1)&gt; Las')).toBe('img src=x onerror=alert(1) Las');
    expect(htmlToText('&#60;script&#62;Raz&#x3C;/script&#x3E;')).toBe('script Raz /script');
    expect(htmlToText('&amp;lt;b&amp;gt;Mer')).toBe('&lt;b&gt;Mer');
    expect(htmlToText('Mer <img src=x onerror=alert(1)')).toBe('Mer');
    expect(htmlToText('Las\u202E\u0000\u2066 x')).toBe('Las x');
    for (const none of [null, 5, '', '<br>', {}]) expect(htmlToText(none)).toBeNull();
    for (const evil of ['<<script>script>Mer', '<a <b>>Las', '&#0;&#xD800;Raz', '<!-- Mer --><!-- x']) expect(htmlToText(evil) ?? '', evil).not.toMatch(/[<>]/);
  });

  it('is kept in the picture’s address and comes back the same, whatever is in it', () => {
    const page = 'https://commons.wikimedia.org/wiki/File:Tea.jpg';
    for (const author of ['Mer', '© Las & Raz (talk)', 'مير / لاس', 'a#author=b%20?&"\'<b>', '%', '100%']) {
      const kept = withAuthor(page, author);
      // plain ASCII: the same in every database, and the address still opens the same page
      expect(kept).toMatch(/^[\x21-\x7e]+$/);
      expect(kept.split('#')[0]).toBe(page);
      expect(splitAuthor(kept)).toEqual({ url: page, author });
    }
    expect(withAuthor(page, undefined)).toBe(page);
    expect(splitAuthor(page)).toEqual({ url: page });
    // a row written by hand: no author rather than an error
    expect(splitAuthor(`${page}#author=%E0%A4%A`)).toEqual({ url: page });
    expect(splitAuthor(`${page}#other`)).toEqual({ url: `${page}#other` });
  });
});

describe('the credit', () => {
  it('names the author, the licence with its version and the library; the public domain asks for none', () => {
    expect(pictureCredit({ source: 'commons', licence: 'CC BY 4.0', url: 'https://commons.wikimedia.org/wiki/File:Tea.jpg', author: 'Mer' })).toBe('Mer, CC BY 4.0 (Wikimedia Commons)');
    expect(pictureCredit({ source: 'openverse', licence: 'CC BY 2.0', url: 'https://www.flickr.com/photos/sample/1', author: 'Las' })).toBe('Las, CC BY 2.0 (flickr.com, Openverse)');
    expect(pictureCredit({ source: 'openfoodfacts', licence: 'CC BY-SA 3.0', url: 'https://world.openfoodfacts.org/product/1' })).toBe('Open Food Facts, CC BY-SA 3.0');
    expect(pictureCredit({ source: 'commons', licence: 'CC0 1.0', url: 'https://commons.wikimedia.org/wiki/File:Tea.jpg', author: 'Raz' })).toBeNull();
    expect(needsCredit('Public domain')).toBe(false);
    expect(licenceUrl('CC BY 3.0 de')).toBe('https://creativecommons.org/licenses/by/3.0/de/');
    expect(licenceUrl('CC0 1.0')).toBe('https://creativecommons.org/publicdomain/zero/1.0/');
    expect(licenceUrl('Public domain')).toBeNull();
  });
});

describe('the size of a picture, from its own bytes', () => {
  it('reads JPEG, PNG and WebP, and says nothing for what is cut or made up', () => {
    const png = new Uint8Array(30); png.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 2, 88, 0, 0, 1, 44]);
    expect(imageSize(png, 'image/png')).toEqual({ width: 600, height: 300 });
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xff, 0xc2, 0, 17, 8, 0x01, 0xf4, 0x02, 0x9b, 3, 0, 0]);
    expect(imageSize(jpeg, 'image/jpeg')).toEqual({ width: 667, height: 500 });
    const webp = (kind: string, rest: number[]) => { const b = new Uint8Array(32); b.set([...'RIFF____WEBP'].map((c) => c.charCodeAt(0))); b.set([...kind].map((c) => c.charCodeAt(0)), 12); b.set(rest, 20); return b; };
    expect(imageSize(webp('VP8X', [0, 0, 0, 0, 0x8f, 1, 0, 0xf3, 1, 0]), 'image/webp')).toEqual({ width: 400, height: 500 });
    expect(imageSize(webp('VP8 ', [0, 0, 0, 0x9d, 1, 0x2a, 0xf4, 1, 0x2c, 1]), 'image/webp')).toEqual({ width: 500, height: 300 });
    expect(imageSize(webp('VP8L', [0x2f, 0xff, 0xc0, 0x31, 0]), 'image/webp')).toEqual({ width: 256, height: 200 });
    for (const [b, mime] of [[png.subarray(0, 20), 'image/png'], [jpeg.subarray(0, 9), 'image/jpeg'], [new Uint8Array(40), 'image/jpeg'], [webp('ABCD', []), 'image/webp'], [new Uint8Array(0), 'image/png']] as const) {
      expect(imageSize(b, mime)).toBeNull();
    }
    // a marker that says it is longer than the file, or as long as nothing, ends the reading
    expect(imageSize(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), 'image/jpeg')).toBeNull();
  });
});
