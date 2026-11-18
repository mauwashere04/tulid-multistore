/**
 * Store slugs: the public, renameable name a store is addressed by in path mode (/s/<slug>).
 *
 * Pure and dependency-free on purpose: the Worker (src/config/addressing.ts) and Node scripts
 * (scripts/add-store.mjs, run with --experimental-strip-types) share these rules, so they cannot drift.
 */

/** Words a store cannot be called: they are (or may become) top-level paths or well-known subdomains. */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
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
]);

const SLUG = /^[a-z0-9-]{3,40}$/;

/** Null when `slug` can name a store, else a message for the person choosing it. */
export function validateSlug(slug: string): string | null {
  if (typeof slug !== 'string' || !SLUG.test(slug)) {
    return 'Store address: 3 to 40 characters, lowercase letters, digits and dashes only.';
  }
  if (RESERVED_SLUGS.has(slug)) return `"${slug}" is reserved. Choose another store address.`;
  return null;
}

export const isValidSlug = (slug: string): boolean => validateSlug(slug) === null;
