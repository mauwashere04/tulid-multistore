-- tulid M0 spike: seed for the BETA tenant database (binding DB_BETA, host beta.localhost).
-- Different products and store name from seed-alpha.sql on purpose: the isolation check looks for them.
-- Re-runnable. Run via: node tools/seed-tenants.mjs

INSERT INTO products (name, slug, description, price_cents, stock)
SELECT 'Beta Bell', 'beta-bell', 'Rings. Sold only by the Beta store.', 1800, 60
WHERE NOT EXISTS (SELECT 1 FROM products WHERE name = 'Beta Bell');

INSERT INTO products (name, slug, description, price_cents, stock)
SELECT 'Beta Kettle', 'beta-kettle', 'Whistles. Sold only by the Beta store.', 5400, 30
WHERE NOT EXISTS (SELECT 1 FROM products WHERE name = 'Beta Kettle');

INSERT INTO products (name, slug, description, price_cents, stock)
SELECT 'Beta Compass', 'beta-compass', 'Points north. Sold only by the Beta store.', 2600, 15
WHERE NOT EXISTS (SELECT 1 FROM products WHERE name = 'Beta Compass');

UPDATE products SET public_id = 'prod_' || lower(substr(hex(randomblob(10)),1,10)) WHERE public_id IS NULL;

-- Skip the first-run wizard for this tenant and give it its own name.
INSERT INTO settings (key, value) VALUES ('store_name', 'Beta Store')
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
INSERT INTO settings (key, value) VALUES ('time_zone', 'UTC')
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
INSERT INTO settings (key, value) VALUES ('setup_complete', '1')
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;

-- tulid M2: beta is live on the Essentials Fork (green palette, humanist and slab fonts), with a hero, a product grid
-- and a text block on the home page.
INSERT INTO theme_installs (id, theme_id, theme_version, name, role, settings_json, sections_json)
SELECT 'ti_beta_live', 'essentials-fork', '1.0.0', 'Essentials Fork', 'live', '{}',
  '[{"id":"s_hero","type":"hero","settings":{"heading":"Beta Store","subheading":"Bells, kettles and a few surprises.","button_label":"Browse the shop","button_href":"/products"}},{"id":"s_grid","type":"product-grid","settings":{"eyebrow":"New in","heading":"Fresh from the workshop","limit":6}},{"id":"s_text","type":"rich-text","settings":{"heading":"About Beta","body":"We make small things well."}}]'
WHERE NOT EXISTS (SELECT 1 FROM theme_installs WHERE role = 'live');
