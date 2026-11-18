import type { APIRoute } from 'astro';
import { startPlatformSession } from '../../features/auth/adminSession';
import { audit } from '../../features/auth/audit';
import { consumeJump } from '../../features/platform/jump';
import { currentTenant, tenantDb } from '../../features/tenant/context';
import { adminPath } from '../../config/addressing';

export const prerender = false;

// GET /app/jump?token=...   the landing end of "Jump to admin" on the platform dashboard.
//
// The token was signed for THIS store's slug, lives 60 seconds and is spent here by one atomic UPDATE. On success this
// host sets its OWN host-only admin_session cookie (role platform) and every jump is written to admin_audit as
// store_jump. Nothing is shared with the platform host: no cookie, no Domain attribute. The response is never cached
// and sends no Referer, so the token does not leak onward. A failed attempt is a plain 403 (logged, not audited).
export const GET: APIRoute = async ({ url, cookies, request }) => {
  const headers = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' };
  const tenant = currentTenant();
  const operator = await consumeJump(url.searchParams.get('token'), tenant.slug, tenantDb());
  if (!operator) {
    // Logged, not written to D1: this route is reachable without a session, and a junk flood must not become a write flood.
    console.warn(JSON.stringify({ event: 'jump_rejected', slug: tenant.slug }));
    return new Response('This jump link is invalid, expired, or already used. Start again from the platform dashboard.', {
      status: 403,
      headers: { ...headers, 'content-type': 'text/plain; charset=utf-8' },
    });
  }
  await startPlatformSession(cookies, operator, url.protocol === 'https:');
  await audit({ id: 0, email: operator, role: 'platform' }, 'store_jump', tenant.slug, { via: 'platform dashboard' }, request);
  return new Response(null, { status: 303, headers: { ...headers, location: adminPath() } });
};
