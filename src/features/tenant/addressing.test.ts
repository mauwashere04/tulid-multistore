import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { b64urlEncode } from '../auth/hmac';
import { resolveAddress, postedToken, tenantIdHint, type Address, type AddressInput } from './addressing';
import { provisionStatements, renameStoreSlug, validateNewTenant, type NewTenant } from './provision';
import { invalidateRegistryCache, resolveSlug } from './registry';
import { PlatformDb, TenantDb } from './tenantDb';

/**
 * The request resolver over a real local D1 with the real pooled migrations: host first, then path.
 *
 *   alpha   has its own hostname (alpha.example.com)       -> host mode
 *   acme    has no hostname row at all                     -> path mode, /s/acme on the platform host
 *   beta    has no hostname row either                     -> the "other store" in the cross-tenant probes
 *   gear    has gear.example.com (primary) + shop.gear.example.com (extra) -> the one-canonical-hostname redirects
 */
const PLATFORM_ORIGIN = 'https://storepier.example.workers.dev';
const PLATFORM_HOST = 'storepier.example.workers.dev';

let d1: D1Database;
let dispose: () => Promise<void>;
let platform: PlatformDb;

async function provision(input: NewTenant): Promise<void> {
  expect(validateNewTenant(input)).toBeNull();
  await platform.batch(provisionStatements(platform, new TenantDb(d1, input.id), input));
}

beforeAll(async () => {
  ({ d1, dispose } = await openPoolDb());
  platform = new PlatformDb(d1);
  await provision({ id: 'alpha', name: 'Alpha', hostname: 'alpha.example.com' });
  await provision({ id: 'acme', name: 'Acme Mugs', canonicalOrigin: PLATFORM_ORIGIN });
  await provision({ id: 'beta', name: 'Beta', canonicalOrigin: PLATFORM_ORIGIN });
  await provision({ id: 'gear', name: 'Gear', hostname: 'gear.example.com', extraHostnames: ['shop.gear.example.com'] });
});

afterAll(async () => {
  await dispose?.();
});

beforeEach(() => invalidateRegistryCache());

function resolve(host: string, url: string, extra: Partial<AddressInput> = {}): Promise<Address> {
  const u = new URL(url, `https://${host}`);
  return resolveAddress({ host, pathname: u.pathname, searchParams: u.searchParams, baseOrigin: '', ...extra }, platform);
}

/** A value shaped like a link token for `tenantId`. The signature is not checked by the resolver. */
const signedFor = (tenantId: string) => `${b64urlEncode(JSON.stringify({ s: tenantId, u: 1 }))}.deadbeef`;

/** An opaque admin session whose active store is `tenantId`. */
async function sessionFor(tenantId: string): Promise<string> {
  const id = `s-${tenantId}-${Math.random().toString(36).slice(2, 8)}`;
  const now = Math.floor(Date.now() / 1000);
  await platform
    .prepare(
      `INSERT INTO auth_sessions (id, kind, email, purpose, active_tenant_id, via_platform, created_at, last_seen_at, absolute_expires_at)
       VALUES (?1, 'admin', ?2, 'session', ?3, 0, ?4, ?4, ?5)`,
    )
    .bind(id, `${tenantId}@example.test`, tenantId, now, now + 7 * 24 * 3600)
    .run();
  return id;
}

describe('provisioning and slugs', () => {
  it('gives every store a slug (its id unless one is chosen) and refuses bad or reserved ones', () => {
    expect(validateNewTenant({ id: 'shop', name: 'Shop', hostname: 'shop.example.com' })).toBeNull();
    expect(validateNewTenant({ id: 'shop', slug: 'app', name: 'Shop', hostname: 'shop.example.com' })).toMatch(/reserved/);
    expect(validateNewTenant({ id: 'shop', slug: 'Shop!', name: 'Shop', hostname: 'shop.example.com' })).toMatch(/3 to 40/);
    expect(validateNewTenant({ id: 'admin', name: 'Shop', hostname: 'shop.example.com' })).toMatch(/reserved/);
    // No hostname and nowhere to be canonical.
    expect(validateNewTenant({ id: 'shop', name: 'Shop' })).toMatch(/STOREPIER_BASE_ORIGIN/);
  });

  it('keeps slugs unique in the database', async () => {
    await expect(
      platform
        .prepare("INSERT INTO tenants (id, name, canonical_origin, slug) VALUES ('dupe', 'Dupe', 'https://x.example.com', 'acme')")
        .run(),
    ).rejects.toThrow();
    await expect(
      platform
        .prepare("INSERT INTO tenants (id, name, canonical_origin, slug) VALUES ('shout', 'Shout', 'https://x.example.com', 'NOT-A-SLUG')")
        .run(),
    ).rejects.toThrow();
  });
});

describe('host mode: a store on its own hostname', () => {
  it('resolves by Host, case and port ignored', async () => {
    const a = await resolve('ALPHA.example.com:443', '/products/mug');
    expect(a).toMatchObject({ kind: 'tenant', mode: 'host', area: 'store', inner: '/products/mug', links: { storeBase: '' } });
    expect(a.kind === 'tenant' && a.tenant.id).toBe('alpha');
  });

  it('serves its admin at /app and redirects /admin there', async () => {
    expect(await resolve('alpha.example.com', '/app/orders')).toMatchObject({ kind: 'tenant', area: 'admin', inner: '/app/orders' });
    expect(await resolve('alpha.example.com', '/app/api/products/7')).toMatchObject({ kind: 'tenant', area: 'admin', inner: '/app/api/products/7' });
    expect(await resolve('alpha.example.com', '/admin/orders')).toEqual({ kind: 'redirect', to: '/app/orders' });
  });

  it('cross-tenant probe: the host wins over a path that names another store', async () => {
    expect(await resolve('alpha.example.com', '/s/acme/products/mug')).toEqual({ kind: 'notfound' });
    expect(await resolve('alpha.example.com', '/hooks/acme/stripe')).toMatchObject({ kind: 'tenant', inner: '/api/webhook/acme/stripe' });
    const hook = await resolve('alpha.example.com', '/hooks/acme/stripe');
    expect(hook.kind === 'tenant' && hook.tenant.id).toBe('alpha');
    // An admin session for another store does not move the request to that store either.
    const admin = await resolve('alpha.example.com', '/app/orders', { adminCookie: signedFor('acme') });
    expect(admin.kind === 'tenant' && admin.tenant.id).toBe('alpha');
  });

  it("sends the store's own path-mode URL to the short form", async () => {
    expect(await resolve('alpha.example.com', '/s/alpha/products/mug')).toEqual({ kind: 'redirect', to: '/products/mug' });
  });

  it('a draft preview with no session is a 404, and a session still reaches this store', async () => {
    expect(await resolve('alpha.example.com', '/app/preview/page/page_abcdefghjk')).toEqual({ kind: 'notfound' });
    expect(await resolve('alpha.example.com', '/app/preview/post/post_abcdefghjk')).toEqual({ kind: 'notfound' });
    const owned = await resolve('alpha.example.com', '/app/preview/post/post_abcdefghjk', { adminCookie: signedFor('alpha') });
    expect(owned).toMatchObject({ kind: 'tenant', mode: 'host', area: 'admin', inner: '/app/preview/post/post_abcdefghjk' });
    expect(owned.kind === 'tenant' && owned.tenant.id).toBe('alpha');
  });

  it('never serves the operator console', async () => {
    expect(await resolve('alpha.example.com', '/op')).toEqual({ kind: 'notfound' });
    expect(await resolve('alpha.example.com', '/platform')).toEqual({ kind: 'redirect', to: '/op' });
  });
});

describe('one canonical hostname per store', () => {
  it('sends www.<store hostname> to the store, path kept (the middleware adds the query)', async () => {
    expect(await resolve('www.gear.example.com', '/products/mug?x=1')).toEqual({ kind: 'redirect', to: 'https://gear.example.com/products/mug' });
    expect(await resolve('www.alpha.example.com', '/')).toEqual({ kind: 'redirect', to: 'https://alpha.example.com/' });
  });

  it("sends a store's extra hostname to its primary, but serves webhooks in place", async () => {
    expect(await resolve('shop.gear.example.com', '/collections/all')).toEqual({ kind: 'redirect', to: 'https://gear.example.com/collections/all' });
    const hook = await resolve('shop.gear.example.com', '/hooks/gear/paypal');
    expect(hook.kind).toBe('tenant');
    expect(hook.kind === 'tenant' && hook.tenant.id).toBe('gear');
  });

  it('serves the primary hostname, and leaves an unknown www host alone', async () => {
    expect(await resolve('gear.example.com', '/products/mug')).toMatchObject({ kind: 'tenant', mode: 'host', area: 'store', inner: '/products/mug' });
    expect(await resolve('www.nobody.example.com', '/')).toEqual({ kind: 'landing' });
  });
});

describe('path mode: stores on the platform host', () => {
  it('resolves /s/<slug> with no hostname row', async () => {
    const a = await resolve(PLATFORM_HOST, '/s/acme/products/mug');
    expect(a).toMatchObject({ kind: 'tenant', mode: 'path', area: 'store', inner: '/products/mug', links: { storeBase: '/s/acme' } });
    expect(a.kind === 'tenant' && a.tenant.id).toBe('acme');
    expect(await resolve(PLATFORM_HOST, '/s/acme')).toMatchObject({ kind: 'tenant', inner: '/' });
  });

  it('answers 404 for an unknown slug, a reserved slug, and a store page with no store', async () => {
    expect(await resolve(PLATFORM_HOST, '/s/nosuchstore/')).toEqual({ kind: 'notfound' });
    expect(await resolve(PLATFORM_HOST, '/s/admin/')).toEqual({ kind: 'notfound' });
    expect(await resolve(PLATFORM_HOST, '/s/app/products')).toEqual({ kind: 'notfound' });
    expect(await resolve(PLATFORM_HOST, '/products/mug')).toEqual({ kind: 'notfound' });
  });

  it('routes webhooks and the public API to the named store', async () => {
    const hook = await resolve(PLATFORM_HOST, '/hooks/acme/stripe');
    expect(hook).toMatchObject({ kind: 'tenant', mode: 'path', area: 'hook', inner: '/api/webhook/stripe' });
    expect(hook.kind === 'tenant' && hook.tenant.id).toBe('acme');
    expect(await resolve(PLATFORM_HOST, '/api/v1/stores/acme/products')).toMatchObject({ kind: 'tenant', area: 'api', inner: '/api/products' });
    expect(await resolve(PLATFORM_HOST, '/api/v1/stores/nosuchstore/products')).toEqual({ kind: 'notfound' });
  });

  it('moves a store that has its own hostname to that hostname', async () => {
    expect(await resolve(PLATFORM_HOST, '/s/alpha/products/mug')).toEqual({ kind: 'redirect', to: 'https://alpha.example.com/products/mug' });
  });

  it('serves the operator console and redirects /platform to it', async () => {
    expect(await resolve(PLATFORM_HOST, '/op/login')).toMatchObject({ kind: 'operator', inner: '/op/login' });
    expect(await resolve(PLATFORM_HOST, '/platform/login')).toEqual({ kind: 'redirect', to: '/op/login' });
    expect(await resolve(PLATFORM_HOST, '/')).toEqual({ kind: 'landing' });
  });
});

describe('path mode: /app is shared, so the store comes from the session', () => {
  it('uses the store in the admin session cookie', async () => {
    const a = await resolve(PLATFORM_HOST, '/app/orders', { adminCookie: await sessionFor('acme') });
    expect(a).toMatchObject({ kind: 'tenant', mode: 'path', area: 'admin', inner: '/app/orders', links: { storeBase: '/s/acme' } });
    expect(a.kind === 'tenant' && a.tenant.id).toBe('acme');
    // A session is enough: the links need no ?store=.
    expect(JSON.stringify(a.kind === 'tenant' && a.links)).not.toContain('store=');
  });

  it('has no store picker: with no session, /app is the generic email-only sign-in whatever the visitor typed', async () => {
    expect(await resolve(PLATFORM_HOST, '/app/login')).toEqual({ kind: 'platform-signin' });
    expect(await resolve(PLATFORM_HOST, '/app')).toEqual({ kind: 'redirect', to: '/app/login', temporary: true });
    expect(await resolve(PLATFORM_HOST, '/app/orders', { adminCookie: signedFor('nosuchstore') })).toEqual({
      kind: 'redirect',
      to: '/app/login',
      temporary: true,
    });
  });

  it('does not read ?store=: a store that exists and one that does not get the same answer, naming neither', async () => {
    const real = await resolve(PLATFORM_HOST, '/app/login?store=acme');
    const missing = await resolve(PLATFORM_HOST, '/app/login?store=nosuchstore');
    expect(real).toEqual({ kind: 'platform-signin' });
    expect(missing).toEqual(real);
    expect(JSON.stringify(real)).not.toContain('acme');
    const realRedirect = await resolve(PLATFORM_HOST, '/app/orders?store=acme');
    const missingRedirect = await resolve(PLATFORM_HOST, '/app/orders?store=nosuchstore');
    expect(realRedirect).toEqual({ kind: 'redirect', to: '/app/login', temporary: true });
    expect(missingRedirect).toEqual(realRedirect);
  });

  it('finds the store of an emailed link by its token, and answers a token that names no store like any bad link', async () => {
    const verify = await resolve(PLATFORM_HOST, `/app/verify?token=${signedFor('beta')}`);
    expect(verify.kind === 'tenant' && verify.tenant.id).toBe('beta');
    const unknown = await resolve(PLATFORM_HOST, `/app/verify?token=${signedFor('nosuchstore')}`);
    expect(unknown).toEqual({ kind: 'platform-signin', invalidLink: true });
    expect(await resolve(PLATFORM_HOST, `/app/jump?token=${signedFor('nosuchstore')}`)).toEqual(unknown);
    // A forged hint on the sign-in page itself finds nothing: it cannot be used to see whether a store exists.
    expect(await resolve(PLATFORM_HOST, `/app/login?token=${signedFor('beta')}`)).toEqual({ kind: 'platform-signin' });
  });

  it('reads the same token from a POST body when the URL does not carry it', async () => {
    const verify = await resolve(PLATFORM_HOST, '/app/verify', { bodyToken: signedFor('beta') });
    expect(verify.kind === 'tenant' && verify.tenant.id).toBe('beta');
    // A body token that names no store is the same neutral failure as a query token that names no store.
    const unknown = await resolve(PLATFORM_HOST, '/app/verify', { bodyToken: signedFor('nosuchstore') });
    expect(unknown).toEqual({ kind: 'platform-signin', invalidLink: true });
    expect(await resolve(PLATFORM_HOST, '/app/verify', { bodyToken: 'not-a-token' })).toEqual(unknown);
    expect(await resolve(PLATFORM_HOST, '/app/jump', { bodyToken: '' })).toEqual(unknown);
    // No token at all still sends the visitor to sign in, rather than the invalid-link page.
    expect(await resolve(PLATFORM_HOST, '/app/verify')).toEqual({ kind: 'redirect', to: '/app/login', temporary: true });
    expect(await resolve(PLATFORM_HOST, '/app/verify', { bodyToken: null })).toEqual({
      kind: 'redirect',
      to: '/app/login',
      temporary: true,
    });
  });

  it('lifts the token out of a verify POST and ignores every other request', async () => {
    const token = signedFor('acme');
    const post = new Request('https://storepier.example.workers.dev/app/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
    });
    expect(await postedToken(post, '/app/verify')).toBe(token);
    // Reading it must not consume the body the page still has to spend.
    expect(await post.formData().then((form) => form.get('token'))).toBe(token);
    const get = new Request('https://storepier.example.workers.dev/app/verify?token=abc');
    expect(await postedToken(get, '/app/verify')).toBeNull();
    const login = new Request('https://storepier.example.workers.dev/app/login', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token, email: 'a@b.co' }),
    });
    expect(await postedToken(login, '/app/login')).toBeNull();
    const jump = new Request('https://storepier.example.workers.dev/app/jump', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
    });
    expect(await postedToken(jump, '/app/jump')).toBeNull();
  });

  it('a draft preview with no session is a 404, and a session names its own store', async () => {
    expect(await resolve(PLATFORM_HOST, '/app/preview/page/page_abcdefghjk')).toEqual({ kind: 'notfound' });
    expect(await resolve(PLATFORM_HOST, '/app/preview/post/post_abcdefghjk')).toEqual({ kind: 'notfound' });
    const owned = await resolve(PLATFORM_HOST, '/app/preview/page/page_abcdefghjk', { adminCookie: await sessionFor('acme') });
    expect(owned).toMatchObject({ kind: 'tenant', mode: 'path', area: 'admin', inner: '/app/preview/page/page_abcdefghjk' });
    expect(owned.kind === 'tenant' && owned.tenant.id).toBe('acme');
  });

  it('the URL cannot switch an existing session to another store outside the sign-in pages', async () => {
    const a = await resolve(PLATFORM_HOST, '/app/orders?store=beta', { adminCookie: await sessionFor('acme') });
    expect(a.kind === 'tenant' && a.tenant.id).toBe('acme');
  });

  it('only reads a tenant id out of a signed value; it is a hint, not proof', () => {
    expect(tenantIdHint(signedFor('acme'))).toBe('acme');
    expect(tenantIdHint('not-base64!.sig')).toBeNull();
    expect(tenantIdHint(`${b64urlEncode(JSON.stringify({ s: '../etc' }))}.sig`)).toBeNull();
    expect(tenantIdHint(null)).toBeNull();
  });
});

describe('STOREPIER_BASE_ORIGIN', () => {
  it('when set, only that host is the platform host', async () => {
    expect(await resolve(PLATFORM_HOST, '/s/acme/', { baseOrigin: PLATFORM_ORIGIN })).toMatchObject({ kind: 'tenant' });
    expect(await resolve('stranger.example.net', '/s/acme/', { baseOrigin: PLATFORM_ORIGIN })).toEqual({ kind: 'notfound' });
    // A store's own hostname still resolves: hosts are checked first.
    expect(await resolve('alpha.example.com', '/', { baseOrigin: PLATFORM_ORIGIN })).toMatchObject({ kind: 'tenant', mode: 'host' });
  });
});

describe('renaming a store', () => {
  it('redirects the old slug to the new one and frees nothing for other stores', async () => {
    await renameStoreSlug('beta', 'beta-goods', platform);

    const current = await resolve(PLATFORM_HOST, '/s/beta-goods/products/mug');
    expect(current.kind === 'tenant' && current.tenant.id).toBe('beta');
    expect(current.kind === 'tenant' && current.tenant.urlSlug).toBe('beta-goods');
    // The tenant id (and with it every row, R2 key and signing key) did not change.
    expect(current.kind === 'tenant' && current.tenant.slug).toBe('beta');

    expect(await resolve(PLATFORM_HOST, '/s/beta/products/mug')).toEqual({ kind: 'redirect', to: '/s/beta-goods/products/mug' });
    expect(await resolve(PLATFORM_HOST, '/hooks/beta/stripe')).toEqual({ kind: 'redirect', to: '/hooks/beta-goods/stripe' });
    expect(await resolveSlug('beta', platform)).toEqual({ movedTo: 'beta-goods' });

    // Another store cannot take a slug that still redirects, or one that is in use.
    await expect(renameStoreSlug('acme', 'beta', platform)).rejects.toThrow(/taken/);
    await expect(renameStoreSlug('acme', 'beta-goods', platform)).rejects.toThrow(/taken/);
    await expect(renameStoreSlug('acme', 'admin', platform)).rejects.toThrow(/reserved/);
  });

  it('stops redirecting once the history row expires', async () => {
    await d1.prepare("UPDATE tenant_slug_history SET expires_at = datetime('now', '-1 day') WHERE old_slug = 'beta'").run();
    invalidateRegistryCache();
    expect(await resolve(PLATFORM_HOST, '/s/beta/products/mug')).toEqual({ kind: 'notfound' });
    // An expired slug can be claimed again.
    await renameStoreSlug('beta', 'beta', platform);
    invalidateRegistryCache();
    const back = await resolve(PLATFORM_HOST, '/s/beta/');
    expect(back.kind === 'tenant' && back.tenant.id).toBe('beta');
    expect(await resolve(PLATFORM_HOST, '/s/beta-goods/')).toEqual({ kind: 'redirect', to: '/s/beta/' });
  });
});
