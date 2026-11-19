-- Storepier pooled database (binding DB_POOL), migration 6: per-item SEO fields (Admin -> a product, category or page).
--
-- Three optional fields on each of the three storefront item tables. Every row already carries tenant_id, so the
-- columns inherit the existing tenant scoping (and are deleted with the row, so nothing is left behind):
--   meta_title        the <title> for this item, used exactly as typed. '' = use the item's name in the store's title format.
--   meta_description  the meta description. '' = the first 160 characters of the item's own text.
--   share_image_key   a media library key (media.image_key) for og:image / twitter:image. NULL = the item's main image,
--                     then the store's default share image.
-- share_image_key is recorded as USAGE: the media delete guard refuses while any of these rows holds the key
-- (src/features/media/db.ts). Length limits (70 / 160) are enforced in src/features/seo/seo.ts, not in SQL, so they can
-- change without a migration.
--
-- The store-level settings (home title and description, title format, default share image, favicon, indexing on/off)
-- live in the existing per-store `settings` key/value table and need no migration.

ALTER TABLE products ADD COLUMN meta_title TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN meta_description TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN share_image_key TEXT;

ALTER TABLE categories ADD COLUMN meta_title TEXT NOT NULL DEFAULT '';
ALTER TABLE categories ADD COLUMN meta_description TEXT NOT NULL DEFAULT '';
ALTER TABLE categories ADD COLUMN share_image_key TEXT;

ALTER TABLE pages ADD COLUMN meta_title TEXT NOT NULL DEFAULT '';
ALTER TABLE pages ADD COLUMN meta_description TEXT NOT NULL DEFAULT '';
ALTER TABLE pages ADD COLUMN share_image_key TEXT;
