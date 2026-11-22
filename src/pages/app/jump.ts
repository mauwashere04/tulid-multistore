import type { APIRoute } from 'astro';
import { startPlatformSession } from '../../features/auth/adminSession';
import { audit } from '../../features/auth/audit';
import { consumeJump, readJump } from '../../features/platform/jump';
import { currentTenant, tenantDb } from '../../features/tenant/context';
import { adminPath } from '../../config/addressing';
import { SIGNIN_HEADERS, confirmBody, invalidLinkBody, neutralDocument } from '../../features/auth/signinPages';

export const prerender = false;

const headers = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' };

function page(title: string, body: string, status = 200): Response {
  return new Response(neutralDocument(title, body), {
    status,
    headers: { ...headers, ...SIGNIN_HEADERS },
  });
}

// GET shows a confirmation button only. POST spends the jump token and starts the admin session.
export const GET: APIRoute = async ({ url }) => {
  const token = url.searchParams.get('token');
  const tenant = currentTenant();
  const preview = await readJump(token, tenant.slug);
  if (!preview) {
    return page('Jump', invalidLinkBody('Jump', adminPath('/login')), 403);
  }
  const action = `${adminPath('/jump')}?token=${encodeURIComponent(token ?? '')}`;
  return page(
    'Jump to admin',
    confirmBody({
      heading: 'Open this store',
      action,
      token: token ?? '',
      summary: `Continue as ${preview.e}.`,
      button: 'Open admin',
    }),
  );
};

export const POST: APIRoute = async ({ url, cookies, request }) => {
  const tenant = currentTenant();
  const token = url.searchParams.get('token');
  const operator = await consumeJump(token, tenant.slug, tenantDb());
  if (!operator) {
    console.warn(JSON.stringify({ event: 'jump_rejected', slug: tenant.slug }));
    return page('Jump', invalidLinkBody('Jump', adminPath('/login')), 403);
  }
  await startPlatformSession(cookies, operator, url.protocol === 'https:');
  await audit({ id: 0, email: operator, role: 'platform' }, 'store_jump', tenant.slug, { via: 'platform dashboard' }, request);
  return new Response(null, { status: 303, headers: { ...headers, location: adminPath() } });
};
