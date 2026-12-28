import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { TenantDb } from '../tenant/tenantDb';
import { replaceProductLinks } from '../suppliers/eprolo/store';

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../tenant/context', () => ({
  tenantDb: () => state.db,
  currentTenant: () => ({ id: 'alpha', slug: 'alpha' }),
}));
vi.mock('../auth/audit', () => ({ audit: async () => {} }));
vi.mock('../search', () => ({
  indexProduct: async () => {},
  unindexProduct: async () => {},
}));
vi.mock('../cache/purge', () => ({ purgeCacheTags: async () => {} }));
vi.mock('../storage', () => ({
  getStorage: () => ({}),
  getFileStorage: () => ({}),
}));

const { POST } = await import('../../pages/app/api/products/[id]');

let pool: Awaited<ReturnType<typeof openPoolDb>>;
let db: TenantDb;
let seq = 0;

beforeAll(async () => {
  pool = await openPoolDb();
  db = new TenantDb(pool.d1, 'alpha');
  state.db = db;
});
afterAll(async () => {
  await pool?.dispose();
});

async function insertProduct(name: string): Promise<{ id: number; publicId: string }> {
  seq++;
  const publicId = `prod_rte${String(seq).padStart(7, '0')}`;
  const row = await db
    .prepare(
      `INSERT INTO products (tenant_id, name, slug, price_cents, currency, stock, active, public_id)
       VALUES (:tenant, ?, ?, 1500, 'usd', 2, 0, ?) RETURNING id`,
    )
    .bind(name, `route-delete-${seq}`, publicId)
    .first<{ id: number }>();
  if (!row) throw new Error('product not inserted');
  return { id: row.id, publicId };
}

function deleteRequest(publicId: string) {
  const body = new URLSearchParams({ _action: 'delete' });
  return POST({
    request: new Request(`https://shop.example/app/api/products/${publicId}`, {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    }),
    params: { id: publicId },
    redirect: (path: string, status = 302) => new Response(null, { status, headers: { location: path } }),
    locals: { admin: null },
    cookies: {},
  } as never);
}

describe('POST /app/api/products/:id delete', () => {
  it('redirects to the products list after deleting a 0-image product', async () => {
    const product = await insertProduct('Route imageless');
    const response = await deleteRequest(product.publicId);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/app/products?saved=deleted');
    const gone = await db.prepare('SELECT id FROM products WHERE tenant_id = :tenant AND id = ?').bind(product.id).first();
    expect(gone).toBeNull();
  });

  it('redirects cleanly after deleting a product that still has EPROLO links', async () => {
    const product = await insertProduct('Route linked');
    await replaceProductLinks(db, product.id, [
      {
        productId: product.id,
        variantId: 0,
        externalProductId: 'EP-200',
        externalVariantId: 'EV-200',
        externalSku: null,
        costCents: 500,
      },
    ]);
    const response = await deleteRequest(product.publicId);
    expect(response.status).not.toBe(500);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/app/products?saved=deleted');
  });

  it('does not return 500 when the product is referenced by an existing order', async () => {
    const product = await insertProduct('Route ordered');
    const order = await db
      .prepare(
        `INSERT INTO orders (tenant_id, email, amount_total_cents, currency, status, public_id)
         VALUES (:tenant, 'buyer@example.test', 1500, 'usd', 'paid', ?) RETURNING id`,
      )
      .bind(`ord_rte${String(seq).padStart(7, '0')}`)
      .first<{ id: number }>();
    if (!order) throw new Error('order not inserted');
    await db
      .prepare(
        `INSERT INTO order_items (tenant_id, order_id, product_id, name, price_cents, quantity)
         VALUES (:tenant, ?, ?, 'Route ordered', 1500, 1)`,
      )
      .bind(order.id, product.id)
      .run();

    const response = await deleteRequest(product.publicId);
    expect(response.status).not.toBe(500);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/app/products?saved=deleted');
  });
});
