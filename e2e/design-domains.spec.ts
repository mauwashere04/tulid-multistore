import { expect, test } from '@playwright/test';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PLATFORM_ORIGIN, authFile, sessionFor, type Store } from './support/helpers';

// Custom domains, gated (no SAAS values on the e2e server). Desktop only. No screenshots.
test.describe.configure({ mode: 'serial' });
test.beforeEach(({ }, testInfo) => {
  testInfo.skip(testInfo.project.name !== 'desktop', 'desktop only');
});

const OWNER_UNAVAILABLE = "Custom domains aren't available on this platform yet. Ask your developer.";
const OPERATOR_UNAVAILABLE =
  'Unavailable: no platform domain configured. Add a domain to Cloudflare and set SAAS_ZONE_ID, SAAS_CNAME_TARGET and CF_SAAS_API_TOKEN to turn this on.';

const DOM: Store = {
  slug: 'e2e-dom',
  name: 'Domains Shop',
  host: 'e2e-dom.localhost:8787',
  origin: 'http://e2e-dom.localhost:8787',
  owner: 'dom-owner@e2e.test',
  userId: 9013,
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

function resetDom(db: DatabaseSync): void {
  const id = DOM.slug;
  db.prepare('DELETE FROM tenant_domains WHERE tenant_id = ? OR hostname = ?').run(id, 'e2e-dom-two.localhost');
  db.prepare('DELETE FROM tenant_domain_policy WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM tenant_hostnames WHERE tenant_id = ? OR hostname = ?').run(id, 'e2e-dom-two.localhost');
  db.prepare('DELETE FROM settings WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM admin_users WHERE tenant_id = ? OR id = ?').run(id, DOM.userId);
  db.prepare('DELETE FROM auth_sessions WHERE active_tenant_id = ? OR email = ?').run(id, DOM.owner);
  db.prepare('DELETE FROM tenants WHERE id = ?').run(id);
}

function seedDom(db: DatabaseSync): void {
  const id = DOM.slug;
  db.exec('BEGIN');
  try {
    resetDom(db);
    db.prepare(
      `INSERT INTO tenants (id, slug, name, status, shard, currency, theme_id, canonical_origin, created_at)
       VALUES (?, ?, ?, 'active', 'DB_POOL', 'usd', 'essentials', ?, '2026-12-05')`,
    ).run(id, id, DOM.name, DOM.origin);
    db.prepare('INSERT INTO tenant_hostnames (hostname, tenant_id, is_primary) VALUES (?, ?, 1)').run('e2e-dom.localhost', id);
    db.prepare(
      `INSERT INTO admin_users (id, tenant_id, email, role, status, credential_version)
       VALUES (?, ?, ?, 'owner', 'active', 1)`,
    ).run(DOM.userId, id, DOM.owner);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

test.describe('operator domains', () => {
  test.use({ storageState: authFile('operator') });

  test('the tools page keeps owner self-serve disabled', async ({ page }) => {
    await page.goto(`${PLATFORM_ORIGIN}/op/tools/domains`);
    await expect(page.locator('#self-serve-switch')).toBeDisabled();
    await expect(page.locator('#operator-unavailable')).toContainText(OPERATOR_UNAVAILABLE);
    await expect(page.getByRole('link', { name: 'How to turn this on' })).toBeVisible();
  });

  test('a developer domain can be added, skipped, made primary and removed', async ({ page, request }) => {
    test.setTimeout(120_000);
    try {
      withPool(seedDom);
      await expect(async () => {
        await page.goto(`${PLATFORM_ORIGIN}/op/stores/${DOM.slug}`);
        await expect(page.locator('#add-developer-domain')).toBeVisible();
      }).toPass({ timeout: 70_000 });
      await page.locator('#add-developer-domain input[name="hostname"]').fill('e2e-dom-two.localhost');
      await page.getByRole('button', { name: 'Add domain' }).click();
      const row = page.locator('tr[data-host="e2e-dom-two.localhost"]');
      await expect(row).toContainText('Pending');
      const still = await request.get(`${DOM.origin}/`);
      expect(still.ok()).toBeTruthy();
      await row.getByRole('button', { name: 'Skip check' }).click();
      await expect(page.locator('tr[data-host="e2e-dom-two.localhost"]')).toContainText('Active');
      const redirected = await request.get('http://e2e-dom-two.localhost:8787/', { maxRedirects: 0 });
      expect(redirected.status()).toBe(301);
      expect(redirected.headers().location ?? '').toContain('e2e-dom.localhost');
      await page.locator('tr[data-host="e2e-dom-two.localhost"]').getByRole('button', { name: 'Make primary' }).click();
      await expect(page.locator('tr[data-host="e2e-dom-two.localhost"]')).toContainText('Primary');
      await page.locator('tr[data-host="e2e-dom-two.localhost"]').getByRole('button', { name: 'Remove domain' }).click();
      await expect(page.locator('tr[data-host="e2e-dom-two.localhost"]')).toHaveCount(0);
      const home = await request.get(`${DOM.origin}/`);
      expect(home.status()).toBeLessThan(500);
    } finally {
      withPool(resetDom);
    }
  });
});

test.describe('owner domains stay gated', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('the owner page and the setup guide say domains are not available', async ({ page }) => {
    test.setTimeout(120_000);
    try {
      withPool(seedDom);
      await page.context().addCookies(sessionFor(DOM).cookies);
      await page.goto(`${DOM.origin}/app/settings/domain`);
      await expect(page.getByRole('heading', { name: 'Storepier address' })).toBeVisible();
      const card = page.locator('#connect-own-domain');
      await expect(card.locator('.card-b')).toHaveText(OWNER_UNAVAILABLE);
      await expect(card.locator('form')).toHaveCount(0);
      const posted = await page.request.post(`${DOM.origin}/app/api/domains`, {
        form: { action: 'connect', hostname: 'shop.example.com' },
        headers: { origin: DOM.origin },
      });
      expect((await posted.text()).replaceAll('&#39;', "'")).toContain(OWNER_UNAVAILABLE);
      await page.goto(`${DOM.origin}/app`);
      const step = page.locator('#setup-guide .steps > li').filter({ hasText: 'Connect your domain' });
      const open = await step.locator('details').evaluate((el) => (el as HTMLDetailsElement).open);
      if (!open) await step.locator('summary').click();
      await expect(step).toContainText(OWNER_UNAVAILABLE);
    } finally {
      withPool(resetDom);
    }
  });
});
