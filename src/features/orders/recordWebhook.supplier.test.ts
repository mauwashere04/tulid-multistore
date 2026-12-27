import { beforeEach, describe, expect, it, vi } from 'vitest';

// The supplier push rides on the paid-order webhook. Whatever EPROLO does — reject, throw, hang in the background —
// recordPaidWebhookOrder must resolve so the payment provider gets its 200, and the order emails still go out.
const mocks = vi.hoisted(() => ({
  recordPaidOrder: vi.fn(async () => 42 as number | null),
  deliver: vi.fn(async () => {}),
  sweep: vi.fn(async () => {}),
  autoPush: vi.fn(async (): Promise<null> => null),
}));
vi.mock('../tenant/context', () => ({ tenantDb: () => ({}) }));
vi.mock('./db', () => ({ recordPaidOrder: mocks.recordPaidOrder, getOrderByProviderSessionId: async () => null }));
vi.mock('../email/outbox', () => ({ deliverOrderNotifications: mocks.deliver, sweepStaleNotifications: mocks.sweep }));
vi.mock('../suppliers/eprolo/runtime', () => ({ autoPushPaidOrder: mocks.autoPush }));
vi.mock('../cache/purge', () => ({ purgeStockProductCache: async () => {} }));
vi.mock('../payments/lightning/pending', () => ({ markPendingSettled: async () => {} }));

const { recordPaidWebhookOrder } = await import('./recordWebhook');

const result = {
  order: {
    providerSessionId: 'sess_1',
    email: 'alex@example.com',
    amountTotalCents: 2500,
    currency: 'usd',
    items: [],
  },
} as never;

describe('recordPaidWebhookOrder and the EPROLO push', () => {
  beforeEach(() => {
    mocks.deliver.mockClear();
    mocks.autoPush.mockReset();
  });

  it('pushes the newly recorded order with its payment method', async () => {
    mocks.autoPush.mockResolvedValue(null);
    await recordPaidWebhookOrder(result, 'https://shop.example', 'paypal');
    expect(mocks.autoPush).toHaveBeenCalledWith({}, 42, 'paypal');
  });

  it('still resolves and sends the order emails when the supplier push rejects', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.autoPush.mockRejectedValue(new Error('EPROLO exploded'));
    await expect(recordPaidWebhookOrder(result, 'https://shop.example', 'stripe')).resolves.toBeUndefined();
    expect(mocks.deliver).toHaveBeenCalledTimes(1);
    errors.mockRestore();
  });

  it('hands the push to the background when the route can defer it', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.autoPush.mockRejectedValue(new Error('EPROLO down'));
    const deferred: Promise<unknown>[] = [];
    await recordPaidWebhookOrder(result, 'https://shop.example', 'paypal', undefined, undefined, (p) => deferred.push(p));
    expect(deferred).toHaveLength(1);
    await expect(deferred[0]).resolves.toBeUndefined();
    expect(mocks.deliver).toHaveBeenCalledTimes(1);
    errors.mockRestore();
  });

  it('does not push a re-delivered webhook (already recorded)', async () => {
    mocks.recordPaidOrder.mockResolvedValueOnce(null);
    await expect(recordPaidWebhookOrder(result, 'https://shop.example', 'paypal')).rejects.toThrow();
    expect(mocks.autoPush).not.toHaveBeenCalled();
  });
});
