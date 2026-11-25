import { createCategory, categoriesForProduct, getCategoryBySlug, setProductCategories } from '../categories/db';
import { withPublicId } from '../ids/publicId';
import { slugify } from '../products/slug';
import type { StorageProvider } from '../storage/provider';
import type { TenantDb } from '../tenant/tenantDb';
import { applyShopifyImport, parseShopifyCsv, type ImportApplyResult, type ImportRowError } from './shopifyCsv';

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
}

export interface ImageIssue {
  url: string;
  message: string;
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

/**
 * Shopify import: parse the CSV, copy allowed images to storage, upsert products, then turn the shop's
 * collections into categories and link matching products. dryRun reads only: no put, no database writes.
 */
export async function runShopifyImport(options: ShopifyRunOptions): Promise<ShopifyRunResult> {
  const origin = shopifyOriginAllowed(options.origin);
  if (!origin) return { ok: false, error: ORIGIN_ERROR, rowErrors: [] };

  const parsed = parseShopifyCsv(options.csv, { currency: options.currency });
  if (!parsed.ok) return { ok: false, error: CSV_ERROR, rowErrors: parsed.errors };
  const { products, summary } = parsed;

  const warnings: string[] = [];
  const imageIssues: ImageIssue[] = [];
  const collections = await loadCollections(options.fetch, origin, warnings);
  const counts: ShopifyRunCounts = {
    products: summary.productCount,
    variants: summary.variantCount,
    images: summary.imageCount,
    imagesCopied: 0,
    imagesSkipped: 0,
    collections: collections.length,
    categoriesCreated: 0,
    collectionLinks: 0,
  };

  if (options.dryRun) {
    for (const product of products) {
      for (const image of product.images) {
        if (!imageHostAllowed(image.src)) imageIssues.push({ url: image.src, message: IMAGE_HOST_ERROR });
      }
    }
    const csvSlugs = new Set(products.map((product) => product.slug));
    counts.collectionLinks = collections.reduce((sum, c) => sum + c.productSlugs.filter((slug) => csvSlugs.has(slug)).length, 0);
    return { ok: true, dryRun: true, counts, apply: null, imageIssues, warnings };
  }

  const { db, storage } = options;
  const existingKeys = await importedImageKeys(db);
  const imageKeysByUrl = new Map<string, string>();
  const gallery: GalleryRow[] = [];
  for (const product of products) {
    for (const image of product.images) {
      if (!imageHostAllowed(image.src)) {
        imageIssues.push({ url: image.src, message: IMAGE_HOST_ERROR });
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
        imageIssues.push({ url: image.src, message: download.message });
        continue;
      }
      await storage.put(key, download.data, download.contentType);
      existingKeys.add(key);
      imageKeysByUrl.set(image.src, key);
      gallery.push({ slug: product.slug, key, position: image.position, alt: image.alt });
      counts.imagesCopied += 1;
    }
  }

  const apply = await applyShopifyImport(db, products, { imageKeysByUrl });
  const ids = await productIdsBySlug(db);
  for (const row of gallery) {
    const productId = ids.get(row.slug);
    if (productId != null) await insertGalleryImage(db, productId, row);
  }

  const linksByProduct = new Map<number, Set<number>>();
  for (const collection of collections) {
    const slug = slugify(collection.handle);
    if (!slug) continue;
    const existing = await getCategoryBySlug(db, slug);
    let categoryId: number;
    if (existing) categoryId = existing.id;
    else {
      categoryId = await createCategory(db, { name: collection.title, slug, parent_id: null });
      counts.categoriesCreated += 1;
    }
    for (const productSlug of collection.productSlugs) {
      const productId = ids.get(productSlug);
      if (productId == null) continue;
      const set = linksByProduct.get(productId) ?? new Set<number>();
      set.add(categoryId);
      linksByProduct.set(productId, set);
    }
  }
  for (const [productId, categoryIds] of linksByProduct) {
    const current = await categoriesForProduct(db, productId);
    const merged = new Set([...current.map((category) => category.id), ...categoryIds]);
    await setProductCategories(db, productId, [...merged]);
    counts.collectionLinks += categoryIds.size;
  }

  return { ok: true, dryRun: false, counts, apply, imageIssues, warnings };
}
