import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { PlatformDb } from '../tenant/tenantDb';
import { codeIssueDecision } from './codes';
import {
  CODE_IP_HOURLY_CAP,
  PASSWORD_COOLDOWN,
  clearPasswordFailures,
  passwordCooldown,
  recordPasswordFailure,
  takeCodeSendSlot,
  throttleIpKey,
} from './throttle';

const NOW = 1_700_000_000;
const EMAIL = 'owner@example.test';
const IP = 'a'.repeat(32);

describe('auth throttle', () => {
  let pool: Awaited<ReturnType<typeof openPoolDb>>;
  let db: PlatformDb;

  beforeAll(async () => {
    pool = await openPoolDb();
    db = new PlatformDb(pool.d1);
  });

  afterAll(async () => {
    await pool?.dispose();
  });

  beforeEach(async () => {
    await pool.d1.prepare('DELETE FROM auth_throttle').run();
  });

  it('locks on the fifth miss, for that email and for that address', async () => {
    for (let i = 0; i < 4; i++) {
      expect(await recordPasswordFailure(db, EMAIL, IP, NOW)).toBe(0);
      expect(await passwordCooldown(db, EMAIL, IP, NOW)).toBe(0);
    }
    expect(await recordPasswordFailure(db, EMAIL, IP, NOW)).toBe(PASSWORD_COOLDOWN);
    expect(await passwordCooldown(db, EMAIL, 'b'.repeat(32), NOW + 1)).toBeGreaterThan(0);
    expect(await passwordCooldown(db, 'other@example.test', IP, NOW + 1)).toBeGreaterThan(0);
  });

  it('prunes the lock when the window ends, so four new misses do not lock', async () => {
    for (let i = 0; i < 5; i++) await recordPasswordFailure(db, EMAIL, IP, NOW);
    const later = NOW + PASSWORD_COOLDOWN + 1;
    expect(await passwordCooldown(db, EMAIL, IP, later)).toBe(0);
    for (let i = 0; i < 4; i++) expect(await recordPasswordFailure(db, EMAIL, IP, later)).toBe(0);
    expect(await passwordCooldown(db, EMAIL, IP, later)).toBe(0);
  });

  it('writes only the email row when there is no address', async () => {
    await recordPasswordFailure(db, EMAIL, null, NOW);
    const rows = await db.prepare('SELECT key FROM auth_throttle').all<{ key: string }>();
    expect(rows.results?.map((row) => row.key)).toEqual([`pw:e:${EMAIL}`]);
  });

  it('clears both rows, and a delete with nothing to remove changes no rows', async () => {
    await recordPasswordFailure(db, EMAIL, IP, NOW);
    await clearPasswordFailures(db, EMAIL, IP);
    const left = await db.prepare('SELECT COUNT(*) AS n FROM auth_throttle').first<{ n: number }>();
    expect(left?.n).toBe(0);
    const again = await db.prepare('DELETE FROM auth_throttle WHERE key IN (?1, ?2)').bind(`pw:e:${EMAIL}`, `pw:i:${IP}`).run();
    expect(again.meta.changes).toBe(0);
  });

  it('allows ten code sends an hour, then one more in the next hour, and skips the query with no address', async () => {
    for (let i = 0; i < CODE_IP_HOURLY_CAP; i++) expect(await takeCodeSendSlot(db, IP, NOW)).toBe(true);
    expect(await takeCodeSendSlot(db, IP, NOW)).toBe(false);
    const full = await db.prepare('SELECT COUNT(*) AS n FROM auth_throttle').first<{ n: number }>();
    expect(full?.n).toBe(1);
    expect(await takeCodeSendSlot(db, IP, NOW + 3600)).toBe(true);
    const before = await db.prepare('SELECT COUNT(*) AS n FROM auth_throttle').first<{ n: number }>();
    expect(await takeCodeSendSlot(db, null, NOW)).toBe(true);
    const after = await db.prepare('SELECT COUNT(*) AS n FROM auth_throttle').first<{ n: number }>();
    expect(after?.n).toBe(before?.n);
  });

  it('hashes the connecting address and stores nothing when the header is missing', async () => {
    expect(await throttleIpKey(new Request('https://store.example/app/login'))).toBeNull();
    expect(await throttleIpKey(new Request('https://store.example/app/login', { headers: { 'cf-connecting-ip': '   ' } }))).toBeNull();
    const key = await throttleIpKey(new Request('https://store.example/app/login', { headers: { 'cf-connecting-ip': '203.0.113.8' } }));
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(key).not.toContain('203.0.113.8');
  });

  it('a password lock does not stop a code, and does not use up a code-send slot', async () => {
    for (let i = 0; i < 5; i++) await recordPasswordFailure(db, EMAIL, IP, NOW);
    expect(await passwordCooldown(db, EMAIL, IP, NOW + 1)).toBeGreaterThan(0);
    expect(codeIssueDecision([], NOW + 1)).toBe('ok');
    expect(await takeCodeSendSlot(db, IP, NOW + 1)).toBe(true);
  });

  it('keeps sign-in throttles out of KV', () => {
    const flow = readFileSync(new URL('./flow.ts', import.meta.url), 'utf8');
    const throttle = readFileSync(new URL('./throttle.ts', import.meta.url), 'utf8');
    for (const source of [flow, throttle]) {
      expect(source).not.toContain('PLATFORM_KV');
      expect(source).not.toContain('memoryKv');
      expect(source).not.toContain('RateKv');
    }
  });
});
