import type { ApiExtension } from './routes.ts';

/**
 * Batch recall (2.1): where a batch came from, whom it was sold to and what is left of it, read from the batch moves
 * (stock_batch_moves). Registered already (features.ts); its routes, GET /api/batches/find and GET /api/batches/:id/recall,
 * come with the hold and recall work.
 */
export const batchRecallApi: ApiExtension = {
  routes: () => []
};
