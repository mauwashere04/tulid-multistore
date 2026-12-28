import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { TenantDb } from '../tenant/tenantDb';
import { deleteProduct } from './db';
import { replaceProductLinks, listLinksForProduct } from '../suppliers/eprolo/store';

/**
 * D1 enforces foreign keys. deleteProduct used to drop only category links and gallery rows, so a product that
 * still had variants, extras, EPROLO supplier links, or order_items.product_id references failed with
 * FOREIGN KEY constraint failed — which the admin delete route turned into HTTP 500.
 */
let pool: Awaited<ReturnType<typeof openPoolDb>>;
let db: TenantDb;
let seq = 0;

beforeAll(async () => {
  pool = await openPoolDb();
  db = new TenantDb(pool.d1, 'alpha');
});
afterAll(async () => {
  await pool?.dispose();
});

async function insertProduct(name: string): Promise<{ id: number; publicId: string }> {
  seq++;
  const publicId = `prod_del${String(seq).padStart(7, '0')}`;
  const row = await db
    .prepare(
      `INSERT INTO products (tenant_id, name, slug, price_cents, currency, stock, active, public_id)
       VALUES (:tenant, ?, ?, 1500, 'usd', 2, 0, ?) RETURNING id`,
    )
    .bind(name, `delete-${seq}`, publicId)
    .first<{ id: number }>();
  if (!row) throw new Error('product not inserted');
  return { id: row.id, publicId };
}

async function productExists(id: number): Promise<boolean> {
  const row = await db.prepare('SELECT id FROM products WHERE tenant_id = :tenant AND id = ?').bind(id).first();
  return row != null;
}

describe('deleteProduct', () => {
  it('deletes a hidden product that has 0 images', async () => {
    const product = await insertProduct('Imageless draft');
    const images = await db
      .prepare('SELECT COUNT(*) AS n FROM product_images WHERE tenant_id = :tenant AND product_id = ?')
      .bind(product.id)
      .first<{ n: number }>();
    expect(images?.n ?? 0).toBe(0);

    await expect(deleteProduct(db, product.id)).resolves.toBeUndefined();
    expect(await productExists(product.id)).toBe(false);
  });

  it('deletes a product with active EPROLO supplier links and removes those links', async () => {
    const product = await insertProduct('EPROLO linked');
    const variant = await db
      .prepare(
        `INSERT INTO product_variants (tenant_id, product_id, label, price_cents, stock, public_id)
         VALUES (:tenant, ?, 'M', 1500, 2, ?) RETURNING id`,
      )
      .bind(product.id, `var_del${String(seq).padStart(7, '0')}`)
      .first<{ id: number }>();
    if (!variant) throw new Error('variant not inserted');
    await replaceProductLinks(db, product.id, [
      {
        productId: product.id,
        variantId: variant.id,
        externalProductId: 'EP-100',
        externalVariantId: 'EV-100',
        externalSku: 'SKU-100',
        costCents: 700,
      },
    ]);
    expect(await listLinksForProduct(db, product.id)).toHaveLength(1);

    await expect(deleteProduct(db, product.id)).resolves.toBeUndefined();
    expect(await productExists(product.id)).toBe(false);
    expect(await listLinksForProduct(db, product.id)).toEqual([]);
    const leftoverVariants = await db
      .prepare('SELECT COUNT(*) AS n FROM product_variants WHERE tenant_id = :tenant AND product_id = ?')
      .bind(product.id)
      .first<{ n: number }>();
    expect(leftoverVariants?.n ?? 0).toBe(0);
  });

  it('deletes a product referenced by an existing order without throwing, and keeps the order line', async () => {
    const product = await insertProduct('Sold once');
    const order = await db
      .prepare(
        `INSERT INTO orders (tenant_id, email, amount_total_cents, currency, status, public_id)
         VALUES (:tenant, 'buyer@example.test', 1500, 'usd', 'paid', ?) RETURNING id`,
      )
      .bind(`ord_del${String(seq).padStart(7, '0')}`)
      .first<{ id: number }>();
    if (!order) throw new Error('order not inserted');
    await db
      .prepare(
        `INSERT INTO order_items (tenant_id, order_id, product_id, name, price_cents, quantity)
         VALUES (:tenant, ?, ?, 'Sold once', 1500, 1)`,
      )
      .bind(order.id, product.id)
      .run();

    await expect(deleteProduct(db, product.id)).resolves.toBeUndefined();
    expect(await productExists(product.id)).toBe(false);

    const line = await db
      .prepare('SELECT product_id, name, price_cents, quantity FROM order_items WHERE tenant_id = :tenant AND order_id = ?')
      .bind(order.id)
      .first<{ product_id: number | null; name: string; price_cents: number; quantity: number }>();
    expect(line).toEqual({ product_id: null, name: 'Sold once', price_cents: 1500, quantity: 1 });
  });
});
