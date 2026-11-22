import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AstroCookies } from 'astro';
import { env } from 'cloudflare:workers';
import { clearSession } from '../auth/adminSession';
import { sessionCookieName, sessionCookieOptions } from '../auth/cookies';
import { clearCart, writeCart } from '../cart/cart';
import { clearOperatorSession } from '../platform/platformAuth';
import { runWithTenant } from './context';
import type { TenantEntry } from './registry';
import {
  ADMIN_COOKIE_PATH,
  OPERATOR_COOKIE_PATH,
  adminUrl,
  isHostMode,
  storeBasePath,
  storeBaseUrl,
  storeCookiePath,
  storeUrl,
} from './storeUrl';

const PLATFORM_ORIGIN = 'https://storepier.example.workers.dev';

const tenant = (over: Partial<TenantEntry>): TenantEntry => ({
  id: 'acme',
  slug: 'acme',
  urlSlug: 'acme',
  name: 'Acme Mugs',
  siteType: 'store',
  plan: 'free',
  status: 'active',
  cacheVersion: 1,
  budgetState: 'ok',
  shard: 'DB_POOL',
  hostnames: [],
  primaryHostname: '',
  canonicalOrigin: PLATFORM_ORIGIN,
  currency: 'usd',
  themeId: 'essentials',
  createdAt: '2026-11-17 00:00:00',
  ...over,
});

/** On the shared platform host at /s/acme-mugs (renamed: the tenant id is still `acme`). */
const pathStore = tenant({ urlSlug: 'acme-mugs' });
/** On its own hostname. */
const hostStore = tenant({
  id: 'alpha',
  slug: 'alpha',
  urlSlug: 'alpha',
  hostnames: ['shop.alpha.example', 'www.alpha.example'],
  primaryHostname: 'shop.alpha.example',
  canonicalOrigin: 'https://shop.alpha.example',
});

const vars = env as unknown as Record<string, unknown>;

afterEach(() => {
  delete vars.STOREPIER_BASE_ORIGIN;
});

describe('storeUrl', () => {
  it('path mode: every store link sits under /s/<slug>', () => {
    expect(isHostMode(pathStore)).toBe(false);
    expect(storeBasePath(pathStore)).toBe('/s/acme-mugs');
    expect(storeUrl(pathStore)).toBe('/s/acme-mugs');
    expect(storeUrl(pathStore, '/')).toBe('/s/acme-mugs');
    expect(storeUrl(pathStore, '/products/mug')).toBe('/s/acme-mugs/products/mug');
    expect(storeUrl(pathStore, 'cart?step=2')).toBe('/s/acme-mugs/cart?step=2');
  });

  it('host mode: the store is at the root of its own hostname', () => {
    expect(isHostMode(hostStore)).toBe(true);
    expect(storeBasePath(hostStore)).toBe('');
    expect(storeUrl(hostStore)).toBe('/');
    expect(storeUrl(hostStore, '/products/mug')).toBe('/products/mug');
  });

  it('absolute links use the store hostname, or the platform host in path mode', () => {
    expect(storeUrl(hostStore, '/order/abc', { absolute: true })).toBe('https://shop.alpha.example/order/abc');
    expect(storeUrl(hostStore, '/', { absolute: true })).toBe('https://shop.alpha.example/');
    expect(storeUrl(pathStore, '/order/abc', { absolute: true })).toBe(`${PLATFORM_ORIGIN}/s/acme-mugs/order/abc`);
    expect(storeUrl(pathStore, '/', { absolute: true })).toBe(`${PLATFORM_ORIGIN}/s/acme-mugs`);
    expect(storeBaseUrl(pathStore)).toBe(`${PLATFORM_ORIGIN}/s/acme-mugs`);
    expect(storeBaseUrl(hostStore)).toBe('https://shop.alpha.example');
  });

  it('STOREPIER_BASE_ORIGIN, when set, is the platform host for path-mode links only', () => {
    vars.STOREPIER_BASE_ORIGIN = 'https://stores.example.org';
    expect(storeUrl(pathStore, '/cart', { absolute: true })).toBe('https://stores.example.org/s/acme-mugs/cart');
    expect(storeUrl(hostStore, '/cart', { absolute: true })).toBe('https://shop.alpha.example/cart');
  });
});

describe('adminUrl', () => {
  it('is /app plus the admin path in both modes', () => {
    for (const t of [pathStore, hostStore]) {
      expect(adminUrl(t)).toBe('/app');
      expect(adminUrl(t, '/orders/12')).toBe('/app/orders/12');
    }
  });

  it('an absolute link carries no store name in either mode (?store= is not read; a token names its store)', () => {
    expect(adminUrl(pathStore, '/verify?token=abc', { absolute: true })).toBe(`${PLATFORM_ORIGIN}/app/verify?token=abc`);
    expect(adminUrl(pathStore, '/', { absolute: true })).toBe(`${PLATFORM_ORIGIN}/app`);
    expect(adminUrl(pathStore, '/orders/5?tab=items', { absolute: true })).toBe(`${PLATFORM_ORIGIN}/app/orders/5?tab=items`);
    expect(adminUrl(hostStore, '/verify?token=abc', { absolute: true })).toBe('https://shop.alpha.example/app/verify?token=abc');
    for (const t of [pathStore, hostStore]) expect(adminUrl(t, '/x', { absolute: true })).not.toContain('store=');
  });
});

describe('cookie paths', () => {
  interface Recorded {
    name: string;
    path: string | undefined;
    op: 'set' | 'delete';
    domain: string | undefined;
  }
  const recorder = () => {
    const calls: Recorded[] = [];
    const cookies = {
      get: () => undefined,
      set: (name: string, _value: unknown, options?: { path?: string; domain?: string }) =>
        calls.push({ name, path: options?.path, domain: options?.domain, op: 'set' }),
      delete: (name: string, options?: { path?: string; domain?: string }) =>
        calls.push({ name, path: options?.path, domain: options?.domain, op: 'delete' }),
    } as unknown as AstroCookies;
    return { cookies, calls };
  };

  beforeEach(() => {
    vars.AUTH_SECRET = 'unit-test-auth-secret';
    // runWithTenant opens the tenant's database handle; nothing here runs a statement.
    vars.DB_POOL = { prepare: () => ({}) };
  });
  afterEach(() => {
    delete vars.AUTH_SECRET;
    delete vars.DB_POOL;
  });

  it('the helper: /s/<slug> in path mode, / on a store hostname, /app and /op for the two consoles', () => {
    expect(storeCookiePath(pathStore)).toBe('/s/acme-mugs');
    expect(storeCookiePath(hostStore)).toBe('/');
    expect(ADMIN_COOKIE_PATH).toBe('/app');
    expect(OPERATOR_COOKIE_PATH).toBe('/op');
  });

  it('storefront cookies (cart, cart count) are scoped to the store in path mode', async () => {
    const { cookies, calls } = recorder();
    await runWithTenant(pathStore, async () => {
      writeCart(cookies, {}, true);
      clearCart(cookies);
    });
    expect(calls.map((c) => c.name)).toEqual(['cart', 'cart_n', 'cart', 'cart_n']);
    for (const call of calls) {
      expect(call.path).toBe('/s/acme-mugs');
      expect(call.domain).toBeUndefined();
    }
  });

  it('storefront cookies use / on the store hostname', async () => {
    const { cookies, calls } = recorder();
    await runWithTenant(hostStore, async () => {
      writeCart(cookies, {}, true);
    });
    expect(calls).toHaveLength(2);
    for (const call of calls) expect(call.path).toBe('/');
  });

  it('session cookies are opaque names at Path=/ with no Domain', () => {
    expect(sessionCookieName('admin', true)).toBe('__Host-sp-app');
    expect(sessionCookieName('admin', false)).toBe('sp-app');
    expect(sessionCookieName('operator', true)).toBe('__Host-sp-op');
    expect(sessionCookieName('operator', false)).toBe('sp-op');
    expect(sessionCookieName('customer', true)).toBe('__Host-sp-acct');
    expect(sessionCookieName('customer', false)).toBe('sp-acct');
    expect(sessionCookieOptions(true, 60)).toEqual({ httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 60 });
    expect(sessionCookieOptions(false, 60).secure).toBe(false);
    expect('domain' in sessionCookieOptions(true, 60)).toBe(false);
  });

  it('clearing a session deletes the dev cookie at /', async () => {
    const { cookies, calls } = recorder();
    await clearSession(cookies);
    await clearOperatorSession(cookies);
    expect(calls).toEqual([
      { name: 'sp-app', path: '/', domain: undefined, op: 'delete' },
      { name: 'sp-op', path: '/', domain: undefined, op: 'delete' },
    ]);
  });
});
