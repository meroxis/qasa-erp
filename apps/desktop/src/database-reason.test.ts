import { describe, expect, it } from 'vitest';
import { databaseReason } from './database-reason.ts';
import { text, type Lang } from './texts.ts';

const LANGS: Lang[] = ['ar', 'en', 'ku'];

describe('why the company database on a server did not open', () => {
  it('has words in each language for what an update of the books can meet', () => {
    for (const lang of LANGS) {
      expect(databaseReason(lang, 'database_updating')).toBe(text(lang, 'dbWhyUpdating'));
      expect(databaseReason(lang, 'database_locked')).toBe(text(lang, 'dbWhyLocked'));
      // the code stays for support; its own words win over the patterns for other reasons (SSL, TLS …)
      expect(databaseReason(lang, 'update_failed:ER_CANT_CREATE_TABLE')).toBe(text(lang, 'dbWhyUpdateFailed', { code: 'ER_CANT_CREATE_TABLE' }));
      expect(databaseReason(lang, 'update_failed:HANDSHAKE_SSL_ERROR')).toContain('HANDSHAKE_SSL_ERROR');
      expect(databaseReason(lang, 'update_failed:')).not.toContain('{code}');
      for (const key of ['openingBooks', 'openingBooksDetail'] as const) expect(text(lang, key)).not.toBe('');
    }
    expect(new Set(LANGS.map((lang) => databaseReason(lang, 'database_updating'))).size).toBe(3);
  });

  it('keeps the words it had for a server that is away, in use, or refuses', () => {
    for (const code of ['ECONNREFUSED', 'database_timeout', 'database_connection_lost', 'PROTOCOL_CONNECTION_LOST']) expect(databaseReason('en', code)).toBe(text('en', 'dbWhyUnavailable'));
    expect(databaseReason('en', 'database_in_use')).toBe(text('en', 'dbWhyInUse'));
    for (const code of ['ECONNABORTED', 'ENETDOWN', 'EHOSTDOWN']) expect(databaseReason('en', code)).toBe(text('en', 'dbWhyUnavailable'));
    for (const code of ['ER_ACCESS_DENIED_ERROR', 'ER_ACCOUNT_HAS_BEEN_LOCKED', 'ER_MUST_CHANGE_PASSWORD_LOGIN']) expect(databaseReason('en', code)).toBe(text('en', 'dbWhyLogin'));
    expect(databaseReason('en', 'CERT_HAS_EXPIRED')).toBe(text('en', 'dbWhyCertificate'));
    expect(databaseReason('en', 'password_unreadable')).toBe(text('en', 'dbWhyPassword'));
    expect(databaseReason('en', 'config_unreadable')).toBe(text('en', 'dbWhyConfig'));
    expect(databaseReason('en', 'server_too_old')).toContain('server_too_old');
  });
});
