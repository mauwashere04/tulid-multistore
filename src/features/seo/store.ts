import type { D1PreparedStatement } from '@cloudflare/workers-types';
import type { TenantDb } from '../tenant/tenantDb';
import { getMediaByKey, type Media } from '../media/db';
import {
  faviconTypeError,
  faviconWarnings,
  seoRows,
  shareImageWarnings,
  type ItemSeo,
  type SeoErrors,
  type SeoSettings,
} from './seo';

/**
 * Storage for the SEO settings and the per-item fields. Every statement names its store with `:tenant` (tenantDb
 * refuses one that does not), so there is no way to read or change another store's SEO from here.
 *
 * Images are recorded as USAGE of the media library (AGENTS invariant 10): the write that stores a key is guarded, in the
 * same statement, on that key still being in THIS store's library, so a file deleted between the form and the save can
 * never leave a dangling reference. The delete guard (media/db.ts) refuses while any of these references exist.
 */

// ── the store's settings ───────────────────────────────────────────────────────────────────────────────────────

export interface ImageCheckResult {
  errors: SeoErrors;
  warnings: { shareImage: string[]; favicon: string[] };
  /** The two media rows, for the page that shows them. */
  media: { shareImage: Media | null; favicon: Media | null };
}

/**
 * Are the chosen images really in this store's library, and is the favicon a PNG or ICO? Errors block saving. Warnings
 * (too small, not square) never do: the owner may know better.
 */
export async function checkSeoImages(db: TenantDb, seo: Pick<SeoSettings, 'shareImageKey' | 'faviconKey'>): Promise<ImageCheckResult> {
  const errors: SeoErrors = {};
  const shareImage = seo.shareImageKey ? await getMediaByKey(db, seo.shareImageKey) : null;
  const favicon = seo.faviconKey ? await getMediaByKey(db, seo.faviconKey) : null;
  if (seo.shareImageKey && !shareImage) errors.shareImage = 'That image is not in your media library. Choose one from it.';
  if (seo.faviconKey && !favicon) errors.favicon = 'That image is not in your media library. Choose one from it.';
  if (favicon) {
    const typeProblem = faviconTypeError(favicon.mime_type);
    if (typeProblem) errors.favicon = typeProblem;
  }
  return {
    errors,
    warnings: {
      shareImage: shareImageWarnings(shareImage && { width: shareImage.width, height: shareImage.height }),
      favicon: faviconWarnings(favicon && { width: favicon.width, height: favicon.height }),
    },
    media: { shareImage, favicon },
  };
}

const UPSERT = `INSERT INTO settings (tenant_id, key, value) VALUES (:tenant, ?1, ?2)
  ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`;

/** Same, but the value comes FROM the media row, so nothing is written for a key that is not in the library. */
const UPSERT_FROM_MEDIA = `INSERT INTO settings (tenant_id, key, value)
  SELECT :tenant, ?1, m.image_key FROM media m WHERE m.tenant_id = :tenant AND m.image_key = ?2
  ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`;

const IMAGE_KEYS = new Set(['seo_share_image', 'seo_favicon']);

/**
 * Replace the store's SEO settings in ONE batch, so a failure part-way never leaves (say) a new title format with the old
 * indexing switch. A cleared field deletes its row; defaults are stored by absence. Returns the image fields whose
 * guarded write found no media row (the file was deleted after the form was checked).
 */
export async function saveSeoSettings(db: TenantDb, seo: SeoSettings): Promise<Array<'shareImage' | 'favicon'>> {
  const rows = seoRows(seo);
  const statements: D1PreparedStatement[] = rows.map(([key, value]) =>
    value === null
      ? db.prepare('DELETE FROM settings WHERE tenant_id = :tenant AND key = ?1').bind(key)
      : IMAGE_KEYS.has(key)
        ? db.prepare(UPSERT_FROM_MEDIA).bind(key, value)
        : db.prepare(UPSERT).bind(key, value),
  );
  const results = await db.batch(statements);
  const missing: Array<'shareImage' | 'favicon'> = [];
  rows.forEach(([key, value], i) => {
    if (value !== null && IMAGE_KEYS.has(key) && (results[i].meta?.changes ?? 0) === 0) {
      missing.push(key === 'seo_share_image' ? 'shareImage' : 'favicon');
    }
  });
  return missing;
}

// ── per-item fields ────────────────────────────────────────────────────────────────────────────────────────────

export type SeoItemKind = 'product' | 'category' | 'page' | 'post';

/** The three tables are written out, never interpolated from input: tenantDb checks each statement's tables by name. */
const UPDATE_SQL: Record<SeoItemKind, string> = {
  product: `UPDATE products SET meta_title = ?2, meta_description = ?3, share_image_key = ?4
     WHERE tenant_id = :tenant AND id = ?1
       AND (?4 IS NULL OR EXISTS (SELECT 1 FROM media WHERE tenant_id = :tenant AND image_key = ?4))`,
  category: `UPDATE categories SET meta_title = ?2, meta_description = ?3, share_image_key = ?4
     WHERE tenant_id = :tenant AND id = ?1
       AND (?4 IS NULL OR EXISTS (SELECT 1 FROM media WHERE tenant_id = :tenant AND image_key = ?4))`,
  page: `UPDATE pages SET meta_title = ?2, meta_description = ?3, share_image_key = ?4
     WHERE tenant_id = :tenant AND id = ?1
       AND (?4 IS NULL OR EXISTS (SELECT 1 FROM media WHERE tenant_id = :tenant AND image_key = ?4))`,
  post: `UPDATE posts SET meta_title = ?2, meta_description = ?3, share_image_key = ?4
     WHERE tenant_id = :tenant AND id = ?1
       AND (?4 IS NULL OR EXISTS (SELECT 1 FROM media WHERE tenant_id = :tenant AND image_key = ?4))`,
};

const EXISTS_SQL: Record<SeoItemKind, string> = {
  product: 'SELECT 1 AS ok FROM products WHERE tenant_id = :tenant AND id = ?1',
  category: 'SELECT 1 AS ok FROM categories WHERE tenant_id = :tenant AND id = ?1',
  page: 'SELECT 1 AS ok FROM pages WHERE tenant_id = :tenant AND id = ?1',
  post: 'SELECT 1 AS ok FROM posts WHERE tenant_id = :tenant AND id = ?1',
};

const READ_SQL: Record<SeoItemKind, string> = {
  product: 'SELECT meta_title, meta_description, share_image_key FROM products WHERE tenant_id = :tenant AND id = ?1',
  category: 'SELECT meta_title, meta_description, share_image_key FROM categories WHERE tenant_id = :tenant AND id = ?1',
  page: 'SELECT meta_title, meta_description, share_image_key FROM pages WHERE tenant_id = :tenant AND id = ?1',
  post: 'SELECT meta_title, meta_description, share_image_key FROM posts WHERE tenant_id = :tenant AND id = ?1',
};

export type SaveItemResult = 'ok' | 'missing' | 'image';

/** Save one item's SEO fields. `id` is the item's row id, resolved from its public ID in THIS store by the caller. */
export async function saveItemSeo(db: TenantDb, kind: SeoItemKind, id: number, seo: ItemSeo): Promise<SaveItemResult> {
  const result = await db
    .prepare(UPDATE_SQL[kind])
    .bind(id, seo.metaTitle, seo.metaDescription, seo.shareImageKey === '' ? null : seo.shareImageKey)
    .run();
  if ((result.meta?.changes ?? 0) > 0) return 'ok';
  const exists = await db.prepare(EXISTS_SQL[kind]).bind(id).first();
  return exists ? 'image' : 'missing';
}

/** One item's SEO fields as stored. All empty when the item is not in THIS store. */
export async function loadItemSeo(db: TenantDb, kind: SeoItemKind, id: number): Promise<ItemSeo> {
  const row = await db
    .prepare(READ_SQL[kind])
    .bind(id)
    .first<{ meta_title: string; meta_description: string; share_image_key: string | null }>();
  return {
    metaTitle: row?.meta_title ?? '',
    metaDescription: row?.meta_description ?? '',
    shareImageKey: row?.share_image_key ?? '',
  };
}

/** The error (if any) for an item's chosen share image, before anything is written, and the warnings for it. */
export async function checkItemShareImage(
  db: TenantDb,
  imageKey: string,
): Promise<{ error: string | null; warnings: string[]; media: Media | null }> {
  if (imageKey === '') return { error: null, warnings: [], media: null };
  const media = await getMediaByKey(db, imageKey);
  if (!media) return { error: 'That image is not in your media library. Choose one from it.', warnings: [], media: null };
  return { error: null, warnings: shareImageWarnings({ width: media.width, height: media.height }), media };
}
