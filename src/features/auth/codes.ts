/**
 * Email codes: 6 digits, 10 minutes, single use, hashed at rest, 5 wrong tries voids the code,
 * 60 seconds between sends, 5 sends an hour. The rules are pure so the tests don't need D1.
 */
import { hashesMatch } from './password';

export const CODE_TTL_SECONDS = 10 * 60;
export const CODE_MAX_ATTEMPTS = 5;
export const CODE_RESEND_COOLDOWN = 60;
export const CODE_HOURLY_CAP = 5;

export type CodeDecision = 'ok' | 'cooldown' | 'hourly';

/** Whether another code may be sent. `createdAts` is every code for this email and audience, newest irrelevant. */
export function codeIssueDecision(createdAts: readonly number[], nowSeconds: number): CodeDecision {
  let latest = 0;
  let inHour = 0;
  for (const at of createdAts) {
    if (at > latest) latest = at;
    if (nowSeconds - at < 3600) inHour += 1;
  }
  if (latest && nowSeconds - latest < CODE_RESEND_COOLDOWN) return 'cooldown';
  if (inHour >= CODE_HOURLY_CAP) return 'hourly';
  return 'ok';
}

export interface CodeAttempt {
  hash: string;
  expiresAt: number;
  attempts: number;
  usedAt: number | null;
}

export type CodeVerdict = 'ok' | 'bad';

/**
 * One guess. A miss increments attempts; the fifth miss voids the code. A hit marks it used.
 * Expired, used, or unknown codes are the same verdict (`bad`) so the page can say one thing.
 */
export function judgeCode(row: CodeAttempt | null, presentedHash: string, nowSeconds: number): { verdict: CodeVerdict; row: CodeAttempt | null } {
  if (!row || row.usedAt != null || row.expiresAt <= nowSeconds) return { verdict: 'bad', row };
  if (!hashesMatch(row.hash, presentedHash)) {
    const attempts = row.attempts + 1;
    const usedAt = attempts >= CODE_MAX_ATTEMPTS ? nowSeconds : null;
    return { verdict: 'bad', row: { ...row, attempts, usedAt } };
  }
  return { verdict: 'ok', row: { ...row, usedAt: nowSeconds } };
}

/** Six digits, rejection-sampled so the modulo is unbiased. */
export function randomCode(): string {
  const buf = new Uint32Array(1);
  const limit = 0x1_0000_0000 - (0x1_0000_0000 % 1_000_000);
  let n = 0;
  do {
    crypto.getRandomValues(buf);
    n = buf[0] ?? 0;
  } while (n >= limit);
  return String(n % 1_000_000).padStart(6, '0');
}

const enc = new TextEncoder();

/** HMAC-SHA256(pepper, code) as hex. The plaintext code is never stored. */
export async function hashCode(code: string, pepper: string): Promise<string> {
  if (!pepper) throw new Error('AUTH_PASSWORD_PEPPER is not set.');
  const key = await crypto.subtle.importKey('raw', enc.encode(pepper), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(code));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
