/**
 * The pages people sell from: the till, and in a restaurant (2.1) its tables, a table's order and the kitchen screen.
 * No window of the app opens by itself over one of them, and no bar there offers to close the app: it would stand in
 * the way of a sale, or of the next ticket.
 */
const SELLING_PAGES: ReadonlySet<string> = new Set(['pos', 'restaurant', 'restaurant-order', 'kitchen']);

export const sellingPage = (page: string): boolean => SELLING_PAGES.has(page);
