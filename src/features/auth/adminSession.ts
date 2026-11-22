import type { AstroCookies } from 'astro';
import { currentTenant } from '../tenant/context';
import { isPlatformAdmin } from '../platform/platformAuth';
import { sessionCookieName, sessionCookieOptions } from './cookies';
import { isRole, type Role } from './roles';
import { SESSION_LIMITS } from './sessionPolicy';
import { createSession, deleteSession, readSession } from './store';
import { getUserByEmail, getUserById } from './users';

/**
 * Store-admin session. The cookie is an opaque id (Path=/, no Domain). The row in auth_sessions
 * is the session: idle and absolute expiry are checked there, and one email can open every store
 * it owns. Authorization for a request is still the admin_users row of the current store.
 *
 * Local http uses `sp-app`. HTTPS uses `__Host-sp-app` (Secure, Path=/, no Domain).
 */
export const SESSION_COOKIE_DEV = 'sp-app';
export const SESSION_COOKIE_SECURE = '__Host-sp-app';
/** @deprecated Use sessionCookieName('admin', secure). Kept so older imports still compile. */
export const SESSION_COOKIE = SESSION_COOKIE_DEV;

export interface AdminIdentity {
  id: number;
  email: string;
  role: Role;
  /** True for the platform operator's jump session (no admin_users row). */
  viaPlatform: boolean;
  /** A set-password or reset session cannot open the admin. */
  limited: boolean;
  sessionId: string;
}

export function adminCookieName(secure: boolean): string {
  return sessionCookieName('admin', secure);
}

/** The signed-in admin for this request, or null. */
export async function resolveAdmin(cookieValue: string | null | undefined): Promise<AdminIdentity | null> {
  const row = await readSession(cookieValue, 'admin');
  if (!row) return null;
  if (row.via_platform) {
    if (!isPlatformAdmin(row.email)) return null;
    return { id: 0, email: row.email, role: 'platform', viaPlatform: true, limited: row.purpose !== 'session', sessionId: row.id };
  }
  const user = await getUserByEmail(row.email);
  if (!user || user.status !== 'active' || !isRole(user.role)) return null;
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    viaPlatform: false,
    limited: row.purpose !== 'session',
    sessionId: row.id,
  };
}

export async function startUserSession(
  cookies: AstroCookies,
  user: { id: number; role: Role; credential_version: number },
  secure: boolean,
): Promise<void> {
  const row = await getUserById(user.id);
  if (!row) return;
  const session = await createSession({
    kind: 'admin',
    email: row.email,
    purpose: 'session',
    activeTenantId: currentTenant().id,
  });
  cookies.set(adminCookieName(secure), session.id, sessionCookieOptions(secure, SESSION_LIMITS.admin.absolute));
}

/** Session for the platform operator after a verified jump token. */
export async function startPlatformSession(cookies: AstroCookies, email: string, secure: boolean): Promise<void> {
  const session = await createSession({
    kind: 'admin',
    email,
    purpose: 'session',
    activeTenantId: currentTenant().id,
    viaPlatform: true,
  });
  cookies.set(adminCookieName(secure), session.id, sessionCookieOptions(secure, SESSION_LIMITS.admin.absolute));
}

export async function clearSession(cookies: AstroCookies, secure = false): Promise<void> {
  const name = adminCookieName(secure);
  const value = cookies.get(name)?.value;
  if (value) await deleteSession(value);
  cookies.delete(name, { path: '/' });
}
