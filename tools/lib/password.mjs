// Node mirror of src/features/auth/password.ts for the local seed. Same pepper, HMAC, PBKDF2, and JSON record.
import { createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { DEV_PASSWORD } from './dev-accounts.mjs';

export { DEV_PASSWORD };
export const PASSWORD_ITERATIONS = 100_000;

/** HMAC-SHA256(pepper, password), then PBKDF2-HMAC-SHA256 at 100,000 iterations, 16-byte salt. */
export function hashPasswordSync(password, pepper, iterations = PASSWORD_ITERATIONS) {
  if (!pepper) throw new Error('AUTH_PASSWORD_PEPPER is not set.');
  const material = createHmac('sha256', pepper).update(password, 'utf8').digest();
  const salt = randomBytes(16);
  const hash = pbkdf2Sync(material, salt, iterations, 32, 'sha256');
  return JSON.stringify({
    v: 1,
    algo: 'pbkdf2-sha256',
    iterations,
    salt: salt.toString('base64'),
    hash: hash.toString('base64'),
  });
}

export function readPepper(text) {
  const match = /^AUTH_PASSWORD_PEPPER=(.*)$/m.exec(text);
  const value = match?.[1]?.trim() ?? '';
  if (!value) throw new Error('AUTH_PASSWORD_PEPPER missing from .dev.vars');
  return value;
}
