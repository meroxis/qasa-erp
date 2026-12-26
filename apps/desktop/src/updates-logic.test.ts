import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { channelOf, htmlToText, isPrerelease, notesText, requiredUpdate, updaterOptions } from './updates-logic.ts';

describe('a release that asks older copies to update (minimumVersion in latest.yml)', () => {
  it('asks a copy older than the minimum, when the same file offers a version that new', () => {
    expect(requiredUpdate({ version: '2.0.5', minimumVersion: '2.0.4' }, '2.0.3')).toBe(true);
    expect(requiredUpdate({ version: '2.0.5', minimumVersion: '2.0.5' }, '2.0.4')).toBe(true);
    // a beta comes before its release
    expect(requiredUpdate({ version: '2.1.0', minimumVersion: '2.1.0' }, '2.1.0-beta.3')).toBe(true);
  });
  it('asks nothing of a copy that is new enough, nor for a version the file doesn\'t bring', () => {
    expect(requiredUpdate({ version: '2.0.5', minimumVersion: '2.0.4' }, '2.0.4')).toBe(false);
    expect(requiredUpdate({ version: '2.0.5', minimumVersion: '2.0.5' }, '2.0.5')).toBe(false);
    expect(requiredUpdate({ version: '2.0.5', minimumVersion: '9.9.9' }, '2.0.3')).toBe(false);
    expect(requiredUpdate({ version: '2.0.5-beta.1', minimumVersion: '2.0.5' }, '2.0.3')).toBe(false);
  });
  it('no line or a wrong one is no rule', () => {
    for (const minimumVersion of [undefined, null, '', 3, '3', '2.0', 'v2.0.4', '2.0.4\n', '<b>x', { a: 1 }, ['2.0.4'], true]) {
      expect(requiredUpdate({ version: '2.0.5', minimumVersion }, '2.0.3'), JSON.stringify(minimumVersion)).toBe(false);
    }
    expect(requiredUpdate({ minimumVersion: '2.0.4' }, '2.0.3')).toBe(false);
    expect(requiredUpdate({ version: '2.0.5', minimumVersion: '2.0.4' }, 'dev')).toBe(false);
    for (const none of [null, undefined, 'text', 7]) expect(requiredUpdate(none, '2.0.3')).toBe(false);
  });
  it('is read when an update is found and downloaded, taken back when there is none, and kept nowhere', () => {
    const main = readFileSync(new URL('./main.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const on = (event: string) => { const from = main.indexOf(`autoUpdater.on('${event}'`); return main.slice(from, main.indexOf('\n  });', from)); };
    for (const event of ['update-available', 'update-downloaded']) expect(on(event), event).toContain('required: requiredUpdate(info, app.getVersion())');
    expect(on('update-not-available')).toContain('required: false');
    expect(main.slice(main.indexOf('function saveChannel('), main.indexOf('function applyChannel('))).not.toContain('required');
    // a Microsoft Store copy never gets that far: the Store updates it
    expect(main.indexOf('if (!app.isPackaged || FROM_STORE) return;')).toBeLessThan(main.indexOf("autoUpdater.on('update-available'"));
  });
});

describe('update channel', () => {
  it('stable never takes prereleases or downgrades', () => {
    expect(updaterOptions(false)).toEqual({ channel: 'latest', allowPrerelease: false, allowDowngrade: false });
  });
  it('beta takes prereleases but never downgrades', () => {
    expect(updaterOptions(true)).toEqual({ channel: 'beta', allowPrerelease: true, allowDowngrade: false });
  });
  it('detects prerelease versions', () => {
    expect(isPrerelease('0.2.0-beta.1')).toBe(true);
    expect(isPrerelease('0.2.0')).toBe(false);
    expect(isPrerelease('garbage')).toBe(false);
  });
  it('uses the saved choice, else beta only on a beta build', () => {
    expect(channelOf('beta', '0.1.8')).toBe('beta');
    expect(channelOf('stable', '0.2.0-beta.1')).toBe('stable');
    expect(channelOf(undefined, '0.1.8')).toBe('stable');
    expect(channelOf(null, '0.2.0-beta.2')).toBe('beta');
    expect(channelOf('nonsense', '0.1.8')).toBe('stable');
  });
});

describe('release notes from the updater', () => {
  it('turns GitHub HTML into markdown-lite text', () => {
    const t = htmlToText('<h3>New</h3><ul><li><strong>Fast</strong> &amp; calm</li></ul><p>Bye<br>now</p><script>x</script>');
    expect(t).toContain('### New');
    expect(t).toContain('- **Fast** & calm');
    expect(t).toContain('Bye\nnow');
    expect(t).not.toContain('<');
  });
  it('accepts a string, a list of notes, or nothing', () => {
    expect(notesText(null)).toBeNull();
    expect(notesText('plain')).toBe('plain');
    expect(notesText([{ version: '1', note: 'a' }, { version: '2', note: 'b' }])).toContain('---');
  });
});
