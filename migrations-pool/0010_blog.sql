-- Storepier pooled database (binding DB_POOL), migration 10: a blog per store (Customization 8).
--
-- posts       one row per blog post. Tenant scoped like pages: tenant_id first in every key, and the slug is unique PER STORE
--             (two stores may both have /blog/hello). The body is the same section list a content page uses
--             (sections_json, see src/features/pages/sections.ts), so the post editor is the page editor.
--   slug             the post's address, /blog/<slug>
--   excerpt          the short text shown in the /blog list; '' = the first words of the post's own text
--   cover_image_key  a media library key (media.image_key) or NULL. Recorded as USAGE: the media delete guard refuses
--                    while a post holds it (src/features/media/db.ts deleteMediaRecord)
--   sections_json    the post body: a JSON array of { id, type, settings }
--   meta_title / meta_description / share_image_key
--                    per-item SEO, the same three fields products, categories and pages have (migration 0006)
--   status           'draft' or 'published'. A post is PUBLIC only when it is published AND published_at has passed, so a
--                    future date schedules it and a draft is never shown
--   published_at     UTC, 'YYYY-MM-DD HH:MM:SS' (the format SQLite's datetime() writes, so values compare as text). NULL
--                    until the post is first published or given a date
--
-- post_media   the images a post's text embeds, as page_media does for pages: the media delete guard reads it, so a file
--              a post shows cannot be deleted from under it.
--
-- Additive only: two new tables and their indexes, nothing existing is touched.

CREATE TABLE posts (
  tenant_id        TEXT    NOT NULL,
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  public_id        TEXT,
  title            TEXT    NOT NULL,
  slug             TEXT    NOT NULL,
  excerpt          TEXT    NOT NULL DEFAULT '',
  cover_image_key  TEXT,
  sections_json    TEXT    NOT NULL DEFAULT '[]',
  meta_title       TEXT    NOT NULL DEFAULT '',
  meta_description TEXT    NOT NULL DEFAULT '',
  share_image_key  TEXT,
  status           TEXT    NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  published_at     TEXT,
  created_at       TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at       TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX idx_posts_slug ON posts (tenant_id, slug);
CREATE UNIQUE INDEX idx_posts_public_id ON posts (tenant_id, public_id) WHERE public_id IS NOT NULL;
-- The public list and the sitemap: published posts, newest first.
CREATE INDEX idx_posts_status_published ON posts (tenant_id, status, published_at);

CREATE TABLE post_media (
  tenant_id TEXT    NOT NULL,
  post_id   INTEGER NOT NULL REFERENCES posts(id),
  media_id  INTEGER NOT NULL REFERENCES media(id),
  PRIMARY KEY (tenant_id, post_id, media_id)
);
CREATE INDEX post_media_media ON post_media (tenant_id, media_id, post_id);
