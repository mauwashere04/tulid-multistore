import { tenantDb, currentTenant } from '../features/tenant/context';
import type { APIRoute } from 'astro';
import { PUBLIC_CACHE_CONTROL } from '../features/cache/public';
import { loadSitemapLocs, sitemapXml } from '../features/seo/crawl';
import { storeBaseUrl } from '../features/tenant/storeUrl';

export const prerender = false;

// The rule for which URLs are listed (and the test of it) moved to features/seo/crawl.ts with the indexing switch;
// re-exported so the existing import path keeps working.
export { sitemapLocs } from '../features/seo/crawl';

// Dynamic sitemap: the home/catalog page, every category, every active product and every published page of THIS store
// (read through its own tenant handle). Empty when the owner has switched search-engine indexing off (Admin → SEO).
export const GET: APIRoute = async ({ locals }) => {
  // The store's base URL (its own origin, or <platform origin>/s/<slug>): every link below is `${origin}/path`.
  const origin = storeBaseUrl(currentTenant());
  const locs = await loadSitemapLocs(
    tenantDb(),
    origin,
    locals.settings?.homePage,
    locals.settings?.seo.indexing ?? true,
  );

  return new Response(sitemapXml(locs), {
    headers: {
      'content-type': 'application/xml; charset=utf-8',
      'cache-control': PUBLIC_CACHE_CONTROL,
    },
  });
};
