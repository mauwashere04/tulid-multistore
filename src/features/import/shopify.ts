/**
 * Normalize a Shopify Admin REST-shaped export (products, pages, articles, redirects)
 * plus a reviews CSV into rows this store can insert.
 *
 * Pure: no network, no database. Remote image URLs are counted and dropped.
 * A `fixture:` image src is a file name in the fixture directory, copied on commit.
 * The Admin API is described by adminRequestPlan and is never fetched from here.
 */

export interface ShopifyProduct {
  title?: string;
  handle?: string;
  body_html?: string;
  status?: string;
  variants?: Array<{ price?: string; inventory_quantity?: number }>;
  images?: Array<{ src?: string; alt?: string }>;
}

export interface ShopifyPage {
  title?: string;
  handle?: string;
  body_html?: string;
  published?: boolean;
}

export interface ShopifyArticle {
  title?: string;
  handle?: string;
  body_html?: string;
  blog_handle?: string;
  published?: boolean;
}

export interface ShopifyRedirect {
  path?: string;
  target?: string;
}

export interface NormalizedImage {
  /** File name under the fixture directory. */
  file: string;
  /** Store-relative storage key. */
  key: string;
}

export interface NormalizedProduct {
  name: string;
  slug: string;
  description: string;
  priceCents: number;
  stock: number;
  active: boolean;
  image: NormalizedImage | null;
}

export interface NormalizedPage {
  title: string;
  slug: string;
  body: string;
  published: boolean;
  kind: 'page' | 'article';
}

export interface NormalizedRedirect {
  fromPath: string;
  toPath: string;
}

export interface NormalizedReview {
  productSlug: string;
  author: string;
  rating: number;
  body: string;
}

export interface ImportReport {
  products: number;
  activeProducts: number;
  imagesCopied: number;
  imagesSkippedRemote: number;
  pages: number;
  articles: number;
  redirects: number;
  reviewRows: number;
  reviewsImported: number;
  reviewsSkipped: number;
}

export interface NormalizedImport {
  products: NormalizedProduct[];
  pages: NormalizedPage[];
  redirects: NormalizedRedirect[];
  reviews: NormalizedReview[];
  report: ImportReport;
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Drop tags. The storefront escapes page HTML; product descriptions are plain text. */
export function htmlToText(html: string | undefined): string {
  return (html ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 5000);
}

/** "12.50" -> 1250. Rejects anything that is not a non-negative decimal. */
export function priceToCents(raw: string | undefined): number | null {
  const text = (raw ?? '').trim();
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return null;
  const whole = Number(match[1]);
  const frac = (match[2] ?? '').padEnd(2, '0');
  return whole * 100 + Number(frac || 0);
}

export function safeRedirectTarget(fromPath: string, toPath: string): string | null {
  if (!fromPath.startsWith('/') || fromPath.startsWith('//') || fromPath.includes('\\')) return null;
  if (!toPath.startsWith('/') || toPath.startsWith('//') || toPath.includes('\\') || toPath.includes('://')) return null;
  if (fromPath === toPath) return null;
  return toPath;
}

function slugOf(raw: string | undefined): string | null {
  const slug = (raw ?? '').trim().toLowerCase();
  return SLUG.test(slug) && slug.length <= 80 ? slug : null;
}

function productOf(raw: ShopifyProduct): { product: NormalizedProduct; remoteImages: number } | null {
  const slug = slugOf(raw.handle);
  const name = (raw.title ?? '').trim().slice(0, 200);
  if (!slug || !name) return null;
  const variants = raw.variants ?? [];
  const price = priceToCents(variants[0]?.price);
  if (price === null) return null;
  const stock = variants.reduce((sum, variant) => sum + Math.max(0, Math.floor(Number(variant.inventory_quantity) || 0)), 0);
  let image: NormalizedImage | null = null;
  let remoteImages = 0;
  for (const entry of raw.images ?? []) {
    const src = entry.src ?? '';
    if (src.startsWith('fixture:')) {
      const file = src.slice('fixture:'.length);
      if (image || !/^[A-Za-z0-9._-]+$/.test(file)) continue;
      image = { file, key: `import/${file}` };
    } else if (src.startsWith('https://') || src.startsWith('http://')) {
      remoteImages += 1;
    }
  }
  return {
    product: {
      name,
      slug,
      description: htmlToText(raw.body_html),
      priceCents: price,
      stock,
      active: (raw.status ?? 'active') === 'active',
      image,
    },
    remoteImages,
  };
}

/** Parse a reviews CSV with a header row: product_handle,author,rating,body. */
export function parseReviewsCsv(csv: string): Array<{ productSlug: string; author: string; rating: number; body: string }> {
  const lines = csv.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim() !== '');
  if (lines.length === 0) return [];
  const header = lines[0].split(',').map((cell) => cell.trim().toLowerCase());
  const index = (name: string) => header.indexOf(name);
  const rows = [];
  for (const line of lines.slice(1)) {
    const cells = splitCsvLine(line);
    const rating = Number(cells[index('rating')] ?? '');
    rows.push({
      productSlug: (cells[index('product_handle')] ?? '').trim().toLowerCase(),
      author: (cells[index('author')] ?? '').trim().slice(0, 80),
      rating: Number.isInteger(rating) ? rating : 0,
      body: (cells[index('body')] ?? '').trim().slice(0, 2000),
    });
  }
  return rows;
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted && ch === '"' && line[i + 1] === '"') {
      current += '"';
      i += 1;
    } else if (ch === '"') {
      quoted = !quoted;
    } else if (ch === ',' && !quoted) {
      cells.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current);
  return cells;
}

export function normalizeShopifyExport(input: {
  products?: ShopifyProduct[];
  pages?: ShopifyPage[];
  articles?: ShopifyArticle[];
  redirects?: ShopifyRedirect[];
  reviewsCsv?: string;
}): NormalizedImport {
  const products: NormalizedProduct[] = [];
  let imagesSkippedRemote = 0;
  for (const raw of input.products ?? []) {
    const built = productOf(raw);
    if (!built) continue;
    products.push(built.product);
    imagesSkippedRemote += built.remoteImages;
  }
  const known = new Set(products.map((product) => product.slug));

  const pages: NormalizedPage[] = [];
  for (const raw of input.pages ?? []) {
    const slug = slugOf(raw.handle);
    const title = (raw.title ?? '').trim().slice(0, 200);
    if (!slug || !title) continue;
    pages.push({ title, slug, body: htmlToText(raw.body_html), published: raw.published !== false, kind: 'page' });
  }
  for (const raw of input.articles ?? []) {
    const handle = slugOf(raw.handle);
    const blog = slugOf(raw.blog_handle) ?? 'news';
    const title = (raw.title ?? '').trim().slice(0, 200);
    if (!handle || !title) continue;
    const slug = slugOf(`${blog}-${handle}`);
    if (!slug) continue;
    pages.push({ title, slug, body: htmlToText(raw.body_html), published: raw.published !== false, kind: 'article' });
  }

  const redirects: NormalizedRedirect[] = [];
  for (const raw of input.redirects ?? []) {
    const toPath = safeRedirectTarget(raw.path ?? '', raw.target ?? '');
    if (!toPath || !raw.path) continue;
    redirects.push({ fromPath: raw.path, toPath });
  }

  const reviewRows = parseReviewsCsv(input.reviewsCsv ?? '');
  const reviews: NormalizedReview[] = [];
  let reviewsSkipped = 0;
  for (const row of reviewRows) {
    if (!known.has(row.productSlug) || row.rating < 1 || row.rating > 5 || !row.author) {
      reviewsSkipped += 1;
      continue;
    }
    reviews.push(row);
  }

  return {
    products,
    pages,
    redirects,
    reviews,
    report: {
      products: products.length,
      activeProducts: products.filter((product) => product.active).length,
      imagesCopied: products.filter((product) => product.image).length,
      imagesSkippedRemote,
      pages: pages.filter((page) => page.kind === 'page').length,
      articles: pages.filter((page) => page.kind === 'article').length,
      redirects: redirects.length,
      reviewRows: reviewRows.length,
      reviewsImported: reviews.length,
      reviewsSkipped,
    },
  };
}

export const SHOPIFY_ADMIN_API_VERSION = '2024-10';

/** The Admin REST URL the importer would use. Building it does not open a connection. */
export function adminResourceUrl(shop: string, resource: string): string {
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop)) throw new Error('Shop host must look like example.myshopify.com.');
  if (!/^[a-z_]+$/.test(resource)) throw new Error('Unknown Admin resource.');
  return `https://${shop}/admin/api/${SHOPIFY_ADMIN_API_VERSION}/${resource}.json`;
}

/**
 * Describe an Admin API read. `called` is always false: this build never performs the request,
 * even when SHOPIFY_ADMIN_TOKEN is present. Callers that need data use the local fixture files.
 */
export function adminRequestPlan(shop: string, resource: string, token: string | undefined): { url: string; called: false } {
  if (!token) throw new Error('SHOPIFY_ADMIN_TOKEN is not set. Read the local fixture files instead.');
  return { url: adminResourceUrl(shop, resource), called: false };
}
