import { expect, test } from '@playwright/test';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { sessionFor, type Store } from './support/helpers';

// First-login setup guide. Desktop only. No screenshots.
test.describe.configure({ mode: 'serial' });
test.beforeEach(({ }, testInfo) => {
  testInfo.skip(testInfo.project.name !== 'desktop', 'both widths are captured in the desktop project');
});

const ONB: Store = {
  slug: 'e2e-onb',
  name: 'Onboarding Shop',
  host: 'e2e-onb.localhost:8787',
  origin: 'http://e2e-onb.localhost:8787',
  owner: 'onb-owner@e2e.test',
  userId: 9002,
};

function poolFile(): string {
  const dir = join(process.cwd(), '.wrangler', 'state', 'v3', 'd1', 'miniflare-D1DatabaseObject');
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.sqlite') || name === 'metadata.sqlite') continue;
    const file = join(dir, name);
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const table = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'auth_sessions'").get();
      if (table) return file;
    } finally {
      db.close();
    }
  }
  throw new Error('local D1 has no auth_sessions table');
}

function withPool(run: (db: DatabaseSync) => void): void {
  const db = new DatabaseSync(poolFile());
  try {
    db.exec('PRAGMA busy_timeout = 8000');
    run(db);
  } finally {
    db.close();
  }
}

function resetOnb(db: DatabaseSync): void {
  const id = ONB.slug;
  db.prepare('DELETE FROM order_items WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM order_item_ids WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM orders WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM pages WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM products WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM theme_installs WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM settings WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM admin_users WHERE tenant_id = ? OR id = ?').run(id, ONB.userId);
  db.prepare('DELETE FROM auth_sessions WHERE active_tenant_id = ? OR email = ?').run(id, ONB.owner);
  db.prepare('DELETE FROM tenant_hostnames WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM tenants WHERE id = ?').run(id);
}

/** setup_complete and one hostname are done. No products, theme, or orders. */
function seedOnb(db: DatabaseSync): void {
  const id = ONB.slug;
  db.exec('BEGIN');
  try {
    resetOnb(db);
    db.prepare(
      `INSERT INTO tenants (id, slug, name, status, shard, currency, theme_id, canonical_origin, created_at)
       VALUES (?, ?, ?, 'active', 'DB_POOL', 'usd', 'essentials', ?, '2026-11-12')`,
    ).run(id, id, ONB.name, ONB.origin);
    db.prepare('INSERT INTO tenant_hostnames (hostname, tenant_id, is_primary) VALUES (?, ?, 1)').run('e2e-onb.localhost', id);
    const setting = db.prepare('INSERT INTO settings (tenant_id, key, value) VALUES (?, ?, ?)');
    for (const [key, value] of [
      ['store_name', ONB.name],
      ['time_zone', 'UTC'],
      ['setup_complete', '1'],
    ] as const) setting.run(id, key, value);
    db.prepare(
      `INSERT INTO admin_users (id, tenant_id, email, role, status, credential_version)
       VALUES (?, ?, ?, 'owner', 'active', 1)`,
    ).run(ONB.userId, id, ONB.owner);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

test.describe('owner setup guide', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('first login, detected product, mark done, skip, hide and restore', async ({ page }) => {
    test.setTimeout(120_000);
    try {
      withPool(seedOnb);
      await page.context().addCookies(sessionFor(ONB).cookies);
      await page.goto(`${ONB.origin}/app`);
      await expect(page.getByRole('heading', { name: 'Set up your store' })).toBeVisible();
      const bar = page.getByRole('progressbar');
      await expect(bar).toBeVisible();
      await expect(bar).toHaveAttribute('aria-valuenow', '2');
      await expect(bar).toHaveAttribute('aria-valuemax', '11');
      await expect(page.getByText('2 of 11 done')).toBeVisible();

      withPool((db) => {
        db.prepare(
          `INSERT INTO products (tenant_id, name, slug, description, price_cents, stock, public_id, active)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(ONB.slug, 'Onb Tee', 'onb-tee', 'A shirt for the setup guide.', 1200, 5, 'onb_prod_tee', 1);
      });
      await page.reload();
      await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '3');

      const preview = page.locator('#setup-guide .steps > li').filter({ hasText: 'Preview your store' });
      await preview.locator('summary').click();
      await preview.getByRole('button', { name: 'Mark done' }).click();
      await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '4');
      await expect(preview.getByText('Done', { exact: true })).toBeVisible();

      const logo = page.locator('#setup-guide .steps > li').filter({ hasText: 'Add your logo' });
      const logoOpen = await logo.locator('details').evaluate((el) => (el as HTMLDetailsElement).open);
      if (!logoOpen) await logo.locator('summary').click();
      await logo.getByRole('button', { name: 'Skip step' }).click();
      await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuemax', '10');
      await expect(page.getByText('1 skipped')).toBeVisible();

      const now = await page.getByRole('progressbar').getAttribute('aria-valuenow');
      const max = await page.getByRole('progressbar').getAttribute('aria-valuemax');
      await page.getByRole('button', { name: 'Hide guide' }).click();
      await expect(page.locator('#setup-guide')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Show setup guide' })).toBeVisible();
      await page.getByRole('button', { name: 'Show setup guide' }).click();
      await expect(page.getByRole('heading', { name: 'Set up your store' })).toBeVisible();
      await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuenow', now ?? '');
      await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuemax', max ?? '');

      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.getByRole('progressbar')).toBeVisible();
      await expect(page.locator('#setup-guide a.btn').first()).toBeVisible();
      const overflows = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
      expect(overflows).toBe(false);
    } finally {
      withPool(resetOnb);
    }
  });
});
