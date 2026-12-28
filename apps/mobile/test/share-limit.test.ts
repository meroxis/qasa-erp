import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LANGS, translate } from '../src/i18n';
import { inTime, PDF_LIMIT_MS, PdfTooLate } from '../src/staff/share';

// "Making the PDF…" has an end (1.3: it never ended when the page the PDF is drawn in died, and both buttons stayed
// off); a PDF that comes after that is thrown away: never opened, never shared.

const phone = vi.hoisted(() => ({ print: null as null | (() => Promise<{ uri: string }>), shared: [] as string[], deleted: [] as string[], moved: [] as string[] }));
vi.mock('expo-print', () => ({ printToFileAsync: () => phone.print!() }));
vi.mock('expo-sharing', () => ({ shareAsync: async (uri: string) => { phone.shared.push(uri); } }));
vi.mock('expo-asset', () => ({ Asset: {} }));
vi.mock('../src/fonts', () => ({ FONT_SOURCES: {} }));
vi.mock('expo-file-system', () => {
  const at = (parts: unknown[]) => parts.map((p) => (typeof p === 'string' ? p : (p as { uri: string }).uri)).join('/');
  class Directory { uri: string; exists = false; constructor(...parts: unknown[]) { this.uri = at(parts); } create() {} delete() {} }
  class File {
    uri: string; exists = true;
    constructor(...parts: unknown[]) { this.uri = at(parts); }
    delete() { phone.deleted.push(this.uri); }
    async move() { phone.moved.push(this.uri); }
  }
  return { Directory, File, Paths: { cache: 'file:///cache' } };
});
const { sharePdf } = await import('../src/staff/files');

beforeEach(() => { vi.useFakeTimers(); phone.shared = []; phone.deleted = []; phone.moved = []; });
afterEach(() => { vi.useRealTimers(); });

describe('making a PDF', () => {
  it('ends with PdfTooLate when the print engine never answers', async () => {
    phone.print = () => new Promise(() => {});
    const ended = vi.fn();
    void sharePdf('<p>1</p>', 'INV-1', 'Send').catch(ended);
    await vi.advanceTimersByTimeAsync(PDF_LIMIT_MS - 1);
    expect(ended).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(ended).toHaveBeenCalledOnce();
    expect(ended.mock.calls[0]![0]).toBeInstanceOf(PdfTooLate);
  });

  it('throws a PDF away that comes after the limit: deleted, not shared', async () => {
    let made: (r: { uri: string }) => void = () => {};
    phone.print = () => new Promise((resolve) => { made = resolve; });
    const ended = sharePdf('<p>1</p>', 'INV-1', 'Send').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(PDF_LIMIT_MS);
    expect(await ended).toBeInstanceOf(PdfTooLate);
    made({ uri: 'file:///cache/Print/late.pdf' });
    await vi.advanceTimersByTimeAsync(PDF_LIMIT_MS);
    expect(phone.shared).toEqual([]);
    expect(phone.moved).toEqual([]);
    expect(phone.deleted).toEqual(['file:///cache/Print/late.pdf']);
  });

  it('shares one made in time, and says what went wrong with one that failed', async () => {
    phone.print = async () => ({ uri: 'file:///cache/Print/a.pdf' });
    await sharePdf('<p>1</p>', 'INV-1', 'Send');
    expect(phone.shared).toEqual(['file:///cache/share/INV-1.pdf']);
    expect(vi.getTimerCount()).toBe(0);
    await expect(inTime(Promise.reject(new Error('no page')), 10, () => {})).rejects.toThrow('no page');
    // one that fails after the limit changes nothing any more
    let fail: (e: Error) => void = () => {};
    const late = vi.fn();
    const ended = inTime(new Promise((_, reject) => { fail = reject; }), 10, late).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(10);
    expect(await ended).toBeInstanceOf(PdfTooLate);
    fail(new Error('no page'));
    await vi.advanceTimersByTimeAsync(10);
    expect(late).not.toHaveBeenCalled();
  });

  it('is told on the screen in words of its own, in the three languages', () => {
    expect(readFileSync(join(__dirname, '..', 'src', 'screens', 'staff', 'share.tsx'), 'utf8')).toContain("e instanceof PdfTooLate ? t('shrTooLong') : t('shrFailed')");
    for (const lang of LANGS) expect(translate(lang, 'shrTooLong'), lang).not.toBe(translate(lang, 'shrFailed'));
  });
});
