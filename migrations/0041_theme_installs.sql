-- 0041: per-store theme installs (tulid M2).
--
-- Which theme a store uses, its settings (colours, fonts, logo, radius) and the order and content of its home-page
-- sections are DATA in the store's own database, so changing them needs no deploy. The theme CODE (templates, CSS) is
-- compiled into the one Worker; a row here only names which compiled theme to use and how to configure it.
--
--   role 'live'  : what customers see. The middleware reads this row in the same D1 batch as settings and menus.
--   role 'draft' : a working copy, shown only to a signed-in admin who asks for it with ?preview_install=<id>.
--
-- Publishing flips roles in ONE UPDATE (draft becomes live, the old live row becomes a draft that can be republished
-- to roll back) and bumps updated_at, which is the cache key for the per-isolate copy and for downstream caches.
-- There is deliberately no UNIQUE index on role: a swap of two rows in one statement would trip it mid-statement.
--
-- Additive only: nothing here alters or drops an existing table.

CREATE TABLE IF NOT EXISTS theme_installs (
  id            TEXT PRIMARY KEY,
  theme_id      TEXT NOT NULL,
  theme_version TEXT NOT NULL,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('live', 'draft')),
  -- JSON object: setting id -> value, validated against the theme's settings_schema when it is used.
  settings_json TEXT NOT NULL DEFAULT '{}',
  -- JSON array: [{ "id": "...", "type": "hero", "settings": { ... } }, ...] in display order. Empty = the legacy
  -- catalog home page.
  sections_json TEXT NOT NULL DEFAULT '[]',
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_theme_installs_role ON theme_installs (role, updated_at);
