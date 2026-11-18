-- Storepier sample store ALPHA (tenant_id 'alpha', host alpha.localhost), seeded into the pooled DB_POOL.
-- Different products and store name from seed-beta.sql / seed-gamma.sql on purpose: the isolation check looks for them.
-- Every row carries tenant_id 'alpha'. Re-runnable. Run via: node tools/seed-tenants.mjs
-- (The registry rows for the tenant itself are written by that script, not here.)

INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT 'alpha', 'Alpha Anvil', 'alpha-anvil', 'Heavy. Sold only by the Alpha store.', 9900, 20
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = 'alpha' AND name = 'Alpha Anvil');

INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT 'alpha', 'Alpha Lantern', 'alpha-lantern', 'Bright. Sold only by the Alpha store.', 3400, 40
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = 'alpha' AND name = 'Alpha Lantern');

UPDATE products SET public_id = 'prod_' || lower(substr(hex(randomblob(10)),1,10)) WHERE tenant_id = 'alpha' AND public_id IS NULL;

-- Skip the first-run wizard for this tenant and give it its own name.
INSERT INTO settings (tenant_id, key, value) VALUES ('alpha', 'store_name', 'Alpha Store')
  ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value;
INSERT INTO settings (tenant_id, key, value) VALUES ('alpha', 'time_zone', 'UTC')
  ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value;
INSERT INTO settings (tenant_id, key, value) VALUES ('alpha', 'setup_complete', '1')
  ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value;

-- tulid M2: alpha is live on Essentials, with a hero and a product grid on the home page.
INSERT INTO theme_installs (tenant_id, id, theme_id, theme_version, name, role, settings_json, sections_json)
SELECT 'alpha', 'ti_alpha_live', 'essentials', '1.0.0', 'Essentials', 'live', '{}',
  '[{"id":"s_hero","type":"hero","settings":{"heading":"Alpha Store","subheading":"Heavy things and bright lanterns.","button_label":"Shop now","button_href":"/products"}},{"id":"s_grid","type":"product-grid","settings":{"eyebrow":"Shop","heading":"Featured","limit":6}}]'
WHERE NOT EXISTS (SELECT 1 FROM theme_installs WHERE tenant_id = 'alpha' AND role = 'live');
