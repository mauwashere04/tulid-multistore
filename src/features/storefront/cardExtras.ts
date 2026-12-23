import type { TenantDb } from '../tenant/tenantDb';

/**
 * What a product card needs beyond the product row, read for a whole page of cards in two statements (never one query
 * per card): the gallery's image keys, so a missing first image can fall back to the next, and the active variants'
 * price range, so a product whose variants cost different amounts reads "From $x".
 */
export interface CardExtras {
  /** Gallery image keys in display order. */
  galleryKeys: string[];
  /** Cheapest and dearest ACTIVE variant; absent for a product with no variants. */
  priceRange?: { min: number; max: number };
}

// D1 allows 100 bound parameters per statement; a page of cards is far below that, but chunk anyway.
const CHUNK = 90;

export async function loadCardExtras(
  db: TenantDb,
  productIds: number[],
): Promise<Map<number, CardExtras>> {
  const extras = new Map<number, CardExtras>();
  const ids = [...new Set(productIds)];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    const marks = chunk.map(() => '?').join(', ');
    const [gallery, prices] = await db.batch<Record<string, unknown>>([
      db
        .prepare(
          `SELECT product_id, image_key FROM product_images
            WHERE tenant_id = :tenant AND product_id IN (${marks}) ORDER BY product_id, position, id`,
        )
        .bind(...chunk),
      db
        .prepare(
          `SELECT product_id, MIN(price_cents) AS min_cents, MAX(price_cents) AS max_cents FROM product_variants
            WHERE tenant_id = :tenant AND active = 1 AND product_id IN (${marks}) GROUP BY product_id`,
        )
        .bind(...chunk),
    ]);
    const entry = (id: number): CardExtras => {
      let found = extras.get(id);
      if (!found) extras.set(id, (found = { galleryKeys: [] }));
      return found;
    };
    for (const row of (gallery.results ?? []) as Array<{ product_id: number; image_key: string }>) {
      entry(row.product_id).galleryKeys.push(row.image_key);
    }
    for (const row of (prices.results ?? []) as Array<{ product_id: number; min_cents: number; max_cents: number }>) {
      entry(row.product_id).priceRange = { min: row.min_cents, max: row.max_cents };
    }
  }
  return extras;
}
