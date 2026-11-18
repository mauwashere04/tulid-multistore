#!/usr/bin/env bash
#
# Reset ONE store's DATA in the pooled database back to a fresh install — WITHOUT touching any other store and without
# destroying or reprovisioning anything. Deletes every row the store owns (products, orders, customers, categories, media
# records, settings, theme installs, admin users, sign-in links, audit, outbox, secrets) from every tenant table,
# keyed by tenant_id. The store's registry rows (tenants, tenant_hostnames, slug history) stay, so its address still
# works; the first-run setup wizard reappears. The D1 database, R2 bucket, Worker and schema are untouched.
#
#   Usage:  scripts/reset.sh <store> [--remote] [--seed] [--yes]
#   <store>:  the store's id (its tenant_id; the same as its slug unless it was renamed).
#   --remote: target the DEPLOYED pooled D1 (default: the local .wrangler/state store).
#   --seed:   after clearing, load ./seed-<store>.sql if it exists (the local sample stores and add-store.mjs --seed make one).
#   --yes:    skip the confirmation prompt (a --remote reset still asks you to type the store id unless --yes).
#
# ⚠  IRREVERSIBLE — deletes ALL of that store's products, orders, users and settings. The store's admin users go too, so
#    nobody can sign in afterwards: issue a new owner invitation (locally: node tools/issue-invite.mjs --slug <store>
#    --email <you>; deployed: resend the owner invite from the operator console at /op).
#    Note: R2 image blobs are left (orphaned, harmless — overwritten on re-upload).
set -euo pipefail

STORE="${1:-}"
[[ "$STORE" =~ ^[a-z0-9][a-z0-9-]{0,39}$ ]] || { echo "usage: scripts/reset.sh <store> [--remote] [--seed] [--yes]" >&2; exit 1; }
shift

REMOTE=0
SEED=0
YES=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --remote) REMOTE=1; shift ;;
    --seed) SEED=1; shift ;;
    --yes|-y) YES=1; shift ;;
    *) echo "unknown option: $1" >&2; exit 1 ;;
  esac
done

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
W="npx --yes wrangler"
if [[ "$REMOTE" == "1" ]]; then TARGET="--remote"; WHERE="DEPLOYED"; else TARGET="--local"; WHERE="local"; fi

if [[ "$YES" != "1" ]]; then
  echo "This empties ALL products, orders, users and settings of the store '$STORE' in the $WHERE pooled database."
  echo "Other stores are not touched; the registry rows stay."
  read -rp "Type the store id to confirm: " ans
  [[ "$ans" == "$STORE" ]] || { echo "aborted."; exit 0; }
fi

# One DELETE per tenant table, children before parents: reverse creation order in migrations-pool/ (a parent is always
# created before the tables that reference it). The table list is src/features/tenant/tables.ts, so a new table is
# picked up without editing this script. The FTS index (products_fts) is trigger-maintained, so clearing `products`
# clears it too.
RESET_SQL="$(STORE="$STORE" node --experimental-strip-types --no-warnings --input-type=module -e '
  import { readdirSync, readFileSync } from "node:fs";
  import { TENANT_TABLES } from "./src/features/tenant/tables.ts";
  const created = [];
  for (const f of readdirSync("migrations-pool").filter((f) => f.endsWith(".sql")).sort()) {
    for (const m of readFileSync("migrations-pool/" + f, "utf8").matchAll(/^\s*CREATE TABLE\s+(?:IF NOT EXISTS\s+)?([a-z_][a-z0-9_]*)/gim)) created.push(m[1]);
  }
  const ordered = created.filter((t) => TENANT_TABLES.has(t)).reverse();
  const missing = [...TENANT_TABLES].filter((t) => !ordered.includes(t));
  if (missing.length) { console.error("tables.ts lists tables no migration creates: " + missing.join(", ")); process.exit(1); }
  console.log(ordered.map((t) => "DELETE FROM " + t + " WHERE tenant_id = \x27" + process.env.STORE + "\x27;").join("\n"));
')"

echo "▸ Clearing the store '$STORE' in the $WHERE pooled database…"
# `d1 execute --command` runs only the FIRST statement of a multi-statement string; --file runs them all, in order.
mkdir -p .platform
RESET_FILE=".platform/reset-$STORE.sql"
trap 'rm -f "$RESET_FILE"' EXIT
printf '%s
' "$RESET_SQL" > "$RESET_FILE"
# CI=1 → skip wrangler's own confirmation on a --remote write (we already confirmed).
CI=1 $W d1 execute DB_POOL $TARGET --file="./$RESET_FILE"

if [[ "$SEED" == "1" ]]; then
  [[ -f "seed-$STORE.sql" ]] && CI=1 $W d1 execute DB_POOL $TARGET --file="./seed-$STORE.sql" \
    || echo "  (--seed given but ./seed-$STORE.sql not found — skipped)"
fi

echo "✓ Store '$STORE' reset in the $WHERE pooled database. The setup wizard will run at /app/setup; sign in with a new owner invitation (see the header of this script)."
