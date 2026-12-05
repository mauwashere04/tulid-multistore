import { expect, test, type Page } from '@playwright/test';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sessionFor, type Store } from './support/helpers';

const OUT = join(process.cwd(), 'e2e-results', 'design-match', 'round5d');
const MOCK = join('C:\\dev\\grok-bot-assets\\tulid\\storepier\\design\\screens\\admin');
const SECTIONS =
  '[{"id":"s_hero01","type":"hero","settings":{"heading":"Welcome","subheading":"","image":null,"button_label":"Shop now","button_href":"/products"}},{"id":"s_grid01","type":"product-grid","settings":{"eyebrow":"Shop","heading":"Featured products","collection":"","limit":6}}]';
const ORDER_A = 'a5e2e501'.padStart(32, '0');
const ORDER_B = 'a5e2e502'.padStart(32, '0');

test.describe.configure({ mode: 'serial' });
test.beforeEach(({ }, testInfo) => {
  testInfo.skip(testInfo.project.name !== 'desktop', 'both widths are captured in the desktop project');
});

function frame(width: number): { width: number; height: number } {
  return { width, height: width === 1440 ? 900 : 844 };
}

async function writeShot(page: Page, name: string, width: number, ours: Buffer): Promise<void> {
  const dest = join(OUT, `${name}-${width}.png`);
  mkdirSync(dirname(dest), { recursive: true });
  const mock = join(MOCK, `${name}-${width}.png`);
  const { height } = frame(width);
  const html = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#fff}.pair{display:flex;width:${width * 2}px;height:${height}px}img{width:${width}px;height:${height}px;object-fit:cover;object-position:top left;display:block}</style><body><div class="pair"><img alt="" src="data:image/png;base64,${ours.toString('base64')}"><img alt="" src="data:image/png;base64,${readFileSync(mock).toString('base64')}"></div></body>`;
  await page.setViewportSize({ width: width * 2, height });
  await page.setContent(html, { waitUntil: 'load' });
  await page.screenshot({ path: dest, clip: { x: 0, y: 0, width: width * 2, height }, scale: 'css' });
}

const EMPTY: Store = {
  slug: 'e2e-empty5d',
  name: 'Empty Catalog',
  host: 'e2e-empty5d.localhost:8787',
  origin: 'http://e2e-empty5d.localhost:8787',
  owner: 'empty5d-owner@e2e.test',
  userId: 9012,
};

const STORE: Store = {
  slug: 'e2e-polish5',
  name: 'Polish Five',
  host: 'e2e-polish5.localhost:8787',
  origin: 'http://e2e-polish5.localhost:8787',
  owner: 'polish5-owner@e2e.test',
  userId: 9008,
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

function resetEmpty(db: DatabaseSync): void {
  const id = EMPTY.slug;
  db.prepare('DELETE FROM settings WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM admin_users WHERE tenant_id = ? OR id = ?').run(id, EMPTY.userId);
  db.prepare('DELETE FROM auth_sessions WHERE active_tenant_id = ? OR email = ?').run(id, EMPTY.owner);
  db.prepare('DELETE FROM tenant_hostnames WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM tenants WHERE id = ?').run(id);
}

function seedEmpty(db: DatabaseSync): void {
  const id = EMPTY.slug;
  db.exec('BEGIN');
  try {
    resetEmpty(db);
    db.prepare(
      `INSERT INTO tenants (id, slug, name, status, shard, currency, theme_id, canonical_origin, created_at)
       VALUES (?, ?, ?, 'active', 'DB_POOL', 'usd', 'essentials', ?, '2026-11-12')`,
    ).run(id, id, EMPTY.name, EMPTY.origin);
    db.prepare('INSERT INTO tenant_hostnames (hostname, tenant_id, is_primary) VALUES (?, ?, 1)').run('e2e-empty5d.localhost', id);
    const setting = db.prepare('INSERT INTO settings (tenant_id, key, value) VALUES (?, ?, ?)');
    for (const [key, value] of [
      ['store_name', EMPTY.name],
      ['time_zone', 'UTC'],
      ['setup_complete', '1'],
    ] as const) setting.run(id, key, value);
    db.prepare(
      `INSERT INTO admin_users (id, tenant_id, email, role, status, credential_version)
       VALUES (?, ?, ?, 'owner', 'active', 1)`,
    ).run(EMPTY.userId, id, EMPTY.owner);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function resetStore(db: DatabaseSync): void {
  const id = STORE.slug;
  db.prepare('DELETE FROM order_items WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM order_item_ids WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM orders WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM products WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM theme_installs WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM settings WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM admin_users WHERE tenant_id = ? OR id = ?').run(id, STORE.userId);
  db.prepare('DELETE FROM auth_sessions WHERE active_tenant_id = ? OR email = ?').run(id, STORE.owner);
  db.prepare('DELETE FROM tenant_hostnames WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM tenants WHERE id = ?').run(id);
}

function seedStore(db: DatabaseSync): void {
  const id = STORE.slug;
  const ship = JSON.stringify({
    name: 'Maria Lopez',
    line1: '1 Rizal St',
    line2: null,
    city: 'Quezon City',
    state: null,
    postal: '1100',
    country: 'PH',
    phone: '09170000001',
  });
  db.exec('BEGIN');
  try {
    resetStore(db);
    db.prepare(
      `INSERT INTO tenants (id, slug, name, status, shard, currency, theme_id, canonical_origin, created_at)
       VALUES (?, ?, ?, 'active', 'DB_POOL', 'php', 'essentials', ?, '2026-11-12')`,
    ).run(id, id, STORE.name, STORE.origin);
    db.prepare('INSERT INTO tenant_hostnames (hostname, tenant_id, is_primary) VALUES (?, ?, 1)').run('e2e-polish5.localhost', id);
    const setting = db.prepare('INSERT INTO settings (tenant_id, key, value) VALUES (?, ?, ?)');
    for (const [key, value] of [
      ['store_name', STORE.name],
      ['time_zone', 'UTC'],
      ['setup_complete', '1'],
    ] as const) setting.run(id, key, value);
    db.prepare(
      `INSERT INTO admin_users (id, tenant_id, email, role, status, credential_version)
       VALUES (?, ?, ?, 'owner', 'active', 1)`,
    ).run(STORE.userId, id, STORE.owner);
    db.prepare(
      `INSERT INTO products (tenant_id, name, slug, description, price_cents, stock, public_id, active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, 'Stoneware mug', 'stoneware-mug', 'A mug.', 177000, 20, 'prod_p5aaaaaa01', 1);
    const install = db.prepare(
      `INSERT INTO theme_installs (tenant_id, id, theme_id, theme_version, name, role, settings_json, sections_json, updated_at)
       VALUES (?, ?, 'essentials', '1.0.0', ?, ?, '{}', ?, ?)`,
    );
    install.run(id, 'ti_e2epolish5_live', 'Essentials', 'live', SECTIONS, '2026-11-13 16:10:00');
    install.run(id, 'ti_e2epolish5_draft', 'Essentials draft', 'draft', SECTIONS, '2026-11-22 10:24:00');
    const clash = db.prepare('SELECT COUNT(*) AS n FROM orders WHERE id IN (2, 3)').get() as { n: number };
    const fixed = clash.n === 0;
    const orderSql = `tenant_id, provider_session_id, email, amount_total_cents, currency, status, created_at, public_id,
         fulfillment_status, fulfilled_at, shipping_cents, ship_address, payment_method, provider_refunded_cents,
         shipping_label, delivery_method`;
    const order = db.prepare(
      fixed
        ? `INSERT INTO orders (id, ${orderSql}) VALUES (?, ?, ?, ?, ?, 'php', 'paid', ?, ?, ?, ?, ?, ?, 'stripe', ?, 'Standard', 'shipping')`
        : `INSERT INTO orders (${orderSql}) VALUES (?, ?, ?, ?, 'php', 'paid', ?, ?, ?, ?, ?, ?, 'stripe', ?, 'Standard', 'shipping')`,
    );
    const item = db.prepare(
      `INSERT INTO order_items (tenant_id, order_id, product_id, name, price_cents, quantity)
       SELECT ?, ?, id, ?, ?, ? FROM products WHERE tenant_id = ? AND slug = ?`,
    );
    const place = (rowId: number, key: string, publicId: string, cents: number) => {
      const values = [id, `p5-${key}`, 'maria.lopez@e2e.test', cents, '2026-11-02 04:00:00', publicId, 'unfulfilled', null, 0, ship, 0];
      const row = fixed ? order.run(rowId, ...values) : order.run(...values);
      item.run(id, Number(row.lastInsertRowid), 'Stoneware mug', cents, 1, id, 'stoneware-mug');
    };
    place(2, '01', ORDER_A, 354000);
    place(3, '02', ORDER_B, 180000);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

async function previewText(page: Page): Promise<void> {
  const frame = page.locator('iframe[title="Draft preview"]');
  await expect(frame).toHaveCount(1);
  await expect.poll(async () =>
    frame.evaluate((el) => ((el as HTMLIFrameElement).contentDocument?.body?.innerText ?? '').trim().length),
  ).toBeGreaterThan(0);
}

test.describe('design round 5d', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('admin round 5d polish @round', async ({ page }) => {
    test.setTimeout(240_000);
    const shots: { name: string; width: number; buf: Buffer }[] = [];
    const shoot = async (name: string, width: number) => {
      await page.setViewportSize(frame(width));
      shots.push({ name, width, buf: await page.screenshot({ scale: 'css' }) });
    };
    try {
      withPool((db) => {
        seedEmpty(db);
        seedStore(db);
      });
      await page.context().addCookies([...sessionFor(STORE).cookies, ...sessionFor(EMPTY).cookies]);

      const wide = async () => {
        await page.setViewportSize(frame(1440));
        await page.goto(`${STORE.origin}/app/orders/${ORDER_A}`);
        await page.waitForLoadState('load');
        await expect(page.getByRole('heading', { name: /Order #/ })).toBeVisible();
        await shoot('11-order-detail', 1440);

        await page.goto(`${STORE.origin}/app/customers`);
        await page.waitForLoadState('load');
        await expect(page.getByRole('heading', { name: 'Customers', exact: true })).toBeVisible();
        await shoot('12-customers', 1440);

        await page.goto(`${EMPTY.origin}/app/customers`);
        await page.waitForLoadState('load');
        await expect(page.getByRole('heading', { name: 'No customers yet', exact: true })).toBeVisible();
        await shoot('13-customers-empty', 1440);

        await page.goto(`${STORE.origin}/app/theme`);
        await page.waitForLoadState('load');
        await expect(page.getByRole('heading', { name: 'Theme', exact: true })).toBeVisible();
        await shoot('15-theme-gallery', 1440);

        await page.goto(`${STORE.origin}/app/theme/editor?install=ti_e2epolish5_draft`);
        await page.waitForLoadState('load');
        await expect(page.getByRole('heading', { name: 'Essentials draft', exact: true })).toBeVisible();
        await previewText(page);
        await shoot('16-theme-editor-draft', 1440);

        await page.goto(`${STORE.origin}/app/theme/preview?install=ti_e2epolish5_draft`);
        await page.waitForLoadState('load');
        await expect(page.getByRole('heading', { name: 'Previewing draft', exact: true })).toBeVisible();
        await previewText(page);
        await shoot('17-theme-preview', 1440);

        await page.goto(`${STORE.origin}/app/theme/editor?install=ti_e2epolish5_draft`);
        await page.waitForLoadState('load');
        await page.getByRole('button', { name: 'Publish', exact: true }).click();
        await expect(page.locator('#publish-dialog')).toBeVisible();
        await shoot('18-theme-publish-confirm', 1440);

        await page.goto(`${STORE.origin}/app/theme/versions`);
        await page.waitForLoadState('load');
        await expect(page.getByRole('heading', { name: 'Version history', exact: true })).toBeVisible();
        await shoot('19-theme-version-history', 1440);

        await page.goto(`${STORE.origin}/app/settings`);
        await page.waitForLoadState('load');
        await expect(page.getByRole('heading', { name: 'Store details', exact: true })).toBeVisible();
        await shoot('20-settings-general', 1440);

        await page.goto(`${STORE.origin}/app/settings/payments`);
        await page.waitForLoadState('load');
        await expect(page.getByRole('heading', { name: 'Payments', exact: true })).toBeVisible();
        await shoot('21-settings-payments', 1440);

        await page.goto(`${STORE.origin}/app/settings/currency`);
        await page.waitForLoadState('load');
        await expect(page.getByRole('heading', { name: 'Currency', exact: true })).toBeVisible();
        await shoot('22-settings-currency', 1440);

        await page.goto(`${STORE.origin}/app/settings/domain`);
        await page.waitForLoadState('load');
        await expect(page.getByRole('heading', { name: 'Domain', exact: true })).toBeVisible();
        await shoot('23-settings-domain', 1440);
      };

      const narrow = async () => {
        await page.setViewportSize(frame(390));
        await page.goto(`${STORE.origin}/app/orders/${ORDER_A}`);
        await page.waitForLoadState('load');
        await shoot('11-order-detail', 390);

        await page.goto(`${STORE.origin}/app/customers`);
        await page.waitForLoadState('load');
        await shoot('12-customers', 390);

        await page.goto(`${EMPTY.origin}/app/customers`);
        await page.waitForLoadState('load');
        await shoot('13-customers-empty', 390);

        await page.goto(`${STORE.origin}/app/theme`);
        await page.waitForLoadState('load');
        await shoot('15-theme-gallery', 390);

        await page.goto(`${STORE.origin}/app/theme/editor?install=ti_e2epolish5_draft`);
        await page.waitForLoadState('load');
        await previewText(page);
        await shoot('16-theme-editor-draft', 390);

        await page.goto(`${STORE.origin}/app/theme/preview?install=ti_e2epolish5_draft`);
        await page.waitForLoadState('load');
        await previewText(page);
        await shoot('17-theme-preview', 390);

        await page.goto(`${STORE.origin}/app/theme/editor?install=ti_e2epolish5_draft`);
        await page.waitForLoadState('load');
        await page.getByRole('button', { name: 'Publish', exact: true }).click();
        await expect(page.locator('#publish-dialog')).toBeVisible();
        await shoot('18-theme-publish-confirm', 390);

        await page.goto(`${STORE.origin}/app/theme/versions`);
        await page.waitForLoadState('load');
        await shoot('19-theme-version-history', 390);

        await page.goto(`${STORE.origin}/app/settings`);
        await page.waitForLoadState('load');
        await shoot('20-settings-general', 390);

        await page.goto(`${STORE.origin}/app/settings/payments`);
        await page.waitForLoadState('load');
        await shoot('21-settings-payments', 390);

        await page.goto(`${STORE.origin}/app/settings/currency`);
        await page.waitForLoadState('load');
        await shoot('22-settings-currency', 390);

        await page.goto(`${STORE.origin}/app/settings/domain`);
        await page.waitForLoadState('load');
        await shoot('23-settings-domain', 390);
      };

      await wide();
      await narrow();
      for (const item of shots) await writeShot(page, item.name, item.width, item.buf);
    } finally {
      withPool((db) => {
        resetStore(db);
        resetEmpty(db);
      });
    }
  });
});
