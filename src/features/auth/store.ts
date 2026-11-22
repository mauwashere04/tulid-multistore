/**
 * Accounts, sessions, and codes in the pooled database (platform tables, no tenant_id).
 * The cookie never holds this data; it holds the session id only.
 */
import { platformDb } from '../tenant/context';
import type { PlatformDb } from '../tenant/tenantDb';
import { CODE_TTL_SECONDS, hashCode, judgeCode, type CodeAttempt } from './codes';
import { b64urlEncode } from './hmac';
import { SESSION_LIMITS, sessionLiveness, type SessionKind, type SessionPurpose } from './sessionPolicy';

const db = (): PlatformDb => platformDb();

export interface AccountRow {
  email: string;
  password_record: string | null;
  must_set_password: number;
}

export interface SessionRow {
  id: string;
  kind: SessionKind;
  email: string;
  purpose: SessionPurpose;
  active_tenant_id: string | null;
  via_platform: number;
  created_at: number;
  last_seen_at: number;
  absolute_expires_at: number;
}

export interface CodeRow {
  id: string;
  email: string;
  audience: SessionKind;
  tenant_id: string | null;
  purpose: 'login' | 'reset';
  code_hash: string;
  expires_at: number;
  attempts: number;
  used_at: number | null;
  created_at: number;
}

const nowSec = () => Math.floor(Date.now() / 1000);

export function newId(): string {
  return b64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
}

export async function getAccount(email: string, database: PlatformDb = db()): Promise<AccountRow | null> {
  return database
    .prepare('SELECT email, password_record, must_set_password FROM auth_accounts WHERE email = ?1')
    .bind(email)
    .first<AccountRow>();
}

export async function ensureAccount(email: string, database: PlatformDb = db()): Promise<void> {
  await database
    .prepare('INSERT INTO auth_accounts (email, must_set_password) VALUES (?1, 1) ON CONFLICT(email) DO NOTHING')
    .bind(email)
    .run();
}

export async function savePassword(email: string, record: string, database: PlatformDb = db()): Promise<void> {
  await database
    .prepare(
      `INSERT INTO auth_accounts (email, password_record, must_set_password, updated_at)
       VALUES (?1, ?2, 0, datetime('now'))
       ON CONFLICT(email) DO UPDATE SET password_record = excluded.password_record, must_set_password = 0, updated_at = datetime('now')`,
    )
    .bind(email, record)
    .run();
}

export async function createSession(
  input: { kind: SessionKind; email: string; purpose?: SessionPurpose; activeTenantId?: string | null; viaPlatform?: boolean },
  database: PlatformDb = db(),
): Promise<SessionRow> {
  const now = nowSec();
  const row: SessionRow = {
    id: newId(),
    kind: input.kind,
    email: input.email.trim().toLowerCase(),
    purpose: input.purpose ?? 'session',
    active_tenant_id: input.activeTenantId ?? null,
    via_platform: input.viaPlatform ? 1 : 0,
    created_at: now,
    last_seen_at: now,
    absolute_expires_at: now + SESSION_LIMITS[input.kind].absolute,
  };
  await database
    .prepare(
      `INSERT INTO auth_sessions (id, kind, email, purpose, active_tenant_id, via_platform, created_at, last_seen_at, absolute_expires_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
    )
    .bind(row.id, row.kind, row.email, row.purpose, row.active_tenant_id, row.via_platform, row.created_at, row.last_seen_at, row.absolute_expires_at)
    .run();
  return row;
}

/** The live session, or null. Idle and absolute expiry are deleted here. */
export async function readSession(id: string | null | undefined, kind: SessionKind, database: PlatformDb = db(), now = nowSec()): Promise<SessionRow | null> {
  if (!id || id.length > 128) return null;
  const row = await database
    .prepare(
      `SELECT id, kind, email, purpose, active_tenant_id, via_platform, created_at, last_seen_at, absolute_expires_at
       FROM auth_sessions WHERE id = ?1 AND kind = ?2`,
    )
    .bind(id, kind)
    .first<SessionRow>();
  if (!row) return null;
  const live = sessionLiveness(
    { createdAt: row.created_at, lastSeenAt: row.last_seen_at, absoluteExpiresAt: row.absolute_expires_at },
    now,
    SESSION_LIMITS[kind],
  );
  if (live !== 'ok') {
    await deleteSession(row.id, database);
    return null;
  }
  if (now - row.last_seen_at >= 60) {
    await database.prepare('UPDATE auth_sessions SET last_seen_at = ?1 WHERE id = ?2').bind(now, row.id).run();
    row.last_seen_at = now;
  }
  return row;
}

export async function deleteSession(id: string, database: PlatformDb = db()): Promise<void> {
  await database.prepare('DELETE FROM auth_sessions WHERE id = ?1').bind(id).run();
}

/** Password change keeps `keepId`. A reset passes null and drops every session of this kind. */
export async function deleteOtherSessions(kind: SessionKind, email: string, keepId: string | null, database: PlatformDb = db()): Promise<void> {
  if (keepId) {
    await database.prepare('DELETE FROM auth_sessions WHERE kind = ?1 AND email = ?2 AND id <> ?3').bind(kind, email, keepId).run();
  } else {
    await database.prepare('DELETE FROM auth_sessions WHERE kind = ?1 AND email = ?2').bind(kind, email).run();
  }
}

export async function deleteSessionsForEmail(email: string, database: PlatformDb = db()): Promise<void> {
  await database.prepare('DELETE FROM auth_sessions WHERE email = ?1').bind(email.trim().toLowerCase()).run();
}

export async function setSessionPurpose(id: string, purpose: SessionPurpose, database: PlatformDb = db()): Promise<void> {
  await database.prepare('UPDATE auth_sessions SET purpose = ?1 WHERE id = ?2').bind(purpose, id).run();
}

export async function setSessionTenant(id: string, tenantId: string, database: PlatformDb = db()): Promise<void> {
  await database.prepare('UPDATE auth_sessions SET active_tenant_id = ?1, purpose = ?2 WHERE id = ?3').bind(tenantId, 'session', id).run();
}

export async function listSessionIds(kind: SessionKind, email: string, database: PlatformDb = db()): Promise<string[]> {
  const { results } = await database.prepare('SELECT id FROM auth_sessions WHERE kind = ?1 AND email = ?2').bind(kind, email).all<{ id: string }>();
  return (results ?? []).map((row) => row.id);
}

export async function codeTimestamps(
  email: string,
  audience: SessionKind,
  purpose: 'login' | 'reset',
  tenantId: string | null,
  database: PlatformDb = db(),
): Promise<number[]> {
  const { results } = await database
    .prepare(
      `SELECT created_at FROM auth_codes WHERE email = ?1 AND audience = ?2 AND purpose = ?3
       AND ((?4 IS NULL AND tenant_id IS NULL) OR tenant_id = ?4)`,
    )
    .bind(email, audience, purpose, tenantId)
    .all<{ created_at: number }>();
  return (results ?? []).map((row) => row.created_at);
}

export async function insertCode(
  input: { email: string; audience: SessionKind; tenantId: string | null; purpose: 'login' | 'reset'; code: string; pepper: string },
  database: PlatformDb = db(),
): Promise<void> {
  const now = nowSec();
  await database
    .prepare(
      `INSERT INTO auth_codes (id, email, audience, tenant_id, purpose, code_hash, expires_at, attempts, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8)`,
    )
    .bind(newId(), input.email, input.audience, input.tenantId, input.purpose, await hashCode(input.code, input.pepper), now + CODE_TTL_SECONDS, now)
    .run();
}

/** The newest code that has not been used. Expired rows are still returned so the verdict can void them. */
export async function latestCode(
  email: string,
  audience: SessionKind,
  purpose: 'login' | 'reset',
  tenantId: string | null,
  database: PlatformDb = db(),
): Promise<CodeRow | null> {
  return database
    .prepare(
      `SELECT id, email, audience, tenant_id, purpose, code_hash, expires_at, attempts, used_at, created_at
       FROM auth_codes WHERE email = ?1 AND audience = ?2 AND purpose = ?3
         AND ((?4 IS NULL AND tenant_id IS NULL) OR tenant_id = ?4)
         AND used_at IS NULL
       ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(email, audience, purpose, tenantId)
    .first<CodeRow>();
}

export async function applyCodeVerdict(id: string, row: CodeAttempt, database: PlatformDb = db()): Promise<void> {
  await database
    .prepare('UPDATE auth_codes SET attempts = ?1, used_at = ?2 WHERE id = ?3')
    .bind(row.attempts, row.usedAt, id)
    .run();
}

export { judgeCode };
