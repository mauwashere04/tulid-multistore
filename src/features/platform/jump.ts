import { deriveSecret } from '../auth/derive';
import { b64urlDecode, b64urlEncode, constantTimeEqual, hmacHex, randomNonce } from '../auth/hmac';
import type { TenantDb } from '../tenant/tenantDb';

/**
 * "Jump into this store's admin" from the platform dashboard, without sharing a cookie between hosts.
 *
 *   1. On the platform host the operator presses Jump. The Worker signs a token for ONE store:
 *        payload { k:'jump', s:<slug>, e:<operator email>, n:<nonce>, x:<now + 60 s> }
 *        token   = base64url(payload) "." hex(HMAC(derive(AUTH_SECRET, "jump:<slug>")))
 *      and inserts one row in THAT store's auth_tokens (kind 'login', role 'platform', issued_by 'platform-jump').
 *   2. The browser is sent to https://<store host>/app/jump?token=...
 *   3. That host verifies the signature for its own slug, spends the row (single use, atomic UPDATE) and sets its own
 *      host-only admin_session cookie with role platform. The platform cookie never leaves the platform host, and
 *      no cookie has a Domain attribute.
 *
 * A token for alpha fails on beta at the signature (different derived key) and at the slug check. A second use
 * fails because the row is already spent. After 60 seconds it fails on expiry, even if never used.
 * Each use is written to the store's admin_audit as `store_jump` (src/pages/admin/jump.ts); the issue is written
 * to the platform audit trail.
 */
export const JUMP_TTL = 60;
export const JUMP_ISSUER = 'platform-jump';

export interface JumpPayload {
  k: 'jump';
  s: string;
  e: string;
  n: string;
  x: number;
}

const sqlTime = (unixSeconds: number) => new Date(unixSeconds * 1000).toISOString().slice(0, 19).replace('T', ' ');

export async function signJump(payload: JumpPayload): Promise<string> {
  const body = b64urlEncode(JSON.stringify(payload));
  return `${body}.${await hmacHex(await deriveSecret('jump', payload.s), body)}`;
}

/** Signature, slug binding and expiry; no database. `slug` is the store that is receiving the token. */
export async function readJump(token: string | null | undefined, slug: string, nowSeconds = Date.now() / 1000): Promise<JumpPayload | null> {
  if (!token || token.length > 1024) return null;
  const [body, sig, extra] = token.split('.');
  if (!body || !sig || extra !== undefined) return null;
  const json = b64urlDecode(body);
  if (!json) return null;
  let p: JumpPayload;
  try {
    p = JSON.parse(json) as JumpPayload;
  } catch {
    return null;
  }
  if (p.k !== 'jump' || p.s !== slug || typeof p.e !== 'string' || typeof p.n !== 'string' || typeof p.x !== 'number') return null;
  if (p.x <= Math.floor(nowSeconds)) return null;
  const expected = await hmacHex(await deriveSecret('jump', slug), body);
  return constantTimeEqual(sig, expected) ? p : null;
}

/** Platform side: sign a token for `slug` and record it in that store's database. */
export async function issueJump(opts: {
  slug: string;
  /** The store's admin jump URL for a token (adminUrl(): the store's own host, or the platform host). The URL does not carry ?store=. */
  adminLink: (token: string) => string;
  operator: string;
  db: TenantDb;
}): Promise<{ url: string; nonce: string; expiresAt: string }> {
  const x = Math.floor(Date.now() / 1000) + JUMP_TTL;
  const payload: JumpPayload = { k: 'jump', s: opts.slug, e: opts.operator, n: randomNonce(), x };
  const token = await signJump(payload);
  await opts.db.batch([
    opts.db.prepare("DELETE FROM auth_tokens WHERE tenant_id = :tenant AND expires_at < datetime('now', '-1 day')"),
    opts.db
      .prepare(
        "INSERT INTO auth_tokens (tenant_id, nonce, kind, email, role, issued_by, expires_at) VALUES (:tenant, ?1, 'login', ?2, 'platform', ?3, ?4)",
      )
      .bind(payload.n, opts.operator, JUMP_ISSUER, sqlTime(x)),
  ]);
  return { url: opts.adminLink(token), nonce: payload.n, expiresAt: sqlTime(x) };
}

/** Store side: spend the token. Returns the operator's email, or null. */
export async function consumeJump(token: string | null | undefined, slug: string, db: TenantDb): Promise<string | null> {
  const p = await readJump(token, slug);
  if (!p) return null;
  const res = await db
    .prepare(
      `UPDATE auth_tokens SET used_at = datetime('now')
        WHERE tenant_id = :tenant AND nonce = ?1 AND kind = 'login' AND role = 'platform' AND issued_by = ?2 AND email = ?3
          AND used_at IS NULL AND revoked_at IS NULL AND expires_at > datetime('now')`,
    )
    .bind(p.n, JUMP_ISSUER, p.e)
    .run();
  return res.meta.changes === 1 ? p.e : null;
}
