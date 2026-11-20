import type { TenantDb } from '../tenant/tenantDb';
import { slugify } from '../products/slug';

/**
 * Post slugs live under /blog/, their own namespace, so they cannot collide with /products/, /pages/ or any other
 * top-level route. Uniqueness is per store: the same slug in two stores is two different posts.
 */

export const MAX_POST_SLUG = 80;

/** Slugify, but fall back to `post` rather than the product helper's `product`. */
export function postSlugify(input: string): string {
  const slug = slugify(input);
  return slug === 'product' && !/product/i.test(input) ? 'post' : slug;
}

/**
 * Is a typed slug acceptable? Empty is fine (it is built from the title). Anything else must contain at least one letter
 * or number; it is then normalised to a-z, 0-9 and hyphens by postSlugify, so a typed "Hello, World!" becomes
 * "hello-world". Returns the message to show, or null.
 */
export function slugProblem(raw: string): string | null {
  const typed = raw.trim();
  if (typed === '') return null;
  if (typed.length > MAX_POST_SLUG * 2) return `The slug must be ${MAX_POST_SLUG} characters or fewer.`;
  if (!/[a-z0-9]/i.test(typed.normalize('NFKD').replace(/[̀-ͯ]/g, ''))) {
    return 'The slug needs at least one letter or number.';
  }
  return null;
}

/**
 * A slug unique among THIS store's posts, appending -2, -3, … on collision. Pass excludeId when updating so a post does
 * not collide with itself. The unique index (tenant_id, slug) is the backstop for two saves racing.
 */
export async function uniquePostSlug(db: TenantDb, base: string, excludeId?: number): Promise<string> {
  const slug = postSlugify(base);
  let candidate = slug;
  let n = 1;
  while (true) {
    const row = await db
      .prepare(`SELECT id FROM posts WHERE tenant_id = :tenant AND slug = ?${excludeId ? ' AND id != ?' : ''} LIMIT 1`)
      .bind(...(excludeId ? [candidate, excludeId] : [candidate]))
      .first<{ id: number }>();
    if (!row) return candidate;
    n += 1;
    candidate = `${slug}-${n}`;
  }
}
