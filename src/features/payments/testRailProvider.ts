import type { D1Database } from '@cloudflare/workers-types';
import type { PaymentProvider, CreateCheckoutParams, CheckoutResult, WebhookResult } from './provider';
import { createPendingPayment, getPendingByHash, pendingToPaidOrder } from './lightning/pending';
import { isWebhookTestRail, testCheckoutPath, verifyTestWebhook, type TestPaymentRail } from './testRails';

/**
 * Test-mode adapter. createCheckout stores a pending row and returns a page on
 * this store. verifyWebhook checks the HMAC and, for a COMPLETED event, returns
 * the order snapshot. It does not mark the order paid; the webhook route does,
 * once, keyed by the pending payment hash.
 */
export function createTestRailProvider(db: D1Database, rail: TestPaymentRail, secret: string): PaymentProvider {
  return {
    async createCheckout(params: CreateCheckoutParams): Promise<CheckoutResult> {
      const subtotal = params.lineItems.reduce((sum, line) => sum + line.amountCents * line.quantity, 0);
      const shippingCents = params.selectedShipping?.amountCents ?? 0;
      const publicId = params.accessToken ?? params.metadata?.public_id ?? crypto.randomUUID();
      await createPendingPayment(db, {
        publicId,
        paymentHash: `${rail}_${publicId}`,
        backend: rail,
        bolt11: null,
        amountSat: null,
        amountTotalCents: subtotal + shippingCents,
        currency: params.lineItems[0]?.currency ?? 'usd',
        email: params.selectedShipping?.email ?? null,
        itemsJson: params.orderItemsJson ?? null,
        shippingCents,
        shippingLabel: params.selectedShipping?.label ?? null,
        shippingWeightGrams: params.selectedShipping?.weightGrams ?? null,
        deliveryMethod: params.selectedShipping?.deliveryMethod ?? null,
        shipAddressJson: params.selectedShipping ? JSON.stringify(params.selectedShipping.address) : null,
        reservationId: params.metadata?.reservation_id ?? null,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      });
      return { url: new URL(testCheckoutPath(rail, publicId), params.successUrl).href };
    },

    async verifyWebhook(payload: string, headers: Headers): Promise<WebhookResult> {
      if (!isWebhookTestRail(rail)) throw new Error(`${rail} is reviewed by an admin, not a webhook.`);
      const event = await verifyTestWebhook(secret, payload, headers.get('x-test-signature') ?? '');
      if (event.status !== 'COMPLETED') return { type: event.status };
      const pending = await getPendingByHash(db, `${rail}_${event.sessionId}`);
      if (!pending) throw new Error('Unknown test checkout.');
      if (pending.status === 'settled') return { type: 'already_settled' };
      const order = pendingToPaidOrder(pending);
      // Reservation item ids are claimed by the ord_ id, not the guest token stored on the pending row.
      if (pending.reservation_id) order.publicId = pending.reservation_id;
      return { type: `${rail}.completed`, order: { ...order, paymentMethod: rail } };
    },
  };
}
