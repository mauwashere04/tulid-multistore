-- Storepier pooled database (binding DB_POOL), migration 7: a category's image and description (Admin -> a category).
--
-- Four fields on the categories table. Every row already carries tenant_id, so the columns inherit the existing tenant
-- scoping and are deleted with the row:
--   image_key     a media library key (media.image_key). NULL = no image. Recorded as USAGE: the media delete guard
--                 refuses while a category holds the key (src/features/media/db.ts).
--   image_alt     the image's alt text. '' = use the category's name (src/features/categories/content.ts).
--   description   sanitized HTML limited to paragraphs, bold, italic, links and bullet lists. '' = none. It is cleaned on the
--                 server before it is stored AND again before it is shown, so a row written some other way is still safe.
--   show_banner   1 = show the image as a banner at the top of the category page, 0 = keep it for tiles and sharing only.
--                 Default 1, so an image the owner adds shows without a second step.
-- The limits (125 characters of alt text, 2000 of description) are enforced in src/features/categories/content.ts, not in
-- SQL, so they can change without a migration. The category's search fields (meta_title, meta_description,
-- share_image_key) came with migration 6 and are not repeated here.

ALTER TABLE categories ADD COLUMN image_key TEXT;
ALTER TABLE categories ADD COLUMN image_alt TEXT NOT NULL DEFAULT '';
ALTER TABLE categories ADD COLUMN description TEXT NOT NULL DEFAULT '';
ALTER TABLE categories ADD COLUMN show_banner INTEGER NOT NULL DEFAULT 1;
