import type { TenantDb } from '../tenant/tenantDb.ts';
import { findMediaByKeys, postMediaClaimStatements } from '../media/db.ts';
import { extractMediaKeys } from '../pages/markdown.ts';
import type { Post } from './db.ts';
import { toDbTime, type PostStatus } from './validation.ts';

export interface PostSaveResult {
  /** Keys the body references that are not in the media library. */
  unresolved: string[];
  /** True when a requested publish was refused because media was missing. */
  publishRefused: boolean;
  /** The status actually stored. */
  status: PostStatus;
}

/**
 * Persist a post and rebuild its media claims, atomically (the post twin of savePageBody).
 *
 * The text is always saved. What missing media blocks is a DRAFT going live with images that would render broken; an
 * already-published post stays published (silently unpublishing a live post over one missing image is worse than the
 * broken image the admin is warned about). Claims and the publish decision go in ONE batch, and the UPDATE decides
 * `status` from a COUNT of the rows the same transaction just claimed, so a claim that lost to a concurrent media delete
 * refuses the draft-to-live transition.
 *
 * Publishing with no date stamps `now`, so "Save and publish" means published now. A date typed in the future keeps the
 * post scheduled: status is `published` but the storefront hides it until the date passes.
 *
 * The cover image is written only while its key is still in THIS store's library (guarded in the same statement), so a
 * file deleted between the form and the save never leaves a dangling cover.
 */
export async function savePost(
  db: TenantDb,
  existing: Post,
  fields: {
    title: string;
    slug: string;
    excerpt: string;
    /** '' = no cover. */
    coverImageKey: string;
    /** The text of the post's sections (sectionsMarkdown); scanned for media. */
    text: string;
    /** The post's sections, serialized (serializeSections). */
    sections_json: string;
    status: PostStatus;
    /** UTC stored form, or null for "none given". */
    publishedAt: string | null;
  },
  options: { baseUrl?: string; now?: Date } = {},
): Promise<PostSaveResult> {
  const now = options.now ?? new Date();
  const referenced = extractMediaKeys(fields.text, { baseUrl: options.baseUrl });
  const resolved = await findMediaByKeys(db, referenced);
  const resolvedKeys = new Set(resolved.map((m) => m.image_key));
  const unresolved = referenced.filter((key) => !resolvedKeys.has(key));

  const wantsPublish = fields.status === 'published';
  const blockedStatus: PostStatus = wantsPublish ? existing.status : 'draft';
  const okStatus: PostStatus = unresolved.length === 0 ? fields.status : blockedStatus;
  // A published post always has a date. An author-typed date wins. With the box cleared, a post that is already published
  // keeps the date it had (clearing it must not move a live post to the top of the blog); a draft going live gets now.
  const keptDate = existing.status === 'published' ? existing.published_at : null;
  const publishedAt = fields.publishedAt ?? (wantsPublish ? (keptDate ?? toDbTime(now)) : null);

  await db.batch([
    ...postMediaClaimStatements(
      db,
      existing.id,
      resolved.map((m) => m.id),
    ),
    db
      .prepare(
        `UPDATE posts
            SET title = ?2,
                slug = ?3,
                excerpt = ?4,
                cover_image_key = CASE
                  WHEN ?5 IS NULL OR EXISTS (SELECT 1 FROM media WHERE tenant_id = :tenant AND image_key = ?5)
                  THEN ?5 ELSE cover_image_key END,
                sections_json = ?6,
                published_at = ?7,
                status = CASE
                  WHEN (SELECT COUNT(*) FROM post_media WHERE tenant_id = :tenant AND post_id = ?1) = ?8
                  THEN ?9 ELSE ?10 END,
                updated_at = datetime('now')
          WHERE tenant_id = :tenant AND id = ?1`,
      )
      .bind(
        existing.id,
        fields.title,
        fields.slug,
        fields.excerpt,
        fields.coverImageKey === '' ? null : fields.coverImageKey,
        fields.sections_json,
        publishedAt,
        resolved.length,
        okStatus,
        blockedStatus,
      ),
  ]);

  // Read back what the transaction actually stored rather than assuming.
  const saved = await db
    .prepare('SELECT status FROM posts WHERE tenant_id = :tenant AND id = ?')
    .bind(existing.id)
    .first<{ status: PostStatus }>();
  const status = saved?.status ?? blockedStatus;

  return { unresolved, publishRefused: wantsPublish && status !== 'published', status };
}

/** Admin-facing summary of what happened, or '' when everything resolved. */
export function postSaveWarning(result: PostSaveResult): string {
  if (result.unresolved.length === 0 && !result.publishRefused) return '';
  const count = Math.max(result.unresolved.length, 1);
  const images = `${count} image${count === 1 ? '' : 's'}`;
  const is = count === 1 ? 'is' : 'are';
  if (result.publishRefused) {
    return `Changes saved, but this post was not published because ${images} ${is} missing from the media library.`;
  }
  if (result.status === 'published') {
    return `Changes saved and live, but ${images} ${is} missing from the media library and will render broken.`;
  }
  return `Draft saved, but ${images} ${is} missing from the media library.`;
}
