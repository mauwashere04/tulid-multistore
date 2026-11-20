/**
 * Store slugs and hostnames: the two public names a store can be addressed by.
 *   slug       /s/<slug> on the shared platform host. Required, and the only name a "slug-only" store has.
 *   hostname   the store's own domain (host mode). Optional; it can be added, changed or cleared later.
 *
 * Pure and dependency-free on purpose: the Worker (src/config/addressing.ts), the operator flow
 * (src/features/platform/provision.ts) and Node scripts (scripts/add-store.mjs, run with --experimental-strip-types)
 * share these rules, so they cannot drift.
 */

/**
 * Words a store cannot be called. They are (or may become) a top-level path, a segment the router or the admin
 * uses, or a well-known subdomain. test/scripts/route-tree.test.mjs checks that every top-level name in src/pages is
 * listed here, so a new top-level page cannot be added without reserving its name.
 */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  // Public layout (src/config/addressing.ts)
  'app',
  'op',
  'api',
  'hooks',
  's',
  'admin',
  'platform',
  'www',
  'assets',
  '_astro',
  'static',
  'login',
  'signup',
  // Segments the router and the admin put in front of or beside a store slug
  'stores',
  'v1',
  'preview',
  'verify',
  'jump',
  'setup',
  'cdn-cgi',
  // Top-level storefront pages and endpoints (src/pages)
  'account',
  'blog',
  'cart',
  'categories',
  'category',
  'checkout',
  'express',
  'favicon',
  'images',
  'llms',
  'order',
  'pages',
  'partials',
  'pay',
  'payment-setup',
  'product',
  'products',
  'robots',
  'search',
  'sitemap',
]);

export const SLUG_MIN = 3;
export const SLUG_MAX = 40;

const SLUG_CHARS = /^[a-z0-9-]+$/;

/** Null when `slug` can name a store, else a message for the person choosing it. */
export function validateSlug(slug: string): string | null {
  if (typeof slug !== 'string' || slug.length < SLUG_MIN || slug.length > SLUG_MAX || !SLUG_CHARS.test(slug)) {
    return `Store address: ${SLUG_MIN} to ${SLUG_MAX} characters, lowercase letters, digits and dashes only.`;
  }
  if (slug.startsWith('-') || slug.endsWith('-')) return 'Store address: it cannot start or end with a dash.';
  if (RESERVED_SLUGS.has(slug)) return `"${slug}" is reserved. Choose another store address.`;
  return null;
}

export const isValidSlug = (slug: string): boolean => validateSlug(slug) === null;

// ── hostnames ─────────────────────────────────────────────────────────────────────────────────────────────────

const HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

/**
 * What a person typed into a "domain" box, reduced to a bare hostname: trimmed, lowercase, without a scheme,
 * credentials, port, path, query, fragment or trailing dot. `https://Shop.Example.com/` -> `shop.example.com`.
 * Garbage stays garbage (validateHostname rejects it); an empty box stays ''.
 */
export function normalizeHostnameInput(raw: string | null | undefined): string {
  let h = String(raw ?? '').trim().toLowerCase();
  h = h.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  h = h.replace(/[/?#].*$/, '');
  h = h.replace(/^[^@]*@/, '');
  h = h.replace(/:\d*$/, '');
  return h.replace(/\.+$/, '');
}

/** Null when `hostname` (already normalised) can be a store's own domain, else a message. '' is not a hostname. */
export function validateHostname(hostname: string): string | null {
  if (typeof hostname !== 'string' || !HOSTNAME.test(hostname)) {
    return 'Domain: enter a hostname such as shop.example.com (letters, digits, dashes and dots; no https://, port or path).';
  }
  return null;
}
