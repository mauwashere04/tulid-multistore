import type { AstroCookies } from 'astro';
import { currentTenant, tenantDb } from '../tenant/context';
import { ADMIN_COOKIE_PATH } from '../tenant/storeUrl';
import { deriveSecret } from './derive';
import { b64urlDecode, b64urlEncode, constantTimeEqual, hmacHex } from './hmac';
import { isRole, type Role } from './roles';
import { getUserById } from './users';

/**
 * Admin session: a host-only cookie scoped to the admin (Path=/app), so it is never sent to a storefront, and on
 * the shared platform host never to another store's pages under /s/<slug>.
 *
 *   value   = base64url(JSON payload) "." hex(HMAC-SHA256(derive(AUTH_SECRET, "session:<slug>"), base64url part))
 *   payload = { s: slug, u: user id, r: role, v: credential_version, x: expiry, m?: email (platform only) }
 *
 * - The key is derived per store, so a cookie from alpha never verifies on beta even if a browser were made to
 *   send it; the payload slug is checked as well.
 * - No Domain attribute: the browser keeps it to the exact host that set it.
 * - Verification costs one HMAC plus one D1 read. The read compares credential_version and role with the user's
 *   row, so disabling a user, changing a role, or "sign out everywhere" takes effect on the next request.
 * - The platform operator reaches a store through a jump token (src/pages/admin/jump) and holds a session with
 *   u = 0 and role platform; it has no row, and `platform_credential_version` in settings ends all of them.
 */
export const SESSION_COOKIE = 'admin_session';
export const SESSION_TTL = 7 * 24 * 3600;
export const PLATFORM_SESSION_TTL = 8 * 3600;
export const PLATFORM_UID = 0;

export interface SessionPayload {
  s: string;
  u: number;
  r: Role;
  v: number;
  x: number;
  m?: string;
}

export interface AdminIdentity {
  id: number;
  email: string;
  role: Role;
  /** True for the platform operator's jump session (no admin_users row). */
  viaPlatform: boolean;
}

export async function signSession(payload: SessionPayload): Promise<string> {
  const body = b64urlEncode(JSON.stringify(payload));
  return `${body}.${await hmacHex(await deriveSecret('session', payload.s), body)}`;
}

/** Signature, store binding and expiry. No database access. */
export async function readSession(value: string | null | undefined, nowSeconds = Date.now() / 1000): Promise<SessionPayload | null> {
  if (!value || value.length > 2048) return null;
  const [body, sig, extra] = value.split('.');
  if (!body || !sig || extra !== undefined) return null;
  const json = b64urlDecode(body);
  if (!json) return null;
  let p: SessionPayload;
  try {
    p = JSON.parse(json) as SessionPayload;
  } catch {
    return null;
  }
  if (typeof p.s !== 'string' || typeof p.u !== 'number' || typeof p.v !== 'number' || typeof p.x !== 'number') return null;
  if (!isRole(p.r)) return null;
  if (p.s !== currentTenant().slug) return null;
  if (p.x <= Math.floor(nowSeconds)) return null;
  const expected = await hmacHex(await deriveSecret('session', p.s), body);
  return constantTimeEqual(sig, expected) ? p : null;
}

async function platformVersion(): Promise<number> {
  const row = await tenantDb()
    .prepare("SELECT value FROM settings WHERE tenant_id = :tenant AND key = 'platform_credential_version'")
    .first<{ value: string }>();
  return Number(row?.value ?? 1) || 1;
}

/** The signed-in admin for this request, or null. */
export async function resolveAdmin(cookieValue: string | null | undefined): Promise<AdminIdentity | null> {
  const p = await readSession(cookieValue);
  if (!p) return null;
  if (p.u === PLATFORM_UID) {
    if (p.r !== 'platform' || p.v !== (await platformVersion())) return null;
    return { id: PLATFORM_UID, email: p.m ?? 'platform', role: 'platform', viaPlatform: true };
  }
  const user = await getUserById(p.u);
  if (!user || user.status !== 'active' || user.credential_version !== p.v || user.role !== p.r) return null;
  return { id: user.id, email: user.email, role: user.role, viaPlatform: false };
}

export async function startUserSession(
  cookies: AstroCookies,
  user: { id: number; role: Role; credential_version: number },
  secure: boolean,
): Promise<void> {
  const token = await signSession({
    s: currentTenant().slug,
    u: user.id,
    r: user.role,
    v: user.credential_version,
    x: Math.floor(Date.now() / 1000) + SESSION_TTL,
  });
  setSessionCookie(cookies, token, SESSION_TTL, secure);
}

/** Session for the platform operator after a verified jump token. */
export async function startPlatformSession(cookies: AstroCookies, email: string, secure: boolean): Promise<void> {
  const token = await signSession({
    s: currentTenant().slug,
    u: PLATFORM_UID,
    r: 'platform',
    v: await platformVersion(),
    x: Math.floor(Date.now() / 1000) + PLATFORM_SESSION_TTL,
    m: email,
  });
  setSessionCookie(cookies, token, PLATFORM_SESSION_TTL, secure);
}

function setSessionCookie(cookies: AstroCookies, token: string, maxAge: number, secure: boolean): void {
  cookies.set(SESSION_COOKIE, token, { httpOnly: true, secure, sameSite: 'lax', path: ADMIN_COOKIE_PATH, maxAge });
}

export function clearSession(cookies: AstroCookies): void {
  cookies.delete(SESSION_COOKIE, { path: ADMIN_COOKIE_PATH });
}
