-- tulid M0 spike: seed for the ALPHA tenant database (binding DB_ALPHA, host alpha.localhost).
-- Different products and store name from seed-beta.sql on purpose: the isolation check looks for them.
-- Re-runnable. Run via: node tools/seed-tenants.mjs

INSERT INTO products (name, slug, description, price_cents, stock)
SELECT 'Alpha Anvil', 'alpha-anvil', 'Heavy. Sold only by the Alpha store.', 9900, 20
WHERE NOT EXISTS (SELECT 1 FROM products WHERE name = 'Alpha Anvil');

INSERT INTO products (name, slug, description, price_cents, stock)
SELECT 'Alpha Lantern', 'alpha-lantern', 'Bright. Sold only by the Alpha store.', 3400, 40
WHERE NOT EXISTS (SELECT 1 FROM products WHERE name = 'Alpha Lantern');

UPDATE products SET public_id = 'prod_' || lower(substr(hex(randomblob(10)),1,10)) WHERE public_id IS NULL;

-- Skip the first-run wizard for this tenant and give it its own name.
INSERT INTO settings (key, value) VALUES ('store_name', 'Alpha Store')
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
INSERT INTO settings (key, value) VALUES ('time_zone', 'UTC')
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
INSERT INTO settings (key, value) VALUES ('setup_complete', '1')
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;

-- tulid M2: alpha is live on Essentials, with a hero and a product grid on the home page.
INSERT INTO theme_installs (id, theme_id, theme_version, name, role, settings_json, sections_json)
SELECT 'ti_alpha_live', 'essentials', '1.0.0', 'Essentials', 'live', '{}',
  '[{"id":"s_hero","type":"hero","settings":{"heading":"Alpha Store","subheading":"Heavy things and bright lanterns.","button_label":"Shop now","button_href":"/products"}},{"id":"s_grid","type":"product-grid","settings":{"eyebrow":"Shop","heading":"Featured","limit":6}}]'
WHERE NOT EXISTS (SELECT 1 FROM theme_installs WHERE role = 'live');
