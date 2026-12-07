import { createCategory, categoriesForProduct, listCategories, setProductCategories } from '../categories/db';
import { withPublicId } from '../ids/publicId';
import { slugify } from '../products/slug';
import type { StorageProvider } from '../storage/provider';
import type { TenantDb } from '../tenant/tenantDb';
import {
  CATEGORY_CREATE_QUERIES,
  COLLECTIONS_INDEX_FETCHES,
  LINK_PHASE_QUERIES,
  MAX_COLLECTIONS,
  PRODUCT_IMAGE_QUERIES,
  PRODUCT_LINK_QUERIES,
  PRODUCT_PHASE_QUERIES,
  PRODUCT_UPSERT_QUERIES,
  PRODUCT_VARIANT_QUERIES,
  RequestBudget,
  startCursor,
  type Cost,
  type ImportRange,
} from './budget';
import {
  applyShopifyImport,
  parseShopifyCsv,
  type ImportApplyResult,
  type ImportedProduct,
  type ImportRowError,
} from './shopifyCsv';

export const MAX_IMAGE_BYTES = 5242880;
export const ORIGIN_ERROR = 'Store host is not a Shopify host.';
export const IMAGE_HOST_ERROR = 'Image host is not allowed.';
export const IMAGE_SIZE_ERROR = 'Image is larger than 5 MB.';
export const CSV_ERROR = 'The CSV has errors.';

/** The slice of fetch the runner uses, so tests can pass a plain mock. */
export type FetchLike = (url: string, init?: { redirect?: 'follow' | 'manual' | 'error' }) => Promise<Response>;

export interface ShopifyRunOptions {
  db: TenantDb;
  storage: Pick<StorageProvider, 'put'>;
  fetch: FetchLike;
  origin: string;
  csv: string;
  dryRun: boolean;
  currency?: string;
  /**
   * Apply only: the cursor to continue from (default 0; anything outside [0, 2 × products] is 0).
   * 0..P-1 = products phase (images, products, gallery), P..2P-1 = links phase (collections to categories).
   */
  start?: number;
}

export interface ImageIssue {
  url: string;
  message: string;
  /** Product title, when the issue was raised while that product was in scope. */
  product?: string;
}

export interface ShopifyRunCounts {
  products: number;
  variants: number;
  images: number;
  imagesCopied: number;
  imagesSkipped: number;
  collections: number;
  categoriesCreated: number;
  collectionLinks: number;
}

export type ShopifyRunResult =
  | {
      ok: true;
      dryRun: boolean;
      counts: ShopifyRunCounts;
      apply: ImportApplyResult | null;
      imageIssues: ImageIssue[];
      warnings: string[];
      /** Cursor units this request covered (total = 2 × products). */
      range: ImportRange;
      /** The cursor to continue from, or null when the import is finished. */
      next: number | null;
    }
  | { ok: false; error: string; rowErrors: ImportRowError[] };

interface Collection {
  handle: string;
  title: string;
  productSlugs: string[];
}

interface GalleryRow {
  slug: string;
  key: string;
  position: number;
  alt: string | null;
}

const SHOP_HOST = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;
const IMAGE_HOST = 'cdn.shopify.com';
const IMAGE_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
};

/** https://<shop>.myshopify.com only: no path, query, port or userinfo. Returns the origin, or null. */
export function shopifyOriginAllowed(raw: string): string | null {
  const input = raw.trim().toLowerCase();
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  if (!SHOP_HOST.test(url.hostname)) return null;
  if (input.replace(/\/$/, '') !== url.origin) return null;
  return url.origin;
}

/** Image copy is allowed only from https://cdn.shopify.com. */
export function imageHostAllowed(src: string): boolean {
  try {
    const url = new URL(src);
    return url.protocol === 'https:' && url.host === IMAGE_HOST && !url.username && !url.password;
  } catch {
    return false;
  }
}

function imageExt(src: string): string {
  const match = /\.([a-z0-9]+)$/i.exec(new URL(src).pathname);
  const ext = match ? match[1].toLowerCase() : '';
  return ext in IMAGE_TYPES ? ext : 'jpg';
}

/** products/import/<handle>/<position>.<ext>. The handle is the product's slugified Handle, so the key stays path-safe. */
export function importImageKey(handleSlug: string, position: number, src: string): string {
  return `products/import/${handleSlug}/${position}.${imageExt(src)}`;
}

type Download = { ok: true; data: ArrayBuffer; contentType: string } | { ok: false; message: string };

export async function downloadImage(fetchFn: FetchLike, src: string): Promise<Download> {
  let res: Response;
  try {
    res = await fetchFn(src, { redirect: 'manual' });
  } catch {
    return { ok: false, message: 'Image download failed.' };
  }
  if (!res.ok) return { ok: false, message: `Image download failed (${res.status}).` };
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > MAX_IMAGE_BYTES) {
    await res.body?.cancel();
    return { ok: false, message: IMAGE_SIZE_ERROR };
  }
  const data = await res.arrayBuffer();
  if (data.byteLength > MAX_IMAGE_BYTES) return { ok: false, message: IMAGE_SIZE_ERROR };
  const header = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  const contentType = header.startsWith('image/') ? header : IMAGE_TYPES[imageExt(src)];
  return { ok: true, data, contentType };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

async function fetchJson(fetchFn: FetchLike, url: string): Promise<unknown> {
  try {
    const res = await fetchFn(url);
    if (!res.ok) return null;
    const body: unknown = await res.json();
    return body;
  } catch {
    return null;
  }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Warns when reading every collection takes more fetches than one request allows. */
function warnTooManyCollections(collections: Collection[], warnings: string[]): void {
  if (collections.length > MAX_COLLECTIONS) {
    warnings.push(
      `The shop has ${collections.length} collections; one request can read at most ${MAX_COLLECTIONS}. Linking may go over the Workers Free limit.`,
    );
  }
}

async function loadCollections(fetchFn: FetchLike, origin: string, warnings: string[]): Promise<Collection[]> {
  const body = await fetchJson(fetchFn, `${origin}/collections.json`);
  if (!isRecord(body) || !Array.isArray(body.collections)) {
    warnings.push('Could not read collections.json, so no collections were linked.');
    return [];
  }
  const collections: Collection[] = [];
  for (const entry of body.collections) {
    if (!isRecord(entry)) continue;
    const handle = text(entry.handle);
    if (!handle) continue;
    const listing = await fetchJson(fetchFn, `${origin}/collections/${encodeURIComponent(handle)}/products.json`);
    const slugs = new Set<string>();
    if (isRecord(listing) && Array.isArray(listing.products)) {
      for (const product of listing.products) {
        const slug = isRecord(product) ? slugify(text(product.handle)) : '';
        if (slug) slugs.add(slug);
      }
    } else {
      warnings.push(`Could not read products for collection ${handle}.`);
    }
    collections.push({ handle, title: text(entry.title) || handle, productSlugs: [...slugs] });
  }
  return collections;
}

async function importedImageKeys(db: TenantDb): Promise<Set<string>> {
  const { results } = await db
    .prepare("SELECT image_key FROM product_images WHERE tenant_id = :tenant AND image_key LIKE 'products/import/%'")
    .all<{ image_key: string }>();
  return new Set((results ?? []).map((row) => row.image_key));
}

async function productIdsBySlug(db: TenantDb): Promise<Map<string, number>> {
  const { results } = await db.prepare('SELECT id, slug FROM products WHERE tenant_id = :tenant').all<{ id: number; slug: string }>();
  return new Map((results ?? []).map((row) => [row.slug, row.id]));
}

async function insertGalleryImage(db: TenantDb, productId: number, row: GalleryRow): Promise<void> {
  await withPublicId('productImage', (publicId) =>
    db
      .prepare('INSERT INTO product_images (tenant_id, product_id, image_key, position, alt, public_id) VALUES (:tenant, ?, ?, ?, ?, ?)')
      .bind(productId, row.key, row.position - 1, row.alt, publicId)
      .run(),
  );
}

/** Stored variants per product slug: the most VARIANT_DEACTIVATE statements a re-import can add for that product. */
async function storedVariantCounts(db: TenantDb): Promise<Map<string, number>> {
  const { results } = await db
    .prepare(
      `SELECT p.slug AS slug, COUNT(v.id) AS n FROM products p
       JOIN product_variants v ON v.product_id = p.id AND v.tenant_id = :tenant
       WHERE p.tenant_id = :tenant GROUP BY p.slug`,
    )
    .all<{ slug: string; n: number }>();
  return new Map((results ?? []).map((row) => [row.slug, row.n]));
}

/**
 * Shopify import: parse the CSV, copy allowed images to storage, upsert products, then turn the shop's
 * collections into categories and link matching products. dryRun reads only: no put, no database writes.
 * Apply works in chunks that fit one Workers Free request: cursor 0..P-1 imports products (images, product rows,
 * gallery), cursor P..2P-1 links them to the collections' categories. Call again with `start: next` until next is null.
 */
export async function runShopifyImport(options: ShopifyRunOptions): Promise<ShopifyRunResult> {
  const origin = shopifyOriginAllowed(options.origin);
  if (!origin) return { ok: false, error: ORIGIN_ERROR, rowErrors: [] };

  const parsed = parseShopifyCsv(options.csv, { currency: options.currency });
  if (!parsed.ok) return { ok: false, error: CSV_ERROR, rowErrors: parsed.errors };
  const { products, summary } = parsed;

  const warnings: string[] = [];
  const imageIssues: ImageIssue[] = [];
  const counts: ShopifyRunCounts = {
    products: summary.productCount,
    variants: summary.variantCount,
    images: summary.imageCount,
    imagesCopied: 0,
    imagesSkipped: 0,
    collections: 0,
    categoriesCreated: 0,
    collectionLinks: 0,
  };
  const productCount = products.length;
  const total = productCount * 2;

  if (options.dryRun) {
    const collections = await loadCollections(options.fetch, origin, warnings);
    counts.collections = collections.length;
    warnTooManyCollections(collections, warnings);
    for (const product of products) {
      for (const image of product.images) {
        if (!imageHostAllowed(image.src)) imageIssues.push({ url: image.src, message: IMAGE_HOST_ERROR, product: product.name });
      }
    }
    const csvSlugs = new Set(products.map((product) => product.slug));
    counts.collectionLinks = collections.reduce((sum, c) => sum + c.productSlugs.filter((slug) => csvSlugs.has(slug)).length, 0);
    return { ok: true, dryRun: true, counts, apply: null, imageIssues, warnings, range: { from: 0, to: total, total }, next: null };
  }

  const from = startCursor(options.start, total);
  if (from === total) return { ok: true, dryRun: false, counts, apply: null, imageIssues, warnings, range: { from, to: from, total }, next: null };

  const { db, storage } = options;

  if (from >= productCount) {
    // Links phase: collections become categories, then a slice of products is linked to them.
    const collections = await loadCollections(options.fetch, origin, warnings);
    counts.collections = collections.length;
    warnTooManyCollections(collections, warnings);
    const budget = new RequestBudget({
      queries: LINK_PHASE_QUERIES,
      fetches: COLLECTIONS_INDEX_FETCHES + collections.length,
    });
    const ids = await productIdsBySlug(db);
    const categoryIdsBySlug = new Map((await listCategories(db)).map((category) => [category.slug, category.id]));
    const linksBySlug = new Map<string, Set<number>>();
    const createCost: Cost = { queries: CATEGORY_CREATE_QUERIES, fetches: 0 };
    for (const collection of collections) {
      const slug = slugify(collection.handle);
      if (!slug) continue;
      let categoryId = categoryIdsBySlug.get(slug);
      if (categoryId === undefined) {
        // Each missing category is a unit; if one does not fit, the categories made so far are this request's progress.
        if (!budget.fits(createCost)) {
          return { ok: true, dryRun: false, counts, apply: null, imageIssues, warnings, range: { from, to: from, total }, next: from };
        }
        budget.take(createCost);
        categoryId = await createCategory(db, { name: collection.title, slug, parent_id: null });
        categoryIdsBySlug.set(slug, categoryId);
        counts.categoriesCreated += 1;
      }
      for (const productSlug of collection.productSlugs) {
        const set = linksBySlug.get(productSlug) ?? new Set<number>();
        set.add(categoryId);
        linksBySlug.set(productSlug, set);
      }
    }

    let done = from - productCount;
    for (const product of products.slice(done)) {
      const productId = ids.get(product.slug);
      const categoryIds = linksBySlug.get(product.slug);
      if (productId == null || !categoryIds) {
        done += 1;
        continue;
      }
      // The exact cost depends on the product's current categories, which only categoriesForProduct reads.
      if (!budget.fits({ queries: PRODUCT_LINK_QUERIES + categoryIds.size, fetches: 0 })) break;
      const current = await categoriesForProduct(db, productId);
      const merged = new Set([...current.map((category) => category.id), ...categoryIds]);
      const cost: Cost = { queries: PRODUCT_LINK_QUERIES + merged.size, fetches: 0 };
      if (!budget.fits(cost)) {
        budget.spend({ queries: 1, fetches: 0 }); // the categoriesForProduct read already made
        break;
      }
      budget.take(cost);
      await setProductCategories(db, productId, [...merged]);
      counts.collectionLinks += categoryIds.size;
      done += 1;
    }
    const linkedTo = productCount + done;
    return {
      ok: true,
      dryRun: false,
      counts,
      apply: null,
      imageIssues,
      warnings,
      range: { from, to: linkedTo, total },
      next: linkedTo < total ? linkedTo : null,
    };
  }

  // Products phase: copy images, upsert products and write gallery rows for a slice. Collections wait for the links phase.
  const existingKeys = await importedImageKeys(db);
  const storedVariants = await storedVariantCounts(db);
  const budget = new RequestBudget({ queries: PRODUCT_PHASE_QUERIES, fetches: 0 });
  const slice: ImportedProduct[] = [];
  for (const product of products.slice(from)) {
    const toCopy = product.images.filter(
      (image) => imageHostAllowed(image.src) && !existingKeys.has(importImageKey(product.slug, image.position, image.src)),
    ).length;
    const variants = Math.max(1, product.variants.length) + (storedVariants.get(product.slug) ?? 0);
    const cost: Cost = {
      queries: PRODUCT_UPSERT_QUERIES + PRODUCT_VARIANT_QUERIES * variants + PRODUCT_IMAGE_QUERIES * toCopy,
      fetches: toCopy,
    };
    if (!budget.fits(cost)) break;
    budget.take(cost);
    slice.push(product);
  }

  const imageKeysByUrl = new Map<string, string>();
  const gallery: GalleryRow[] = [];
  for (const product of slice) {
    for (const image of product.images) {
      if (!imageHostAllowed(image.src)) {
        imageIssues.push({ url: image.src, message: IMAGE_HOST_ERROR, product: product.name });
        continue;
      }
      const key = importImageKey(product.slug, image.position, image.src);
      if (existingKeys.has(key)) {
        imageKeysByUrl.set(image.src, key);
        counts.imagesSkipped += 1;
        continue;
      }
      const download = await downloadImage(options.fetch, image.src);
      if (!download.ok) {
        imageIssues.push({ url: image.src, message: download.message, product: product.name });
        continue;
      }
      await storage.put(key, download.data, download.contentType);
      existingKeys.add(key);
      imageKeysByUrl.set(image.src, key);
      gallery.push({ slug: product.slug, key, position: image.position, alt: image.alt });
      counts.imagesCopied += 1;
    }
  }

  const apply = await applyShopifyImport(db, slice, { imageKeysByUrl });
  const ids = await productIdsBySlug(db);
  for (const row of gallery) {
    const productId = ids.get(row.slug);
    if (productId != null) await insertGalleryImage(db, productId, row);
  }

  // The products phase always stops at its own end (next = P), so the links phase starts in a fresh request.
  const to = from + slice.length;
  return { ok: true, dryRun: false, counts, apply, imageIssues, warnings, range: { from, to, total }, next: to };
}
