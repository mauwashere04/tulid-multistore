import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import { countingD1 } from '../../../test/helpers/counting-d1';
import { openPoolDb } from '../../../test/helpers/pool-db';
import type { StorageProvider } from '../storage/provider';
import { TenantDb } from '../tenant/tenantDb';
import {
  IMAGE_HOST_ERROR,
  IMAGE_SIZE_ERROR,
  MAX_IMAGE_BYTES,
  ORIGIN_ERROR,
  runShopifyImport,
  shopifyOriginAllowed,
  type FetchLike,
  type ShopifyRunResult,
} from './shopifyRunner';

const ORIGIN = 'https://gfg-test.myshopify.com';
const IMG_A = 'https://cdn.shopify.com/s/files/1/alpha.jpg';
const IMG_B = 'https://cdn.shopify.com/s/files/1/beta.png';

function twoProductCsv(imageA: string, imageB: string): string {
  return [
    'Handle,Title,Variant Price,Image Src,Image Position',
    `alpha,Alpha Tee,10.00,${imageA},${imageA ? '1' : ''}`,
    `beta,Beta Cap,12.50,${imageB},${imageB ? '1' : ''}`,
  ].join('\n');
}

/** h01..h12: h01-h08 with 3 variants, h09-h12 with 4 (40 variant rows), one allowed image per handle. */
const BIG_HANDLES = Array.from({ length: 12 }, (_, i) => `h${String(i + 1).padStart(2, '0')}`);
const bigImage = (handle: string) => `https://cdn.shopify.com/s/files/1/${handle}.jpg`;

function twelveProductCsv(): string {
  const rows = ['Handle,Title,Option1 Name,Option1 Value,Variant Price,Image Src,Image Position'];
  BIG_HANDLES.forEach((handle, i) => {
    const sizes = i < 8 ? ['S', 'M', 'L'] : ['S', 'M', 'L', 'XL'];
    sizes.forEach((size, k) => {
      rows.push(k === 0 ? `${handle},Product ${handle},Size,${size},10.00,${bigImage(handle)},1` : `${handle},,,${size},10.00,,`);
    });
  });
  return rows.join('\n');
}

const BIG_COLLECTIONS: Record<string, string[]> = {
  k1: BIG_HANDLES.slice(0, 6),
  k2: BIG_HANDLES.slice(6),
  k3: BIG_HANDLES.filter((_, i) => i % 2 === 0),
  k4: BIG_HANDLES.filter((_, i) => i % 2 === 1),
  k5: ['h01', 'h12'],
};

type OkRun = Extract<ShopifyRunResult, { ok: true }>;

/** Run a chunked apply from cursor 0, passing next back in until it is null. */
async function applyAll(run: (start: number) => Promise<ShopifyRunResult>): Promise<OkRun[]> {
  const results: OkRun[] = [];
  let start: number | null = 0;
  while (start !== null && results.length < 50) {
    const result = await run(start);
    if (!result.ok) throw new Error(result.error);
    results.push(result);
    start = result.next;
  }
  return results;
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
}

function image(bytes: number): Response {
  return new Response(new Uint8Array(bytes), { headers: { 'content-type': 'image/jpeg' } });
}

const COLLECTION_PRODUCTS: Record<string, string[]> = {
  c1: ['alpha', 'beta'],
  c2: ['alpha', 'beta'],
  c3: ['alpha', 'ghost'],
  c4: ['alpha'],
  c5: ['alpha'],
};

function collectionRoutes(collectionProducts: Record<string, string[]> = COLLECTION_PRODUCTS): Record<string, () => Response> {
  const routes: Record<string, () => Response> = {
    [`${ORIGIN}/collections.json`]: () =>
      json({ collections: Object.keys(collectionProducts).map((handle) => ({ title: `Collection ${handle}`, handle })) }),
  };
  for (const [handle, products] of Object.entries(collectionProducts)) {
    routes[`${ORIGIN}/collections/${handle}/products.json`] = () => json({ products: products.map((h) => ({ handle: h })) });
  }
  return routes;
}

function mockFetch(routes: Record<string, () => Response>): { fetch: FetchLike; calls: string[] } {
  const calls: string[] = [];
  const fetch: FetchLike = async (url) => {
    calls.push(url);
    const route = routes[url];
    return route ? route() : new Response('not found', { status: 404 });
  };
  return { fetch, calls };
}

function fakeStorage() {
  const put = vi.fn<StorageProvider['put']>(async () => undefined);
  return { storage: { put }, put };
}

describe('shopifyOriginAllowed', () => {
  it('accepts only a bare https myshopify origin', () => {
    expect(shopifyOriginAllowed('https://shop-1.myshopify.com')).toBe('https://shop-1.myshopify.com');
    expect(shopifyOriginAllowed('https://shop-1.myshopify.com/')).toBe('https://shop-1.myshopify.com');
    expect(shopifyOriginAllowed('https://evil.example')).toBeNull();
    expect(shopifyOriginAllowed('http://shop.myshopify.com')).toBeNull();
    expect(shopifyOriginAllowed('https://shop.myshopify.com/collections')).toBeNull();
    expect(shopifyOriginAllowed('https://user:pw@shop.myshopify.com')).toBeNull();
    expect(shopifyOriginAllowed('https://shop.myshopify.com.evil.example')).toBeNull();
  });
});

describe('runShopifyImport', () => {
  let d1: D1Database;
  let dispose: () => Promise<void>;

  beforeAll(async () => {
    const opened = await openPoolDb();
    d1 = opened.d1;
    dispose = opened.dispose;
  }, 120_000);

  afterAll(async () => {
    await dispose();
  });

  beforeEach(async () => {
    await d1.prepare('DELETE FROM product_categories').run();
    await d1.prepare('DELETE FROM categories').run();
    await d1.prepare('DELETE FROM product_images').run();
    await d1.prepare('DELETE FROM product_variants').run();
    await d1.prepare('DELETE FROM products').run();
  });

  const count = async (table: string): Promise<number> => {
    const row = await d1.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE tenant_id = 'gfg'`).first<{ n: number }>();
    return row?.n ?? 0;
  };

  it('refuses a non-Shopify origin without any fetch', { timeout: 120_000 }, async () => {
    const { fetch, calls } = mockFetch(collectionRoutes());
    const { storage, put } = fakeStorage();
    const result = await runShopifyImport({
      db: new TenantDb(d1, 'gfg'),
      storage,
      fetch,
      origin: 'https://evil.example',
      csv: twoProductCsv(IMG_A, IMG_B),
      dryRun: false,
    });
    expect(result).toEqual({ ok: false, error: ORIGIN_ERROR, rowErrors: [] });
    expect(calls.length).toBe(0);
    expect(put).toHaveBeenCalledTimes(0);
    expect(await count('products')).toBe(0);
  });

  it('refuses an image from another host but still imports the product', { timeout: 120_000 }, async () => {
    const { fetch, calls } = mockFetch({ 'https://evil.example/a.jpg': () => image(10) });
    const { storage, put } = fakeStorage();
    const result = await runShopifyImport({
      db: new TenantDb(d1, 'gfg'),
      storage,
      fetch,
      origin: ORIGIN,
      csv: twoProductCsv('https://evil.example/a.jpg', ''),
      dryRun: false,
    });
    if (!result.ok) throw new Error(result.error);
    expect(result.imageIssues).toEqual([{ url: 'https://evil.example/a.jpg', message: IMAGE_HOST_ERROR, product: 'Alpha Tee' }]);
    expect(put).toHaveBeenCalledTimes(0);
    expect(calls).not.toContain('https://evil.example/a.jpg');
    expect(result.apply?.productsCreated).toBe(2);
  });

  it('refuses an image over 5 MB', { timeout: 120_000 }, async () => {
    const { fetch } = mockFetch({ [IMG_A]: () => image(MAX_IMAGE_BYTES + 1) });
    const { storage, put } = fakeStorage();
    const result = await runShopifyImport({
      db: new TenantDb(d1, 'gfg'),
      storage,
      fetch,
      origin: ORIGIN,
      csv: twoProductCsv(IMG_A, ''),
      dryRun: false,
    });
    if (!result.ok) throw new Error(result.error);
    expect(MAX_IMAGE_BYTES + 1).toBe(5242881);
    expect(result.imageIssues).toEqual([{ url: IMG_A, message: IMAGE_SIZE_ERROR, product: 'Alpha Tee' }]);
    expect(put).toHaveBeenCalledTimes(0);
  });

  it('dry run returns counts and writes nothing', { timeout: 120_000 }, async () => {
    const { fetch } = mockFetch({ ...collectionRoutes(), [IMG_A]: () => image(10), [IMG_B]: () => image(10) });
    const { storage, put } = fakeStorage();
    const result = await runShopifyImport({
      db: new TenantDb(d1, 'gfg'),
      storage,
      fetch,
      origin: ORIGIN,
      csv: twoProductCsv(IMG_A, IMG_B),
      dryRun: true,
    });
    if (!result.ok) throw new Error(result.error);
    expect(result.counts).toMatchObject({ products: 2, images: 2, collections: 5, collectionLinks: 7 });
    expect(result.apply).toBeNull();
    expect(put).toHaveBeenCalledTimes(0);
    expect(await count('products')).toBe(0);
    expect(await count('categories')).toBe(0);
  });

  it('creates a category per collection, links products, and re-applies without growth', { timeout: 120_000 }, async () => {
    const db = new TenantDb(d1, 'gfg');
    const { fetch } = mockFetch({ ...collectionRoutes(), [IMG_A]: () => image(10), [IMG_B]: () => image(10) });
    const { storage, put } = fakeStorage();
    const run = async (): Promise<ShopifyRunResult> =>
      (await applyAll((start) => runShopifyImport({ db, storage, fetch, origin: ORIGIN, csv: twoProductCsv(IMG_A, IMG_B), dryRun: false, start })))[0];

    const first = await run();
    if (!first.ok) throw new Error(first.error);
    expect(first.apply?.productsCreated).toBe(2);
    expect(await count('categories')).toBe(5);
    expect(await count('product_categories')).toBe(7);
    expect(put).toHaveBeenCalledTimes(2);
    expect(put.mock.calls.map((call) => call[0])).toEqual(['products/import/alpha/1.jpg', 'products/import/beta/1.png']);
    expect(await count('product_images')).toBe(2);
    const alpha = await d1.prepare("SELECT image_key FROM products WHERE tenant_id = 'gfg' AND slug = 'alpha'").first<{ image_key: string }>();
    expect(alpha?.image_key).toBe('products/import/alpha/1.jpg');

    const second = await run();
    if (!second.ok) throw new Error(second.error);
    expect(second.apply?.productsCreated).toBe(0);
    expect(await count('categories')).toBe(5);
    expect(await count('product_categories')).toBe(7);
    expect(put).toHaveBeenCalledTimes(2);
    expect(await count('product_images')).toBe(2);
  });

  it('imports 12 products and their collections in chunks that each fit the per-request budget', { timeout: 120_000 }, async () => {
    const routes = collectionRoutes(BIG_COLLECTIONS);
    for (const handle of BIG_HANDLES) routes[bigImage(handle)] = () => image(10);
    const { fetch, calls } = mockFetch(routes);
    const { storage } = fakeStorage();
    const counter = countingD1(d1);
    const db = new TenantDb(counter.d1, 'gfg');
    const csv = twelveProductCsv();

    const loop = () =>
      applyAll(async (start) => {
        counter.reset();
        const fetchesBefore = calls.length;
        const result = await runShopifyImport({ db, storage, fetch, origin: ORIGIN, csv, dryRun: false, start });
        expect(counter.queries()).toBeLessThanOrEqual(40);
        expect(calls.length - fetchesBefore).toBeLessThanOrEqual(40);
        return result;
      });
    const links = async () => {
      const { results } = await d1
        .prepare(
          `SELECT c.slug AS category, p.slug AS product FROM product_categories pc
           JOIN categories c ON c.id = pc.category_id JOIN products p ON p.id = pc.product_id
           WHERE pc.tenant_id = 'gfg' ORDER BY c.slug, p.slug`,
        )
        .all<{ category: string; product: string }>();
      return results.map((row) => `${row.category}:${row.product}`);
    };
    const expectedLinks = Object.entries(BIG_COLLECTIONS)
      .flatMap(([category, handles]) => handles.map((handle) => `${category}:${handle}`))
      .sort();

    const first = await loop();
    expect(first.length).toBeGreaterThanOrEqual(2);
    expect(first[0].range.from).toBe(0);
    for (const [i, result] of first.entries()) {
      expect(result.range.total).toBe(24);
      if (i > 0) expect(result.range.from).toBe(first[i - 1].range.to);
    }
    expect(first[first.length - 1].range.to).toBe(24);
    expect(await count('products')).toBe(12);
    expect(await count('product_variants')).toBe(40);
    expect(await count('product_images')).toBe(12);
    expect(await count('categories')).toBe(5);
    expect(await links()).toEqual(expectedLinks);

    const again = await loop();
    expect(again.reduce((sum, r) => sum + (r.apply?.productsCreated ?? 0), 0)).toBe(0);
    expect(again.reduce((sum, r) => sum + (r.apply?.productsUpdated ?? 0), 0)).toBe(12);
    expect(again.reduce((sum, r) => sum + (r.apply?.variantsCreated ?? 0), 0)).toBe(0);
    expect(again.reduce((sum, r) => sum + (r.apply?.variantsUpdated ?? 0), 0)).toBe(40);
    expect(again.reduce((sum, r) => sum + r.counts.imagesCopied, 0)).toBe(0);
    expect(await count('products')).toBe(12);
    expect(await count('product_images')).toBe(12);
    expect(await links()).toEqual(expectedLinks);
  });

  it('creates 25 categories and links within the per-request budget', { timeout: 120_000 }, async () => {
    const collections: Record<string, string[]> = {};
    for (let n = 1; n <= 25; n += 1) {
      collections[`k${String(n).padStart(2, '0')}`] = [BIG_HANDLES[(n - 1) % 12], BIG_HANDLES[n % 12]];
    }
    const routes = collectionRoutes(collections);
    for (const handle of BIG_HANDLES) routes[bigImage(handle)] = () => image(10);
    const { fetch, calls } = mockFetch(routes);
    const { storage } = fakeStorage();
    const counter = countingD1(d1);
    const db = new TenantDb(counter.d1, 'gfg');
    const csv = twelveProductCsv();

    const loop = () =>
      applyAll(async (start) => {
        counter.reset();
        const fetchesBefore = calls.length;
        const result = await runShopifyImport({ db, storage, fetch, origin: ORIGIN, csv, dryRun: false, start });
        expect(counter.queries()).toBeLessThanOrEqual(40);
        expect(calls.length - fetchesBefore).toBeLessThanOrEqual(40);
        return result;
      });
    const links = async () => {
      const { results } = await d1
        .prepare(
          `SELECT c.slug AS category, p.slug AS product FROM product_categories pc
           JOIN categories c ON c.id = pc.category_id JOIN products p ON p.id = pc.product_id
           WHERE pc.tenant_id = 'gfg' ORDER BY c.slug, p.slug`,
        )
        .all<{ category: string; product: string }>();
      return results.map((row) => `${row.category}:${row.product}`).sort();
    };
    const expectedLinks = Object.entries(collections)
      .flatMap(([category, handles]) => handles.map((handle) => `${category}:${handle}`))
      .sort();
    expect(expectedLinks).toHaveLength(50);

    await loop();
    expect(await count('products')).toBe(12);
    expect(await count('categories')).toBe(25);
    expect(await links()).toEqual(expectedLinks);

    const again = await loop();
    expect(again.reduce((sum, r) => sum + r.counts.categoriesCreated, 0)).toBe(0);
    expect(await links()).toEqual(expectedLinks);
  });

  it('warns in a dry run when the shop has more collections than one request can read', { timeout: 120_000 }, async () => {
    const dryRun = async (n: number): Promise<ShopifyRunResult> => {
      const collections: Record<string, string[]> = {};
      for (let i = 1; i <= n; i += 1) collections[`k${String(i).padStart(2, '0')}`] = ['alpha'];
      const { fetch } = mockFetch(collectionRoutes(collections));
      const { storage } = fakeStorage();
      return runShopifyImport({ db: new TenantDb(d1, 'gfg'), storage, fetch, origin: ORIGIN, csv: twoProductCsv(IMG_A, IMG_B), dryRun: true });
    };

    const forty = await dryRun(40);
    if (!forty.ok) throw new Error(forty.error);
    expect(forty.warnings).toContain(
      'The shop has 40 collections; one request can read at most 39. Linking may go over the Workers Free limit.',
    );

    const thirtyNine = await dryRun(39);
    if (!thirtyNine.ok) throw new Error(thirtyNine.error);
    expect(thirtyNine.warnings.filter((warning) => warning.startsWith('The shop has'))).toEqual([]);
  });
});
