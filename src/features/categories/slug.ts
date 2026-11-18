import type { TenantDb } from '../tenant/tenantDb';
import { slugify } from '../products/slug';

/**
 * Return a slug unique across categories, appending -2, -3, … on collision.
 * Pass excludeId when updating so a category doesn't collide with itself.
 */
export async function uniqueCategorySlug(
  db: TenantDb,
  base: string,
  excludeId?: number,
): Promise<string> {
  const slug = slugify(base);
  let candidate = slug;
  let n = 1;
  while (true) {
    const row = await db
      .prepare(
        `SELECT id FROM categories WHERE tenant_id = :tenant AND slug = ?${excludeId ? ' AND id != ?' : ''} LIMIT 1`,
      )
      .bind(...(excludeId ? [candidate, excludeId] : [candidate]))
      .first<{ id: number }>();
    if (!row) return candidate;
    n += 1;
    candidate = `${slug}-${n}`;
  }
}
