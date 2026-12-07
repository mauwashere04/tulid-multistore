#!/usr/bin/env bash
#
# Provision + deploy a FRESH Storepier platform on your Cloudflare account: ONE Worker that serves every store from
# ONE pooled D1 database (binding DB_POOL, every row carries tenant_id), plus the operator KV namespace, a public
# image bucket and a private file bucket, and the Worker secrets.
#   FREE-PLAN default — optional integrations (Vectorize/AI, Images, send_email) are opt-in via
#   wrangler.template.jsonc (see the comments there).
#
# This creates the PLATFORM, once. Adding a store afterwards is writing rows (the operator console at /op, or
# provisionStore in src/features/tenant/provision.ts): no new database, binding or deploy. Stores are reached at
# /s/<store> on the workers.dev host (and on their own hostname when they have one).
#
#   Usage:  scripts/provision-cf.sh <name> [--base-origin https://<name>.<account>.workers.dev]
#                                          [--operator you@example.com[,other@example.com]]
#                                          [--brevo-sender sender@example.com] [--custom-domain shop.example.com]...
#                                          [--render-only]
#   <name>:          the Worker name = the workers.dev hostname label. Lowercase letters/digits/hyphens, 2-41 chars.
#   --base-origin:   the platform host's origin. Omit it and it is read from the deploy output, then the Worker is
#                    redeployed once with it set.
#   --operator:      emails allowed to sign in at /op (PLATFORM_ADMINS).
#   --brevo-sender:  the sender address verified on your Brevo account (the API key is a secret, set separately).
#   --custom-domain: a hostname to attach as a Worker custom domain (repeatable). Adds a `routes` entry per host;
#                    workers.dev stays on. The host must have no existing DNS record. Checked by render-routes.mjs.
#   --render-only:   print the rendered wrangler config to stdout and exit. Creates and deploys NOTHING (no wrangler
#                    call, no login needed): use it to review what a real run would deploy. Uses the real DB/KV ids
#                    from .instances/<name>.env when that file exists.
#
# Deploys via the SAME path as `npm run deploy` (the Astro adapter integrates with ./wrangler.jsonc), so we temporarily
# swap in the instance config and restore the original on exit — even if the script fails partway.
#
# ⚠  Creates REAL Cloudflare resources on your account and may incur usage. Review before running.
#    Requires: wrangler (logged in: `npx wrangler login`), openssl.
set -euo pipefail

usage() {
  echo "usage: scripts/provision-cf.sh <name> [--base-origin https://<name>.<account>.workers.dev] [--operator email[,email]] [--brevo-sender email] [--custom-domain host]... [--render-only]" >&2
  exit 1
}

NAME="${1:-}"
[[ "$NAME" =~ ^[a-z][a-z0-9-]{1,40}$ ]] || usage
shift

BASE_ORIGIN=""
OPERATORS=""
BREVO_SENDER=""
RENDER_ONLY=0
DOMAINS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --base-origin) BASE_ORIGIN="${2:-}"; shift 2 ;;
    --operator) OPERATORS="${2:-}"; shift 2 ;;
    --brevo-sender) BREVO_SENDER="${2:-}"; shift 2 ;;
    --custom-domain) DOMAINS+=("${2:-}"); shift 2 ;;
    --render-only) RENDER_ONLY=1; shift ;;
    *) echo "unknown option: $1" >&2; usage ;;
  esac
done
# These go into sed replacements and a JSON file: keep them to plain characters.
[[ -z "$BASE_ORIGIN" || "$BASE_ORIGIN" =~ ^https://[a-z0-9.-]+$ ]] || { echo "--base-origin must look like https://host (no path)." >&2; exit 1; }
[[ "$OPERATORS" =~ ^[A-Za-z0-9._%+@,-]*$ ]] || { echo "--operator: emails separated by commas, no spaces." >&2; exit 1; }
[[ "$BREVO_SENDER" =~ ^[A-Za-z0-9._%+@-]*$ ]] || { echo "--brevo-sender must be one email address." >&2; exit 1; }

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
W="npx --yes wrangler"
DB_NAME="${NAME}-pool"
KV_NAME="${NAME}-platform-kv"
SESSION_KV_NAME="${NAME}-session"
BUCKET="${NAME}-images"
FILES_BUCKET="${NAME}-files"
META=".instances/${NAME}.env"

DB_ID="00000000-0000-4000-8000-000000000001"
KV_ID="00000000000000000000000000000001"
SESSION_KV_ID="00000000000000000000000000000002"

# Fill wrangler.template.jsonc from the current values and write it to $1.
render() {
  sed -e "s|__NAME__|$NAME|g" \
      -e "s|__DB_NAME__|$DB_NAME|g" \
      -e "s|__DB_ID__|$DB_ID|g" \
      -e "s|__KV_ID__|$KV_ID|g" \
      -e "s|__SESSION_KV_ID__|$SESSION_KV_ID|g" \
      -e "s|__BUCKET__|$BUCKET|g" \
      -e "s|__FILES_BUCKET__|$FILES_BUCKET|g" \
      -e "s|__BASE_ORIGIN__|$BASE_ORIGIN|g" \
      -e "s|__PLATFORM_ADMINS__|$OPERATORS|g" \
      -e "s|__BREVO_SENDER__|$BREVO_SENDER|g" \
      wrangler.template.jsonc > "$1"
  # Custom domains, if any (guarded: `set -u` must never expand an empty array).
  if [[ ${#DOMAINS[@]} -gt 0 ]]; then
    node scripts/render-routes.mjs "$1" "${DOMAINS[@]}"
  fi
}

if [[ "$RENDER_ONLY" == "1" ]]; then
  # An existing instance: carry its real ids (read the two lines; the file is never sourced).
  if [[ -f "$META" ]]; then
    REC_DB_ID="$(grep '^DB_ID=' "$META" | head -1 | cut -d= -f2- || true)"
    REC_KV_ID="$(grep '^KV_ID=' "$META" | head -1 | cut -d= -f2- || true)"
    REC_SESSION_KV_ID="$(grep '^SESSION_KV_ID=' "$META" | head -1 | cut -d= -f2- || true)"
    [[ -n "$REC_DB_ID" ]] && DB_ID="$REC_DB_ID"
    [[ -n "$REC_KV_ID" ]] && KV_ID="$REC_KV_ID"
    [[ -n "$REC_SESSION_KV_ID" ]] && SESSION_KV_ID="$REC_SESSION_KV_ID"
  fi
  # render-routes.mjs rewrites a real file in place, so render to a temp file and print it.
  OUT="$(mktemp)"
  trap 'rm -f "$OUT"' EXIT
  render "$OUT"
  cat "$OUT"
  exit 0
fi

mkdir -p .instances

# Restore the canonical wrangler.jsonc no matter how we exit.
restore() { [ -f wrangler.jsonc.bak ] && mv -f wrangler.jsonc.bak wrangler.jsonc || true; }
trap restore EXIT

# Before creating ANY remote resource: the theme selection must resolve.
# Read-only — a broken theme.config.json used to surface only after the
# database and bucket already existed on the account.
echo "▸ [0/6] Validating theme selection…"
node --input-type=module -e "
  import { resolveTheme } from './scripts/themes.mjs';
  const s = resolveTheme();
  console.log('    theme: ' + s.id + ' (from ' + s.source + ')');
"

echo "▸ [1/6] Creating the pooled D1 database '$DB_NAME'…"
DB_OUT="$($W d1 create "$DB_NAME")"
DB_ID="$(printf '%s' "$DB_OUT" | grep -oiE '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' | head -1)"
[ -n "$DB_ID" ] || { echo "✗ could not parse database_id from output:"; echo "$DB_OUT"; exit 1; }
echo "    database_id=$DB_ID"

echo "▸ [2/6] Creating the operator KV namespace '$KV_NAME'…"
KV_OUT="$($W kv namespace create "$KV_NAME")"
KV_ID="$(printf '%s' "$KV_OUT" | grep -oiE '[0-9a-f]{32}' | head -1)"
[ -n "$KV_ID" ] || { echo "✗ could not parse the KV namespace id from output:"; echo "$KV_OUT"; exit 1; }
echo "    kv id=$KV_ID"
echo "    Creating the sessions KV namespace '$SESSION_KV_NAME'…"
SESSION_KV_OUT="$($W kv namespace create "$SESSION_KV_NAME")"
SESSION_KV_ID="$(printf '%s' "$SESSION_KV_OUT" | grep -oiE '[0-9a-f]{32}' | head -1)"
[ -n "$SESSION_KV_ID" ] || { echo "✗ could not parse the sessions KV id from output:"; echo "$SESSION_KV_OUT"; exit 1; }
echo "    session kv id=$SESSION_KV_ID"

echo "▸ [3/6] Creating R2 bucket '$BUCKET'…"
$W r2 bucket create "$BUCKET"
echo "    Creating private digital-file bucket '$FILES_BUCKET'…"
$W r2 bucket create "$FILES_BUCKET"
echo "    Keep this bucket private: do not enable r2.dev or attach a custom domain."
echo "    Creating import queue '${NAME}-import'…"
set +e
QUEUE_OUT="$($W queues create "${NAME}-import" 2>&1)"
QUEUE_CODE=$?
set -e
if [ "$QUEUE_CODE" -ne 0 ]; then
  printf '%s\n' "$QUEUE_OUT" | grep -qi 'already exists' || { echo "$QUEUE_OUT"; exit 1; }
  echo "    queue already exists"
else
  echo "    queue created"
fi

# FREE-PLAN DEFAULT: D1 + R2 + KV only. Semantic search (Workers AI + Vectorize) is
# opt-in: create the index and add its bindings to wrangler.template.jsonc (see
# the comments there), then re-run/redeploy.

echo "▸ [4/6] Rendering the config → wrangler.jsonc (original backed up)…"
# wrangler.jsonc is committed (placeholder config), so it normally exists; guard the
# backup anyway so a fresh clone that deleted it doesn't abort under `set -e`.
[ -f wrangler.jsonc ] && cp wrangler.jsonc wrangler.jsonc.bak
render wrangler.jsonc

# Record what was created so destroy-cf.sh can find it (written now: a failure below must not strand the resources).
{ echo "NAME=$NAME"; echo "DB_NAME=$DB_NAME"; echo "DB_ID=$DB_ID"; echo "KV_NAME=$KV_NAME"; echo "KV_ID=$KV_ID"; echo "SESSION_KV_NAME=$SESSION_KV_NAME"; echo "SESSION_KV_ID=$SESSION_KV_ID"; echo "BUCKET=$BUCKET"; echo "FILES_BUCKET=$FILES_BUCKET"; } > "$META"

echo "▸ [5/6] Applying the pooled migrations (migrations-pool/) + building…"
$W d1 migrations apply DB_POOL --remote
npx --yes astro build

echo "▸ [6/6] Deploying + setting the Worker secrets…"
DEPLOY_OUT="$($W deploy 2>&1 | tee /dev/stderr)"
# The first deploy may not know its own workers.dev address. Read it from the output and redeploy once with it set.
if [[ -z "$BASE_ORIGIN" ]]; then
  FOUND="$(printf '%s' "$DEPLOY_OUT" | grep -oE "https://${NAME}\.[a-z0-9-]+\.workers\.dev" | head -1 || true)"
  if [[ -n "$FOUND" ]]; then
    BASE_ORIGIN="$FOUND"
    echo "    platform host: $BASE_ORIGIN — redeploying with STOREPIER_BASE_ORIGIN set…"
    render wrangler.jsonc
    $W deploy
  else
    echo "    (could not read the workers.dev address; set STOREPIER_BASE_ORIGIN in wrangler.jsonc vars and redeploy)"
  fi
fi
# Sessions and signed links: AUTH_SECRET. The payment-key vault: SECRETS_KEK. Per-store secrets (envelope encryption): the
# master key STOREPIER_MASTER_KEY, base64 of 32 random bytes. Losing it makes every stored per-store secret unreadable.
openssl rand -base64 32 | $W secret put AUTH_SECRET
openssl rand -base64 32 | $W secret put SECRETS_KEK
openssl rand -base64 32 | $W secret put STOREPIER_MASTER_KEY

cat <<EOF

✓ Platform '$NAME' deployed.  (metadata: $META)

  Platform host: ${BASE_ORIGIN:-<not detected>}
    stores        ${BASE_ORIGIN:-<host>}/s/<store>
    store admin   ${BASE_ORIGIN:-<host>}/app          operator console  ${BASE_ORIGIN:-<host>}/op
    public API    ${BASE_ORIGIN:-<host>}/api/v1/stores/<store>/products     webhooks  ${BASE_ORIGIN:-<host>}/hooks/<store>/<provider>

  Next:
    • Operators: PLATFORM_ADMINS is '${OPERATORS:-<empty>}'. Add emails in wrangler.jsonc vars and redeploy to sign in at /op.
    • Email: set the platform's Brevo key with   npx wrangler secret put BREVO_API_KEY
      (and BREVO_SENDER_EMAIL, set to '${BREVO_SENDER:-<empty>}', must be a sender verified in Brevo).
    • Payment keys: paste them per store in the store admin (Settings → Payment keys); they are stored encrypted in D1.
    • Create the first store from /op (or write its rows with provisionStore). A store with no hostname is reached at /s/<store>.
  Tear it all down with:  scripts/destroy-cf.sh $NAME
EOF
