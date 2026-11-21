import { env } from 'cloudflare:workers';

/**
 * How Storepier is addressed. One Worker serves everything; this file is the single place that says which public
 * path means what, and how a public path maps onto the page tree under src/pages.
 *
 *   /s/<slug>/...   a store, in PATH mode (the shared platform host, e.g. storepier.<account>.workers.dev)
 *   /...            the same store in HOST mode (its own hostname, a row in tenant_hostnames)
 *   /app/...        the store admin            (page tree: src/pages/app, its API in src/pages/app/api; same path)
 *   /op/...         the operator console       (page tree: src/pages/op; same path)
 *   /api/v1/...     the public API             (page tree: /api/...)
 *   /hooks/...      payment webhooks           (page tree: /api/webhook/...)
 *
 * /app and /op are real routes: their public path IS their page-tree path. The storefront, the public API and the
 * webhooks still sit under their historical ("inner") paths, so src/middleware.ts maps a store URL (/s/<slug>/x, or
 * /api/v1/..., /hooks/...) to its inner path before routing. The old /admin, /api/admin and /platform prefixes are
 * gone from the page tree and only answer with a redirect. Everything here is pure except getBaseOrigin(), which
 * reads one Worker variable.
 */
export const ADDRESSING = Object.freeze({
  /** Path-mode store prefix: /s/<slug>. */
  storePrefix: '/s',
  /** Store admin. */
  adminPrefix: '/app',
  /** Operator console. */
  operatorPrefix: '/op',
  /** Public API. */
  apiPrefix: '/api/v1',
  /** Webhooks. */
  hooksPrefix: '/hooks',
  /** A store with its own hostname gets a 301 from its /s/<slug> URLs to that hostname. */
  redirectToPrimary: true,
  /** How long a renamed store's old slug keeps redirecting. */
  slugHistoryDays: 90,
});

/** Where the public API and the webhooks live in the page tree. */
const INNER = Object.freeze({
  api: '/api',
  hooks: '/api/webhook',
});

/** The retired prefixes. No page lives here any more; each answers with a redirect to its /app or /op successor. */
const RETIRED = Object.freeze({
  admin: '/admin',
  adminApi: '/api/admin',
  operator: '/platform',
});

/** The parts of the page tree that /api/v1 exposes. Cart, checkout, admin and internal endpoints are not public API. */
const PUBLIC_API = ['products', 'health'] as const;

/**
 * Built files, static assets, and the dev server's own URLs. They are shared by every store, never prefixed and
 * never rewritten. Prefixing `/@id/`, `/@vite/` or `/src/` in path mode makes Vite look up a module id that was
 * never compiled ("No cached compile metadata") and its error overlay then covers every open page.
 */
const STATIC_PREFIXES = [
  '/_astro/',
  '/_themes/',
  '/_image',
  '/_server-islands/',
  '/cdn-cgi/',
  '/.well-known/',
  '/favicon.',
  '/apple-touch-icon',
  '/placeholder.',
  '/@vite/',
  '/@id/',
  '/@fs/',
  '/src/',
  '/node_modules/',
];

export function isStaticPath(pathname: string): boolean {
  return STATIC_PREFIXES.some((p) => pathname.startsWith(p));
}

// ── /app and /op paths ────────────────────────────────────────────────────────────────────────────────────────

/** `prefix` + `path`, where path is '', '/', '/x', '/x?q=1', '?q=1' or '#hash'. No trailing slash on the bare root. */
function mount(prefix: string, path: string): string {
  if (!path || path === '/') return prefix;
  return path[0] === '/' || path[0] === '?' || path[0] === '#' ? prefix + path : `${prefix}/${path}`;
}

/** A store-admin page: adminPath('/orders/ord_1?tab=items') -> '/app/orders/ord_1?tab=items'. Same path in every mode. */
export const adminPath = (path = '/'): string => mount(ADDRESSING.adminPrefix, path);

/** A store-admin endpoint (form action, fetch): adminApiPath('/products/p_1') -> '/app/api/products/p_1'. */
export const adminApiPath = (path = '/'): string => mount(`${ADDRESSING.adminPrefix}/api`, path);

/** An operator-console page or endpoint: operatorPath('/login') -> '/op/login'. */
export const operatorPath = (path = '/'): string => mount(ADDRESSING.operatorPrefix, path);

// ── base origin ───────────────────────────────────────────────────────────────────────────────────────────────

/** Pure: '' for unset, else the origin. Throws on anything that is not an https origin (http only on loopback). */
export function parseBaseOrigin(raw: string | null | undefined): string {
  const value = raw?.trim();
  if (!value) return '';
  const url = new URL(value);
  const loopback = /^(localhost|127\.0\.0\.1|[a-z0-9-]+\.localhost)$/.test(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('STOREPIER_BASE_ORIGIN must be an https origin without a path, e.g. https://storepier.example.workers.dev');
  }
  return url.origin;
}

/**
 * The platform host's origin (STOREPIER_BASE_ORIGIN), e.g. https://storepier.<account>.workers.dev. Empty means
 * "whatever host the request arrived on": any hostname that is not a store's own hostname is then the platform host.
 */
export function getBaseOrigin(): string {
  return parseBaseOrigin((env as unknown as { STOREPIER_BASE_ORIGIN?: string }).STOREPIER_BASE_ORIGIN);
}

// ── slugs ─────────────────────────────────────────────────────────────────────────────────────────────────────

// The slug rules live in ./slugs so Node scripts can share them; re-exported here for the Worker.
export { RESERVED_SLUGS, isValidSlug, validateSlug } from './slugs';

// ── public path -> page tree ──────────────────────────────────────────────────────────────────────────────────

export type HostKind = 'platform' | 'store';

export type Route =
  /** A permanent redirect to another PUBLIC path. It may carry a query of its own; the caller adds the request's. */
  | { kind: 'redirect'; to: string }
  /** A store page or storefront endpoint. `slug` is null on a store's own hostname (the host names the tenant). */
  | { kind: 'store'; slug: string | null; inner: string }
  /** The store admin. `preview` is a storefront page rendered for a signed-in admin (draft theme preview). */
  | { kind: 'admin'; inner: string; preview: boolean }
  | { kind: 'operator'; inner: string }
  | { kind: 'api'; slug: string | null; inner: string }
  | { kind: 'hook'; slug: string | null; inner: string }
  /** `/` on the platform host. */
  | { kind: 'landing' }
  /** `/robots.txt` on the platform host: crawlers read it at the host root, so it speaks for every /s/<slug> store. */
  | { kind: 'platform-robots' }
  /** Static files and dev-only routes: served as they are. */
  | { kind: 'passthrough' }
  | { kind: 'notfound' };

const under = (path: string, prefix: string) => path === prefix || path.startsWith(prefix + '/');
/** What follows `prefix`: '' or '/...'. */
const rest = (path: string, prefix: string) => path.slice(prefix.length);
const NOT_FOUND: Route = { kind: 'notfound' };

/** First path segment and the remainder ('' or '/...') of a path that starts with '/'. */
function splitSegment(path: string): [string, string] {
  const next = path.indexOf('/', 1);
  return next === -1 ? [path.slice(1), ''] : [path.slice(1, next), path.slice(next)];
}

/**
 * What a public path is. Pure, and the only place the public layout is decided.
 * `host` says whether the request arrived on the platform host or on a store's own hostname.
 */
export function classify(pathname: string, host: HostKind): Route {
  const A = ADDRESSING;
  if (isStaticPath(pathname)) return { kind: 'passthrough' };

  // The retired prefixes answer with a redirect on every host, so old bookmarks and emailed links keep working.
  if (under(pathname, RETIRED.admin)) return { kind: 'redirect', to: A.adminPrefix + rest(pathname, RETIRED.admin) };
  if (under(pathname, RETIRED.adminApi)) return { kind: 'redirect', to: `${A.adminPrefix}/api${rest(pathname, RETIRED.adminApi)}` };
  if (under(pathname, RETIRED.operator)) return { kind: 'redirect', to: A.operatorPrefix + rest(pathname, RETIRED.operator) };

  if (under(pathname, A.adminPrefix)) {
    const r = rest(pathname, A.adminPrefix);
    // Draft page and post previews are real /app routes (the session cookie is Path=/app). They are not rewritten
    // onto the storefront. Every other /app/preview/... path is a storefront page rendered for a draft theme.
    if (/^\/preview\/(?:page|post)\/[^/]+\/?$/.test(r)) return { kind: 'admin', inner: pathname, preview: false };
    if (under(r, '/preview')) return { kind: 'admin', inner: rest(r, '/preview') || '/', preview: true };
    return { kind: 'admin', inner: pathname, preview: false };
  }

  if (under(pathname, A.operatorPrefix)) {
    // The operator console exists on the platform host only.
    return host === 'platform' ? { kind: 'operator', inner: pathname } : NOT_FOUND;
  }

  if (under(pathname, A.hooksPrefix)) {
    const r = rest(pathname, A.hooksPrefix);
    if (host === 'store') return { kind: 'hook', slug: null, inner: INNER.hooks + r };
    // Platform host: /hooks/<slug>[/<provider>]
    if (!r) return NOT_FOUND;
    const [slug, tail] = splitSegment(r);
    return slug ? { kind: 'hook', slug, inner: INNER.hooks + tail } : NOT_FOUND;
  }

  if (under(pathname, A.apiPrefix)) {
    let r = rest(pathname, A.apiPrefix);
    let slug: string | null = null;
    if (host === 'platform') {
      // Platform host: /api/v1/stores/<slug>/<resource>
      if (!under(r, '/stores')) return NOT_FOUND;
      const [s, tail] = splitSegment(rest(r, '/stores') || '/');
      if (!s) return NOT_FOUND;
      slug = s;
      r = tail;
    }
    const [resource] = splitSegment(r || '/');
    if (!(PUBLIC_API as readonly string[]).includes(resource)) return NOT_FOUND;
    return { kind: 'api', slug, inner: INNER.api + r };
  }

  if (under(pathname, A.storePrefix)) {
    const [slug, tail] = splitSegment(rest(pathname, A.storePrefix) || '/');
    if (!slug) return NOT_FOUND;
    const inner = tail || '/';
    // Crawlers read robots.txt only at a host's root, so a path-mode store has none of its own: /s/<slug>/robots.txt is a
    // 404. (A store on its own hostname serves its robots.txt at that host's root; a slug-only store's sitemap is linked
    // from its pages' <head> instead.)
    if (inner === '/robots.txt') return NOT_FOUND;
    // A store path never reaches the admin, operator or another store through its own prefix.
    // (Order emails link to `<store base>/admin/orders/...`.) /app is shared, so the redirect names the store.
    if (under(inner, RETIRED.admin)) return { kind: 'redirect', to: `${A.adminPrefix}${rest(inner, RETIRED.admin)}?store=${slug}` };
    for (const blocked of [RETIRED.adminApi, RETIRED.operator, A.adminPrefix, A.operatorPrefix, A.storePrefix, A.hooksPrefix, A.apiPrefix]) {
      if (under(inner, blocked)) return NOT_FOUND;
    }
    return { kind: 'store', slug, inner };
  }

  if (host === 'store') return { kind: 'store', slug: null, inner: pathname };
  if (pathname === '/') return { kind: 'landing' };
  if (pathname === '/robots.txt') return { kind: 'platform-robots' };
  // Dev-only routes (registered only by `astro dev`) guard themselves; the middleware decides which may be served.
  if (pathname.startsWith('/api/dev-')) return { kind: 'passthrough' };
  return NOT_FOUND;
}

// ── page tree -> public path ──────────────────────────────────────────────────────────────────────────────────

export interface LinkContext {
  /** '' on a store's own hostname, '/s/<slug>' in path mode. Null when the response has no store (operator pages). */
  storeBase: string | null;
  /** True while a signed-in admin previews a draft theme: storefront links stay inside /app/preview. */
  preview?: boolean;
  /**
   * `store=<slug>`, added to admin links while the store is only known from the URL (the sign-in pages in path mode,
   * before a session cookie exists).
   */
  adminQuery?: string;
}

function withQuery(path: string, query: string | undefined): string {
  if (!query) return path;
  const hashAt = path.indexOf('#');
  const hash = hashAt === -1 ? '' : path.slice(hashAt);
  const base = hashAt === -1 ? path : path.slice(0, hashAt);
  if (new RegExp(`[?&]${query.split('=')[0]}=`).test(base)) return path;
  return `${base}${base.includes('?') ? '&' : '?'}${query}${hash}`;
}

/**
 * The public form of a root-relative STOREFRONT link written against the page tree (`/products/x`, `/cart`):
 * `/s/<slug>/products/x` in path mode, or `/app/preview/products/x` inside a draft preview. /app, /op, /s, /hooks and
 * /api/v1 links are already public and pass through (an /app link only gains `adminQuery`). Anything else (relative,
 * absolute, protocol-relative, static) is returned unchanged, so applying it twice is harmless. May carry a query
 * string and a fragment. The retired /admin, /api/admin and /platform prefixes are NOT mapped here: nothing in the
 * source emits them any more, and a stale one is answered by classify() with a redirect.
 */
export function toPublicPath(link: string, ctx: LinkContext): string {
  if (!link.startsWith('/') || link.startsWith('//')) return link;
  const A = ADDRESSING;
  const cut = link.search(/[?#]/);
  const path = cut === -1 ? link : link.slice(0, cut);
  const tail = cut === -1 ? '' : link.slice(cut);
  if (isStaticPath(path)) return link;

  // /app links are already public; they only gain `?store=<slug>` on the path-mode sign-in pages.
  if (under(path, A.adminPrefix)) return withQuery(link, ctx.adminQuery);
  for (const pub of [A.operatorPrefix, A.storePrefix, A.hooksPrefix, A.apiPrefix]) {
    if (under(path, pub)) return link;
  }
  if (ctx.storeBase === null) return link;
  // A draft-preview link, or any storefront link inside a preview, goes through the admin so the session cookie
  // (scoped to /app) is sent with it.
  if (ctx.preview || /[?&]preview_(install|page|post)=/.test(tail)) return withQuery(`${A.adminPrefix}/preview${path}${tail}`, ctx.adminQuery);
  return ctx.storeBase + link;
}

/** `srcset` is a comma-separated list of `url descriptor` pairs. */
export function toPublicSrcset(value: string, ctx: LinkContext): string {
  return value
    .split(',')
    .map((part) => {
      const trimmed = part.trim();
      const space = trimmed.search(/\s/);
      const url = space === -1 ? trimmed : trimmed.slice(0, space);
      return toPublicPath(url, ctx) + (space === -1 ? '' : trimmed.slice(space));
    })
    .join(', ');
}
