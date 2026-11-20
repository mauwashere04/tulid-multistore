import { currentTenant, tenantDb } from '../tenant/context';
import type { TenantDb } from '../tenant/tenantDb';
import { deriveSecret } from './derive';
import { b64urlDecode, b64urlEncode, constantTimeEqual, hmacHex, randomNonce } from './hmac';
import { isRole, type Role } from './roles';

/**
 * Single-use sign-in and invite links (HMAC token + one row in auth_tokens).
 *
 *   token   = base64url(JSON payload) "." hex(HMAC-SHA256(derive(AUTH_SECRET, "link:<slug>"), base64url part))
 *   payload = { k: 'login' | 'invite', s: slug, e: email, r?: role, n: nonce, x: expiry (unix seconds) }
 *
 * The signature binds the link to one store, so a link issued for alpha is rejected on beta before any database
 * work. Single use is the row: consuming runs one conditional UPDATE and succeeds only if it changed a row.
 * Cost per verification: 2 to 3 HMACs (about 0.1 ms each in workerd) plus one D1 write. No password hash exists.
 * Mirrored for the local invite tool in tools/lib/links.mjs.
 */
export type LinkKind = 'login' | 'invite';

export interface LinkPayload {
  k: LinkKind;
  s: string;
  e: string;
  r?: Role;
  n: string;
  x: number;
}

export const LOGIN_LINK_TTL = 15 * 60;
export const INVITE_LINK_TTL = 7 * 24 * 3600;

export const normalizeEmail = (email: string) => email.trim().toLowerCase();
export const isValidEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) && email.length <= 254;

const sqlTime = (unixSeconds: number) => new Date(unixSeconds * 1000).toISOString().slice(0, 19).replace('T', ' ');

export async function signLink(payload: LinkPayload): Promise<string> {
  const body = b64urlEncode(JSON.stringify(payload));
  return `${body}.${await hmacHex(await deriveSecret('link', payload.s), body)}`;
}

/**
 * Verify signature, store binding and expiry WITHOUT touching the database. Used to show the confirm page; the
 * link is only spent by consumeLink().
 */
export async function readLink(token: string | null | undefined, nowSeconds = Date.now() / 1000): Promise<LinkPayload | null> {
  if (!token || token.length > 2048) return null;
  const [body, sig, extra] = token.split('.');
  if (!body || !sig || extra !== undefined) return null;
  const json = b64urlDecode(body);
  if (!json) return null;
  let payload: LinkPayload;
  try {
    payload = JSON.parse(json) as LinkPayload;
  } catch {
    return null;
  }
  if (payload.k !== 'login' && payload.k !== 'invite') return null;
  if (typeof payload.e !== 'string' || typeof payload.n !== 'string' || typeof payload.x !== 'number') return null;
  if (payload.r !== undefined && !isRole(payload.r)) return null;
  // Bound to THIS host's store: a link from another store fails here, with no HMAC and no query.
  if (payload.s !== currentTenant().slug) return null;
  if (payload.x <= Math.floor(nowSeconds)) return null;
  const expected = await hmacHex(await deriveSecret('link', payload.s), body);
  return constantTimeEqual(sig, expected) ? payload : null;
}

export interface IssuedLink {
  token: string;
  nonce: string;
  expiresAt: string;
}

/** Create a link and record it. `slug` and `db` default to the current store; the platform dashboard passes another. */
export async function issueLink(opts: {
  kind: LinkKind;
  email: string;
  role?: Role;
  ttlSeconds?: number;
  issuedBy?: string | null;
  slug?: string;
  db?: TenantDb;
}): Promise<IssuedLink> {
  const db = opts.db ?? tenantDb();
  const slug = opts.slug ?? currentTenant().slug;
  const email = normalizeEmail(opts.email);
  const ttl = opts.ttlSeconds ?? (opts.kind === 'invite' ? INVITE_LINK_TTL : LOGIN_LINK_TTL);
  const x = Math.floor(Date.now() / 1000) + ttl;
  const payload: LinkPayload = { k: opts.kind, s: slug, e: email, n: randomNonce(), x, ...(opts.role ? { r: opts.role } : {}) };
  const token = await signLink(payload);
  // Housekeeping rides in the same batch (one D1 round trip): drop links that expired more than a day ago.
  await db.batch([
    db.prepare("DELETE FROM auth_tokens WHERE tenant_id = :tenant AND expires_at < datetime('now', '-1 day')"),
    db
      .prepare(
        'INSERT INTO auth_tokens (tenant_id, nonce, kind, email, role, issued_by, expires_at) VALUES (:tenant, ?1, ?2, ?3, ?4, ?5, ?6)',
      )
      .bind(payload.n, payload.k, email, opts.role ?? null, opts.issuedBy ?? null, sqlTime(x)),
  ]);
  return { token, nonce: payload.n, expiresAt: sqlTime(x) };
}

/**
 * The cost of issueLink() with nothing to issue: one HMAC and the same housekeeping write, plus a read in place of the
 * insert. Run when a sign-in request names no account (or one in its cooldown), so the answer takes about as long as for an
 * account that gets a link. Writes nothing that matters: the delete matches only links expired more than a day ago.
 */
export async function padIssue(): Promise<void> {
  const db = tenantDb();
  await signLink({ k: 'login', s: currentTenant().slug, e: 'pad@invalid.example', n: randomNonce(), x: Math.floor(Date.now() / 1000) });
  await db.batch([
    db.prepare("DELETE FROM auth_tokens WHERE tenant_id = :tenant AND expires_at < datetime('now', '-1 day')"),
    db.prepare('SELECT 1 AS pad FROM auth_tokens WHERE tenant_id = :tenant LIMIT 1'),
  ]);
}

/** Spend a link: valid signature for this store AND an unused, unrevoked, unexpired row. */
export async function consumeLink(token: string | null | undefined, kind?: LinkKind): Promise<LinkPayload | null> {
  const payload = await readLink(token);
  if (!payload || (kind && payload.k !== kind)) return null;
  const res = await tenantDb()
    .prepare(
      `UPDATE auth_tokens SET used_at = datetime('now')
        WHERE tenant_id = :tenant AND nonce = ?1 AND kind = ?2 AND email = ?3
          AND used_at IS NULL AND revoked_at IS NULL AND expires_at > datetime('now')`,
    )
    .bind(payload.n, payload.k, payload.e)
    .run();
  return res.meta.changes === 1 ? payload : null;
}

/** Revoke an outstanding link by nonce. True if it was still pending. */
export async function revokeLink(nonce: string, db: TenantDb = tenantDb()): Promise<boolean> {
  const res = await db
    .prepare(
      "UPDATE auth_tokens SET revoked_at = datetime('now') WHERE tenant_id = :tenant AND nonce = ?1 AND used_at IS NULL AND revoked_at IS NULL",
    )
    .bind(nonce)
    .run();
  return res.meta.changes === 1;
}

export interface PendingInvite {
  nonce: string;
  email: string;
  role: Role | null;
  issued_by: string | null;
  expires_at: string;
  created_at: string;
}

/** Invites that are neither used, revoked nor expired. */
export async function listPendingInvites(db: TenantDb = tenantDb()): Promise<PendingInvite[]> {
  const { results } = await db
    .prepare(
      `SELECT nonce, email, role, issued_by, expires_at, created_at FROM auth_tokens
        WHERE tenant_id = :tenant AND kind = 'invite' AND used_at IS NULL AND revoked_at IS NULL AND expires_at > datetime('now')
        ORDER BY created_at DESC LIMIT 100`,
    )
    .all<PendingInvite>();
  return results ?? [];
}

/** True if a login link for this email was issued in the last `seconds` (cooldown against email bombing). */
export async function recentLoginLink(email: string, seconds = 60): Promise<boolean> {
  const row = await tenantDb()
    .prepare(
      `SELECT 1 AS hit FROM auth_tokens WHERE tenant_id = :tenant AND kind = 'login' AND email = ?1
        AND created_at > datetime('now', ?2) LIMIT 1`,
    )
    .bind(normalizeEmail(email), `-${seconds} seconds`)
    .first<{ hit: number }>();
  return !!row;
}
