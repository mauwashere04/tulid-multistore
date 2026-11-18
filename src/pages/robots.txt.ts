import type { APIRoute } from 'astro';
import { ADDRESSING } from '../config/addressing';
import { currentTenant } from '../features/tenant/context';
import { storeBaseUrl } from '../features/tenant/storeUrl';

export const prerender = false;

export const GET: APIRoute = () => {
  // The store's base URL (its own origin, or <platform origin>/s/<slug>): every link below is `${origin}/path`.
  const origin = storeBaseUrl(currentTenant());
  const body = `User-agent: *
Allow: /
Disallow: ${ADDRESSING.adminPrefix}/
Disallow: /api/
Sitemap: ${origin}/sitemap.xml
`;
  return new Response(body, {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
};
