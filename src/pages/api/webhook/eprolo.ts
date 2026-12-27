import type { APIRoute } from 'astro';
import { currentTenant, tenantDb } from '../../../features/tenant/context';
import { storeBaseUrl } from '../../../features/tenant/storeUrl';
import { getSecret } from '../../../features/secrets/store';
import { queueNotification } from '../../../features/email/outboxStore';
import { deliverOrderNotifications } from '../../../features/email/outbox';
import { processEproloWebhook } from '../../../features/suppliers/eprolo/webhook';

export const prerender = false;

// EPROLO tracking webhook: public /hooks/eprolo (store hostname) or /hooks/<slug>/eprolo (platform host), mapped here
// by the middleware (src/config/addressing.ts). Registered from Settings > Suppliers with a per-store sign key; this
// static route takes precedence over /api/webhook/[provider].
export const POST: APIRoute = async ({ request }) => {
  const db = tenantDb();
  const body = await request.text();
  const result = await processEproloWebhook(
    {
      db,
      signKey: await getSecret(db, 'eprolo_webhook_sign_key'),
      onShipped: async (orderId) => {
        // Same durable path as a manual fulfil: queue once (INSERT OR IGNORE), then attempt delivery now.
        await queueNotification(db, orderId, 'order-shipped');
        try {
          await deliverOrderNotifications(db, orderId, storeBaseUrl(currentTenant()));
        } catch (err) {
          console.error('Shipped-notification delivery failed:', err);
        }
      },
    },
    body,
    request.headers.get('md5sign'),
  );
  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
};
