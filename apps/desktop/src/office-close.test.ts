import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { confirmCloseWithOthers, connectedCount, stillConnectedKey, stillConnectedText } from './office-close.ts';
import { text } from './texts.ts';

describe('closing the office server PC while other PCs work on it', () => {
  it('asks with the number of PCs, and closes only on Close anyway', async () => {
    const ask = vi.fn(async () => false);
    expect(await confirmCloseWithOthers({ allowed: true, count: async () => 3, ask })).toBe(false);
    expect(ask).toHaveBeenCalledWith(3);
    expect(await confirmCloseWithOthers({ allowed: true, count: async () => 1, ask: async () => true })).toBe(true);
  });

  it('closes without asking when no other PC is at work, on a connected PC, while Windows shuts down, or when the count fails', async () => {
    const ask = vi.fn(async () => false);
    expect(await confirmCloseWithOthers({ allowed: true, count: async () => 0, ask })).toBe(true);
    expect(await confirmCloseWithOthers({ allowed: false, count: async () => 5, ask })).toBe(true);
    expect(await confirmCloseWithOthers({ allowed: true, count: async () => { throw new Error('timeout'); }, ask })).toBe(true);
    expect(await confirmCloseWithOthers({ allowed: true, count: async () => 'many', ask })).toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });

  it('takes only a whole number from 0 as the count', () => {
    for (const bad of [-1, 1.5, NaN, '2', null, undefined, {}]) expect(connectedCount(bad)).toBe(0);
    expect(connectedCount(4)).toBe(4);
    expect(connectedCount(1e9)).toBe(10_000);
  });

  it('says it in Arabic, English and Kurdish, with the Arabic forms for one, two, 3 to 10 and 11 on', () => {
    expect(stillConnectedText('en', 1)).toBe('1 other PC is still connected to this PC on the office network; closing Qasa ERP stops the work of the person on it. Close anyway?');
    expect(stillConnectedText('en', 4)).toBe('4 other PCs are still connected to this PC on the office network; closing Qasa ERP stops the work of the people on them. Close anyway?');
    expect(stillConnectedKey(2)).toBe('officeStillConnected2');
    expect(stillConnectedKey(7)).toBe('officeStillConnectedFew');
    expect(stillConnectedKey(12)).toBe('officeStillConnectedMany');
    expect(stillConnectedKey(103)).toBe('officeStillConnectedFew');
    expect(stillConnectedText('ar', 7)).toContain('7 حواسيب');
    expect(stillConnectedText('ar', 12)).toContain('12 حاسوباً');
    expect(stillConnectedText('ku', 3)).toContain('3 کۆمپیوتەری تر');
    for (const lang of ['ar', 'en', 'ku'] as const) expect(text(lang, 'officeStillConnectedDetail')).toContain('10');
  });

  it('is asked before the backup question when the app quits, from the server process, never on a connected PC', () => {
    const main = readFileSync(new URL('./main.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const quit = main.slice(main.indexOf("app.on('before-quit'"));
    expect(quit.indexOf('confirmCloseWithOthers(')).toBeGreaterThan(0);
    expect(quit.indexOf('confirmCloseWithOthers(')).toBeLessThan(quit.indexOf('closeFlow('));
    expect(quit).toContain("allowed: !remote && !sessionEnding && !!link,\n        count: () => link!.call<number>('connectedPcs'");
    const server = readFileSync(new URL('./server-process.ts', import.meta.url), 'utf8');
    expect(server).toContain("bridge.handle('connectedPcs'");
  });
});
