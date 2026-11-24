import type { AstroCookies } from 'astro';
import { env } from 'cloudflare:workers';
import { sessionCookieName, sessionCookieOptions } from '../auth/cookies';
import { deriveSecret } from '../auth/derive';
import { b64urlEncode, hmacHex } from '../auth/hmac';
import type { Role } from '../auth/roles';
import { SESSION_LIMITS } from '../auth/sessionPolicy';
import { createSession, deleteSession, readSession } from '../auth/store';

/**
 * Sign-in for the platform operator, on the platform hostname only. Separate from the store admins on purpose:
 * its own signing keys, its own host-only cookie, and a hard allowlist.
 *
 *   operators   PLATFORM_ADMINS (comma separated emails, a Worker var). Removing an address ends its sessions on the
 *               next request, because the session is re-checked against the list.
 *   sign-in     operators sign in with a password or an emailed code (auth/flow.ts). Those codes send through the
 *               platform account.
 *   session     cookie sp-op (http) or __Host-sp-op (https). The value is an opaque id. The row lives in
 *               auth_sessions: 12h idle, 7 days absolute. Path=/, no Domain. Removing the address from
 *               PLATFORM_ADMINS ends the session on the next request.
 */
export const PLATFORM_SLUG = '_platform';
export const PLATFORM_COOKIE = 'sp-op';
export const PLATFORM_SESSION_TTL = 8 * 3600;

export const normalizeOperatorEmail = (email: string) => email.trim().toLowerCase();

export function platformAdmins(): string[] {
  const raw = (env as unknown as { PLATFORM_ADMINS?: string }).PLATFORM_ADMINS ?? '';
  return raw.split(',').map(normalizeOperatorEmail).filter(Boolean);
}
export const isPlatformAdmin = (email: string | null | undefined) => !!email && platformAdmins().includes(normalizeOperatorEmail(email));

export interface SessionPayload {
  s: typeof PLATFORM_SLUG;
  u: 0;
  r: Role;
  v: number;
  x: number;
  m: string;
}

async function sign(purpose: string, payload: object): Promise<string> {
  const body = b64urlEncode(JSON.stringify(payload));
  return `${body}.${await hmacHex(await deriveSecret(purpose, PLATFORM_SLUG), body)}`;
}

/** Test and tool hook: sign a session with any role. The Worker itself only ever signs role 'platform'. */
export const signPlatformSession = (payload: SessionPayload) => sign('psession', payload);

export async function startOperatorSession(cookies: AstroCookies, email: string, secure: boolean): Promise<void> {
  const session = await createSession({ kind: 'operator', email: normalizeOperatorEmail(email), purpose: 'session' });
  const name = sessionCookieName('operator', secure);
  cookies.set(name, session.id, sessionCookieOptions(secure, SESSION_LIMITS.operator.absolute));
}

export async function clearOperatorSession(cookies: AstroCookies, secure = false): Promise<void> {
  const name = sessionCookieName('operator', secure);
  const value = cookies.get(name)?.value;
  if (value) await deleteSession(value);
  cookies.delete(name, { path: '/' });
}

export type OperatorResult =
  | { status: 'none' }
  | { status: 'forbidden'; role: Role }
  | { status: 'ok'; email: string };

/** Who is asking on the platform host. The cookie is an opaque session id. */
export async function resolveOperator(cookieValue: string | null | undefined): Promise<OperatorResult> {
  const row = await readSession(cookieValue, 'operator');
  if (!row || row.purpose !== 'session') return { status: 'none' };
  if (!isPlatformAdmin(row.email)) return { status: 'none' };
  return { status: 'ok', email: row.email };
}
