#!/usr/bin/env bash
#
# Set up THIS repo's LOCAL Storepier: build, migrate the pooled database (binding DB_POOL, every row carries tenant_id),
# and (optionally) seed the three sample stores, then print how to run it. The Worker runs in PROD MODE (admin gate
# active, unlike `astro dev`); secrets come from ./.dev.vars.
#
# One checkout = one local platform holding MANY stores (they are rows in the one local D1, under .wrangler/state). To run a
# second, independent platform, copy the repo to another directory and run this there.
# (This is the local counterpart to provision-cf.sh, which creates the cloud platform.)
#
#   Usage:  scripts/provision-local.sh [--seed] [--no-build]
#   --seed:     seed the sample stores alpha, beta and gamma (tools/seed-tenants.mjs). Without it only the schema is created.
#   --no-build: skip `astro build` (reuse the existing dist/ — faster reruns).
#
# Auto-generates SECRETS_KEK, AUTH_SECRET and STOREPIER_MASTER_KEY into .dev.vars if missing (idempotent), so the encrypted
# key vault, sessions and per-store secrets work locally with no manual setup.
# Add another store with:  node --experimental-strip-types scripts/add-store.mjs --slug <slug> --name "<Name>" [--seed]
# Reset this repo's local data with:  npm run destroy:local
set -euo pipefail

SEED=0
BUILD=1
while [[ $# -gt 0 ]]; do
  case "$1" in
    --seed) SEED=1; shift ;;
    --no-build) BUILD=0; shift ;;
    -*) echo "unknown option: $1" >&2; exit 1 ;;
    *) echo "unexpected arg '$1' — provision:local takes no slug; it sets up the current repo." >&2; exit 1 ;;
  esac
done

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
GEN="dist/server/wrangler.json"        # adapter-generated config (has main + bindings)

# Locally there's no Worker secret store — secrets come from .dev.vars. Generate the
# three the platform needs (SECRETS_KEK encrypts the D1 key vault; AUTH_SECRET signs admin
# + customer sessions; STOREPIER_MASTER_KEY wraps every store's data key) if they're not already set. Idempotent: never overwrites an
# existing value. .dev.vars is gitignored, so these stay on your machine.
ensure_devvar() {
  local name="$1"
  [[ -f .dev.vars ]] || : > .dev.vars
  grep -qE "^${name}=" .dev.vars && return 0
  # Make sure the file ends with a newline before appending.
  [[ -s .dev.vars && -n "$(tail -c1 .dev.vars)" ]] && printf '\n' >> .dev.vars
  printf '%s=%s\n' "$name" "$(openssl rand -base64 32)" >> .dev.vars
  echo "  • generated ${name} → .dev.vars"
}
echo "▸ Ensuring local secrets in .dev.vars…"
ensure_devvar SECRETS_KEK
ensure_devvar AUTH_SECRET
ensure_devvar STOREPIER_MASTER_KEY

if [[ "$BUILD" == "1" || ! -f "$GEN" ]]; then
  echo "▸ [1/2] Building (astro build)…"
  npx --yes astro build
else
  echo "▸ [1/2] Skipping build (--no-build); reusing $GEN"
fi
[[ -f "$GEN" ]] || { echo "✗ $GEN missing — run without --no-build." >&2; exit 1; }

if [[ "$SEED" == "1" ]]; then WHAT=" + seeding the sample stores"; else WHAT=""; fi
echo "▸ [2/2] Migrating the pooled database (DB_POOL, migrations-pool/)${WHAT}…"
# tools/seed-tenants.mjs runs wrangler through tools/wr.mjs (CI=1 → no interactive "apply N migrations?" prompt).
if [[ "$SEED" == "1" ]]; then
  node tools/seed-tenants.mjs
else
  node tools/seed-tenants.mjs --migrate-only
fi

cat <<EOF

✓ Local Storepier ready (this repo).

  Start it (PROD mode — admin gate active) with:

    npm run preview                 # add -- --port N for a custom port

  Then (port 8787):
    stores (host mode)   http://alpha.localhost:8787/   beta.localhost   gamma.localhost   (after --seed)
    store admin          http://alpha.localhost:8787/app
    operator console     http://platform.localhost:8787/op
    a store with no hostname:  http://platform.localhost:8787/s/<slug>/   (create one: scripts/add-store.mjs)
  Sign in with an emailed link; locally BENCH_ENABLED=1 captures it. Issue an invite:  node tools/issue-invite.mjs --slug alpha --email you@example.com
  Reset local data:  npm run destroy:local
  Another platform:  copy this repo to another directory and run provision:local there
EOF
