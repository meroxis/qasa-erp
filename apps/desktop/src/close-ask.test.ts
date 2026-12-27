import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { closeAskNeeded, closeFlow, closeTexts, readCloseAsk, saveCloseAsk, type CloseFlowDeps, type StopKind } from './close-backup.ts';
import { dataPlaceOf, officeName } from './data-place.ts';
import { text } from './texts.ts';
import { lastBookChange } from '@qasa/server';

const lastBookChangeAt = (db: DatabaseSync) => lastBookChange(db)?.at ?? null;

const dir = mkdtempSync(join(tmpdir(), 'qasa-close-ask-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const never = () => new Promise<never>(() => {});

const deps = (over: Partial<CloseFlowDeps> = {}): CloseFlowDeps => ({
  allowed: true,
  autoNeeded: async () => false,
  autoBackup: async () => ({ ok: true, file: 'auto.qbak' }),
  askOn: () => true,
  askNeeded: async () => true,
  prompt: async () => ({ choice: 'backup', never: false }),
  askOff: () => {},
  backupNow: async () => ({ ok: true, file: 'asked.qbak' }),
  showBox: () => never(),
  failed: async () => 'close',
  limitMs: 200,
  ...over
});

describe('should closing ask "Back up before closing?"', () => {
  const now = new Date(2026, 10, 14, 18, 0, 0);
  const at = (day: number, hour: number) => new Date(2026, 10, day, hour, 0, 0).toISOString();

  it('asks when the books changed and no backup was made since, nor today', () => {
    expect(closeAskNeeded({ lastChangeAt: at(14, 17), lastBackupAt: null, now })).toBe(true);
    expect(closeAskNeeded({ lastChangeAt: at(14, 17), lastBackupAt: at(13, 20), now })).toBe(true);
  });

  it('does not ask when nothing ever changed, after a backup made since the last change, or one made today', () => {
    expect(closeAskNeeded({ lastChangeAt: null, lastBackupAt: null, now })).toBe(false);
    expect(closeAskNeeded({ lastChangeAt: at(12, 9), lastBackupAt: at(12, 10), now })).toBe(false);
    expect(closeAskNeeded({ lastChangeAt: at(14, 17), lastBackupAt: at(14, 8), now })).toBe(false);
    expect(closeAskNeeded({ lastChangeAt: 'not a time', lastBackupAt: null, now })).toBe(false);
    // a backup time that can't be read counts as none
    expect(closeAskNeeded({ lastChangeAt: at(14, 17), lastBackupAt: 'yesterday', now })).toBe(true);
  });

  it('does not take a sign-in, or a refused one, for a change to the books', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, user TEXT NOT NULL, action TEXT NOT NULL, entity TEXT NOT NULL)');
    const row = (when: string, action: string) => db.prepare('INSERT INTO audit_log (at, user, action, entity) VALUES (?, ?, ?, ?)').run(when, 'Mer', action, 'user');
    expect(lastBookChangeAt(db)).toBeNull();
    row(at(13, 9), 'login');
    expect(lastBookChangeAt(db)).toBeNull(); // only sign-ins so far: nothing to back up
    row(at(13, 10), 'approve');
    // the next day: a sign-in, a wrong password from another PC, a refused recovery; someone reads a report and closes
    for (const action of ['login', 'login_failed', 'login_over_limit', 'recovery_failed', 'start_over_refused']) row(at(14, 9), action);
    expect(lastBookChangeAt(db)).toBe(at(13, 10));
    expect(closeAskNeeded({ lastChangeAt: lastBookChangeAt(db), lastBackupAt: at(13, 20), now })).toBe(false);
    // "Save a backup now" and the backup at closing are noted just after the time the backup itself has
    row(at(13, 20), 'backup');
    expect(lastBookChangeAt(db)).toBe(at(13, 10));
    // a changed password is a change worth a backup
    row(at(14, 11), 'password');
    expect(lastBookChangeAt(db)).toBe(at(14, 11));
    expect(closeAskNeeded({ lastChangeAt: lastBookChangeAt(db), lastBackupAt: at(13, 20), now })).toBe(true);
    db.close();
  });

  it('does not take what the app notes about the PC\'s plan for a change to the books', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, user TEXT NOT NULL, action TEXT NOT NULL, entity TEXT NOT NULL)');
    const row = (when: string, action: string, entity: string) => db.prepare('INSERT INTO audit_log (at, user, action, entity) VALUES (?, ?, ?, ?)').run(when, 'Qasa ERP', action, entity);
    // a new company closed at the first question: only the free month and the first day are noted
    row(at(12, 9), 'start', 'trial');
    for (const action of ['first_day', 'use_day']) row(at(12, 9), action, 'free_registration');
    expect(lastBookChangeAt(db)).toBeNull();
    row(at(13, 10), 'approve', 'invoice');
    // the next day the app is opened on an unregistered PC, and nothing is entered
    for (const action of ['use_day', 'clock_doubt', 'pc_doubt', 'pc_told', 'register']) row(at(14, 9), action, 'free_registration');
    expect(lastBookChangeAt(db)).toBe(at(13, 10));
    expect(closeAskNeeded({ lastChangeAt: lastBookChangeAt(db), lastBackupAt: at(13, 20), now })).toBe(false);
    db.close();
  });

  it('is on until the person turns it off, and a damaged file means on', () => {
    expect(readCloseAsk(dir)).toBe(true);
    saveCloseAsk(dir, false);
    expect(readCloseAsk(dir)).toBe(false);
    saveCloseAsk(dir, true);
    expect(readCloseAsk(dir)).toBe(true);
    writeFileSync(join(dir, 'close-ask.json'), '{ half');
    expect(readCloseAsk(dir)).toBe(true);
  });
});

describe('closing Qasa ERP', () => {
  it('asks nothing on a PC connected to an office PC, or while Windows shuts down', async () => {
    const prompt = vi.fn(async () => ({ choice: 'backup' as const, never: false }));
    const askNeeded = vi.fn(async () => true);
    expect(await closeFlow(deps({ allowed: false, prompt, askNeeded }))).toEqual({ proceed: true, outcome: { kind: 'none' }, asked: false });
    expect(prompt).not.toHaveBeenCalled();
    expect(askNeeded).not.toHaveBeenCalled();
  });

  it('makes the automatic backup without a question when that is on and due', async () => {
    const prompt = vi.fn(async () => ({ choice: 'cancel' as const, never: false }));
    expect(await closeFlow(deps({ autoNeeded: async () => true, prompt }))).toEqual({ proceed: true, outcome: { kind: 'done', file: 'auto.qbak' }, asked: false });
    expect(prompt).not.toHaveBeenCalled();
  });

  it('does not ask when the setting is off, when nothing is due, or when that can’t be told', async () => {
    const prompt = vi.fn(async () => ({ choice: 'cancel' as const, never: false }));
    expect((await closeFlow(deps({ askOn: () => false, prompt }))).proceed).toBe(true);
    expect((await closeFlow(deps({ askNeeded: async () => false, prompt }))).proceed).toBe(true);
    expect((await closeFlow(deps({ askNeeded: async () => { throw new Error('no answer'); }, prompt }))).proceed).toBe(true);
    expect(prompt).not.toHaveBeenCalled();
  });

  it('backs up and closes, closes without, or stays open on Cancel', async () => {
    expect(await closeFlow(deps())).toEqual({ proceed: true, outcome: { kind: 'done', file: 'asked.qbak' }, asked: true });
    const backupNow = vi.fn(async () => ({ ok: true }));
    expect(await closeFlow(deps({ prompt: async () => ({ choice: 'close', never: false }), backupNow }))).toEqual({ proceed: true, outcome: { kind: 'none' }, asked: true });
    expect(await closeFlow(deps({ prompt: async () => ({ choice: 'cancel', never: true }), backupNow }))).toEqual({ proceed: false, outcome: { kind: 'none' }, asked: true });
    expect(backupNow).not.toHaveBeenCalled();
  });

  it('"Don’t ask again" turns the question off, but not with Cancel', async () => {
    const askOff = vi.fn();
    await closeFlow(deps({ prompt: async () => ({ choice: 'cancel', never: true }), askOff }));
    expect(askOff).not.toHaveBeenCalled();
    await closeFlow(deps({ prompt: async () => ({ choice: 'close', never: true }), askOff }));
    expect(askOff).toHaveBeenCalledTimes(1);
    // a setting that can't be saved never keeps the app open
    expect((await closeFlow(deps({ prompt: async () => ({ choice: 'close', never: true }), askOff: () => { throw new Error('disk full'); } }))).proceed).toBe(true);
  });

  it('never blocks closing when the backup fails: it says why and lets the person close, or go back', async () => {
    const failed = vi.fn(async () => 'close' as const);
    const result = await closeFlow(deps({ backupNow: async () => ({ ok: false, error: 'disk full' }), failed }));
    expect(result).toEqual({ proceed: true, outcome: { kind: 'failed', error: 'disk full' }, asked: true });
    expect(failed).toHaveBeenCalledWith('disk full');
    expect((await closeFlow(deps({ backupNow: async () => { throw new Error('gone'); }, failed: async () => 'stay' }))).proceed).toBe(false);
    // a backup that never ends: the limit, then the same choice
    expect(await closeFlow(deps({ backupNow: () => never() }))).toEqual({ proceed: true, outcome: { kind: 'failed', error: 'timeout' }, asked: true });
    // the error box itself can't be shown: the app closes
    expect((await closeFlow(deps({ backupNow: async () => ({ ok: false, error: 'x' }), failed: async () => { throw new Error('no window'); } }))).proceed).toBe(true);
    // the question can't be shown: the app closes
    expect((await closeFlow(deps({ prompt: async () => { throw new Error('no window'); } }))).proceed).toBe(true);
  });

  it('lets the person skip a backup that is taking long', async () => {
    expect(await closeFlow(deps({ backupNow: () => never(), showBox: async () => {} }))).toEqual({ proceed: true, outcome: { kind: 'skipped' }, asked: true });
  });
});

describe('"Restart to update" asks about a backup as closing does (2.1)', () => {
  const LANGS = ['ar', 'en', 'ku'] as const;
  const main = readFileSync(new URL('./main.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const part = (from: string, to: string) => {
    const start = main.indexOf(from);
    expect(start, from).toBeGreaterThanOrEqual(0);
    return main.slice(start, main.indexOf(to, start + 1));
  };
  const install = () => part('async function installUpdate(', "ipcMain.handle('updates:get'");
  const askFirst = () => main.slice(main.indexOf('async function askBackupFirst('));

  /** What main.ts does around the flow: the dialogs answer as the person would, and only a yes stops the server. */
  async function update(over: Partial<CloseFlowDeps> = {}) {
    const words = closeTexts('update');
    const said: string[] = [];
    const say = (...keys: (keyof typeof words)[]) => said.push(...keys.map((k) => text('en', words[k])));
    const result = await closeFlow(deps({
      prompt: async () => { say('ask', 'backup', 'without'); return { choice: 'backup', never: false }; },
      showBox: () => { say('backingUp', 'skip'); return never(); },
      failed: async () => { say('failed', 'anyway', 'stay'); return 'close'; },
      ...over
    }));
    return { updates: result.proceed, outcome: result.outcome, said };
  }

  it('backs up and updates, updates without, and on Cancel nothing stops', async () => {
    expect(await update()).toEqual({
      updates: true, outcome: { kind: 'done', file: 'asked.qbak' },
      said: ['Back up before the update?', 'Back up and update', 'Update without backup', 'Backing up before the update…', 'Skip this time']
    });
    const backupNow = vi.fn(async () => ({ ok: true }));
    expect(await update({ prompt: async () => ({ choice: 'close', never: false }), backupNow })).toMatchObject({ updates: true, outcome: { kind: 'none' } });
    expect(await update({ prompt: async () => ({ choice: 'cancel', never: false }), backupNow })).toMatchObject({ updates: false, outcome: { kind: 'none' } });
    expect(backupNow).not.toHaveBeenCalled();
    // the automatic backup at closing is on and due: made without a question
    expect(await update({ autoNeeded: async () => true })).toMatchObject({ updates: true, outcome: { kind: 'done', file: 'auto.qbak' }, said: ['Backing up before the update…', 'Skip this time'] });
    // nothing changed since the last backup, the question turned off, or a PC connected to an office: no question
    for (const over of [{ askNeeded: async () => false }, { askOn: () => false }, { allowed: false }]) expect(await update(over)).toEqual({ updates: true, outcome: { kind: 'none' }, said: [] });
  });

  it('says that a backup failed, and the person updates without one or goes back to the app', async () => {
    const failing = { backupNow: async () => ({ ok: false, error: 'disk full' }) };
    const went = await update(failing);
    expect(went).toMatchObject({ updates: true, outcome: { kind: 'failed', error: 'disk full' } });
    expect(went.said.slice(-3)).toEqual(['The backup could not be made. Your books are as they were.', 'Update without backup', 'Go back to the app']);
    expect(await update({ ...failing, failed: async () => 'stay' })).toMatchObject({ updates: false });
  });

  it('has its own words in each language, and none of them speaks of closing', () => {
    const close = closeTexts('close');
    const words = closeTexts('update');
    const closing = { ar: /غلاق|غلق/, en: /clos/i, ku: /داخ|دابخ|دایبخ/ };
    for (const key of Object.keys(words) as (keyof typeof words)[]) {
      expect(new Set(LANGS.map((lang) => text(lang, words[key]))).size, key).toBe(3);
      for (const lang of LANGS) expect(text(lang, words[key]), `${key} ${lang}`).not.toMatch(closing[lang]);
    }
    // the words at closing are the ones it had
    for (const lang of LANGS) for (const key of ['ask', 'backup', 'without', 'backingUp', 'anyway'] as const) expect(text(lang, close[key]), `${key} ${lang}`).toMatch(closing[lang]);
    expect([close.ask, close.detail, close.backup, close.without, close.never, close.failed, close.anyway]).toEqual(
      ['closeAsk', 'closeAskDetail', 'closeAskBackup', 'closeAskClose', 'closeAskNever', 'closeAskFailed', 'closeAskCloseAnyway']);
  });

  it('is asked after the question about other PCs and before the server stops; a second click opens nothing', () => {
    const steps = ['|| installing) return;', 'installing = true;', 'if (!(await confirmUpdateWithOthers())) return', "if (!(await askBackupFirst('update'))) return", 'await stopServer();', 'autoUpdater.quitAndInstall();', 'installing = false;'];
    const at = steps.map((step) => install().indexOf(step));
    expect(at.every((n) => n > 0), JSON.stringify(at)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    // an answer is always followed by the end of the asking, whatever happens between
    expect(install()).toMatch(/\} finally \{\n {4}installing = false;/);
  });

  it('is the one flow closing has too: the same settings and calls, only the words differ', () => {
    const quit = part("app.on('before-quit'", "app.on('window-all-closed'");
    expect(quit.indexOf("return askBackupFirst('close');")).toBeGreaterThan(quit.indexOf('if (!othersDone) return false;'));
    expect(quit).toContain('if (quitting || installing) return;');
    expect(main.split('closeFlow({')).toHaveLength(2);
    const flow = askFirst();
    for (const line of ['allowed: !remote && !sessionEnding && !!link,', "'closingBackupNeeded'", "'closingBackup'", "readCloseAsk(app.getPath('userData'))", "'closeAskNeeded'", "'closeAskBackup'", 'closeTexts(kind)', 'noteCloseFailure(']) expect(flow).toContain(line);
    // no word of closing is fixed in it: every text comes from closeTexts
    expect(flow).not.toMatch(/\bt\('/);
    // Cancel is the third button and the Esc key; a backup is the first and the Enter key
    const kinds: StopKind[] = ['close', 'update'];
    expect(kinds.map((k) => closeTexts(k).cancel)).toEqual(['cancel', 'cancel']);
    expect(flow).toContain('buttons: [t(words.backup), t(words.without), t(words.cancel)], defaultId: 0, cancelId: 2');
  });
});

describe('where the data is, as the page is told', () => {
  const fingerprint = 'a'.repeat(64);
  it('is this PC without an office server', () => {
    expect(dataPlaceOf(null)).toEqual({ role: 'local' });
  });

  it('names the office PC as the File menu does, and never its fingerprint or whole office ID', () => {
    expect(dataPlaceOf({ host: '192.168.1.20', port: 47420, fingerprint })).toEqual({ role: 'client', host: '192.168.1.20', relay: false });
    expect(officeName({ host: 'office-pc', port: 5000, fingerprint })).toBe('office-pc:5000');
    const relay = dataPlaceOf({ host: '127.0.0.1', port: 51234, fingerprint, relay: { url: 'https://relay.qasaerp.com', office: '1234567890' } });
    expect(relay).toEqual({ role: 'client', host: 'Qasa Relay · 12345-67890', relay: true });
    expect(JSON.stringify(relay)).not.toContain(fingerprint);
    expect(JSON.stringify(relay)).not.toContain('127.0.0.1');
  });
});
