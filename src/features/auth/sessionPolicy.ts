/**
 * Server-side session expiry. The cookie is only an id; these windows are checked on every read.
 * Operator and store admin: 12 hours idle, 7 days absolute. Customer: 14 days idle, 30 days absolute.
 */
export type SessionKind = 'operator' | 'admin' | 'customer';
export type SessionPurpose = 'session' | 'set-password' | 'reset';

export interface SessionLimits {
  idle: number;
  absolute: number;
}

export const SESSION_LIMITS: Record<SessionKind, SessionLimits> = {
  operator: { idle: 12 * 3600, absolute: 7 * 24 * 3600 },
  admin: { idle: 12 * 3600, absolute: 7 * 24 * 3600 },
  customer: { idle: 14 * 24 * 3600, absolute: 30 * 24 * 3600 },
};

export interface SessionClock {
  createdAt: number;
  lastSeenAt: number;
  absoluteExpiresAt: number;
}

export type SessionLiveness = 'ok' | 'idle' | 'absolute';

export function sessionLiveness(row: SessionClock, nowSeconds: number, limits: SessionLimits): SessionLiveness {
  if (nowSeconds >= row.absoluteExpiresAt || nowSeconds - row.createdAt >= limits.absolute) return 'absolute';
  if (nowSeconds - row.lastSeenAt >= limits.idle) return 'idle';
  return 'ok';
}

export interface SessionRef {
  id: string;
  kind: SessionKind;
  email: string;
}

/** Drop the session a logout POST named. */
export function withoutSession<T extends { id: string }>(rows: readonly T[], id: string): T[] {
  return rows.filter((row) => row.id !== id);
}

/** Password change keeps the current session and drops every other one for this person and kind. */
export function withoutOtherSessions<T extends SessionRef>(rows: readonly T[], kind: SessionKind, email: string, keepId: string | null): T[] {
  const addr = email.trim().toLowerCase();
  return rows.filter((row) => row.kind !== kind || row.email.trim().toLowerCase() !== addr || (keepId != null && row.id === keepId));
}
