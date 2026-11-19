import type { TenantDb } from '../tenant/tenantDb';
import { getMediaByKey, type Media } from '../media/db';
import { categoryImageWarnings, type CategoryContent } from './content';

/**
 * Storage for a category's image and description. Every statement names its store with `:tenant` (tenantDb refuses one
 * that does not), so another store's categories and media are out of reach from here.
 *
 * The image is recorded as USAGE of the media library (AGENTS invariant 10): the write that stores the key is guarded, in
 * the same statement, on that key being in THIS store's library, so a file deleted between the form and the save can
 * never leave a dangling reference, and one store can never point a category at another store's file. The delete guard
 * (media/db.ts) refuses while a category holds the key.
 */

const UPDATE_SQL = `UPDATE categories SET image_key = ?2, image_alt = ?3, description = ?4, show_banner = ?5
   WHERE tenant_id = :tenant AND id = ?1
     AND (?2 IS NULL OR EXISTS (SELECT 1 FROM media WHERE tenant_id = :tenant AND image_key = ?2))`;

export type SaveCategoryContentResult = 'ok' | 'missing' | 'image';

/**
 * Save one category's image and description. `id` is the category's row id, resolved from its public ID in THIS store by
 * the caller. 'image' means the category exists but the chosen file is no longer in the library (nothing was written).
 */
export async function saveCategoryContent(
  db: TenantDb,
  id: number,
  content: CategoryContent,
): Promise<SaveCategoryContentResult> {
  const result = await db
    .prepare(UPDATE_SQL)
    .bind(id, content.imageKey === '' ? null : content.imageKey, content.imageAlt, content.description, content.showBanner ? 1 : 0)
    .run();
  if ((result.meta?.changes ?? 0) > 0) return 'ok';
  const exists = await db.prepare('SELECT 1 AS ok FROM categories WHERE tenant_id = :tenant AND id = ?1').bind(id).first();
  return exists ? 'image' : 'missing';
}

/** The error (if any) for a chosen category image, before anything is written, with the warnings and the media row. */
export async function checkCategoryImage(
  db: TenantDb,
  imageKey: string,
): Promise<{ error: string | null; warnings: string[]; media: Media | null }> {
  if (imageKey === '') return { error: null, warnings: [], media: null };
  const media = await getMediaByKey(db, imageKey);
  if (!media) return { error: 'That image is not in your media library. Choose one from it.', warnings: [], media: null };
  return { error: null, warnings: categoryImageWarnings({ width: media.width, height: media.height }), media };
}
