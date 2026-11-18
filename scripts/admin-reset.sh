#!/usr/bin/env bash
#
# Locked out of a store's admin? There is no admin password to reset: admins sign in with an emailed single-use link, and
# a store's first owner is created by an invitation. This issues a fresh owner (or staff) invitation for a LOCAL store and
# prints the link, with no email provider needed.
#
#   Usage:  scripts/admin-reset.sh <store> <email> [owner|staff]
#
# Local only. The link is signed with AUTH_SECRET from ./.dev.vars and recorded in the store's auth_tokens in the local
# pooled database (DB_POOL). For a DEPLOYED platform the operator console does this: sign in at /op and resend the owner
# invite for the store (it emails the link or shows it once); this script cannot, because the production AUTH_SECRET is
# a Worker secret that never leaves Cloudflare.
set -euo pipefail

STORE="${1:-}"
EMAIL="${2:-}"
ROLE="${3:-owner}"
if [[ -z "$STORE" || -z "$EMAIL" ]]; then
  echo "usage: scripts/admin-reset.sh <store> <email> [owner|staff]   (local only; deployed: use /op → resend owner invite)" >&2
  exit 1
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "▸ Issuing a $ROLE invitation for '$STORE' ($EMAIL) in the local pooled database…"
node tools/issue-invite.mjs --slug "$STORE" --email "$EMAIL" --role "$ROLE"
echo "✓ Open the link above on the store's address (shown once; single use, valid 7 days)."
