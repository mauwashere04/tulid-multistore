import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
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

function collectionRoutes(): Record<string, () => Response> {
  const routes: Record<string, () => Response> = {
    [`${ORIGIN}/collections.json`]: () =>
      json({ collections: Object.keys(COLLECTION_PRODUCTS).map((handle) => ({ title: `Collection ${handle}`, handle })) }),
  };
  for (const [handle, products] of Object.entries(COLLECTION_PRODUCTS)) {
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
    expect(result.imageIssues).toEqual([{ url: 'https://evil.example/a.jpg', message: IMAGE_HOST_ERROR }]);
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
    expect(result.imageIssues).toEqual([{ url: IMG_A, message: IMAGE_SIZE_ERROR }]);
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
    const run = () => runShopifyImport({ db, storage, fetch, origin: ORIGIN, csv: twoProductCsv(IMG_A, IMG_B), dryRun: false });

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
});
