#!/usr/bin/env bash
set -euo pipefail

# Seeds a BROWSABLE local store with every storefront state.
#
# The equivalence gate already builds these shapes, but in a throwaway database
# nobody can open. Customizing a template you cannot see most of the branches of
# is the problem this solves: without it, a developer editing ProductDetail has
# no variants, no extras, no gallery, and no low-stock product to look at —
# which is exactly the situation on the live demo today.
#
# Storepier: the shapes go into ONE store of the local pooled database (DB_POOL),
# a store of its own so the sample stores (alpha, beta, gamma) are not disturbed.
# It answers on its own hostname, <store>.localhost.
#
# Usage:
#   bash scripts/seed-storefront-states.sh [scenario] [--store <id>]
#
#   --store <id>   which store to seed (default: states). Created if it does not exist.
#
# Scenarios set store-wide state that cannot coexist in one render:
#   default        cart and buy-now on, demo rail available
#   cart-off       browse-only catalog
#   buy-now-off    cart only, no instant purchase
#   no-payment     no rail can take money, so buy-now disappears entirely
#
# Re-runnable. The SQL fixture guards its own inserts, and each scenario resets
# the settings it owns before applying its own.

scenario="default"
store="states"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --store) store="${2:-}"; shift 2 ;;
    default|cart-off|buy-now-off|no-payment) scenario="$1"; shift ;;
    *)
      echo "Unknown argument: $1" >&2
      echo "Use: [default|cart-off|buy-now-off|no-payment] [--store <id>]" >&2
      exit 1
      ;;
  esac
done
[[ "$store" =~ ^[a-z0-9][a-z0-9-]{2,39}$ ]] || { echo "--store must be 3-40 characters of a-z, 0-9 and '-'." >&2; exit 1; }

host="$store.localhost"
tsql() { node tools/tenant-sql.mjs "$store" "$@" >/dev/null; }

echo "Applying migrations…"
node tools/seed-tenants.mjs --migrate-only >/dev/null

echo "Registering the store '$store' ($host)…"
tsql --command "INSERT OR IGNORE INTO tenants (id, slug, name, canonical_origin) VALUES (:tenant, :tenant, 'Storefront States', 'http://$host:8787'); INSERT OR IGNORE INTO tenant_hostnames (hostname, tenant_id, is_primary) VALUES ('$host', :tenant, 1);"

echo "Seeding base catalog…"
tsql --file ./seed.sql

echo "Seeding storefront states…"
tsql --file ./test/fixtures/storefront-states.sql

# Gallery rows point at object keys. Without matching objects the page renders
# with broken images, which makes the gallery unusable for exactly the visual
# review this seed exists to enable. Objects live under the store's own prefix
# (t/<store>/), which the storage layer adds to every key.
echo "Seeding gallery objects…"
bucket="$(node -e '
  const config = require("node:fs").readFileSync("wrangler.jsonc", "utf8");
  const match = config.match(/"binding"\s*:\s*"BUCKET"[\s\S]*?"bucket_name"\s*:\s*"([^"]+)"/);
  if (!match) throw new Error("BUCKET binding is missing a bucket_name");
  process.stdout.write(match[1]);
')"
for key in media/tee-front.jpg media/tee-back.jpg; do
  npx wrangler r2 object put "$bucket/t/$store/$key" --local \
    --file public/placeholder.png --content-type image/png >/dev/null
done

echo "Applying scenario: $scenario"
# Clear whatever a previous run left, then set only this scenario's state.
tsql --command "DELETE FROM settings WHERE tenant_id = :tenant AND key IN ('cart_enabled','buy_now_enabled','payment_methods_disabled');"
case "$scenario" in
  cart-off)    tsql --command "INSERT INTO settings (tenant_id, key, value) VALUES (:tenant, 'cart_enabled', '0');" ;;
  buy-now-off) tsql --command "INSERT INTO settings (tenant_id, key, value) VALUES (:tenant, 'buy_now_enabled', '0');" ;;
  # Demo is always AVAILABLE but can be disabled; with no real rail configured
  # that empties the enabled list, which is what hides Buy now.
  no-payment)  tsql --command "INSERT INTO settings (tenant_id, key, value) VALUES (:tenant, 'payment_methods_disabled', 'demo');" ;;
esac

cat <<ROUTES

Seeded the store '$store'. Open it at http://$host:8787 (npm run preview) — or the port
npm run dev prints, with $host as the host. Routes worth looking at:

  /                                catalog, first card is the LCP image
  /products?sort=price&dir=asc     sort links
  /products?page=2                 pagination
  /categories/apparel              category listing
  /search?q=sample                 search results
  /search?q=zzzznomatch            empty search
  /products/sample-tee             variants, extras, multi-image gallery
  /products/pagination-item-2      plain product, no options
  /products/pagination-item-1      sold out
  /products/pagination-item-5      low stock
  /products/pagination-item-3      row currency differs from the store's
  /pages/about                     content page
  /cart  /checkout  /account       shell on transactional and auth routes
  /no-such-page                    404

Re-run with a scenario to change store-wide state:
  bash scripts/seed-storefront-states.sh cart-off
  bash scripts/seed-storefront-states.sh buy-now-off
  bash scripts/seed-storefront-states.sh no-payment
ROUTES
