import type { APIRoute } from 'astro';
import { ADDRESSING } from '../config/addressing';
import { currentTenant } from '../features/tenant/context';
import { storeBaseUrl } from '../features/tenant/storeUrl';
import { robotsTxt } from '../features/seo/crawl';

export const prerender = false;

export const GET: APIRoute = ({ locals }) => {
  // The store's base URL (its own origin, or <platform origin>/s/<slug>): every link below is `${origin}/path`.
  const origin = storeBaseUrl(currentTenant());
  // With search-engine indexing switched off (Admin → SEO) this disallows everything and names no sitemap.
  const body = robotsTxt({
    origin,
    indexing: locals.settings?.seo.indexing ?? true,
    adminPrefix: ADDRESSING.adminPrefix,
  });
  return new Response(body, {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
};
