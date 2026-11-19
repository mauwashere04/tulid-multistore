/**
 * Store-relative page paths, as the popup builder reads them. Pure.
 *
 * A path here is the page's own path inside the store (`/`, `/products/mug`, `/pages/about`), the same value the page
 * tree sees as `Astro.url.pathname`. It never carries the `/s/<slug>` prefix a path-mode store is reached through.
 */

/**
 * Pages a popup never appears on, whatever the owner chose: checkout and payment flows, the shopper's account and
 * orders, the store admin and operator console, and the endpoints behind them. A popup over a payment form is a lost
 * sale, and an admin page is not a storefront page.
 */
const NEVER_PREFIXES = [
  '/cart',
  '/checkout',
  '/account',
  '/app',
  '/op',
  '/pay',
  '/order',
  '/payment-setup',
  '/express',
  '/partials',
  '/api',
] as const;

/** The path without query, fragment or trailing slash, always starting with `/`. '' is not a path: it becomes '/'. */
export function normalizePath(path: string): string {
  const cut = path.search(/[?#]/);
  let out = (cut === -1 ? path : path.slice(0, cut)).trim();
  if (!out.startsWith('/')) out = `/${out}`;
  out = out.replace(/\/{2,}/g, '/');
  return out.length > 1 ? out.replace(/\/+$/, '') : out;
}

/** True for the pages a popup must never show on (see NEVER_PREFIXES). Case-insensitive, like page matching. */
export function isExcludedPath(path: string): boolean {
  const p = normalizePath(path).toLowerCase();
  return NEVER_PREFIXES.some((prefix) => p === prefix || p.startsWith(`${prefix}/`));
}

export type PathsResult = { ok: true; paths: string[] } | { ok: false; error: string };

export const MAX_PATHS = 20;
export const PATH_MAX_LENGTH = 200;

/**
 * The "chosen pages" textarea (one path per line) -> normalized paths. Strict, because a path that can never match is
 * a popup that silently never shows: a full URL, a query string and a page the popups never use are all refused with
 * a sentence rather than quietly dropped.
 */
export function parsePaths(text: string): PathsResult {
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '') continue;
    if (!line.startsWith('/') || line.startsWith('//') || /[\s?#\\]/.test(line) || line.length > PATH_MAX_LENGTH) {
      return { ok: false, error: `"${line.slice(0, 40)}" is not a page path. Use paths like /products/mug, one per line.` };
    }
    const path = normalizePath(line);
    if (isExcludedPath(path)) {
      return { ok: false, error: `${path} is never used: popups do not appear on cart, checkout, account or admin pages.` };
    }
    const key = path.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    paths.push(path);
  }
  if (paths.length === 0) return { ok: false, error: 'Add at least one page path, or choose another option.' };
  if (paths.length > MAX_PATHS) return { ok: false, error: `Use at most ${MAX_PATHS} pages. Choose "All pages" for more.` };
  return { ok: true, paths };
}
