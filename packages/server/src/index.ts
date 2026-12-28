export {
  COMPANY_TABLES, createMysqlTriggers, isMysql, migrate, mysqlCompanyTables, nextSequence, openDatabase, prepareMysqlForCopy, schemaVersion,
  SCHEMA_VERSION, initDatabase, transaction, type Db, type DbStatement, type SqlParam, type SqlValue
} from './db.ts';
export { copyCompany, CopyError, type CopySummary } from './db-copy.ts';
// a backup made beside the server, so the tills go on selling while it copies and checks (snapshot.ts)
export { fileFactsBeside, snapshotCompanyFile, type FileFacts } from './snapshot.ts';
export { MYSQL_TRIGGERS } from './schema-mysql.ts';
export { answeredActor, buildApp, changesRecords, configureViewOnly, registeredRoutes, VIEW_ONLY_ALLOWED, type ViewOnlyReason } from './app.ts';
export { freeRegistrationViewOnly, readFreeRegistration, type FreeRegistrationStatus } from './free-registration.ts';
export { FREE_REGISTRATION_CLOCK_GRACE_DAYS, notePortalTime, saveFreeRegistrationDays, USE_DAY_RUN_MS } from './free-registration-days.ts';
// for the Pro module: who is asking, the plan, settings, the audit log, and routes of its own (ApiExtension)
export { ApiReply, requestActor, type ApiExtension, type ApiRequest, type HttpMethod, type Route } from './routes.ts';
export { adminUsernames, auditUnconfirmedReset, recoverAdminWithCode, resetAdminOnThisPc, seesBooks, SESSION_COOKIE, signInRequired, type Actor, type Permission } from './auth.ts';
export { planStatus, readLicenseKey } from './license.ts';
export { configureLicensing, keyHash, licensingToday, machineId, noteFirstStart, noteFirstStartBeforeCarry, readActivationToken } from './activation.ts';
export { getSettings, readSetting, writeSetting } from './settings.ts';
export { audit, lastBookChange } from './audit.ts';
export { onceOnly } from './idempotency.ts';
export { allowCardPaymentsForTests } from './pos.ts';
export { bulkFinished, configureProductLookup, lookupProduct, lookupSettings, resetProductLookup, type ProductLookupResult } from './product-lookup.ts';
export { AppError, conflict, invalid, notFound } from './errors.ts';
export {
  createJournalEntry, createVoucher, deleteEntry, documentVoucherStates, documentVoucherWaits, getEntry, postDocumentVoucher, postVoucherNow, reverseEntryInternal,
  voucherPendingSql, type EntryView
} from './journal.ts';
export { loadAccounts } from './accounts.ts';
export { createInvoice, getInvoice, onlinePaidAmount, postInvoice, type InvoiceView } from './invoices.ts';
export { createItem, itemMoves, listWarehouses, type StockMoveView } from './items.ts';
// for the Pro module (1.1): units, batches, categories and an invoice's payments
export { itemUnits, unitsByItem, type ItemUnitView } from './item-units.ts';
export { batchReport, batchSettings, batchStock, expiryAlert, type BatchReportRow } from './batches.ts';
// 2.1, for the Pro pharmacy: the company's rules for selling medicines, and a customer's licence
export { controlledPolicy, customerLicence, licencePolicy, type ControlledPolicy, type CustomerLicence, type LicencePolicy } from './medicine-rules.ts';
export { IN_CATEGORY_SQL, listCategories, type CategoryView } from './categories.ts';
export { assertItemBrand, brandIdForName, listBrands, type BrandView } from './brands.ts';
export { isPeriodLocked } from './settings.ts';
export { createParty, getParty, updateParty } from './parties.ts';
// for the Pro module: a user limited to some branches works only with their warehouses and safes (branches.ts)
export { defaultWarehouseId, entryInBranchSql, scopeLists, scopeOf, visibleEntryIds, visibleEntrySql, type BranchScope } from './branches.ts';
export { startUsagePings, usageApi } from './usage.ts';
// for the desktop app: keep the invoice QR signing key protected with the PC's own secret store
export { configureVerifyKeyVault, type SecretVault } from './verify.ts';
// for the desktop app: Settings → Start over with empty books (only through its own bridge, never over HTTP)
export { checkStartOver, companyNames, confirmsCompany, parseStartOverRequest, type StartOverRequest } from './start-over.ts';
// 2.0.2, for the Pro module: text search inside SQL that folds letters as every other search does
export { foldedLike, foldedSql, likeFolded } from './search-sql.ts';
// 2.0.3, for the Pro module: where an item's picture came from, for the website API's credit
export { originOf, setItemImage, type ItemImageSource } from './media.ts';
