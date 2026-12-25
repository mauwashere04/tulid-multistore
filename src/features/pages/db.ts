import type { TenantDb } from '../tenant/tenantDb.ts';
import { withPublicId } from '../ids/publicId.ts';

export interface Page {
  id: number;
  title: string;
  slug: string;
  /**
   * The page's text as Markdown, kept in step with the sections on every save (features/pages/sections.ts). Read it for
   * excerpts and media usage; render and edit the page through `sections_json`.
   */
  body_markdown: string;
  /** The page's sections as JSON (migration 0009). '' = never saved as sections; read it with pageSections(). */
  sections_json?: string;
  published: number;
  /** Layout preset key; see features/pages/layouts.ts. */
  layout: string;
  public_id: string | null;
  created_at: string;
  updated_at: string;
  /** Per-item SEO (migration 0006). Optional in the type so fixtures that predate it still build. */
  meta_title?: string;
  meta_description?: string;
  share_image_key?: string | null;
}

export interface PageLink {
  title: string;
  slug: string;
}

/**
 * Footer cap. The footer is a flat list with no ordering model, so a store with
 * hundreds of pages would otherwise render hundreds of links AND pull them on
 * every storefront document. First 50 by title is a bound, not a feature.
 */
export const MAX_FOOTER_PAGE_LINKS = 50;

/** Deterministic footer order; matches the pages_published_title NOCASE index. */
export const PUBLISHED_PAGE_LINKS_SQL = `SELECT title, slug FROM pages
   WHERE tenant_id = :tenant AND published = 1
   ORDER BY title COLLATE NOCASE, id
   LIMIT ${MAX_FOOTER_PAGE_LINKS}`;

export async function getPage(db: TenantDb, id: number): Promise<Page | null> {
  return db.prepare('SELECT * FROM pages WHERE tenant_id = :tenant AND id = ?').bind(id).first<Page>();
}

/** Page by its prefixed public ID (boundary resolution; null if missing). */
export async function getPageByPublicId(db: TenantDb, publicId: string): Promise<Page | null> {
  return db
    .prepare('SELECT * FROM pages WHERE tenant_id = :tenant AND public_id = ?')
    .bind(publicId)
    .first<Page>();
}

/** A page by slug, published or not. Only for the signed-in admin's draft preview. */
export async function getPageBySlug(db: TenantDb, slug: string): Promise<Page | null> {
  return db.prepare('SELECT * FROM pages WHERE tenant_id = :tenant AND slug = ?').bind(slug).first<Page>();
}

export async function getPublishedPageBySlug(
  db: TenantDb,
  slug: string,
): Promise<Page | null> {
  return db
    .prepare('SELECT * FROM pages WHERE tenant_id = :tenant AND slug = ? AND published = 1')
    .bind(slug)
    .first<Page>();
}

/** Admin listing: drafts included, newest activity first. */
export async function listPages(db: TenantDb): Promise<Page[]> {
  const { results } = await db
    .prepare('SELECT * FROM pages WHERE tenant_id = :tenant ORDER BY updated_at DESC, id DESC')
    .all<Page>();
  return results ?? [];
}

/** How many pages the store has (drafts included), for the paged admin list. */
export async function countPages(db: TenantDb): Promise<number> {
  const row = await db.prepare('SELECT COUNT(*) AS n FROM pages WHERE tenant_id = :tenant').first<{ n: number }>();
  return row?.n ?? 0;
}

/** One page of the admin list, newest activity first (same order as listPages). */
export async function listPagesPage(db: TenantDb, limit: number, offset: number): Promise<Page[]> {
  const { results } = await db
    .prepare('SELECT * FROM pages WHERE tenant_id = :tenant ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?')
    .bind(limit, offset)
    .all<Page>();
  return results ?? [];
}

export async function listPublishedPageLinks(db: TenantDb): Promise<PageLink[]> {
  const { results } = await db.prepare(PUBLISHED_PAGE_LINKS_SQL).all<PageLink>();
  return results ?? [];
}

/** Every published page, for the sitemap and llms.txt (no footer cap). */
export async function listPublishedPages(db: TenantDb): Promise<PageLink[]> {
  const { results } = await db
    .prepare(
      'SELECT title, slug FROM pages WHERE tenant_id = :tenant AND published = 1 ORDER BY title COLLATE NOCASE, id',
    )
    .all<PageLink>();
  return results ?? [];
}

/**
 * Published pages as {id, title} for admin pickers. Ids rather than slugs
 * because a setting that points at a page must survive it being renamed.
 */
export async function listPublishedPageOptions(
  db: TenantDb,
): Promise<Array<{ id: number; public_id: string | null; title: string }>> {
  const { results } = await db
    .prepare(
      'SELECT id, public_id, title FROM pages WHERE tenant_id = :tenant AND published = 1 ORDER BY title COLLATE NOCASE, id',
    )
    .all<{ id: number; public_id: string | null; title: string }>();
  return results ?? [];
}

/** New pages start unpublished: media can only be attached once an id exists. */
export async function createDraft(
  db: TenantDb,
  title: string,
  slug: string,
): Promise<number> {
  return withPublicId('page', async (publicId) => {
    const row = await db
      .prepare(
        'INSERT INTO pages (tenant_id, title, slug, published, public_id) VALUES (:tenant, ?, ?, 0, ?) RETURNING id',
      )
      .bind(title, slug, publicId)
      .first<{ id: number }>();
    if (!row) throw new Error('page insert returned no row');
    return row.id;
  });
}

export async function updatePage(
  db: TenantDb,
  id: number,
  fields: {
    title: string;
    slug: string;
    body_markdown: string;
    published: number;
    layout: string;
  },
): Promise<void> {
  // updated_at is application-maintained — the column default only covers
  // insert, so without this the admin's "Updated" would stay at creation time.
  await db
    .prepare(
      `UPDATE pages
          SET title = ?, slug = ?, body_markdown = ?, published = ?, layout = ?,
              updated_at = datetime('now')
        WHERE tenant_id = :tenant AND id = ?`,
    )
    .bind(
      fields.title,
      fields.slug,
      fields.body_markdown,
      fields.published,
      fields.layout,
      id,
    )
    .run();
}

/**
 * Delete a page and its media associations. The media itself is untouched —
 * those files may be used elsewhere, and only the media library deletes objects.
 */
export async function deletePage(db: TenantDb, id: number): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM page_media WHERE tenant_id = :tenant AND page_id = ?').bind(id),
    db.prepare('DELETE FROM pages WHERE tenant_id = :tenant AND id = ?').bind(id),
  ]);
}
