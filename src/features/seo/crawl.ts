import type { TenantDb } from '../tenant/tenantDb';
import { listProducts, countProducts } from '../products/db';
import { listCategories } from '../categories/db';
import { listPublishedPages } from '../pages/db';
import { listPublishedPostLinks } from '../blog/db';
import { catalogPath } from '../settings/home';

/**
 * What a store tells crawlers: its robots.txt and its sitemap. Both are per store, served at the store's own base path,
 * and both honour the owner's "search engines may index this store" switch (Admin → SEO): with it off, robots.txt
 * disallows everything and the sitemap lists nothing.
 */

/** The robots.txt body. `adminPrefix` is the store admin's mount point (`/app`). */
export function robotsTxt(options: { origin: string; indexing: boolean; adminPrefix: string }): string {
  if (!options.indexing) {
    return `User-agent: *
Disallow: /
`;
  }
  return `User-agent: *
Allow: /
Disallow: ${options.adminPrefix}/
Disallow: /api/
Sitemap: ${options.origin}/sitemap.xml
`;
}

/**
 * Every URL the sitemap should list, in order.
 *
 * The catalog is included at whichever address it actually lives at. When the home page has been pointed at a page or
 * product, `/` renders that target and canonicals to it, so listing `/` would put a non-canonical duplicate in the
 * sitemap (the target is already listed on its own URL), while the real catalog at `/products` would be missing.
 *
 * Pure and exported so the rule is testable without standing up a request.
 */
export function sitemapLocs(
  origin: string,
  homePage: string | null | undefined,
  data: {
    categories: { slug: string }[];
    products: { slug: string }[];
    pages: { slug: string }[];
    /** Public blog posts (published and already dated). When there is at least one, /blog is listed too. */
    posts?: { slug: string }[];
  },
): string[] {
  return [
    `${origin}${catalogPath(homePage)}`,
    ...data.categories.map((c) => `${origin}/categories/${c.slug}`),
    ...data.products.map((p) => `${origin}/products/${p.slug}`),
    // Published pages only: drafts must not be discoverable.
    ...data.pages.map((p) => `${origin}/pages/${p.slug}`),
    // The blog index, then each public post. Drafts and scheduled posts are never in `posts`. A store with no public
    // post lists neither: its /blog is an empty-state page, which is not worth a crawler's visit.
    ...(data.posts && data.posts.length > 0
      ? [`${origin}/blog`, ...data.posts.map((p) => `${origin}/blog/${p.slug}`)]
      : []),
  ];
}

/**
 * This store's sitemap URLs, read through ITS tenant handle, so another store's products, categories and pages can never
 * appear. Only live items: active products and published pages. Nothing outside the public catalog is ever listed (no
 * /app, cart, checkout or account). Empty when indexing is off.
 */
export async function loadSitemapLocs(
  db: TenantDb,
  origin: string,
  homePage: string | null | undefined,
  indexing: boolean,
): Promise<string[]> {
  if (!indexing) return [];
  const total = await countProducts(db);
  const products = total > 0 ? await listProducts(db, total, 0) : [];
  const categories = await listCategories(db);
  const pages = await listPublishedPages(db);
  const posts = await listPublishedPostLinks(db);
  return sitemapLocs(origin, homePage, { categories, products, pages, posts });
}

const xml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The sitemap document. Slugs are URL-safe, but the origin is escaped anyway. */
export function sitemapXml(locs: readonly string[]): string {
  const urls = locs.map((loc) => `  <url><loc>${xml(loc)}</loc></url>\n`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}</urlset>
`;
}
