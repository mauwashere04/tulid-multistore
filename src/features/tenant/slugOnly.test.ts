import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import { buildHead } from '../seo/head';
import { DEFAULT_SEO } from '../seo/seo';
import { robotsTxt } from '../seo/crawl';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { b64urlEncode } from '../auth/hmac';
import { classify } from '../../config/addressing';
import { resolveAddress, type Address, type AddressInput } from './addressing';
import {
  hostnameUnavailable,
  provisionStatements,
  renameStoreSlug,
  setStoreHostname,
  slugUnavailable,
  validateNewTenant,
  type NewTenant,
} from './provision';
import { invalidateRegistryCache, listTenants, resolveHost, type TenantEntry } from './registry';
import { adminUrl, hooksUrl, isHostMode, platformRobotsTxt, storeBaseUrl, storeBasePath, storeOrigin, storeUrl } from './storeUrl';
import { PlatformDb, TenantDb } from './tenantDb';

/**
 * Slug-only stores: a store with no hostname row at all, reached at /s/<slug> on the platform host. Runs over a real
 * local D1 with the real pooled migrations, like addressing.test.ts.
 *
 *   mugs      slug-only from the start
 *   alpha     has its own domain from the start (the control)
 *   rover     slug-only, then given a domain, changed, and cleared again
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

const tenantRow = (id: string) => platform.prepare('SELECT * FROM tenants WHERE id = ?1').bind(id).first<Record<string, string>>();
const hostRows = async (id: string) =>
  (await platform.prepare('SELECT hostname, is_primary FROM tenant_hostnames WHERE tenant_id = ?1 ORDER BY is_primary DESC, hostname').bind(id).all<{ hostname: string; is_primary: number }>())
    .results;
async function entry(id: string): Promise<TenantEntry> {
  invalidateRegistryCache();
  const found = (await listTenants(platform)).find((t) => t.id === id);
  if (!found) throw new Error(`no tenant ${id}`);
  return found;
}

beforeAll(async () => {
  ({ d1, dispose } = await openPoolDb());
  platform = new PlatformDb(d1);
  await provision({ id: 'mugs', name: 'Mugs', canonicalOrigin: PLATFORM_ORIGIN });
  await provision({ id: 'alpha', name: 'Alpha', hostname: 'alpha.example.com' });
  await provision({ id: 'rover', name: 'Rover', canonicalOrigin: PLATFORM_ORIGIN });
});

afterAll(async () => {
  await dispose?.();
});

beforeEach(() => invalidateRegistryCache());

function resolve(host: string, url: string, extra: Partial<AddressInput> = {}): Promise<Address> {
  const u = new URL(url, `https://${host}`);
  return resolveAddress({ host, pathname: u.pathname, searchParams: u.searchParams, baseOrigin: '', ...extra }, platform);
}
const signedFor = (tenantId: string) => `${b64urlEncode(JSON.stringify({ s: tenantId, u: 1 }))}.deadbeef`;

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
const idOf = (a: Address) => (a.kind === 'tenant' ? a.tenant.id : null);

describe('creating a slug-only store', () => {
  it('writes the tenant with its slug and the platform origin, and no hostname row', async () => {
    expect(await tenantRow('mugs')).toMatchObject({ id: 'mugs', slug: 'mugs', canonical_origin: PLATFORM_ORIGIN, status: 'active' });
    expect(await hostRows('mugs')).toEqual([]);
    const t = await entry('mugs');
    expect(t).toMatchObject({ urlSlug: 'mugs', hostnames: [], primaryHostname: '', canonicalOrigin: PLATFORM_ORIGIN });
  });

  it('refuses a slug-only store when nothing says where it is canonical', () => {
    expect(validateNewTenant({ id: 'orphan', name: 'Orphan' })).toMatch(/STOREPIER_BASE_ORIGIN/);
  });

  it('refuses invalid and reserved slugs', () => {
    expect(validateNewTenant({ id: 'okay', slug: 'ab', name: 'X', canonicalOrigin: PLATFORM_ORIGIN })).toMatch(/3 to 40/);
    expect(validateNewTenant({ id: 'okay', slug: '-okay', name: 'X', canonicalOrigin: PLATFORM_ORIGIN })).toMatch(/dash/);
    expect(validateNewTenant({ id: 'okay', slug: 'api', name: 'X', canonicalOrigin: PLATFORM_ORIGIN })).toMatch(/reserved/);
  });

  it('keeps the tenants table able to hold many slug-only stores (no NOT NULL or unique hostname to collide on)', async () => {
    await provision({ id: 'plain-one', name: 'One', canonicalOrigin: PLATFORM_ORIGIN });
    await provision({ id: 'plain-two', name: 'Two', canonicalOrigin: PLATFORM_ORIGIN });
    expect((await listTenants(platform)).filter((t) => t.hostnames.length === 0).length).toBeGreaterThanOrEqual(4);
  });
});

describe('slug and hostname are unique across stores', () => {
  it('slugUnavailable: a store id, a current address, and an old address that still redirects', async () => {
    expect(await slugUnavailable(platform, 'mugs')).toMatch(/already taken/);
    expect(await slugUnavailable(platform, 'alpha')).toMatch(/already taken/);
    expect(await slugUnavailable(platform, 'fresh-name')).toBeNull();
    // A store's own names do not count against itself.
    expect(await slugUnavailable(platform, 'mugs', 'mugs')).toBeNull();

    await renameStoreSlug('plain-two', 'plain-2nd', platform);
    expect(await slugUnavailable(platform, 'plain-2nd')).toMatch(/already taken/); // current address
    expect(await slugUnavailable(platform, 'plain-two')).toMatch(/already taken/); // id, and an old address that redirects
    await d1.prepare("UPDATE tenant_slug_history SET expires_at = datetime('now', '-1 day') WHERE old_slug = 'plain-two'").run();
    expect(await slugUnavailable(platform, 'plain-two')).toMatch(/already taken/); // still the id of a store
  });

  it('the database refuses a duplicate slug even if a caller skipped the check', async () => {
    await expect(
      platform.prepare("INSERT INTO tenants (id, name, canonical_origin, slug) VALUES ('dupe', 'Dupe', 'https://x.example.com', 'mugs')").run(),
    ).rejects.toThrow();
    await expect(
      platform.prepare("INSERT INTO tenants (id, name, canonical_origin, slug) VALUES ('mugs', 'Dupe', 'https://x.example.com', 'dupe-slug')").run(),
    ).rejects.toThrow();
  });

  it('hostnameUnavailable: another store, or the platform itself', async () => {
    expect(await hostnameUnavailable(platform, 'alpha.example.com')).toMatch(/already used/);
    expect(await hostnameUnavailable(platform, 'alpha.example.com', 'alpha')).toBeNull();
    expect(await hostnameUnavailable(platform, 'new.example.com')).toBeNull();
    expect(await hostnameUnavailable(platform, 'platform.localhost')).toMatch('platform dashboard');
  });
});

describe('a store with no hostname is fully reachable at /s/<slug>', () => {
  it('serves the storefront, cart, checkout and account', async () => {
    for (const path of ['/', '/products/mug', '/categories/cups', '/cart', '/checkout', '/account', '/account/login', '/order/abc', '/sitemap.xml', '/favicon.ico']) {
      const a = await resolve(PLATFORM_HOST, `/s/mugs${path === '/' ? '' : path}`);
      expect(a, path).toMatchObject({ kind: 'tenant', mode: 'path', area: 'store', inner: path, links: { storeBase: '/s/mugs' } });
      expect(idOf(a), path).toBe('mugs');
    }
  });

  it('has no robots.txt of its own: crawlers read only the host root, so /s/<slug>/robots.txt is a 404', async () => {
    expect(classify('/s/mugs/robots.txt', 'platform')).toEqual({ kind: 'notfound' });
    expect(await resolve(PLATFORM_HOST, '/s/mugs/robots.txt')).toEqual({ kind: 'notfound' });
    // ...while its sitemap still works, and a store on its own hostname still serves its robots.txt at the root.
    expect(classify('/s/mugs/sitemap.xml', 'platform')).toEqual({ kind: 'store', slug: 'mugs', inner: '/sitemap.xml' });
    expect(classify('/robots.txt', 'store')).toEqual({ kind: 'store', slug: null, inner: '/robots.txt' });
  });

  it('serves its admin through /app: by session, and by the token of an emailed link (never by ?store=<slug>)', async () => {
    const withSession = await resolve(PLATFORM_HOST, '/app/orders', { adminCookie: await sessionFor('mugs') });
    expect(withSession).toMatchObject({ kind: 'tenant', mode: 'path', area: 'admin', inner: '/app/orders' });
    expect(idOf(withSession)).toBe('mugs');

    // Sign-in on the platform host is the generic email-only page: naming the store does not reach the store.
    expect(await resolve(PLATFORM_HOST, '/app/login?store=mugs')).toEqual({ kind: 'platform-signin' });

    // The emailed invite carries a token for the store plus ?store=, and lands on the same store.
    const verify = await resolve(PLATFORM_HOST, `/app/verify?token=${signedFor('mugs')}&store=mugs`);
    expect(idOf(verify)).toBe('mugs');
    const jump = await resolve(PLATFORM_HOST, `/app/jump?token=${signedFor('mugs')}&store=mugs`);
    expect(idOf(jump)).toBe('mugs');
  });

  it('serves the public API at /api/v1/stores/<slug> and its webhooks at /hooks/<slug>', async () => {
    expect(await resolve(PLATFORM_HOST, '/api/v1/stores/mugs/products')).toMatchObject({ kind: 'tenant', mode: 'path', area: 'api', inner: '/api/products' });
    expect(await resolve(PLATFORM_HOST, '/api/v1/stores/mugs/products/blue-mug')).toMatchObject({ area: 'api', inner: '/api/products/blue-mug' });
    expect(await resolve(PLATFORM_HOST, '/api/v1/stores/mugs/health')).toMatchObject({ area: 'api', inner: '/api/health' });
    expect(idOf(await resolve(PLATFORM_HOST, '/api/v1/stores/mugs/products'))).toBe('mugs');
    expect(await resolve(PLATFORM_HOST, '/hooks/mugs/stripe')).toMatchObject({ area: 'hook', inner: '/api/webhook/stripe' });
    // Not public API, and not a store.
    expect(await resolve(PLATFORM_HOST, '/api/v1/stores/mugs/cart')).toEqual({ kind: 'notfound' });
    expect(await resolve(PLATFORM_HOST, '/api/v1/stores/nosuchstore/products')).toEqual({ kind: 'notfound' });
    expect(await resolve(PLATFORM_HOST, '/api/v1/products')).toEqual({ kind: 'notfound' });
  });

  it('is not served on another storeâ€™s domain, and its names reach no other store', async () => {
    expect(await resolve('alpha.example.com', '/s/mugs/products/mug')).toEqual({ kind: 'notfound' });
    expect(await resolve('alpha.example.com', '/api/v1/stores/mugs/products')).toEqual({ kind: 'notfound' });
    expect(idOf(await resolve(PLATFORM_HOST, '/s/mugs/products/mug'))).toBe('mugs');
  });
});

describe('every link a slug-only store hands out is on the platform host', () => {
  it('storefront, canonical, sitemap, API and image URLs', async () => {
    const t = await entry('mugs');
    expect(storeBasePath(t)).toBe('/s/mugs');
    expect(storeOrigin(t)).toBe(PLATFORM_ORIGIN);
    expect(storeBaseUrl(t)).toBe(`${PLATFORM_ORIGIN}/s/mugs`);
    expect(storeUrl(t, '/products/mug')).toBe('/s/mugs/products/mug');
    expect(storeUrl(t, '/products/mug', { absolute: true })).toBe(`${PLATFORM_ORIGIN}/s/mugs/products/mug`);
    expect(storeUrl(t, '/', { absolute: true })).toBe(`${PLATFORM_ORIGIN}/s/mugs`);
  });

  it('emails link to the admin with no store name in the URL and to the order page under /s/<slug>', async () => {
    const t = await entry('mugs');
    expect(adminUrl(t, '/verify?token=abc', { absolute: true })).toBe(`${PLATFORM_ORIGIN}/app/verify?token=abc`);
    expect(adminUrl(t, '/orders/5', { absolute: true })).toBe(`${PLATFORM_ORIGIN}/app/orders/5`);
    expect(`${storeBaseUrl(t)}/order/tok`).toBe(`${PLATFORM_ORIGIN}/s/mugs/order/tok`);
  });

  it('webhook URLs name the store', async () => {
    const t = await entry('mugs');
    expect(hooksUrl(t, 'stripe')).toBe(`${PLATFORM_ORIGIN}/hooks/mugs/stripe`);
    expect(hooksUrl(t)).toBe(`${PLATFORM_ORIGIN}/hooks/mugs`);
  });

  it('the platform robots.txt lists no store, and keeps crawlers out of the admin and the console', async () => {
    const all = await listTenants(platform);
    expect(all.length).toBeGreaterThan(1);
    const txt = platformRobotsTxt(PLATFORM_ORIGIN);
    expect(txt).not.toMatch(/sitemap/i);
    for (const tenant of all) {
      expect(txt, tenant.id).not.toContain(tenant.slug);
      expect(txt, tenant.id).not.toContain(tenant.urlSlug);
      for (const hostname of tenant.hostnames) expect(txt, `${tenant.id} ${hostname}`).not.toContain(hostname);
    }
    for (const line of ['Disallow: /app/', 'Disallow: /op/', 'Disallow: /api/', 'Disallow: /hooks/']) expect(txt).toContain(line);
    expect(classify('/robots.txt', 'platform')).toEqual({ kind: 'platform-robots' });
    expect(classify('/robots.txt', 'store')).toEqual({ kind: 'store', slug: null, inner: '/robots.txt' });
  });

  it("a custom-domain store's own robots.txt lists its own sitemap and nothing about another store", async () => {
    const alpha = await entry('alpha');
    const txt = robotsTxt({ origin: storeBaseUrl(alpha), indexing: true, adminPrefix: '/app' });
    expect(txt.match(/^Sitemap:/gm)).toHaveLength(1);
    expect(txt).toContain('Sitemap: https://alpha.example.com/sitemap.xml');
    for (const other of (await listTenants(platform)).filter((t) => t.id !== 'alpha')) {
      expect(txt, other.id).not.toContain(other.slug);
      expect(txt, other.id).not.toContain(other.urlSlug);
      for (const hostname of other.hostnames) expect(txt, other.id).not.toContain(hostname);
    }
    expect(txt).not.toContain(PLATFORM_HOST);
  });

  it("a slug-only storefront's head links its sitemap; a custom-domain store's does not (its robots.txt does)", async () => {
    const sitemapFor = async (id: string) => {
      const t = await entry(id);
      return buildHead(
        {},
        {
          storeName: id,
          seo: DEFAULT_SEO,
          pathname: '/',
          absoluteUrl: (p) => storeUrl(t, p, { absolute: true }),
          mediaUrl: (k) => `/images/${k}`,
          assetHref: (u) => u,
          sitemapHref: isHostMode(t) ? null : storeUrl(t, '/sitemap.xml'),
        },
      ).sitemap;
    };
    expect(await sitemapFor('mugs')).toBe('/s/mugs/sitemap.xml');
    expect(await sitemapFor('alpha')).toBeNull();
    // The element SeoHead.astro writes, as a source check (components are not rendered in unit tests).
    const seoHead = readFileSync(new URL('../seo/SeoHead.astro', import.meta.url), 'utf8');
    expect(seoHead).toContain('<link rel="sitemap" type="application/xml" href={head.sitemap} />');
    // Layout hands the head the slug-only sitemap path through storeUrl, never a hand-written /s/ path.
    const layout = readFileSync(new URL('../../layouts/Layout.astro', import.meta.url), 'utf8');
    expect(layout).toContain("sitemapHref: isHostMode(tenant) ? null : storeUrl(tenant, '/sitemap.xml')");
  });

  it('a store with a domain still uses it for every link', async () => {
    const t = await entry('alpha');
    expect(storeBaseUrl(t)).toBe('https://alpha.example.com');
    expect(adminUrl(t, '/verify?token=abc', { absolute: true })).toBe('https://alpha.example.com/app/verify?token=abc');
    expect(hooksUrl(t, 'stripe')).toBe('https://alpha.example.com/hooks/stripe');
  });
});

describe('adding, changing and clearing a domain later', () => {
  it('adds a domain: the store answers on it, with the same validation as at creation', async () => {
    const change = await setStoreHostname('rover', ' HTTPS://Rover.Example.com/ ', PLATFORM_ORIGIN, platform);
    expect(change).toEqual({ tenantId: 'rover', from: '', to: 'rover.example.com' });
    expect(await hostRows('rover')).toEqual([{ hostname: 'rover.example.com', is_primary: 1 }]);
    expect((await tenantRow('rover'))?.canonical_origin).toBe('https://rover.example.com');

    invalidateRegistryCache();
    const onHost = await resolve('rover.example.com', '/products/mug');
    expect(onHost).toMatchObject({ kind: 'tenant', mode: 'host', area: 'store', inner: '/products/mug', links: { storeBase: '' } });
    expect(idOf(onHost)).toBe('rover');
    expect(idOf(await resolve('rover.example.com', '/app/orders'))).toBe('rover');
    expect(storeBaseUrl(await entry('rover'))).toBe('https://rover.example.com');
  });

  it('keeps /s/<slug> working by redirecting (301) to the domain, as every store with a domain does', async () => {
    expect(await resolve(PLATFORM_HOST, '/s/rover/products/mug')).toEqual({ kind: 'redirect', to: 'https://rover.example.com/products/mug' });
    expect(await resolve(PLATFORM_HOST, '/s/rover')).toEqual({ kind: 'redirect', to: 'https://rover.example.com/' });
    // The admin moves with it; API calls and webhooks keep answering in place, because a provider will not follow a redirect.
    expect(await resolve(PLATFORM_HOST, '/app/orders', { adminCookie: await sessionFor('rover') })).toEqual({ kind: 'redirect', to: 'https://rover.example.com/app/orders' });
    expect(await resolve(PLATFORM_HOST, '/api/v1/stores/rover/products')).toMatchObject({ kind: 'tenant', area: 'api' });
    expect(await resolve(PLATFORM_HOST, '/hooks/rover/stripe')).toMatchObject({ kind: 'tenant', area: 'hook' });
    // Its own /s/ address on its own domain goes to the short form.
    expect(await resolve('rover.example.com', '/s/rover/products/mug')).toEqual({ kind: 'redirect', to: '/products/mug' });
  });

  it('changes the domain: the new one answers and the old one stops', async () => {
    const change = await setStoreHostname('rover', 'shop.rover.example.com', PLATFORM_ORIGIN, platform);
    expect(change).toEqual({ tenantId: 'rover', from: 'rover.example.com', to: 'shop.rover.example.com' });
    expect(await hostRows('rover')).toEqual([{ hostname: 'shop.rover.example.com', is_primary: 1 }]);
    expect((await tenantRow('rover'))?.canonical_origin).toBe('https://shop.rover.example.com');

    invalidateRegistryCache();
    expect(idOf(await resolve('shop.rover.example.com', '/'))).toBe('rover');
    // With STOREPIER_BASE_ORIGIN set (as in production) a host that is nobody's is a 404. Left unset, any unknown host
    // counts as the platform host, which is the documented zero-config behaviour and not about this store.
    expect(await resolve('rover.example.com', '/', { baseOrigin: PLATFORM_ORIGIN })).toEqual({ kind: 'notfound' });
    expect(await resolve('rover.example.com', '/products/mug')).toEqual({ kind: 'notfound' });
    expect(await resolve(PLATFORM_HOST, '/s/rover/cart')).toEqual({ kind: 'redirect', to: 'https://shop.rover.example.com/cart' });
  });

  it('refuses an invalid, duplicate or platform domain and changes nothing', async () => {
    const before = await hostRows('rover');
    await expect(setStoreHostname('rover', 'not a host', PLATFORM_ORIGIN, platform)).rejects.toThrow(/Domain/);
    await expect(setStoreHostname('rover', 'alpha.example.com', PLATFORM_ORIGIN, platform)).rejects.toThrow(/already used/);
    await expect(setStoreHostname('rover', 'platform.localhost', PLATFORM_ORIGIN, platform)).rejects.toThrow('platform dashboard');
    await expect(setStoreHostname('nosuchstore', 'x.example.com', PLATFORM_ORIGIN, platform)).rejects.toThrow(/does not exist/);
    expect(await hostRows('rover')).toEqual(before);
    expect((await tenantRow('rover'))?.canonical_origin).toBe('https://shop.rover.example.com');
  });

  it('is a no-op when the domain is unchanged, and when clearing a store that has none', async () => {
    expect(await setStoreHostname('rover', 'SHOP.rover.example.com', PLATFORM_ORIGIN, platform)).toMatchObject({ from: 'shop.rover.example.com', to: 'shop.rover.example.com' });
    expect(await setStoreHostname('mugs', '', PLATFORM_ORIGIN, platform)).toEqual({ tenantId: 'mugs', from: '', to: '' });
    expect(await hostRows('mugs')).toEqual([]);
  });

  it('clears the domain: the store is slug-only again and /s/<slug> serves it directly', async () => {
    const change = await setStoreHostname('rover', null, PLATFORM_ORIGIN, platform);
    expect(change).toEqual({ tenantId: 'rover', from: 'shop.rover.example.com', to: '' });
    expect(await hostRows('rover')).toEqual([]);
    expect((await tenantRow('rover'))?.canonical_origin).toBe(PLATFORM_ORIGIN);

    invalidateRegistryCache();
    expect(await resolve('shop.rover.example.com', '/', { baseOrigin: PLATFORM_ORIGIN })).toEqual({ kind: 'notfound' });
    expect(await resolve('shop.rover.example.com', '/products/mug')).toEqual({ kind: 'notfound' });
    expect(await resolveHost('shop.rover.example.com', platform)).toBeNull();
    const back = await resolve(PLATFORM_HOST, '/s/rover/products/mug');
    expect(back).toMatchObject({ kind: 'tenant', mode: 'path', area: 'store', inner: '/products/mug', links: { storeBase: '/s/rover' } });
    expect(idOf(back)).toBe('rover');
    expect(await resolve(PLATFORM_HOST, '/app/login?store=rover')).toEqual({ kind: 'platform-signin' });
    expect(storeBaseUrl(await entry('rover'))).toBe(`${PLATFORM_ORIGIN}/s/rover`);
  });

  it('a domain freed by one store can be taken by another', async () => {
    await setStoreHostname('rover', 'shared.example.com', PLATFORM_ORIGIN, platform);
    await expect(setStoreHostname('mugs', 'shared.example.com', PLATFORM_ORIGIN, platform)).rejects.toThrow(/already used/);
    await setStoreHostname('rover', '', PLATFORM_ORIGIN, platform);
    await setStoreHostname('mugs', 'shared.example.com', PLATFORM_ORIGIN, platform);
    expect(idOf(await resolve('shared.example.com', '/'))).toBe('mugs');
    await setStoreHostname('mugs', '', PLATFORM_ORIGIN, platform);
  });

  it('promotes the next domain when a store with two loses its primary', async () => {
    await provision({ id: 'twin', name: 'Twin', hostname: 'a.twin.example.com', extraHostnames: ['b.twin.example.com'] });
    expect((await hostRows('twin')).map((r) => r.hostname)).toEqual(['a.twin.example.com', 'b.twin.example.com']);
    // Making an existing extra primary swaps the flag.
    await setStoreHostname('twin', 'b.twin.example.com', PLATFORM_ORIGIN, platform);
    expect(await hostRows('twin')).toEqual([
      { hostname: 'b.twin.example.com', is_primary: 1 },
      { hostname: 'a.twin.example.com', is_primary: 0 },
    ]);
    // Clearing removes the primary; the other one takes over, so the store is not left without a domain by accident.
    expect(await setStoreHostname('twin', '', PLATFORM_ORIGIN, platform)).toEqual({ tenantId: 'twin', from: 'b.twin.example.com', to: 'a.twin.example.com' });
    expect(await hostRows('twin')).toEqual([{ hostname: 'a.twin.example.com', is_primary: 1 }]);
    expect((await tenantRow('twin'))?.canonical_origin).toBe('https://a.twin.example.com');
  });
});
