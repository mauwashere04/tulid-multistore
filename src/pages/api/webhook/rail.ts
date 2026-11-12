import type { APIRoute } from 'astro';
import { tenantDb } from '../../../features/tenant/context';
import { getStoreSettings } from '../../../features/settings/db';
import { claimPaidEvent } from '../../../features/payments/railEvents';
import { isHostedRail, verifyHostedWebhook, webhookHeader } from '../../../features/payments/rails';

export const prerender = false;

/**
 * POST /api/webhook/rail?rail=paypal|paymongo|xendit
 * Test mode only. The body is HMAC-signed with the store's rail_webhook_secret. No provider is contacted.
 * A verified event is paid once; the same event id again is a duplicate.
 */
export const POST: APIRoute = async ({ request, url }) => {
  const rail = url.searchParams.get('rail') ?? '';
  if (!isHostedRail(rail)) return new Response('Unknown rail', { status: 404 });
  const settings = await getStoreSettings(tenantDb());
  if (!settings.enabledRails.includes(rail)) return new Response('Rail is off for this store', { status: 404 });
  if (!settings.railWebhookSecret) return new Response('Webhook secret is not set', { status: 401 });
  const body = await request.text();
  const verified = await verifyHostedWebhook(
    rail,
    settings.railWebhookSecret,
    body,
    request.headers.get(webhookHeader(rail)),
  );
  if (!verified.ok) return new Response(verified.reason, { status: 401 });
  const paid = await claimPaidEvent(
    tenantDb(),
    rail,
    verified.event.id,
    verified.event.amountCents,
    verified.event.currency,
  );
  return Response.json({ paid, duplicate: !paid });
};
