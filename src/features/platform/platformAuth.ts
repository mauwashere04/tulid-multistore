import type { AstroCookies } from 'astro';
import { env } from 'cloudflare:workers';
import type { KVNamespace } from '@cloudflare/workers-types';
import { sessionCookieName, sessionCookieOptions } from '../auth/cookies';
import { deriveSecret } from '../auth/derive';
import { b64urlDecode, b64urlEncode, constantTimeEqual, hmacHex, randomNonce } from '../auth/hmac';
import type { Role } from '../auth/roles';
import { SESSION_LIMITS } from '../auth/sessionPolicy';
import { createSession, deleteSession, readSession } from '../auth/store';

/**
 * Sign-in for the platform operator, on the platform hostname only. Separate from the store admins on purpose:
 * no database (so no D1 slot), its own signing keys, its own host-only cookie, and a hard allowlist.
 *
 *   operators   PLATFORM_ADMINS (comma separated emails, a Worker var). Removing an address ends its sessions on the
 *               next request, because the session is re-checked against the list.
 *   sign-in     emailed single-use link, like the stores: token = base64url(payload) "." hex(HMAC(derive("plink", "_platform")))
 *               payload { k:'plogin', s:'_platform', e, n, x }. Single use is a KV key pl:<nonce> (TTL 10 min) deleted on use.
 *               KV is not atomic, so two simultaneous requests could both spend one link. The link goes only to the
 *               operator's own mailbox, so this is accepted and listed in M1-RESULTS.md.
 *   session     cookie sp-op (http) or __Host-sp-op (https). The value is an opaque id. The row lives in
 *               auth_sessions: 12h idle, 7 days absolute. Path=/, no Domain. Removing the address from
 *               PLATFORM_ADMINS ends the session on the next request.
 *
 * Production email for these links does not exist yet (OPEN risk, M1-RESULTS.md): local development captures them.
 */
export const PLATFORM_SLUG = '_platform';
export const PLATFORM_COOKIE = 'sp-op';
export const PLATFORM_LINK_TTL = 600;
export const PLATFORM_SESSION_TTL = 8 * 3600;
export const PLATFORM_COOLDOWN = 60;

const kv = (): KVNamespace => {
  const k = (env as unknown as { PLATFORM_KV?: KVNamespace }).PLATFORM_KV;
  if (!k) throw new Error('PLATFORM_KV binding is missing (wrangler.jsonc kv_namespaces).');
  return k;
};

export const normalizeOperatorEmail = (email: string) => email.trim().toLowerCase();

export function platformAdmins(): string[] {
  const raw = (env as unknown as { PLATFORM_ADMINS?: string }).PLATFORM_ADMINS ?? '';
  return raw.split(',').map(normalizeOperatorEmail).filter(Boolean);
}
export const isPlatformAdmin = (email: string | null | undefined) => !!email && platformAdmins().includes(normalizeOperatorEmail(email));

interface LinkPayload {
  k: 'plogin';
  s: typeof PLATFORM_SLUG;
  e: string;
  n: string;
  x: number;
}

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

async function open<T>(purpose: string, value: string | null | undefined): Promise<T | null> {
  if (!value || value.length > 2048) return null;
  const [body, sig, extra] = value.split('.');
  if (!body || !sig || extra !== undefined) return null;
  const json = b64urlDecode(body);
  if (!json) return null;
  let payload: T;
  try {
    payload = JSON.parse(json) as T;
  } catch {
    return null;
  }
  const expected = await hmacHex(await deriveSecret(purpose, PLATFORM_SLUG), body);
  return constantTimeEqual(sig, expected) ? payload : null;
}

/** Test and tool hook: sign a session with any role. The Worker itself only ever signs role 'platform'. */
export const signPlatformSession = (payload: SessionPayload) => sign('psession', payload);

// ── sign-in links ───────────────────────────────────────────────────────────────────────────────────────────

export async function issuePlatformLink(email: string): Promise<{ token: string; nonce: string }> {
  const e = normalizeOperatorEmail(email);
  const payload: LinkPayload = { k: 'plogin', s: PLATFORM_SLUG, e, n: randomNonce(), x: Math.floor(Date.now() / 1000) + PLATFORM_LINK_TTL };
  const token = await sign('plink', payload);
  await kv().put(`pl:${payload.n}`, e, { expirationTtl: PLATFORM_LINK_TTL });
  await kv().put(`plcool:${e}`, '1', { expirationTtl: PLATFORM_COOLDOWN });
  return { token, nonce: payload.n };
}

/**
 * The cost of an operator sign-in request with nothing to issue: the cooldown read, one HMAC and the same two KV writes,
 * to throwaway keys that expire at KV's minimum TTL. Run for an address that is not an operator (or is in its cooldown) so
 * the answer does not come back faster than for a real operator. Approximate by design.
 */
export async function padPlatformLink(): Promise<void> {
  await kv().get('plcool:pad@invalid.example');
  const nonce = randomNonce();
  await sign('plink', { k: 'plogin', s: PLATFORM_SLUG, e: 'pad@invalid.example', n: nonce, x: Math.floor(Date.now() / 1000) });
  await kv().put(`plpad:${nonce}`, '1', { expirationTtl: 60 });
  await kv().put('plpad:cool', '1', { expirationTtl: 60 });
}

/** Signature, expiry and allowlist, with no KV access: enough to show the confirmation page. */
export async function readPlatformLink(token: string | null | undefined): Promise<{ email: string; nonce: string } | null> {
  const p = await open<LinkPayload>('plink', token);
  if (!p || p.k !== 'plogin' || p.s !== PLATFORM_SLUG || typeof p.e !== 'string' || typeof p.n !== 'string' || typeof p.x !== 'number') return null;
  if (p.x <= Math.floor(Date.now() / 1000) || !isPlatformAdmin(p.e)) return null;
  return { email: p.e, nonce: p.n };
}

/** Spend a link. Returns the operator's email, or null if it is invalid, expired, already used or not an operator. */
export async function consumePlatformLink(token: string | null | undefined): Promise<string | null> {
  const link = await readPlatformLink(token);
  if (!link) return null;
  const key = `pl:${link.nonce}`;
  const stored = await kv().get(key);
  if (stored !== link.email) return null;
  await kv().delete(key);
  return link.email;
}

export async function recentPlatformLink(email: string): Promise<boolean> {
  return (await kv().get(`plcool:${normalizeOperatorEmail(email)}`)) !== null;
}

// ── sessions ────────────────────────────────────────────────────────────────────────────────────────────────

async function credentialVersion(): Promise<number> {
  return Number(await kv().get('platform:cv')) || 1;
}

/** "Sign out everywhere" for the platform operator. */
export async function bumpPlatformVersion(): Promise<void> {
  await kv().put('platform:cv', String((await credentialVersion()) + 1));
}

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
