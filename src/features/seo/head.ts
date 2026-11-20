import { clampText, defaultSiteDescription, DESCRIPTION_MAX, formatTitle, iconMimeType, type ItemSeo, type SeoSettings } from './seo';

/**
 * What a storefront page puts in its <head> for search and sharing, decided in one place. Pure: the Layout supplies the
 * store's settings, the page's own details and two small address functions, and gets back a model that SeoHead.astro
 * renders. Nothing here reads the request, so the whole fallback order is unit-tested.
 *
 * THE FALLBACK ORDER (the first non-empty wins)
 *   title         the item's meta title, used exactly as typed
 *                 → the item's name in the store's title format ("{page} | {store}")
 *                 → on the home page: the store's home title → the store name
 *   description   the item's meta description
 *                 → the first 160 plain-text characters of the item's own text (the page supplies them)
 *                 → the store's home description
 *                 → "Shop <store>."
 *   image         the item's share image
 *                 → the item's main image (the page supplies it)
 *                 → the store's default share image
 *                 → none (no og:image or twitter:image tag at all)
 * A tag with nothing to say is not output: a title and a description are always found, and every other tag is dropped
 * when empty rather than written as content="".
 */

export interface PageSeoInput {
  /** The page's own name (a product, category or page title). Absent on the home page. */
  title?: string;
  /** Plain-text description of the page, from the item's own text. */
  description?: string;
  /** The item's main image: root-relative or absolute. */
  image?: string;
  /** The owner's per-item overrides, when the page is an item. */
  item?: ItemSeo | null;
  /** 'product' on product pages, 'article' on blog posts, 'website' elsewhere. */
  ogType?: 'website' | 'product' | 'article';
  /** Override the canonical URL (the catalog lives at two addresses and only one is indexable). */
  canonical?: string;
  /**
   * A paginated list's own page number. 2 or more makes the canonical `<path>?page=N`, so each page of the list is its own
   * canonical rather than all pointing at page 1. Page 1, a non-integer and anything below 2 add nothing. This is the ONLY
   * query a canonical can carry: every other query string is still stripped.
   */
  canonicalPage?: number;
}

export interface HeadContext {
  storeName: string;
  seo: SeoSettings;
  /** The page's own path inside the store, as the page tree sees it (`/`, `/products/mug`). Never carries a query. */
  pathname: string;
  /** A store path -> its absolute public URL (storeUrl with absolute: true). */
  absoluteUrl: (path: string) => string;
  /** A media key -> its URL, root-relative (`/images/…`) or absolute when images are served from another origin. */
  mediaUrl: (imageKey: string) => string;
  /** A root-relative store path or absolute URL -> an href a browser on this store can load (storeUrl, or as is). */
  assetHref: (pathOrUrl: string) => string;
  /**
   * Where this store's sitemap is, for a store crawlers cannot reach through a robots.txt of its own: a slug-only store
   * (`/s/<slug>/sitemap.xml`; the platform host's robots.txt lists no store). Absent for a store on its own hostname,
   * whose root /robots.txt already names its sitemap.
   */
  sitemapHref?: string | null;
}

export interface HeadIcon {
  rel: string;
  href: string;
  type?: string;
  sizes?: string;
}

export interface HeadModel {
  title: string;
  description: string;
  canonical: string;
  /** `noindex, nofollow` when the store has switched indexing off; null otherwise (no tag). */
  robots: string | null;
  ogType: 'website' | 'product' | 'article';
  siteName: string;
  /** Absolute URL, or null (no image tags). */
  image: string | null;
  icons: HeadIcon[];
  /** The sitemap `<link rel="sitemap">` href for a slug-only store; null (no tag) otherwise, and when indexing is off. */
  sitemap: string | null;
}

/** The icons the platform ships. Used until the store chooses its own. */
export const DEFAULT_ICONS: readonly HeadIcon[] = [
  { rel: 'icon', href: '/favicon.ico', sizes: '16x16 32x32 48x48' },
  { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
  { rel: 'apple-touch-icon', href: '/apple-touch-icon.png', sizes: '180x180' },
];

const APPLE_TOUCH_ICON = DEFAULT_ICONS[2];

/** The canonical URL never carries a query string or fragment: `?sort=price&page=2` is not a different page. */
export function stripQueryAndHash(url: string): string {
  const cut = url.search(/[?#]/);
  return cut === -1 ? url : url.slice(0, cut);
}

const isAbsolute = (url: string) => /^https?:\/\//i.test(url);

export function buildHead(page: PageSeoInput, ctx: HeadContext): HeadModel {
  const { seo } = ctx;
  const item = page.item ?? null;
  const storeName = ctx.storeName.trim() || 'Store';

  let title: string;
  if (item?.metaTitle) title = item.metaTitle;
  else if (page.title) title = formatTitle(seo.titleFormat, page.title, storeName);
  else title = seo.homeTitle || storeName;

  const description = clampText(
    item?.metaDescription || page.description || seo.homeDescription || defaultSiteDescription(ctx.storeName),
    DESCRIPTION_MAX,
  );

  let image: string | null = null;
  if (item?.shareImageKey) image = ctx.mediaUrl(item.shareImageKey);
  else if (page.image) image = page.image;
  else if (seo.shareImageKey) image = ctx.mediaUrl(seo.shareImageKey);
  // Social sites need an absolute address; a root-relative one is made absolute through the store's own.
  if (image) image = isAbsolute(image) ? image : ctx.absoluteUrl(image);

  const icons: HeadIcon[] = [...DEFAULT_ICONS];
  if (seo.faviconKey) {
    const href = ctx.assetHref(ctx.mediaUrl(seo.faviconKey));
    const type = iconMimeType(seo.faviconKey);
    // The store's icon REPLACES the default one. Browsers pick among several rel=icon links by size and type, and a
    // leftover SVG would win over a PNG. The apple-touch-icon stays declared: undeclared, Safari probes for it.
    icons.splice(0, icons.length, { rel: 'icon', href, ...(type ? { type } : {}) }, APPLE_TOUCH_ICON);
  }

  return {
    title,
    description,
    canonical:
      stripQueryAndHash(page.canonical ?? ctx.absoluteUrl(ctx.pathname)) +
      (Number.isInteger(page.canonicalPage) && (page.canonicalPage as number) >= 2 ? `?page=${page.canonicalPage}` : ''),
    robots: seo.indexing ? null : 'noindex, nofollow',
    ogType: page.ogType ?? 'website',
    siteName: storeName,
    image,
    icons,
    // With indexing off the sitemap is empty, so pointing crawlers at it would only invite them in.
    sitemap: seo.indexing ? (ctx.sitemapHref ?? null) : null,
  };
}
