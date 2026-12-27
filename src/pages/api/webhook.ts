import { currentTenant } from '../../features/tenant/context';
import { storeBaseUrl } from '../../features/tenant/storeUrl';
import { tenantDb } from '../../features/tenant/context';
import type { APIRoute } from 'astro';
import { getPaymentProvider, defaultMethod } from '../../features/payments';
import { getStoreSettings } from '../../features/settings/db';
import { recordPaidWebhookOrder } from '../../features/orders/recordWebhook';

export const prerender = false;

// Default-provider payment webhook (the store's primary rail — e.g. Stripe's
// dashboard points here). Additional rails running alongside it post to their own
// path, /api/webhook/<method>, since one endpoint can only verify one signature.
// Provider-agnostic: the provider verifies + normalizes; the helper persists + emails.
export const POST: APIRoute = async ({ request, locals }) => {
  const payload = await request.text();
  const origin = storeBaseUrl(currentTenant());
  const settings = await getStoreSettings(tenantDb());
  const method = defaultMethod(settings);

  let result;
  try {
    const provider = await getPaymentProvider(method);
    result = await provider.verifyWebhook(payload, request.headers);
  } catch (err) {
    return new Response(`Webhook verification failed: ${(err as Error).message}`, { status: 400 });
  }

  const ctx = locals.cfContext;
  await recordPaidWebhookOrder(result, origin, method, settings, undefined, ctx ? (p) => ctx.waitUntil(p) : undefined);
  return new Response('ok', { status: 200 });
};
