/**
 * Password hashing. PBKDF2-HMAC-SHA-256 via WebCrypto, 100,000 iterations (the Workers ceiling),
 * a 16-byte random salt, and a pepper that never goes in the database.
 *
 * Stored record (versioned so a later algorithm can rehash on the next successful sign-in):
 *   {"v":1,"algo":"pbkdf2-sha256","iterations":100000,"salt":"<base64>","hash":"<base64>"}
 * The pepper is mixed in as HMAC-SHA256(pepper, password) before PBKDF2. It is not stored.
 * tools/lib/password.mjs produces the same record for the local seed.
 */
import { constantTimeEqual } from './hmac';

export const PASSWORD_VERSION = 1;
export const PASSWORD_ALGO = 'pbkdf2-sha256' as const;
export const PASSWORD_ITERATIONS = 100_000;
export const PASSWORD_MIN = 15;
export const PASSWORD_MAX = 128;
const KEY_BYTES = 32;
const SALT_BYTES = 16;

const enc = new TextEncoder();

/** Long common passwords the length rule does not already reject. Compared case-insensitively. */
const COMMON = new Set([
  'passwordpassword',
  'passwordpassword1',
  '123456789012345',
  '1234567890123456',
  'qwertyuiopasdfg',
  'qwertyuiopasdfgh',
  'aaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaa',
  'letmeinletmein1',
  'letmeinletmein!',
  'iloveyouiloveyou',
  'adminadminadmin',
  'welcomewelcome1',
  'changemechangeme',
  'passw0rdpassw0rd',
  'correcthorsebattery',
  'correcthorsebatterystaple',
  'baseballbaseball',
  'footballfootball',
  'trustno1trustno1',
  'abc123abc123abc',
  'qwertyqwertyqwerty',
  'starwarsstarwars',
  'whateverwhatever',
  'monkeymonkeymonk',
  'princessprincess',
  'dragon123456789',
  'sunshine1234567',
  'mastermastermas',
  'shadowshadowsha',
]);

export interface PasswordRecord {
  v: number;
  algo: typeof PASSWORD_ALGO;
  iterations: number;
  salt: string;
  hash: string;
}

export type PasswordPolicy = 'ok' | 'short' | 'long' | 'common';

export function passwordPolicy(password: string): PasswordPolicy {
  if (password.length < PASSWORD_MIN) return 'short';
  if (password.length > PASSWORD_MAX) return 'long';
  if (COMMON.has(password.toLowerCase())) return 'common';
  if (/^(.)\1+$/.test(password)) return 'common';
  return 'ok';
}

export function passwordPolicyMessage(policy: PasswordPolicy): string | null {
  if (policy === 'short') return `Use at least ${PASSWORD_MIN} characters.`;
  if (policy === 'long') return `Use at most ${PASSWORD_MAX} characters.`;
  if (policy === 'common') return 'That password is too common. Choose another.';
  return null;
}

function b64(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function unb64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function hmacBytes(pepper: string, password: string): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey('raw', enc.encode(pepper), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(password)));
}

async function deriveBits(material: Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', material, 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, key, KEY_BYTES * 8);
  return new Uint8Array(bits);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

export function parsePasswordRecord(stored: string): PasswordRecord | null {
  try {
    const parsed = JSON.parse(stored) as Partial<PasswordRecord>;
    if (parsed.algo !== PASSWORD_ALGO) return null;
    if (typeof parsed.v !== 'number' || typeof parsed.iterations !== 'number') return null;
    if (typeof parsed.salt !== 'string' || typeof parsed.hash !== 'string') return null;
    if (!Number.isInteger(parsed.iterations) || parsed.iterations < 1) return null;
    return parsed as PasswordRecord;
  } catch {
    return null;
  }
}

/** True when a successful check should be written back with the current algorithm. */
export function needsRehash(stored: string): boolean {
  const record = parsePasswordRecord(stored);
  if (!record) return true;
  return record.v !== PASSWORD_VERSION || record.iterations !== PASSWORD_ITERATIONS;
}

/** Hash a password. `iterations` defaults to the Workers cap; tests may pass a lower count. */
export async function hashPassword(password: string, pepper: string, iterations = PASSWORD_ITERATIONS): Promise<string> {
  if (!pepper) throw new Error('AUTH_PASSWORD_PEPPER is not set.');
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const hash = await deriveBits(await hmacBytes(pepper, password), salt, iterations);
  const record: PasswordRecord = {
    v: PASSWORD_VERSION,
    algo: PASSWORD_ALGO,
    iterations,
    salt: b64(salt),
    hash: b64(hash),
  };
  return JSON.stringify(record);
}

export interface VerifyResult {
  ok: boolean;
  /** Write the current record back after a successful sign-in. */
  rehash: boolean;
}

/**
 * Check a typed password. A legacy `pbkdf2$iterations$salt$hash` row (no pepper) still verifies
 * and asks to be rehashed. Anything else is a miss, in about the same time as a real check.
 */
export async function verifyPassword(password: string, stored: string, pepper: string): Promise<VerifyResult> {
  if (!pepper) return { ok: false, rehash: false };
  if (stored.startsWith('pbkdf2$')) return verifyLegacy(password, stored);
  const record = parsePasswordRecord(stored);
  if (!record) {
    await hashPassword(password, pepper, 1).catch(() => undefined);
    return { ok: false, rehash: false };
  }
  let salt: Uint8Array<ArrayBuffer>;
  let expected: Uint8Array;
  try {
    salt = unb64(record.salt);
    expected = unb64(record.hash);
  } catch {
    return { ok: false, rehash: false };
  }
  const actual = await deriveBits(await hmacBytes(pepper, password), salt, record.iterations);
  const ok = sameBytes(actual, expected);
  return { ok, rehash: ok && needsRehash(stored) };
}

async function verifyLegacy(password: string, stored: string): Promise<VerifyResult> {
  const parts = stored.split('$');
  if (parts.length !== 4) return { ok: false, rehash: false };
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 1) return { ok: false, rehash: false };
  let salt: Uint8Array<ArrayBuffer>;
  let expected: Uint8Array;
  try {
    salt = unb64(parts[2] ?? '');
    expected = unb64(parts[3] ?? '');
  } catch {
    return { ok: false, rehash: false };
  }
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, key, KEY_BYTES * 8);
  const ok = sameBytes(new Uint8Array(bits), expected);
  return { ok, rehash: ok };
}

/** Compare two hex strings without short-circuiting. Used by code checks. */
export function hashesMatch(a: string, b: string): boolean {
  return constantTimeEqual(a, b);
}
