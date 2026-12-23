import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { TenantDb } from '../tenant/tenantDb';
import { loadProductDetail, type ProductDetailOptions } from './productDetail';

/**
 * GET /products/<slug> (and /s/<store>/products/<slug>, which maps onto the same route) used to render any product it
 * could find, so a product set to Hidden in the admin was still reachable by anyone with its URL, while /products
 * correctly left it out of the list.
 */
let pool: Awaited<ReturnType<typeof openPoolDb>>;
let db: TenantDb;

beforeAll(async () => {
  pool = await openPoolDb();
  db = new TenantDb(pool.d1, 'alpha');
  await db
    .prepare(
      "INSERT INTO products (tenant_id, id, name, slug, price_cents, stock, active, public_id) VALUES (:tenant, 1, 'Secret mug', 'secret-mug', 1000, 5, 0, 'prod_0000000001')",
    )
    .run();
});
afterAll(async () => {
  await pool?.dispose();
});

const options = (slug: string): ProductDetailOptions => ({
  slug,
  searchParams: new URLSearchParams(),
  settings: undefined,
  imageBaseUrl: '',
  delivery: undefined,
  currency: 'usd',
  origin: 'https://shop.example',
  basePath: '',
  pathname: `/products/${slug}`,
});

describe('loadProductDetail visibility', () => {
  it('answers not_found for a hidden product, exactly like a slug that does not exist', async () => {
    expect(await loadProductDetail(db, options('secret-mug'))).toEqual({ status: 'not_found' });
    expect(await loadProductDetail(db, options('no-such-product'))).toEqual({ status: 'not_found' });
  });

  it('is also not_found in path mode (the /s/<store> prefix does not change the lookup)', async () => {
    expect(await loadProductDetail(db, { ...options('secret-mug'), basePath: '/s/alpha', pathname: '/products/secret-mug' })).toEqual({
      status: 'not_found',
    });
  });
});
