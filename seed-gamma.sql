-- Storepier sample store GAMMA (tenant_id 'gamma', host gamma.localhost), seeded into the pooled DB_POOL.
-- Local fixture data only: it also skips the first-run wizard. Products and store name differ from every other store on purpose.
-- Every row carries tenant_id 'gamma'. Re-runnable. Run via: node tools/seed-tenants.mjs
-- (The registry rows for the tenant itself are written by that script, not here.)

INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT 'gamma', 'Gamma Gizmo', 'gamma-gizmo', 'Clever. Sold only by the Gamma store.', 4200, 25
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = 'gamma' AND name = 'Gamma Gizmo');

INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT 'gamma', 'Gamma Sprocket', 'gamma-sprocket', 'Toothy. Sold only by the Gamma store.', 1500, 80
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = 'gamma' AND name = 'Gamma Sprocket');

UPDATE products SET public_id = 'prod_' || lower(substr(hex(randomblob(10)),1,10)) WHERE tenant_id = 'gamma' AND public_id IS NULL;

INSERT INTO settings (tenant_id, key, value) VALUES ('gamma', 'store_name', 'Gamma Store')
  ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value;
INSERT INTO settings (tenant_id, key, value) VALUES ('gamma', 'time_zone', 'UTC')
  ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value;
INSERT INTO settings (tenant_id, key, value) VALUES ('gamma', 'setup_complete', '1')
  ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value;

-- tulid M2: gamma is live on Essentials with NO sections, so its home page stays the catalog (the fallback path).
INSERT INTO theme_installs (tenant_id, id, theme_id, theme_version, name, role, settings_json, sections_json)
SELECT 'gamma', 'ti_gamma_live', 'essentials', '1.0.0', 'Essentials', 'live', '{}', '[]'
WHERE NOT EXISTS (SELECT 1 FROM theme_installs WHERE tenant_id = 'gamma' AND role = 'live');
