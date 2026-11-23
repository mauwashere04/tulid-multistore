import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SIGNIN_COPY } from './signinPages';
import {
  asStoreScreen,
  clearDevCodes,
  operatorCodeScreen,
  operatorDevCode,
  operatorDevHint,
  operatorLoginScreen,
  peekDevCode,
  rememberDevCode,
} from './operatorScreen';

const login = (dev: boolean) =>
  operatorLoginScreen({ dev, email: '', action: '/op/login', forgotHref: '/op/forgot' });

describe('operator dev hints stay off in production', () => {
  it('does not return the local password or email hint when dev is false', () => {
    expect(operatorDevHint(false)).toBeNull();
    expect(JSON.stringify(login(false))).not.toContain('local-dev-password-1');
    expect(JSON.stringify(login(false))).not.toContain('operator@tulid.test');
    expect(login(false).devHint).toBe(false);
  });

  it('the sign-in page only prints the hint from the dev gate', () => {
    const src = readFileSync(new URL('../../components/op/OperatorAuth.astro', import.meta.url), 'utf8');
    expect(src).toContain('operatorDevHint(import.meta.env.DEV === true && screen.devHint, screen.devEmail)');
    expect(src).toContain('operatorDevCode(import.meta.env.DEV === true, screen.devCode)');
    expect(src).not.toContain('local-dev-password-1');
  });

  it('returns the local hint only when dev is true', () => {
    expect(operatorDevHint(true)).toEqual({ email: 'operator@tulid.test', password: 'local-dev-password-1' });
    expect(login(true).devHint).toBe(true);
  });

  it('does not put a store fill-in on a production store screen', () => {
    expect(operatorDevHint(false, 'owner@shop.test')).toBeNull();
    const quiet = asStoreScreen(login(false), { name: 'Shop', domain: 'shop.test' }, 'owner@shop.test');
    expect(quiet.heading).toBe('Sign in to your store');
    expect(quiet.devEmail).toBeNull();
    expect(quiet.devCode).toBeNull();
    expect(JSON.stringify(quiet)).not.toContain('owner@shop.test');
    expect(JSON.stringify(quiet)).not.toContain('local-dev-password-1');
    expect(JSON.stringify(quiet)).not.toContain('Fill in');
    const live = asStoreScreen(login(true), { name: 'Shop', domain: 'shop.test' }, 'owner@shop.test');
    expect(operatorDevHint(true, live.devEmail)).toEqual({ email: 'owner@shop.test', password: 'local-dev-password-1' });
    expect(operatorDevCode(false, '123456')).toBeNull();
  });

  it('does not reveal a code when dev is false', () => {
    expect(operatorDevCode(false, '123456')).toBeNull();
    expect(operatorDevCode(false, null)).toBeNull();
    rememberDevCode(false, 'operator', 'operator@tulid.test', '123456');
    expect(peekDevCode(false, 'operator', 'operator@tulid.test')).toBeNull();
  });

  it('reveals a 6-digit code only in dev, and forgets it after it expires', () => {
    clearDevCodes();
    expect(operatorDevCode(true, '123456')).toBe('123456');
    expect(operatorDevCode(true, '12345')).toBeNull();
    const now = 1_700_000_000_000;
    rememberDevCode(true, 'operator', 'operator@tulid.test', '654321', now);
    expect(peekDevCode(true, 'operator', 'operator@tulid.test', now + 1000)).toBe('654321');
    expect(peekDevCode(true, 'operator', 'operator@tulid.test', now + 11 * 60 * 1000)).toBeNull();
    clearDevCodes();
  });
});

describe('operator sign-in has one email field', () => {
  it('puts a single email field on the password screen', () => {
    const screen = login(false);
    expect(screen.form?.email).toBeDefined();
    expect(screen.form?.hidden ?? []).toEqual([]);
    expect(screen.form?.passwords).toHaveLength(1);
    expect(screen.form?.secondary?.label).toBe('Email me a code');
    expect(screen.links.map((link) => link.label)).toContain('Forgot password');
  });

  it('keeps the known address in a hidden field on the code screen', () => {
    const screen = operatorCodeScreen({
      dev: true,
      action: '/op/code',
      email: 'operator@tulid.test',
      code: '123456',
      notice: SIGNIN_COPY.sent,
      backHref: '/op/login',
      forgotHref: '/op/forgot',
      resend: { action: '/op/login', seconds: 60, intent: 'code' },
    });
    expect(screen.form?.email).toBeUndefined();
    expect(screen.form?.hidden).toEqual([{ name: 'email', value: 'operator@tulid.test' }]);
    expect(screen.devCode).toBe('123456');
    expect(screen.heading).toBe('Check your email');
    expect(screen.icon).toBe('mail');
    expect(screen.resend?.seconds).toBe(60);
  });

  it('does not include a code when dev is false', () => {
    const screen = operatorCodeScreen({
      dev: false,
      action: '/op/code',
      email: 'operator@tulid.test',
      code: '123456',
      backHref: '/op/login',
    });
    expect(screen.devCode).toBeNull();
    expect(JSON.stringify(screen)).not.toContain('123456');
  });
});
