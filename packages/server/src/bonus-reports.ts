import type { ApiExtension } from './routes.ts';

/**
 * The bonus report (free quantities given and received) and what each supplier's price came to after discount and
 * bonus (2.1). Registered already (features.ts), and what it answers under /api/bonus is for those who read the books
 * only (cost-view.ts). Its routes, GET /api/bonus/report and GET /api/bonus/supplier-prices, come with the bonus work.
 */
export const bonusReportsApi: ApiExtension = {
  routes: () => []
};
