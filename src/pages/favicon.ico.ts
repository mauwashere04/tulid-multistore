import type { APIRoute } from 'astro';
import { getConfig } from '../config';
import { mediaUrl } from '../features/media/url';
import { getStoreSettings } from '../features/settings/db';
import { currentTenant, tenantDb } from '../features/tenant/context';
import { storeUrl } from '../features/tenant/storeUrl';

export const prerender = false;

/** The platform's own icon, shipped in public/. */
const DEFAULT_ICON = '/favicon.svg';

/**
 * GET /favicon.ico — browsers, feed readers and link previewers ask for this at the host root whether or not the page
 * declares an icon. A store with its own icon (Admin → SEO → Favicon) answers with a redirect to that file in its media
 * library; every other host, and a store with no icon, redirects to the platform default. It is never a 404.
 *
 * On the platform host there is no store and no tenant handle, so the lookup below fails and the default is used.
 * A short cache keeps repeat requests cheap while an owner's change still shows within minutes.
 *
 * NOTE: a static public/favicon.ico takes precedence over this route when it is deployed (static assets are served before
 * the Worker). Delete public/favicon.ico so each store's icon can answer here.
 */
export const GET: APIRoute = async ({ locals }) => {
  let location = DEFAULT_ICON;
  try {
    const settings = locals.settings ?? (await getStoreSettings(tenantDb()));
    const key = settings.seo.faviconKey;
    if (key) {
      const url = mediaUrl(key, getConfig().images.baseUrl);
      location = /^https?:\/\//i.test(url) ? url : storeUrl(currentTenant(), url);
    }
  } catch {
    // No store behind this host (the platform host), or its settings are unreadable: the default icon.
  }
  return new Response(null, {
    status: 302,
    headers: { location, 'cache-control': 'public, max-age=300' },
  });
};
