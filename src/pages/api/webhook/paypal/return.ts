import type { APIRoute } from 'astro';
import { currentTenant, tenantDb } from '../../../../features/tenant/context';
import { storeBaseUrl } from '../../../../features/tenant/storeUrl';
import { getStoreSettings } from '../../../../features/settings/db';
import { getSecret } from '../../../../features/secrets/store';
import { isMethodAvailable } from '../../../../features/payments';
import { settlePayPalReturn } from '../../../../features/payments/paypal';
import { recordPaidWebhookOrder } from '../../../../features/orders/recordWebhook';
import { getGuestAccess } from '../../../../features/orders/guestAccess';

export const prerender = false;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function htmlResult(status: 400 | 404 | 409 | 502, message: string, publicId?: string): Response {
  const reference = publicId
    ? `<p>Contact us with reference ${escapeHtml(publicId)}.</p>`
    : '';
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>PayPal</title></head><body><p>${escapeHtml(message)}</p>${reference}</body></html>`;
  return new Response(html, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

export const GET: APIRoute = async ({ url, locals }) => {
  const settings = await getStoreSettings(tenantDb());
  if (!isMethodAvailable('paypal', settings)) {
    return new Response('PayPal is not configured', { status: 404 });
  }
  const clientId = await getSecret(tenantDb(), 'paypal_client_id');
  const secret = await getSecret(tenantDb(), 'paypal_client_secret');
  if (!clientId || !secret) return new Response('PayPal is not configured', { status: 404 });

  const token = url.searchParams.get('token') ?? '';
  const origin = storeBaseUrl(currentTenant());
  const ctx = locals.cfContext;
  const res = await settlePayPalReturn(tenantDb(), {
    token,
    origin,
    config: {
      clientId,
      secret,
      env: settings.paypalEnv,
      storeName: settings.storeName ?? undefined,
    },
    recordOrder: (result) =>
      recordPaidWebhookOrder(result, origin, 'paypal', settings, undefined, ctx ? (p) => ctx.waitUntil(p) : undefined),
    guestToken: async (publicId) => (await getGuestAccess(tenantDb(), publicId))?.access_token ?? null,
  });
  if (res.status === 303) return Response.redirect(res.location, 303);
  return htmlResult(res.status, res.message, res.publicId);
};
