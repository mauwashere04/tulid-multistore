export const PUBLIC_CACHE_CONTROL = 'public, max-age=0, s-maxage=600';
export const PRIVATE_CACHE_CONTROL = 'private, no-store';

/**
 * The path cache policy is decided on. `/app` and `/app/preview` stay themselves: the page tree rewrites a theme
 * preview onto a storefront path, and that rewritten path must not become publicly cacheable. A path-mode
 * storefront (`/s/<slug>/...`) and the public API are judged by the inner path the visitor's URL names.
 */
export function cachePolicyPath(pathname: string): string {
  if (pathname === '/app' || pathname.startsWith('/app/')) return pathname;
  const store = /^\/s\/[^/]+(\/.*)?$/.exec(pathname);
  if (store) {
    const inner = store[1] ?? '/';
    return inner === '/' ? '/' : inner.replace(/\/+$/, '') || '/';
  }
  const api = /^\/api\/v1\/stores\/[^/]+(\/.*)$/.exec(pathname);
  if (api?.[1]) return `/api${api[1]}`;
  const hostApi = /^\/api\/v1(\/.*)$/.exec(pathname);
  if (hostApi?.[1]) return `/api${hostApi[1]}`;
  return pathname;
}

export function isPublicCatalogApi(pathname: string): boolean {
  return pathname === '/api/products' || pathname.startsWith('/api/products/');
}

/** Storefront routes whose HTML is identical for every shopper. */
export function isPublicStorefrontPath(pathname: string): boolean {
  return (
    pathname === '/' ||
    pathname === '/products' ||
    pathname.startsWith('/product/') ||
    pathname === '/search' ||
    pathname.startsWith('/products/') ||
    pathname.startsWith('/category/') ||
    pathname.startsWith('/categories/') ||
    pathname.startsWith('/pages/') ||
    pathname === '/blog' ||
    pathname.startsWith('/blog/') ||
    pathname === '/robots.txt' ||
    pathname === '/sitemap.xml' ||
    pathname === '/llms.txt'
  );
}

/**
 * Pages/endpoints whose response can contain shopper, payment, or admin data.
 * Their policy is authoritative: responseCacheControl deliberately replaces
 * any route-set directive with private, no-store on every response path.
 */
export function isPrivatePath(pathname: string): boolean {
  return (
    pathname === '/app' ||
    pathname.startsWith('/app/') ||
    pathname === '/op' ||
    pathname.startsWith('/op/') ||
    pathname === '/api/internal' ||
    pathname.startsWith('/api/internal/') ||
    pathname === '/account' ||
    pathname.startsWith('/account/') ||
    pathname === '/order' ||
    pathname.startsWith('/order/') ||
    pathname === '/pay' ||
    pathname.startsWith('/pay/') ||
    pathname === '/payment-setup' ||
    pathname.startsWith('/payment-setup/') ||
    pathname === '/partials' ||
    pathname.startsWith('/partials/') ||
    pathname === '/express' ||
    pathname === '/cart' ||
    pathname === '/checkout' ||
    pathname === '/api/cart' ||
    pathname === '/api/checkout'
  );
}

/**
 * Explicit allowlist for the shared page policy. Known public successes and
 * permanent legacy redirects get the storefront directive; private paths are
 * always no-store; other routes retain an explicit policy of their own and
 * otherwise fall back to no-store. Cloudflare's heuristic caching never decides.
 */
export function responseCacheControl(
  pathname: string,
  status: number,
  existing: string | null,
  productError = false,
): string {
  const path = cachePolicyPath(pathname);
  if (isPrivatePath(path) || productError) return PRIVATE_CACHE_CONTROL;

  const publicResponse =
    (status === 200 || status === 301) &&
    (isPublicCatalogApi(path) || isPublicStorefrontPath(path));
  if (publicResponse) return existing ?? PUBLIC_CACHE_CONTROL;

  // Non-page routes such as immutable /images objects may own a more specific
  // policy. Preserve explicit choices; only close the heuristic-cache gap when
  // the route emitted no directive.
  return existing ?? PRIVATE_CACHE_CONTROL;
}
