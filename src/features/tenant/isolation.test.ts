import { readdirSync, readFileSync } from 'node:fs';
import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import { PlatformDb, TenantDb, TenantScopeError } from './tenantDb';

/**
 * Tenant isolation, over a real local D1 with the real pooled migrations (migrations-pool/). Two checks, no more:
 *   (a) a query through tenantDb that is not scoped to a tenant throws;
 *   (b) tenant A cannot read or change tenant B's product and order rows.
 */

const MIGRATIONS = new URL('../../../migrations-pool/', import.meta.url);

/** A migration file as single statements: a trigger runs to its `END;` line, anything else to the next `;` at line end. */
function statements(sql: string): string[] {
  const out: string[] = [];
  let current: string[] = [];
  let inTrigger = false;
  for (const line of sql.split(/\r?\n/)) {
    if (current.length === 0 && (line.trim() === '' || line.trim().startsWith('--'))) continue;
    if (current.length === 0) inTrigger = /^\s*create\s+trigger\b/i.test(line);
    current.push(line);
    const end = inTrigger ? line.trim() === 'END;' : line.trimEnd().endsWith(';');
    if (end) {
      out.push(current.join('\n'));
      current = [];
    }
  }
  return out;
}

let mf: Miniflare;
let d1: D1Database;

beforeAll(async () => {
  mf = new Miniflare({
    modules: true,
    script: 'export default { fetch() { return new Response("ok") } }',
    compatibilityDate: '2026-07-20',
    d1Databases: ['DB'],
  });
  d1 = (await mf.getD1Database('DB')) as unknown as D1Database;
  for (const file of readdirSync(MIGRATIONS).filter((f: string) => f.endsWith('.sql')).sort()) {
    for (const stmt of statements(readFileSync(new URL(file, MIGRATIONS), 'utf8'))) {
      await d1.prepare(stmt).run();
    }
  }
});

afterAll(async () => {
  await mf?.dispose();
});

describe('tenant isolation', () => {
  it('(a) a query through tenantDb without tenant scope throws', async () => {
    const alpha = new TenantDb(d1, 'alpha');

    // No tenant predicate at all.
    expect(() => alpha.prepare('SELECT * FROM products')).toThrow(TenantScopeError);
    // A hand-written tenant id is not the scope token, so it is refused too.
    expect(() => alpha.prepare("SELECT * FROM products WHERE tenant_id = 'beta'")).toThrow(TenantScopeError);
    // One scoped table and one unscoped table in the same statement.
    expect(() =>
      alpha.prepare('SELECT o.id FROM orders o JOIN order_items i ON i.order_id = o.id WHERE o.tenant_id = :tenant'),
    ).toThrow(TenantScopeError);
    // A write without tenant_id, an update that would move rows, and a conflict target that cannot tell tenants apart.
    expect(() => alpha.prepare('INSERT INTO settings (key, value) VALUES (?1, ?2)')).toThrow(TenantScopeError);
    expect(() => alpha.prepare("UPDATE products SET tenant_id = :tenant WHERE slug = 'x'")).toThrow(TenantScopeError);
    expect(() =>
      alpha.prepare(
        'INSERT INTO settings (tenant_id, key, value) VALUES (:tenant, ?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      ),
    ).toThrow(TenantScopeError);
    // The registry is not reachable from a tenant handle, and tenant tables are not reachable from the registry handle.
    expect(() => alpha.prepare('SELECT * FROM tenants')).toThrow(TenantScopeError);
    expect(() => new PlatformDb(d1).prepare('SELECT * FROM products')).toThrow(TenantScopeError);
    // The helpers refuse to be given the tenant id or an unknown table.
    expect(() => alpha.insert('products', { tenant_id: 'beta', name: 'x', price_cents: 1 })).toThrow();
    await expect(alpha.select('sqlite_master')).rejects.toThrow();
  });

  it("(b) tenant A cannot read or change tenant B's product and order rows", async () => {
    const alpha = new TenantDb(d1, 'alpha');
    const beta = new TenantDb(d1, 'beta');

    await alpha.insert('products', { name: 'Alpha Anvil', slug: 'anvil', price_cents: 9900, stock: 20 });
    await beta.insert('products', { name: 'Beta Bell', slug: 'bell', price_cents: 1800, stock: 60 });
    // The same slug in both stores is allowed: slugs are unique per tenant, not globally.
    await alpha.insert('products', { name: 'Alpha Shared', slug: 'shared', price_cents: 100, stock: 1 });
    await beta.insert('products', { name: 'Beta Shared', slug: 'shared', price_cents: 200, stock: 2 });
    await alpha.insert('orders', { public_id: 'ord_alpha_1', email: 'a@example.test', amount_total_cents: 9900 });
    await beta.insert('orders', { public_id: 'ord_beta_1', email: 'b@example.test', amount_total_cents: 1800 });

    // Reads through the helpers see only the caller's own rows.
    const alphaProducts = await alpha.select<{ name: string }>('products', { orderBy: 'name' });
    expect(alphaProducts.map((p) => p.name)).toEqual(['Alpha Anvil', 'Alpha Shared']);
    const betaProducts = await beta.select<{ name: string }>('products', { orderBy: 'name' });
    expect(betaProducts.map((p) => p.name)).toEqual(['Beta Bell', 'Beta Shared']);

    // Asking for the other tenant's row by its natural key finds nothing, by helper and by scoped raw SQL.
    expect(await alpha.selectOne('products', { where: { slug: 'bell' } })).toBeNull();
    expect(await beta.selectOne('orders', { where: { public_id: 'ord_alpha_1' } })).toBeNull();
    const rawProduct = await alpha
      .prepare('SELECT * FROM products WHERE tenant_id = :tenant AND slug = ?1')
      .bind('bell')
      .first();
    expect(rawProduct).toBeNull();
    const rawOrder = await beta
      .prepare('SELECT * FROM orders WHERE tenant_id = :tenant AND public_id = ?1')
      .bind('ord_alpha_1')
      .first();
    expect(rawOrder).toBeNull();

    // The shared slug resolves to each tenant's own row.
    expect((await alpha.selectOne<{ name: string }>('products', { where: { slug: 'shared' } }))?.name).toBe('Alpha Shared');
    expect((await beta.selectOne<{ name: string }>('products', { where: { slug: 'shared' } }))?.name).toBe('Beta Shared');

    // Writes cannot reach across either: B's update and delete aimed at A's rows change nothing.
    const updated = await beta.update('products', { stock: 0 }, { slug: 'anvil' });
    const removed = await beta.remove('orders', { public_id: 'ord_alpha_1' });
    expect(updated.meta.changes).toBe(0);
    expect(removed.meta.changes).toBe(0);
    expect((await alpha.selectOne<{ stock: number }>('products', { where: { slug: 'anvil' } }))?.stock).toBe(20);
    expect(await alpha.selectOne('orders', { where: { public_id: 'ord_alpha_1' } })).not.toBeNull();
  });
});
