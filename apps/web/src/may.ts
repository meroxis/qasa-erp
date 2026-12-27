/**
 * What the person signed in may change, read from the same permissions the server checks. A menu row, a tile or a
 * button is offered only when its action is one the server would accept from this person: nothing is decided by a
 * role's name here, only by the permissions the server sent with the sign-in.
 *
 * Each action names the permission the server asks for it (packages/server/src/routes.ts RULES, and the `rules` of
 * each feature) and one request it stands for; a server test sends that request as every role and compares the answer
 * with `may` (packages/server/src/offered-actions.test.ts), so this table cannot drift from the server. (That test is
 * why this file imports nothing of the app: nav.ts checks that every `needs` is a permission the server has.)
 */
export const ACTIONS = {
  // sales
  sale: { needs: 'sales', route: 'POST /api/invoices', body: { kind: 'sale' } },
  customer: { needs: 'sales', route: 'POST /api/parties', body: { type: 'customer' } },
  quote: { needs: 'sales', route: 'POST /api/quotes' },
  // 1.5.2: the till is its own permission (the Point of sale role), not the sales role's
  till: { needs: 'pos', route: 'POST /api/pos/shifts' },
  // 2.0.3: a clothing shop's exchange at the till pays money back from the drawer, a sales return: the sales role's
  tillExchange: { needs: 'sales', route: 'POST /api/clothing/shifts/:id/exchange' },
  // 2.0.3: a till supervisor's own PIN (the server sets it for the person signed in, never for another)
  ownPin: { needs: 'posSupervise', route: 'PUT /api/pos/pin' },
  // petrol stations (packages/server/src/fuel.ts): the shift sheet (open, save, close, delete an open shift) is Point of
  // sale, as the till is; a tanker delivery is purchasing; a dip is stock, as a stock count is; fuels, prices, tanks, pumps,
  // nozzles, the posting accounts and every reversal are an admin's
  fuelShift: { needs: 'pos', route: 'POST /api/fuel/shifts' },
  fuelDelivery: { needs: 'purchases', route: 'POST /api/fuel/deliveries' },
  fuelDip: { needs: 'stock', route: 'POST /api/fuel/dips' },
  fuelSetup: { needs: 'admin', route: 'PUT /api/fuel/settings' },
  fuelReverse: { needs: 'admin', route: 'POST /api/fuel/shifts/:id/reverse' },
  // purchases
  purchase: { needs: 'purchases', route: 'POST /api/invoices', body: { kind: 'purchase' } },
  supplier: { needs: 'purchases', route: 'POST /api/parties', body: { type: 'supplier' } },
  purchaseOrder: { needs: 'purchases', route: 'POST /api/purchase-orders' },
  // stock: items with their categories, brands, pictures and prices, stock documents, adjustments and counts
  item: { needs: 'stock', route: 'POST /api/items' },
  // 2.0.3: an item's picture, and the window that goes through the items without one (packages/server/src/item-pictures.ts)
  itemPicture: { needs: 'stock', route: 'PUT /api/items/:id/image' },
  // 2.0.0: an item that can't be deleted is removed (hidden from new work, kept in the books) and restored by an admin
  itemRemove: { needs: 'admin', route: 'POST /api/items/:id/remove' },
  itemRestore: { needs: 'admin', route: 'POST /api/items/:id/restore' },
  stockDoc: { needs: 'stock', route: 'POST /api/stock-docs' },
  adjustment: { needs: 'stock', route: 'POST /api/adjustments' },
  writeOff: { needs: 'stock', route: 'POST /api/batches/write-off' },
  // 2.1: anyone of the stock may stop a batch; putting it back on sale is for whoever approves entries
  batchHold: { needs: 'stock', route: 'POST /api/batches/:id/hold' },
  batchRelease: { needs: 'entries.approve', route: 'POST /api/batches/:id/release' },
  medicineSettings: { needs: 'admin', route: 'PUT /api/medicine/settings' },
  // the journal: vouchers and entries, transfers, cheques and bank statements, the dollar rate
  voucher: { needs: 'entries.prepare', route: 'POST /api/vouchers' },
  banking: { needs: 'entries.prepare', route: 'POST /api/banking/transfers' },
  rate: { needs: 'entries.prepare', route: 'POST /api/fx/rates' },
  // the company itself: every change the server lists no rule for needs an admin
  account: { needs: 'admin', route: 'POST /api/accounts' },
  warehouse: { needs: 'admin', route: 'POST /api/warehouses' },
  moneyAccount: { needs: 'admin', route: 'PUT /api/banking/accounts/:code' },
  importPage: { needs: 'admin', route: 'POST /api/import' },
  companyDetails: { needs: 'admin', route: 'PUT /api/settings' },
  users: { needs: 'admin', route: 'POST /api/users' },
  // the daily brief's own settings: the owner's WhatsApp number (and where each quick expense goes)
  briefSettings: { needs: 'admin', route: 'PUT /api/brief/settings' },
  // gold shops (packages/server/src/gold.ts): the day's board is the seller's; a piece's gold terms are stock; old gold
  // bought, melted, pieces received from a supplier and gold handed to one are purchasing
  goldBoard: { needs: 'sales', route: 'PUT /api/gold/board' },
  goldPiece: { needs: 'stock', route: 'PUT /api/gold/items/:id' },
  goldDoc: { needs: 'purchases', route: 'POST /api/gold/docs' },
  // 2.0, product lookup (packages/server/src/product-lookup.ts): looking one barcode up is for whoever adds items;
  // the setting and the search over every item are an admin's
  productLookup: { needs: 'stock', route: 'POST /api/items/lookup' },
  productLookupSetup: { needs: 'admin', route: 'PUT /api/items/lookup/settings' },
  productLookupAll: { needs: 'admin', route: 'POST /api/items/lookup/bulk' }
} as const satisfies Record<string, { needs: string; route: string; body?: Record<string, string> }>;

/**
 * The industry pages (Pro and Business). Their rules are in the Pro module, which is not part of this repository, so the
 * Pro module's own test sends these requests (pro/src/offered-actions.test.ts: the request of each line as every role,
 * the answer compared with `may`). Each line states the permission the Pro route asks and names the route it
 * mirrors (the `rules` of pro/src/<feature>/api.ts; a change those rules do not list needs an admin, as in the core).
 * What a record offers once it is open (sell, collect, deliver, cancel…) comes from the server with the record itself,
 * as its `actions`; these are the buttons shown before any record is open, and the few the records do not cover.
 */
export const PRO_ACTIONS = {
  // pro/src/realestate/api.ts: POST /api/real-estate/projects is not in its rules (reserving and selling are 'sales')
  reProject: { needs: 'admin', route: 'POST /api/real-estate/projects' },
  // pro/src/installments/api.ts: POST /api/installments (and PUT, collect and cancel of a contract)
  installment: { needs: 'sales', route: 'POST /api/installments' },
  // pro/src/installments/api.ts: POST /api/guarantors (and PUT and DELETE /api/guarantors/:id)
  guarantor: { needs: 'sales', route: 'POST /api/guarantors' },
  // pro/src/pipeline/api.ts: POST /api/pipeline/deals (and every other change of a deal)
  deal: { needs: 'sales', route: 'POST /api/pipeline/deals' },
  // pro/src/mobile/api.ts: POST /api/mobile/serials (and POST /api/mobile/serials/:id/status)
  mobSerial: { needs: 'stock', route: 'POST /api/mobile/serials' },
  // pro/src/mobile/api.ts: POST /api/mobile/sales/:id/serials
  mobAssign: { needs: 'sales', route: 'POST /api/mobile/sales/:id/serials' },
  // pro/src/mobile/api.ts: POST /api/mobile/trade-in
  mobTradeIn: { needs: 'purchases', route: 'POST /api/mobile/trade-in' },
  // pro/src/mobile/api.ts: POST /api/mobile/repairs (and every other change of a repair)
  mobRepair: { needs: 'sales', route: 'POST /api/mobile/repairs' },
  // pro/src/parts/api.ts: PUT /api/parts/:id (and POST /api/parts/import)
  partData: { needs: 'stock', route: 'PUT /api/parts/:id' },
  // pro/src/works/api.ts: POST /api/works/jobs (linking a job's costs is 'purchases': the job says so in its `actions`)
  job: { needs: 'sales', route: 'POST /api/works/jobs' },
  // pro/src/solar/api.ts: POST /api/solar/systems (and its equipment, its sale, the plans and the visits)
  solarSystem: { needs: 'sales', route: 'POST /api/solar/systems' },
  // pro/src/generators/api.ts: POST /api/generators/subscribers (and bulk, PUT, status, POST /api/generators/collections)
  genSubscriber: { needs: 'sales', route: 'POST /api/generators/subscribers' },
  // pro/src/generators/api.ts: POST /api/generators/runs (and PUT, post, unpost, reverse, DELETE; PUT /api/generators/settings)
  genRun: { needs: 'admin', route: 'POST /api/generators/runs' },
  // pro/src/pharmacy/api.ts: PUT /api/pharmacy/items/:id
  medicine: { needs: 'stock', route: 'PUT /api/pharmacy/items/:id' },
  // pro/src/pharmacy/api.ts: GET /api/pharmacy/controlled and PUT /api/pharmacy/controlled/:invoiceId/:lineNo
  // (correcting a line already recorded needs an admin: pro/src/pharmacy/service.ts)
  controlled: { needs: 'sales', route: 'PUT /api/pharmacy/controlled/:invoiceId/:lineNo' }
} as const satisfies Record<string, { needs: string; route: string }>;

export type Action = keyof typeof ACTIONS | keyof typeof PRO_ACTIONS;

const NEEDS: Record<Action, { needs: string }> = { ...ACTIONS, ...PRO_ACTIONS };

/** The permission the server asks for an action. */
export const needs = (action: Action): string => NEEDS[action].needs;

/** Whether someone with these permissions may do this (the server decides again on every request). */
export function may(permissions: readonly string[] | undefined, action: Action): boolean {
  // (an admin has every permission on the server: auth.ts ROLE_PERMISSIONS)
  return !!permissions && (permissions.includes('admin') || permissions.includes(NEEDS[action].needs));
}

/** Whether they may do at least one of these. */
export function mayAny(permissions: readonly string[] | undefined, actions: readonly Action[]): boolean {
  return actions.some((a) => may(permissions, a));
}

/**
 * The pages that are only a form for one action: opened for someone who may do it, otherwise the address lands on the
 * home page (the form would be filled in and then refused). `arg` is the first part after the page in the address.
 */
export function routeAction(page: string, arg?: string): Action | null {
  switch (page) {
    case 'new-invoice': return arg === 'purchase' ? 'purchase' : 'sale';
    case 'new-quote': case 'edit-quote': return 'quote';
    case 'pos': return 'till';
    case 'new-purchase-order': case 'edit-purchase-order': return 'purchaseOrder';
    case 'new-stock-doc': case 'edit-stock-doc': return 'stockDoc';
    case 'new-stock-adjustment': case 'edit-stock-adjustment': case 'stock-count': return 'adjustment';
    case 'new': case 'edit': return 'voucher';
    case 'new-installment': return 'installment';
    // the two builders of the solar page (a new system, a wiring quotation); its other tabs are read
    case 'solar': return arg === 'new' || arg === 'electrical' ? 'solarSystem' : null;
    default: return null;
  }
}
