import type { D1Database } from '@cloudflare/workers-types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { provisionStatements, type NewTenant } from '../tenant/provision';
import { invalidateRegistryCache } from '../tenant/registry';
import { PlatformDb, TenantDb } from '../tenant/tenantDb';
import { runDomainRefresh } from './refresh';
import type { SaasEnv } from './saas';
import { getDomain, insertDomain } from './store';

let d1: D1Database;
let dispose: () => Promise<void>;
let platform: PlatformDb;

const ready: SaasEnv = {
  SAAS_ZONE_ID: 'cd'.repeat(16),
  SAAS_CNAME_TARGET: 'stores.example.com',
  CF_SAAS_API_TOKEN: 'refresh-token',
};

async function provision(input: NewTenant): Promise<void> {
  await platform.batch(provisionStatements(platform, new TenantDb(d1, input.id), input));
  invalidateRegistryCache();
}

function cf(id: string, hostname: string) {
  return {
    success: true,
    result: { id, hostname, status: 'pending', ssl: { status: 'pending_validation', validation_records: [] } },
  };
}

beforeAll(async () => {
  ({ d1, dispose } = await openPoolDb());
  platform = new PlatformDb(d1);
  await provision({ id: 'ref-a', name: 'Refresh', canonicalOrigin: 'https://platform.example' });
}, 120_000);

afterAll(async () => {
  await dispose?.();
});

describe('domain refresh job', () => {
  it('does no fetch when there is nothing to do or SaaS is not configured', { timeout: 120_000 }, async () => {
    let calls = 0;
    const fetchFn: typeof fetch = async () => {
      calls += 1;
      return new Response('no', { status: 500 });
    };
    const empty = await runDomainRefresh({ env: ready, fetch: fetchFn, db: platform, now: () => new Date() });
    expect(empty).toEqual({ refreshed: 0, expired: 0 });
    await insertDomain(platform, { hostname: 'quiet.example.com', tenantId: 'ref-a', mode: 'self_serve', status: 'pending', createdBy: 'o@example.com', cfId: 'cf-quiet' });
    const unconfigured = await runDomainRefresh({ env: {}, fetch: fetchFn, db: platform, now: () => new Date() });
    expect(unconfigured).toEqual({ refreshed: 0, expired: 0 });
    expect(calls).toBe(0);
    expect(await getDomain(platform, 'quiet.example.com')).not.toBeNull();
  });

  it('refreshes at most three rows and keeps going when one fails', { timeout: 120_000 }, async () => {
    await platform.prepare("DELETE FROM tenant_domains WHERE tenant_id = 'ref-a'").run();
    for (const [index, name] of ['one', 'two', 'three', 'four'].entries()) {
      await insertDomain(platform, {
        hostname: `${name}.example.com`,
        tenantId: 'ref-a',
        mode: 'self_serve',
        status: 'verifying',
        createdBy: 'o@example.com',
        cfId: `cf-${name}`,
        checkedAt: `2020-01-01 00:00:0${index + 1}`,
      });
    }
    const calls: string[] = [];
    const fetchFn: typeof fetch = async (input, init) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.includes('cf-one')) throw new Error('boom');
      const id = url.split('/').pop() ?? '';
      const hostname = `${id.replace('cf-', '')}.example.com`;
      return new Response(JSON.stringify(cf(id, hostname)), { status: 200 });
    };
    const ran = await runDomainRefresh({ env: ready, fetch: fetchFn, db: platform, now: () => new Date() });
    expect(ran.refreshed).toBe(2);
    expect(calls.some((line) => line.includes('cf-four'))).toBe(false);
    expect(calls.some((line) => line.includes('cf-two'))).toBe(true);
    expect(calls.some((line) => line.includes('cf-three'))).toBe(true);
  });

  it('deletes an expired row at Cloudflare', { timeout: 120_000 }, async () => {
    const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
    await platform.prepare("UPDATE tenant_domains SET created_at = ?1, checked_at = ?1 WHERE hostname = 'one.example.com'").bind(old).run();
    const methods: string[] = [];
    const fetchFn: typeof fetch = async (input, init) => {
      methods.push(init?.method ?? 'GET');
      const url = String(input);
      return new Response(JSON.stringify(cf('cf-one', 'one.example.com')), { status: url.includes('cf-one') ? 200 : 200 });
    };
    await runDomainRefresh({ env: ready, fetch: fetchFn, db: platform, now: () => new Date() });
    expect(methods).toContain('DELETE');
    expect(await getDomain(platform, 'one.example.com')).toBeNull();
  });
});
