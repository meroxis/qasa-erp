import { OfficeError, type OfficeApi } from './api';
import type { OutboxItem, OutboxKind } from './outbox';
import { staffSenders, type KindSender } from './staff/send';

/** The office's count was finished, cancelled or deleted since the phone read it. */
const countOver = (e: unknown): boolean => e instanceof OfficeError && (e.code === 'action_not_allowed' || e.code === 'not_found');

/**
 * How each kind of change goes from the outbox to the office, with its own key (the item's id): phone app 1.0's, then
 * each 1.1 group's (src/staff/send.ts).
 */
export const SENDERS: Record<OutboxKind, KindSender> = {
  sale: (api, item) => api.draftSale(item.body, item.id),
  order: (api, item) => api.order(item.body, item.id),
  receipt: (api, item) => api.receipt(item.body, item.id),
  count: (api, item) => api.sendCount(item.body, item.id),
  // `list` (1.3): the same count as a list for the admin, when nothing more can go into that one (nothing went, so with the same key)
  countSession: async (api, item) => {
    const { list, ...body } = item.body as { list?: unknown };
    try {
      return await api.countInto(item.target ?? '', body, item.id);
    } catch (e) {
      if (!list || !countOver(e)) throw e;
      return { ...await api.sendCount(list, item.id), asList: true };
    }
  },
  ...staffSenders
};

/** One change to the office by its kind. */
export const sendItem = (api: OfficeApi, item: OutboxItem, blob: () => Promise<string | null>): Promise<unknown> => SENDERS[item.kind](api, item, blob);
