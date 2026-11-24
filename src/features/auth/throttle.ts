import type { PlatformDb } from '../tenant/tenantDb';

/** Misses on one email or one address before a password cooldown starts. */
export const PASSWORD_FAILS = 5;
/** How long a password cooldown lasts, in seconds. */
export const PASSWORD_COOLDOWN = 15 * 60;
/** Code sends one address may start in one hour. */
export const CODE_IP_HOURLY_CAP = 10;

const emailKey = (email: string) => `pw:e:${email}`;
const passwordIpKey = (ipKey: string) => `pw:i:${ipKey}`;
const codeIpKey = (ipKey: string, now: number) => `code:i:${ipKey}:${Math.floor(now / 3600)}`;

/** 127.0.0.0/8, ::1, and IPv4-mapped loopback. Local dev sends every request from one of these. */
const LOOPBACK_IP = /^(?:127\.(?:\d{1,3}\.){2}\d{1,3}|::1|::ffff:127\.(?:\d{1,3}\.){2}\d{1,3})$/i;

function isLoopbackIp(ip: string): boolean {
  return LOOPBACK_IP.test(ip);
}

/**
 * A stable key for the connecting address, or null when Cloudflare did not send one.
 * In local dev a loopback address is also null: every request shares it, so a per-IP
 * cap would trip inside a single run. Per-email limits still apply. Production builds
 * compile `import.meta.env.DEV` to false, so a loopback address is counted there.
 * The row stores 16 bytes of SHA-256, never the address itself.
 */
export async function throttleIpKey(request: Request): Promise<string | null> {
  const ip = request.headers.get('cf-connecting-ip')?.trim();
  if (!ip) return null;
  if (import.meta.env.DEV && isLoopbackIp(ip)) return null;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`auth-throttle:${ip}`)));
  return [...digest.slice(0, 16)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function passwordKeys(email: string, ipKey: string | null): string[] {
  const keys = [emailKey(email)];
  if (ipKey) keys.push(passwordIpKey(ipKey));
  return keys;
}

/** Seconds until this email or address may try a password again. 0 means they may try now. No writes. */
export async function passwordCooldown(db: PlatformDb, email: string, ipKey: string | null, now: number): Promise<number> {
  const keys = passwordKeys(email, ipKey);
  const placeholders = keys.map((_, index) => `?${index + 2}`).join(', ');
  const row = await db
    .prepare(`SELECT MAX(locked_until) AS until FROM auth_throttle WHERE key IN (${placeholders}) AND locked_until > ?1`)
    .bind(now, ...keys)
    .first<{ until: number | null }>();
  const until = row?.until ?? 0;
  return until > now ? until - now : 0;
}

/**
 * Record one password miss. Five misses lock that key for PASSWORD_COOLDOWN.
 * Returns the cooldown length when this miss started a lock, otherwise 0.
 */
export async function recordPasswordFailure(db: PlatformDb, email: string, ipKey: string | null, now: number): Promise<number> {
  const keys = passwordKeys(email, ipKey);
  const expires = now + PASSWORD_COOLDOWN;
  const counted = await db.batch<{ hits: number }>([
    db.prepare('DELETE FROM auth_throttle WHERE expires_at <= ?1').bind(now),
    ...keys.map((key) =>
      db
        .prepare(
          `INSERT INTO auth_throttle (key, hits, locked_until, expires_at) VALUES (?1, 1, 0, ?2)
           ON CONFLICT(key) DO UPDATE SET hits = hits + 1, expires_at = ?2
           RETURNING hits`,
        )
        .bind(key, expires),
    ),
  ]);
  const locked = keys.filter((_, index) => (counted[index + 1]?.results?.[0]?.hits ?? 0) >= PASSWORD_FAILS);
  if (locked.length === 0) return 0;
  await db.batch(
    locked.map((key) =>
      db.prepare('UPDATE auth_throttle SET hits = 0, locked_until = ?2, expires_at = ?2 WHERE key = ?1').bind(key, expires),
    ),
  );
  return PASSWORD_COOLDOWN;
}

/** Drop this email's and address's password rows. A clean sign-in with no rows changes nothing. */
export async function clearPasswordFailures(db: PlatformDb, email: string, ipKey: string | null): Promise<void> {
  const keys = passwordKeys(email, ipKey);
  const placeholders = keys.map((_, index) => `?${index + 1}`).join(', ');
  await db.prepare(`DELETE FROM auth_throttle WHERE key IN (${placeholders})`).bind(...keys).run();
}

/**
 * Take one code-send slot for this address in the current hour. True, and no query, when there is no address.
 * Over the cap the upsert matches no row, so that request writes nothing.
 */
export async function takeCodeSendSlot(db: PlatformDb, ipKey: string | null, now: number, cap = CODE_IP_HOURLY_CAP): Promise<boolean> {
  if (!ipKey) return true;
  const bucket = Math.floor(now / 3600);
  const [, upsert] = await db.batch<{ hits: number }>([
    db.prepare('DELETE FROM auth_throttle WHERE expires_at <= ?1').bind(now),
    db
      .prepare(
        `INSERT INTO auth_throttle (key, hits, locked_until, expires_at) VALUES (?1, 1, 0, ?2)
         ON CONFLICT(key) DO UPDATE SET hits = hits + 1 WHERE hits < ?3
         RETURNING hits`,
      )
      .bind(codeIpKey(ipKey, now), (bucket + 1) * 3600, cap),
  ]);
  return (upsert.results?.length ?? 0) > 0;
}
