import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { PlatformDb } from '../tenant/tenantDb';
import { judgeCode, codeIssueDecision, CODE_TTL_SECONDS, CODE_MAX_ATTEMPTS } from './codes';
import { devAssistHtml } from './signinPages';
import { memoryKv, passwordCooldown, recordPasswordFailure } from './passwordRate';
import { sessionLiveness, SESSION_LIMITS, withoutOtherSessions, withoutSession } from './sessionPolicy';
import { createSession, deleteOtherSessions, deleteSession, readSession } from './store';

describe('email codes', () => {
  const row = { hash: 'abc', expiresAt: 1_000 + CODE_TTL_SECONDS, attempts: 0, usedAt: null as number | null };

  it('accepts the matching code once, then rejects it', () => {
    const first = judgeCode(row, 'abc', 1_100);
    expect(first.verdict).toBe('ok');
    expect(first.row?.usedAt).toBe(1_100);
    expect(judgeCode(first.row, 'abc', 1_101).verdict).toBe('bad');
  });

  it('rejects an expired code and voids the code on the fifth miss', () => {
    expect(judgeCode(row, 'abc', row.expiresAt).verdict).toBe('bad');
    let current = { ...row };
    for (let i = 0; i < CODE_MAX_ATTEMPTS - 1; i++) {
      const step = judgeCode(current, 'nope', 1_100);
      expect(step.verdict).toBe('bad');
      current = step.row!;
      expect(current.usedAt).toBeNull();
    }
    const fifth = judgeCode(current, 'nope', 1_100);
    expect(fifth.verdict).toBe('bad');
    expect(fifth.row?.attempts).toBe(CODE_MAX_ATTEMPTS);
    expect(fifth.row?.usedAt).not.toBeNull();
    expect(judgeCode(fifth.row, 'abc', 1_101).verdict).toBe('bad');
  });

  it('a password cooldown does not stop a code from being issued', async () => {
    const kv = memoryKv();
    const now = 10_000;
    for (let i = 0; i < 5; i++) await recordPasswordFailure(kv, 'owner@example.test', '203.0.113.8', now);
    expect(await passwordCooldown(kv, 'owner@example.test', '203.0.113.8', now + 1)).toBeGreaterThan(0);
    expect(codeIssueDecision([], now + 1)).toBe('ok');
  });
});

describe('sessions', () => {
  const limits = SESSION_LIMITS.admin;

  it('expires on idle and on the absolute window', () => {
    const created = 1_000;
    const row = { createdAt: created, lastSeenAt: created, absoluteExpiresAt: created + limits.absolute };
    expect(sessionLiveness(row, created + limits.idle - 1, limits)).toBe('ok');
    expect(sessionLiveness({ ...row, lastSeenAt: created }, created + limits.idle, limits)).toBe('idle');
    expect(sessionLiveness({ ...row, lastSeenAt: created + limits.absolute - 10 }, created + limits.absolute, limits)).toBe('absolute');
  });

  it('a logout POST drops that session, and a password change drops the others', () => {
    const rows = [
      { id: 'a', kind: 'admin' as const, email: 'a@b.co' },
      { id: 'b', kind: 'admin' as const, email: 'a@b.co' },
      { id: 'c', kind: 'customer' as const, email: 'a@b.co' },
    ];
    expect(withoutSession(rows, 'a').map((row) => row.id)).toEqual(['b', 'c']);
    expect(withoutOtherSessions(rows, 'admin', 'a@b.co', 'b').map((row) => row.id)).toEqual(['b', 'c']);
    expect(withoutOtherSessions(rows, 'admin', 'a@b.co', null)).toEqual([rows[2]]);
  });
});

describe('session rows', () => {
  let pool: Awaited<ReturnType<typeof openPoolDb>>;
  let db: PlatformDb;
  beforeAll(async () => {
    pool = await openPoolDb();
    db = new PlatformDb(pool.d1);
  });
  afterAll(async () => {
    await pool?.dispose();
  });

  it('POST logout deletes the server session, and a password change keeps only the current one', async () => {
    const current = await createSession({ kind: 'admin', email: 'revoke@example.test', purpose: 'session', activeTenantId: null }, db);
    const other = await createSession({ kind: 'admin', email: 'revoke@example.test', purpose: 'session', activeTenantId: null }, db);
    await deleteSession(current.id, db);
    expect(await readSession(current.id, 'admin', db)).toBeNull();
    expect(await readSession(other.id, 'admin', db)).not.toBeNull();
    const kept = await createSession({ kind: 'admin', email: 'revoke@example.test', purpose: 'session', activeTenantId: null }, db);
    await deleteOtherSessions('admin', 'revoke@example.test', kept.id, db);
    expect(await readSession(other.id, 'admin', db)).toBeNull();
    expect(await readSession(kept.id, 'admin', db)).not.toBeNull();
  });
});

describe('development codes stay off production pages', () => {
  it('does not render a code or a sign-in link when dev is false', () => {
    const html = devAssistHtml(false, '123456', '/app/code', 'owner@example.test');
    expect(html).toBe('');
    expect(html).not.toContain('123456');
    expect(devAssistHtml(true, '123456', '/app/code', 'owner@example.test')).toContain('123456');
    expect(devAssistHtml(true, '123456', '/app/code', 'owner@example.test')).toContain('Sign in now');
  });
});
