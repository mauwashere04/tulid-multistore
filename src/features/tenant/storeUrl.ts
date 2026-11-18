import { ADDRESSING, adminPath, getBaseOrigin } from '../../config/addressing';
import type { TenantEntry } from './registry';

/**
 * The only way to build a link to a store.
 *
 * A store is addressed in one of two modes, and which one is a fact about the store, not about the request:
 *   host mode   the store has its own hostname (tenant_hostnames): https://shop.example.com/products/x
 *   path mode   it lives on the shared platform host:              https://<platform host>/s/<slug>/products/x
 *
 * Pages and emails must not concatenate `/s/...` or an origin themselves; a hard-coded `/products/...` is wrong for
 * every path-mode store. (Links still written that way inside HTML are corrected on the way out by the middleware's
 * response rewriter, as a safety net; emails, JSON and client-side script get no such net.)
 */
type Addressed = Pick<TenantEntry, 'urlSlug' | 'hostnames' | 'canonicalOrigin'>;

export interface UrlOptions {
  /** Include the origin. Needed anywhere a browser will not resolve the link against the current page: emails, sitemaps, canonical tags, payment-provider return URLs. */
  absolute?: boolean;
}

export const isHostMode = (tenant: Pick<TenantEntry, 'hostnames'>): boolean => tenant.hostnames.length > 0;

/** '' for a store on its own hostname, '/s/<slug>' in path mode. No trailing slash. */
export function storeBasePath(tenant: Addressed): string {
  return isHostMode(tenant) ? '' : `${ADDRESSING.storePrefix}/${tenant.urlSlug}`;
}

/** The origin the store is canonical on: its own, or the platform host's. */
export function storeOrigin(tenant: Addressed): string {
  return isHostMode(tenant) ? tenant.canonicalOrigin : getBaseOrigin() || tenant.canonicalOrigin;
}

function normalize(path: string): string {
  if (!path || path === '/') return '/';
  return path.startsWith('/') ? path : `/${path}`;
}

/**
 * A storefront link. `path` is the page's own path (`/`, `/products/mug`, `/cart?x=1`).
 *   storeUrl(t, '/products/mug')                     -> /s/acme/products/mug   (path mode)   /products/mug (host mode)
 *   storeUrl(t, '/order/abc', { absolute: true })    -> https://<host>/s/acme/order/abc
 */
export function storeUrl(tenant: Addressed, path = '/', options: UrlOptions = {}): string {
  const base = storeBasePath(tenant);
  const p = normalize(path);
  // '/s/acme' rather than '/s/acme/' for the store's home page; a bare origin keeps its slash.
  const relative = base && p === '/' ? base : base + p;
  return options.absolute ? storeOrigin(tenant) + relative : relative;
}

/**
 * The URL a payment provider posts webhooks to. On the store's own hostname: <origin>/hooks[/<provider>]. In path mode
 * /hooks is shared, so the store is named: <platform origin>/hooks/<slug>[/<provider>]. (The older /api/webhook paths
 * keep working: dashboards already pointed at them are not broken.)
 */
export function hooksUrl(tenant: Addressed, provider?: string): string {
  const tail = provider ? `/${provider}` : '';
  return isHostMode(tenant)
    ? `${storeOrigin(tenant)}${ADDRESSING.hooksPrefix}${tail}`
    : `${storeOrigin(tenant)}${ADDRESSING.hooksPrefix}/${tenant.urlSlug}${tail}`;
}

/** Like storeUrl(absolute), but an already-absolute URL (an R2 or CDN image) is returned as it is. */
export function storeAssetUrl(tenant: Addressed, pathOrUrl: string): string {
  return /^https?:\/\//i.test(pathOrUrl) ? pathOrUrl : storeUrl(tenant, pathOrUrl, { absolute: true });
}

/**
 * The store's base URL with no trailing slash: `https://shop.example.com` or `https://<host>/s/acme`. For code that
 * builds links as `${base}/order/...`; it is NOT an origin, so never pass it to `new URL(path, base)`.
 */
export function storeBaseUrl(tenant: Addressed): string {
  return storeOrigin(tenant) + storeBasePath(tenant);
}

/**
 * A store-admin link. `path` is relative to the admin root (`/`, `/orders/12`, `/verify?token=...`).
 * In path mode an absolute link also names the store (`?store=<slug>`), because /app is shared by every store and a
 * link opened from an email arrives with no session cookie to say which one it is for.
 */
export function adminUrl(tenant: Addressed, path = '/', options: UrlOptions = {}): string {
  let relative = adminPath(normalize(path));
  if (options.absolute && !isHostMode(tenant)) {
    relative += `${relative.includes('?') ? '&' : '?'}store=${encodeURIComponent(tenant.urlSlug)}`;
  }
  return options.absolute ? storeOrigin(tenant) + relative : relative;
}

/**
 * The platform host's /robots.txt. A crawler reads robots.txt only at a host's root, so a store served at
 * /s/<slug> cannot carry its own: this one covers them all. It keeps crawlers out of the admin, the operator console,
 * the API and the webhooks, and lists the sitemap of every active store that has no domain of its own (a store with a
 * domain publishes its sitemap there, and its /s/ address redirects to it).
 */
export function platformRobotsTxt(origin: string, tenants: ReadonlyArray<Addressed & { status: string }>): string {
  const sitemaps = tenants
    .filter((t) => t.status === 'active' && !isHostMode(t))
    .map((t) => `Sitemap: ${origin}${ADDRESSING.storePrefix}/${t.urlSlug}/sitemap.xml`);
  return [
    'User-agent: *',
    `Allow: ${ADDRESSING.storePrefix}/`,
    `Disallow: ${ADDRESSING.adminPrefix}/`,
    `Disallow: ${ADDRESSING.operatorPrefix}/`,
    `Disallow: /api/`,
    `Disallow: ${ADDRESSING.hooksPrefix}/`,
    ...sitemaps,
    '',
  ].join('\n');
}

// ── cookie paths ──────────────────────────────────────────────────────────────────────────────────────────────
// Every path-mode store shares one origin, so a cookie is kept to the store (or area) that set it by its Path.
// None of these cookies ever carries a Domain attribute.

/** Storefront cookies (cart, customer session): '/s/<slug>' in path mode, '/' on the store's own hostname. */
export function storeCookiePath(tenant: Addressed): string {
  return storeBasePath(tenant) || '/';
}

/** The store-admin session cookie. */
export const ADMIN_COOKIE_PATH = ADDRESSING.adminPrefix;
/** The operator session cookie. */
export const OPERATOR_COOKIE_PATH = ADDRESSING.operatorPrefix;
