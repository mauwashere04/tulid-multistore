import { describe, expect, it } from 'vitest';
import { hashPasswordSync } from '../../../tools/lib/password.mjs';
import {
  PASSWORD_ITERATIONS,
  PASSWORD_VERSION,
  hashPassword,
  needsRehash,
  passwordPolicy,
  verifyPassword,
} from './password';

const PEPPER = 'unit-test-pepper';
const FAST = 1000;

describe('password hashing (PBKDF2-HMAC-SHA-256 + pepper)', () => {
  it('verifies the correct password and rejects a wrong one', async () => {
    const stored = await hashPassword('correct horse battery', PEPPER, FAST);
    expect((await verifyPassword('correct horse battery', stored, PEPPER)).ok).toBe(true);
    expect((await verifyPassword('wrong horse battery', stored, PEPPER)).ok).toBe(false);
    expect((await verifyPassword('', stored, PEPPER)).ok).toBe(false);
  });

  it('uses a random salt, so the same password does not repeat the record', async () => {
    const a = await hashPassword('same-password-value', PEPPER, FAST);
    const b = await hashPassword('same-password-value', PEPPER, FAST);
    expect(a).not.toBe(b);
    expect((await verifyPassword('same-password-value', a, PEPPER)).ok).toBe(true);
    expect((await verifyPassword('same-password-value', b, PEPPER)).ok).toBe(true);
  });

  it('stores a versioned record and asks for a rehash when the parameters are old', async () => {
    const stored = await hashPassword('versioned-password', PEPPER, FAST);
    const record = JSON.parse(stored) as { v: number; algo: string; iterations: number; salt: string; hash: string };
    expect(record.v).toBe(PASSWORD_VERSION);
    expect(record.algo).toBe('pbkdf2-sha256');
    expect(record.iterations).toBe(FAST);
    expect(record.salt.length).toBeGreaterThan(0);
    expect(record.hash.length).toBeGreaterThan(0);
    expect(needsRehash(stored)).toBe(true);
    const current = await hashPassword('versioned-password', PEPPER, PASSWORD_ITERATIONS);
    expect(needsRehash(current)).toBe(false);
    expect((await verifyPassword('versioned-password', current, PEPPER)).ok).toBe(true);
  });

  it('rejects a record that is not this format', async () => {
    expect((await verifyPassword('x', '', PEPPER)).ok).toBe(false);
    expect((await verifyPassword('x', 'plaintext', PEPPER)).ok).toBe(false);
    expect((await verifyPassword('x', 'pbkdf2$abc$salt$hash', PEPPER)).ok).toBe(false);
  });

  it('blocks a short password and a common password, and allows a long one of any characters', () => {
    expect(passwordPolicy('short-password')).toBe('short');
    expect(passwordPolicy('passwordpassword')).toBe('common');
    expect(passwordPolicy('local-dev-password-1')).toBe('ok');
    expect(passwordPolicy('correct horse 電池 staple!!')).toBe('ok');
  });

  it('the default iteration count is the Workers cap', () => {
    expect(PASSWORD_ITERATIONS).toBe(100_000);
  });

  it('verifies a record produced by the node seed', async () => {
    const stored = hashPasswordSync('local-dev-password-1', PEPPER, FAST);
    expect((await verifyPassword('local-dev-password-1', stored, PEPPER)).ok).toBe(true);
    expect((await verifyPassword('other-password-value', stored, PEPPER)).ok).toBe(false);
  });
});
