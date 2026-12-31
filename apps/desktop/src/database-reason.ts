import { text, type Lang } from './texts.ts';

/**
 * (Pro) Why the company's MariaDB/MySQL server could not be used, in words for the dialog, from the code the server
 * process gives (pro database.ts): the driver's code, or one of ours. What the server itself said is in server.log.
 */
export function databaseReason(lang: Lang, code: string): string {
  if (code === 'database_updating') return text(lang, 'dbWhyUpdating');
  if (code === 'database_locked') return text(lang, 'dbWhyLocked');
  if (code === 'database_foreign_key') return text(lang, 'dbWhyForeignKey');
  // before the patterns below: after the colon comes any of the server's codes
  if (code.startsWith('update_failed')) return text(lang, 'dbWhyUpdateFailed', { code: code.slice('update_failed:'.length) || 'other' });
  if (/^(ECONN|ETIMEDOUT|EHOST|ENET|ENOTFOUND|EAI_AGAIN|EPIPE|PROTOCOL_|database_timeout|database_worker_failed|database_connection_lost|ER_SERVER_SHUTDOWN|ER_CON_COUNT|ER_TOO_MANY|ER_NET_)/.test(code)) return text(lang, 'dbWhyUnavailable');
  if (/^(ER_ACCESS_DENIED|ER_DBACCESS_DENIED|ER_BAD_DB|ER_HOST_NOT_PRIVILEGED|ER_HOST_IS_BLOCKED|ER_ACCOUNT_HAS_BEEN_LOCKED|ER_MUST_CHANGE_PASSWORD)/.test(code)) return text(lang, 'dbWhyLogin');
  if (code === 'database_in_use') return text(lang, 'dbWhyInUse');
  if (/CERT|SSL|TLS|SIGNATURE|LEAF/.test(code)) return text(lang, 'dbWhyCertificate');
  if (code === 'password_unreadable') return text(lang, 'dbWhyPassword');
  if (code === 'config_unreadable') return text(lang, 'dbWhyConfig');
  return text(lang, 'dbWhyOther', { code });
}
