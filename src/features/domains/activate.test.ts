import type { D1Database } from '@cloudflare/workers-types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { getBaseOrigin } from '../../config/addressing';
import { resolveAddress } from '../tenant/addressing';
import { hostnameUnavailable, provisionStatements, type NewTenant } from '../tenant/provision';
import { invalidateRegistryCache, originFor, resolveHost } from '../tenant/registry';
import { PlatformDb, TenantDb } from '../tenant/tenantDb';
import { activateDomain, expirePending, makePrimary, removeDomain } from './activate';
import { OWNER_UNAVAILABLE } from './capability';
import { connectSelfServe } from './owner';
import { getDomain, insertDomain, listHostnames } from './store';

let d1: D1Database;
let dispose: () => Promise<void>;
let platform: PlatformDb;

async function provision(input: NewTenant): Promise<void> {
  await platform.batch(provisionStatements(platform, new TenantDb(d1, input.id), input));
  invalidateRegistryCache();
}

async function canonical(id: string): Promise<string> {
  const row = await platform.prepare('SELECT canonical_origin FROM tenants WHERE id = ?1').bind(id).first<{ canonical_origin: string }>();
  return row?.canonical_origin ?? '';
}

function resolve(host: string, path: string) {
  const url = new URL(path, `https://${host}`);
  return resolveAddress({ host, pathname: url.pathname, searchParams: url.searchParams, baseOrigin: 'https://platform.example' }, platform);
}

beforeAll(async () => {
  ({ d1, dispose } = await openPoolDb());
  platform = new PlatformDb(d1);
}, 120_000);

afterAll(async () => {
  await dispose?.();
});

describe('domain activation', () => {
  it('makes the first active domain primary and does not replace an existing primary', { timeout: 120_000 }, async () => {
    await provision({ id: 'dom-a', name: 'Dom A', canonicalOrigin: 'https://platform.example' });
    await insertDomain(platform, { hostname: 'first.example.com', tenantId: 'dom-a', mode: 'developer', status: 'pending', createdBy: 'op@example.com' });
    const first = await activateDomain('dom-a', 'first.example.com', platform);
    expect(first.becamePrimary).toBe(true);
    expect(await canonical('dom-a')).toBe(originFor('first.example.com'));
    await insertDomain(platform, { hostname: 'second.example.com', tenantId: 'dom-a', mode: 'self_serve', status: 'verifying', createdBy: 'owner@example.com' });
    const second = await activateDomain('dom-a', 'second.example.com', platform);
    expect(second.becamePrimary).toBe(false);
    const hosts = await listHostnames(platform, 'dom-a');
    expect(hosts.find((host) => host.hostname === 'first.example.com')?.is_primary).toBe(1);
    expect(hosts.find((host) => host.hostname === 'second.example.com')?.is_primary).toBe(0);
    expect(await canonical('dom-a')).toBe(originFor('first.example.com'));
  });

  it('makePrimary only works for an active domain and then promotes it', { timeout: 120_000 }, async () => {
    await insertDomain(platform, { hostname: 'wait.example.com', tenantId: 'dom-a', mode: 'developer', status: 'pending', createdBy: 'op@example.com' });
    await expect(makePrimary('dom-a', 'wait.example.com', platform)).rejects.toThrow(/active domain/);
    await makePrimary('dom-a', 'second.example.com', platform);
    const hosts = await listHostnames(platform, 'dom-a');
    expect(hosts[0]).toMatchObject({ hostname: 'second.example.com', is_primary: 1 });
    expect(await canonical('dom-a')).toBe(originFor('second.example.com'));
  });

  it('remove promotes the next host, and the last host falls back to the platform origin', { timeout: 120_000 }, async () => {
    await removeDomain('dom-a', 'second.example.com', 'https://platform.example', platform);
    const hosts = await listHostnames(platform, 'dom-a');
    expect(hosts.some((host) => host.hostname === 'second.example.com')).toBe(false);
    expect(hosts.find((host) => host.is_primary === 1)?.hostname).toBe('first.example.com');
    expect(await canonical('dom-a')).toBe(originFor('first.example.com'));
    await removeDomain('dom-a', 'first.example.com', 'https://platform.example', platform);
    expect(await listHostnames(platform, 'dom-a')).toEqual([]);
    expect(await canonical('dom-a')).toBe(getBaseOrigin() || 'https://platform.example');
    await expect(removeDomain('dom-a', 'first.example.com', '', platform)).rejects.toThrow(/not on this store/);
  });

  it('refuses a hostname owned by another store in either table', { timeout: 120_000 }, async () => {
    await provision({ id: 'dom-b', name: 'Dom B', hostname: 'taken.example.com' });
    expect(await hostnameUnavailable(platform, 'taken.example.com', 'dom-a')).toMatch(/already used/);
    await insertDomain(platform, { hostname: 'listed.example.com', tenantId: 'dom-b', mode: 'self_serve', status: 'pending', createdBy: 'owner@example.com' });
    expect(await hostnameUnavailable(platform, 'listed.example.com', 'dom-a')).toMatch(/already used/);
    expect(await hostnameUnavailable(platform, 'listed.example.com', 'dom-b')).toBeNull();
  });

  it('expires stale self-serve rows and returns them', { timeout: 120_000 }, async () => {
    await insertDomain(platform, { hostname: 'old.example.com', tenantId: 'dom-b', mode: 'self_serve', status: 'pending', createdBy: 'owner@example.com', cfId: 'cf-old' });
    const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
    await platform.prepare('UPDATE tenant_domains SET created_at = ?1 WHERE hostname = ?2').bind(old, 'old.example.com').run();
    const expired = await expirePending(new Date(), platform);
    expect(expired.map((row) => row.hostname)).toContain('old.example.com');
    expect(await getDomain(platform, 'old.example.com')).toBeNull();
  });

  it('does not call Cloudflare when self-serve is unavailable', { timeout: 120_000 }, async () => {
    let called = false;
    const fetchFn: typeof fetch = async () => {
      called = true;
      return new Response('no', { status: 500 });
    };
    const result = await connectSelfServe({
      platform,
      tenantId: 'dom-b',
      raw: 'shop.example.com',
      actor: { id: 1, email: 'owner@example.com', role: 'owner' },
      env: {},
      fetchFn,
      platformOn: false,
      storeAllowed: true,
    });
    expect(result.error).toBe(OWNER_UNAVAILABLE);
    expect(called).toBe(false);
    expect(await getDomain(platform, 'shop.example.com')).toBeNull();
  });
});

describe('host resolution for both modes', () => {
  it('resolves an active developer domain and an active self-serve domain, and 301s the other', { timeout: 120_000 }, async () => {
    await provision({ id: 'dom-c', name: 'Dom C', canonicalOrigin: 'https://platform.example' });
    await insertDomain(platform, { hostname: 'dev.example.com', tenantId: 'dom-c', mode: 'developer', status: 'pending', createdBy: 'op@example.com' });
    await insertDomain(platform, { hostname: 'own.example.com', tenantId: 'dom-c', mode: 'self_serve', status: 'verifying', createdBy: 'owner@example.com' });
    expect(await resolveHost('dev.example.com', platform)).toBeNull();
    await activateDomain('dom-c', 'dev.example.com', platform);
    await activateDomain('dom-c', 'own.example.com', platform);
    invalidateRegistryCache();
    const developer = await resolveHost('dev.example.com', platform);
    const owner = await resolveHost('own.example.com', platform);
    expect(developer).toMatchObject({ kind: 'store', tenant: { id: 'dom-c' } });
    expect(owner).toMatchObject({ kind: 'store', tenant: { id: 'dom-c' } });
    const extra = await resolve('own.example.com', '/products/mug');
    expect(extra).toMatchObject({ kind: 'redirect', to: `${originFor('dev.example.com')}/products/mug` });
    const www = await resolve('www.dev.example.com', '/cart');
    expect(www).toMatchObject({ kind: 'redirect', to: `${originFor('dev.example.com')}/cart` });
    await insertDomain(platform, { hostname: 'pending.example.com', tenantId: 'dom-c', mode: 'self_serve', status: 'pending', createdBy: 'owner@example.com' });
    invalidateRegistryCache();
    expect(await resolveHost('pending.example.com', platform)).toBeNull();
    expect(await canonical('dom-c')).toBe(originFor('dev.example.com'));
  });
});
