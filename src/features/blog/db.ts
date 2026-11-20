import type { TenantDb } from '../tenant/tenantDb.ts';
import { withPublicId } from '../ids/publicId.ts';
import { NEW_POST_SECTIONS, serializeSections } from './sections.ts';
import { toDbTime, type PostStatus } from './validation.ts';

/**
 * Data access for the per-store blog. Every statement names its store with `:tenant` (tenantDb refuses one that does not),
 * so another store's posts can be neither read nor changed from here.
 *
 * A post is PUBLIC only when it is published AND its date has passed. That one rule (LIVE below) is the only place the
 * storefront list, the post page and the sitemap decide visibility, so a draft or a scheduled post cannot leak through one
 * of them while being hidden from another.
 */

export interface Post {
  id: number;
  public_id: string | null;
  title: string;
  slug: string;
  excerpt: string;
  cover_image_key: string | null;
  sections_json: string;
  meta_title: string;
  meta_description: string;
  share_image_key: string | null;
  status: PostStatus;
  /** UTC 'YYYY-MM-DD HH:MM:SS' or null. */
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

/** The fields the /blog list needs. `fallback_sections` is only filled when the post has no excerpt of its own. */
export interface PostSummary {
  title: string;
  slug: string;
  excerpt: string;
  cover_image_key: string | null;
  published_at: string;
  fallback_sections: string;
}

/** Posts per page on /blog. */
export const POSTS_PER_PAGE = 12;

/** Is this post visible to the public at `now`? The SQL below says the same thing; this is for rows already loaded. */
export function isLive(post: Pick<Post, 'status' | 'published_at'>, now: Date = new Date()): boolean {
  return post.status === 'published' && !!post.published_at && post.published_at <= toDbTime(now);
}

const LIVE = `status = 'published' AND published_at IS NOT NULL AND published_at <= ?`;

/**
 * "Does this store have at least one public post?" as one cheap statement (an index probe, no rows read). The middleware
 * puts it in the same batch as settings, menus and the theme, so the answer costs no extra round trip; bind the current
 * time (toDbTime) as the only parameter. It decides whether the header shows the built-in Blog link.
 */
export const HAS_PUBLIC_POST_SQL = `SELECT EXISTS(
  SELECT 1 FROM posts WHERE tenant_id = :tenant AND ${LIVE}
) AS has_posts`;

/** The same question for code that has a TenantDb in hand (tests, and anything outside the middleware batch). */
export async function hasPublicPosts(db: TenantDb, now: Date = new Date()): Promise<boolean> {
  const row = await db.prepare(HAS_PUBLIC_POST_SQL).bind(toDbTime(now)).first<{ has_posts: number }>();
  return row?.has_posts === 1;
}

export async function getPost(db: TenantDb, id: number): Promise<Post | null> {
  return db.prepare('SELECT * FROM posts WHERE tenant_id = :tenant AND id = ?').bind(id).first<Post>();
}

/** Post by its prefixed public ID (boundary resolution; null if missing). */
export async function getPostByPublicId(db: TenantDb, publicId: string): Promise<Post | null> {
  return db.prepare('SELECT * FROM posts WHERE tenant_id = :tenant AND public_id = ?').bind(publicId).first<Post>();
}

/** A post by slug, live or not. Only for the signed-in admin's preview and for slug checks. */
export async function getPostBySlug(db: TenantDb, slug: string): Promise<Post | null> {
  return db.prepare('SELECT * FROM posts WHERE tenant_id = :tenant AND slug = ?').bind(slug).first<Post>();
}

/** A public post: published and already dated. A draft and a future-dated post are null, exactly like a missing slug. */
export async function getPublishedPostBySlug(db: TenantDb, slug: string, now: Date = new Date()): Promise<Post | null> {
  return db
    .prepare(`SELECT * FROM posts WHERE tenant_id = :tenant AND slug = ? AND ${LIVE}`)
    .bind(slug, toDbTime(now))
    .first<Post>();
}

/**
 * The post a /blog/<slug> request should show, or null (a 404).
 *
 * Everyone gets the public post. A signed-in admin previewing (`previewId` = the post_ id the middleware already checked
 * against the admin session) additionally sees THEIR post while it is a draft or scheduled, but only when the slug
 * belongs to that exact post: a preview id for post A never reveals post B.
 */
export async function findPostForRequest(
  db: TenantDb,
  slug: string,
  options: { previewId?: string; now?: Date } = {},
): Promise<Post | null> {
  if (options.previewId) {
    const candidate = await getPostBySlug(db, slug);
    if (candidate && candidate.public_id === options.previewId) return candidate;
  }
  return getPublishedPostBySlug(db, slug, options.now);
}

/** One page of public posts, newest first (published_at, then id so equal dates keep a stable order). */
export async function listPublishedPosts(
  db: TenantDb,
  page: number,
  options: { perPage?: number; now?: Date } = {},
): Promise<PostSummary[]> {
  const perPage = options.perPage ?? POSTS_PER_PAGE;
  const offset = (Math.max(1, page) - 1) * perPage;
  const { results } = await db
    .prepare(
      `SELECT title, slug, excerpt, cover_image_key, published_at,
              CASE WHEN excerpt = '' THEN sections_json ELSE '' END AS fallback_sections
         FROM posts
        WHERE tenant_id = :tenant AND ${LIVE}
        ORDER BY published_at DESC, id DESC
        LIMIT ? OFFSET ?`,
    )
    .bind(toDbTime(options.now ?? new Date()), perPage, offset)
    .all<PostSummary>();
  return results ?? [];
}

export async function countPublishedPosts(db: TenantDb, now: Date = new Date()): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM posts WHERE tenant_id = :tenant AND ${LIVE}`)
    .bind(toDbTime(now))
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** Every public post's slug and date, newest first, for the sitemap (no paging). */
export async function listPublishedPostLinks(
  db: TenantDb,
  now: Date = new Date(),
): Promise<Array<{ slug: string; published_at: string }>> {
  const { results } = await db
    .prepare(
      `SELECT slug, published_at FROM posts WHERE tenant_id = :tenant AND ${LIVE} ORDER BY published_at DESC, id DESC`,
    )
    .bind(toDbTime(now))
    .all<{ slug: string; published_at: string }>();
  return results ?? [];
}

/** Admin listing: drafts and scheduled posts included, newest activity first. `search` matches title or slug. */
export async function listPosts(db: TenantDb, options: { search?: string; limit?: number } = {}): Promise<Post[]> {
  const search = (options.search ?? '').trim().slice(0, 100);
  const limit = Math.min(Math.max(options.limit ?? 200, 1), 500);
  if (search === '') {
    const { results } = await db
      .prepare('SELECT * FROM posts WHERE tenant_id = :tenant ORDER BY updated_at DESC, id DESC LIMIT ?')
      .bind(limit)
      .all<Post>();
    return results ?? [];
  }
  // LIKE wildcards in what was typed are escaped, so "50%" searches for "50%".
  const like = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const { results } = await db
    .prepare(
      `SELECT * FROM posts
        WHERE tenant_id = :tenant AND (title LIKE ?1 ESCAPE '\\' OR slug LIKE ?1 ESCAPE '\\')
        ORDER BY updated_at DESC, id DESC LIMIT ?2`,
    )
    .bind(like, limit)
    .all<Post>();
  return results ?? [];
}

/** New posts start as unpublished drafts with one empty text block. */
export async function createDraftPost(db: TenantDb, title: string, slug: string): Promise<number> {
  return withPublicId('post', async (publicId) => {
    const row = await db
      .prepare(
        `INSERT INTO posts (tenant_id, title, slug, sections_json, status, public_id)
         VALUES (:tenant, ?, ?, ?, 'draft', ?) RETURNING id`,
      )
      .bind(title, slug, serializeSections(NEW_POST_SECTIONS), publicId)
      .first<{ id: number }>();
    if (!row) throw new Error('post insert returned no row');
    return row.id;
  });
}

/** Delete a post and its media claims. The media files themselves stay in the library. */
export async function deletePost(db: TenantDb, id: number): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM post_media WHERE tenant_id = :tenant AND post_id = ?').bind(id),
    db.prepare('DELETE FROM posts WHERE tenant_id = :tenant AND id = ?').bind(id),
  ]);
}
