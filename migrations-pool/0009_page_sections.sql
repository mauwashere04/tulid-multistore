-- Storepier pooled database (binding DB_POOL), migration 9: content pages are built from sections (Customization 7).
--
-- A page's content is now the same ordered section list the home page uses (theme_installs.sections_json): a JSON array of
-- { id, type, settings }. It lives on the pages row, so it inherits the table's tenant_id scoping and goes with the row
-- when the page is deleted. No new table, so nothing new for features/tenant/tables.ts.
--
--   sections_json  '' = never edited as sections: the storefront and the editor then read body_markdown (see
--                  src/features/pages/sections.ts). Written by the page editor from now on.
--
-- body_markdown is KEPT. The editor writes the text of the page's rich-text sections back to it, so the SEO excerpt,
-- the media-usage scan and a rollback to the previous release all still have the page's text.
--
-- The backfill wraps every existing page's Markdown in ONE rich-text section, so no store loses content and a live page
-- renders the same HTML until it is edited. An empty body becomes an empty section list. json_object() does the JSON
-- escaping, so quotes, newlines and unicode in a body survive. The statement only touches rows that have no sections yet,
-- so running it again changes nothing.

ALTER TABLE pages ADD COLUMN sections_json TEXT NOT NULL DEFAULT '';

UPDATE pages
   SET sections_json = CASE
         WHEN body_markdown = '' THEN '[]'
         ELSE json_array(json_object(
           'id', 's_body',
           'type', 'rich-text',
           'settings', json_object('heading', '', 'body', body_markdown)
         ))
       END
 WHERE sections_json = '';
