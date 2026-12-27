import { currentTenant } from '../../../features/tenant/context';
import { storeBaseUrl } from '../../../features/tenant/storeUrl';
import { tenantDb } from '../../../features/tenant/context';
import type { APIRoute } from 'astro';
import {
  getPaymentProvider,
  isMethodAvailable,
  type PaymentMethod,
} from '../../../features/payments';
import { getStoreSettings } from '../../../features/settings/db';
import { recordPaidWebhookOrder } from '../../../features/orders/recordWebhook';

export const prerender = false;

const METHODS: PaymentMethod[] = ['stripe', 'lightning', 'opennode', 'paypal'];

// Per-provider webhook: POST /api/webhook/<method>. Lets multiple rails run at
// once — each posts to its OWN path, because a single endpoint can only verify
// one provider's signature. Point each provider's webhook config at its path
// (Stripe dashboard → /api/webhook/stripe, the Lightning mint → /api/webhook/lightning).
export const POST: APIRoute = async ({ request, params, locals }) => {
  const method = params.provider as PaymentMethod;
  const settings = await getStoreSettings(tenantDb());
  if (!METHODS.includes(method) || !isMethodAvailable(method, settings)) {
    return new Response('Unknown or unconfigured payment method', { status: 404 });
  }

  const payload = await request.text();
  const origin = storeBaseUrl(currentTenant());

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
