-- Sample catalog for ONE store of the pooled database (two products, public ids). Not run by migrations.
-- Re-runnable: each insert is a no-op if that store already has a product with that name.
--
-- Every statement names its store with the `:tenant` token, which tools/tenant-sql.mjs (and tenantDb() inside the Worker)
-- swaps for the store's id. It is NOT a bind parameter, so `wrangler d1 execute --file` cannot run this file directly:
--   node tools/tenant-sql.mjs <store> --file seed.sql
-- (The three sample stores get their own data from seed-<store>.sql via `npm run db:seed`; this file is the small
-- generic catalog the integration gate and the storefront-states fixture build on.)

INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Sample Tee', 'sample-tee', 'A comfy cotton t-shirt.', 2500, 100
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND name = 'Sample Tee');

INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Sample Mug', 'sample-mug', 'Holds hot and cold beverages.', 1200, 50
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND name = 'Sample Mug');

-- Fixture normalization: give every seeded row a valid public_id so the
-- public serializers (which refuse to emit rows without one) work out of the
-- box. Hex chars are a subset of the Crockford base32 alphabet, so
-- 10 hex chars is a valid token. Real production data is backfilled by
-- scripts/backfill-public-ids.mjs with the Web Crypto generator instead.
UPDATE products         SET public_id = 'prod_' || lower(substr(hex(randomblob(10)),1,10)) WHERE tenant_id = :tenant AND public_id IS NULL;
UPDATE product_variants SET public_id = 'var_'  || lower(substr(hex(randomblob(10)),1,10)) WHERE tenant_id = :tenant AND public_id IS NULL;
UPDATE product_extras   SET public_id = 'xtra_' || lower(substr(hex(randomblob(10)),1,10)) WHERE tenant_id = :tenant AND public_id IS NULL;
UPDATE categories       SET public_id = 'cat_'  || lower(substr(hex(randomblob(10)),1,10)) WHERE tenant_id = :tenant AND public_id IS NULL;
UPDATE pages            SET public_id = 'page_' || lower(substr(hex(randomblob(10)),1,10)) WHERE tenant_id = :tenant AND public_id IS NULL;
UPDATE media            SET public_id = 'med_'  || lower(substr(hex(randomblob(10)),1,10)) WHERE tenant_id = :tenant AND public_id IS NULL;
UPDATE product_images   SET public_id = 'pimg_' || lower(substr(hex(randomblob(10)),1,10)) WHERE tenant_id = :tenant AND public_id IS NULL;
UPDATE menu_items       SET public_id = 'nav_'  || lower(substr(hex(randomblob(10)),1,10)) WHERE tenant_id = :tenant AND public_id IS NULL;
