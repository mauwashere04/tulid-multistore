import { expect, test, type Page } from '@playwright/test';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sessionFor, type Store } from './support/helpers';

const OUT = join(process.cwd(), 'e2e-results', 'design-match', 'round5a');
const MOCK = join('C:\\dev\\grok-bot-assets\\tulid\\storepier\\design\\screens\\admin');

test.describe.configure({ mode: 'serial' });
test.beforeEach(({ }, testInfo) => {
  testInfo.skip(testInfo.project.name !== 'desktop', 'both widths are captured in the desktop project');
});

function frame(width: number): { width: number; height: number } {
  return { width, height: width === 1440 ? 900 : 844 };
}

async function shot(page: Page, width: number): Promise<Buffer> {
  await page.setViewportSize(frame(width));
  return page.screenshot({ scale: 'css' });
}

async function writeShot(page: Page, name: string, width: number, ours: Buffer, mock: string | null): Promise<void> {
  const dest = join(OUT, `${name}-${width}.png`);
  mkdirSync(dirname(dest), { recursive: true });
  if (!mock) {
    writeFileSync(dest, ours);
    return;
  }
  const { height } = frame(width);
  const html = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#fff}.pair{display:flex;width:${width * 2}px;height:${height}px}img{width:${width}px;height:${height}px;object-fit:cover;object-position:top left;display:block}</style><body><div class="pair"><img alt="" src="data:image/png;base64,${ours.toString('base64')}"><img alt="" src="data:image/png;base64,${readFileSync(mock).toString('base64')}"></div></body>`;
  await page.setViewportSize({ width: width * 2, height });
  await page.setContent(html, { waitUntil: 'load' });
  await page.screenshot({ path: dest, clip: { x: 0, y: 0, width: width * 2, height }, scale: 'css' });
}

const EMPTY: Store = {
  slug: 'e2e-empty',
  name: 'Empty Catalog',
  host: 'e2e-empty.localhost:8787',
  origin: 'http://e2e-empty.localhost:8787',
  owner: 'empty-owner@e2e.test',
  userId: 9002,
};

const BATCH: Store = {
  slug: 'e2e-batch5',
  name: 'Batch Five',
  host: 'e2e-batch5.localhost:8787',
  origin: 'http://e2e-batch5.localhost:8787',
  owner: 'batch5-owner@e2e.test',
  userId: 9005,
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
    db.prepare('INSERT INTO tenant_hostnames (hostname, tenant_id, is_primary) VALUES (?, ?, 1)').run('e2e-empty.localhost', id);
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

function resetBatch(db: DatabaseSync): void {
  const id = BATCH.slug;
  db.prepare('DELETE FROM order_items WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM order_item_ids WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM orders WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM products WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM theme_installs WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM settings WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM admin_users WHERE tenant_id = ? OR id = ?').run(id, BATCH.userId);
  db.prepare('DELETE FROM auth_sessions WHERE active_tenant_id = ? OR email = ?').run(id, BATCH.owner);
  db.prepare('DELETE FROM tenant_hostnames WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM tenants WHERE id = ?').run(id);
}

function seedBatch(db: DatabaseSync): void {
  const id = BATCH.slug;
  const stamp = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10) + ' 12:00:00';
  const ship = (name: string, city: string, phone: string) =>
    JSON.stringify({ name, line1: '1 Rizal St', line2: null, city, state: null, postal: '1100', country: 'PH', phone });
  db.exec('BEGIN');
  try {
    resetBatch(db);
    db.prepare(
      `INSERT INTO tenants (id, slug, name, status, shard, currency, theme_id, canonical_origin, created_at)
       VALUES (?, ?, ?, 'active', 'DB_POOL', 'php', 'essentials', ?, '2026-11-12')`,
    ).run(id, id, BATCH.name, BATCH.origin);
    db.prepare('INSERT INTO tenant_hostnames (hostname, tenant_id, is_primary) VALUES (?, ?, 1)').run('e2e-batch5.localhost', id);
    const setting = db.prepare('INSERT INTO settings (tenant_id, key, value) VALUES (?, ?, ?)');
    for (const [key, value] of [
      ['store_name', BATCH.name],
      ['time_zone', 'UTC'],
      ['setup_complete', '1'],
    ] as const) setting.run(id, key, value);
    db.prepare(
      `INSERT INTO products (tenant_id, name, slug, description, price_cents, stock, public_id, active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, 'Batch Mug', 'batch-mug', 'A mug for the design shot.', 1800, 20, 'prod_b5aaaaaa01', 1);
    db.prepare(
      `INSERT INTO theme_installs (tenant_id, id, theme_id, theme_version, name, role, settings_json, sections_json)
       VALUES (?, ?, 'essentials', '1.0.0', 'Essentials', 'live', '{}', '[]')`,
    ).run(id, 'ti_e2e-batch5_live');
    db.prepare(
      `INSERT INTO admin_users (id, tenant_id, email, role, status, credential_version)
       VALUES (?, ?, ?, 'owner', 'active', 1)`,
    ).run(BATCH.userId, id, BATCH.owner);
    const clash = db.prepare('SELECT COUNT(*) AS n FROM orders WHERE id IN (2, 3, 4, 5, 6)').get() as { n: number };
    const fixedIds = clash.n === 0;
    const orderSql = `tenant_id, provider_session_id, email, amount_total_cents, currency, status, created_at, public_id,
         fulfillment_status, fulfilled_at, shipping_cents, ship_address, payment_method, provider_refunded_cents,
         shipping_label, delivery_method`;
    const order = db.prepare(
      fixedIds
        ? `INSERT INTO orders (id, ${orderSql}) VALUES (?, ?, ?, ?, ?, 'php', 'paid', ?, ?, ?, ?, ?, ?, 'stripe', ?, 'Standard', 'shipping')`
        : `INSERT INTO orders (${orderSql}) VALUES (?, ?, ?, ?, 'php', 'paid', ?, ?, ?, ?, ?, ?, 'stripe', ?, 'Standard', 'shipping')`,
    );
    const item = db.prepare(
      `INSERT INTO order_items (tenant_id, order_id, product_id, name, price_cents, quantity)
       SELECT ?, ?, id, ?, ?, ? FROM products WHERE tenant_id = ? AND slug = ?`,
    );
    const place = (
      rowId: number,
      key: string,
      daysAgo: number,
      email: string,
      cents: number,
      fulfillment: string,
      refunded: number,
      who: string,
      city: string,
    ) => {
      const values = [
        id,
        `b5-${key}`,
        email,
        cents,
        stamp(daysAgo),
        `b5e2e5${key}`.padStart(32, '0'),
        fulfillment,
        fulfillment === 'fulfilled' ? stamp(daysAgo) : null,
        0,
        ship(who, city, '09170000001'),
        refunded,
      ];
      const row = fixedIds ? order.run(rowId, ...values) : order.run(...values);
      item.run(id, Number(row.lastInsertRowid), 'Batch Mug', cents, 1, id, 'batch-mug');
    };
    // Row ids 2–6 display as #1001–#1005 (offset 1000, step 1). Legacy hex public ids so the token is not shown.
    place(2, '01', 1, 'aya.batch5@e2e.test', 3600, 'unfulfilled', 0, 'Aya Reyes', 'Quezon City');
    place(3, '02', 2, 'aya.batch5@e2e.test', 1800, 'unfulfilled', 0, 'Aya Reyes', 'Quezon City');
    place(4, '03', 4, 'ben.batch5@e2e.test', 2400, 'fulfilled', 0, 'Ben Cruz', 'Makati');
    place(5, '04', 6, 'cam.batch5@e2e.test', 5400, 'unfulfilled', 5400, 'Cam Santos', 'Pasig');
    place(6, '05', 9, 'dia.batch5@e2e.test', 4800, 'unfulfilled', 0, 'Dia Tan', 'Taguig');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

test.describe('design round 5a', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('admin round 5a screens @round', async ({ page }) => {
    test.setTimeout(180_000);
    const shots: { name: string; wide: Buffer; narrow: Buffer }[] = [];
    try {
      withPool(seedBatch);
      await page.context().addCookies(sessionFor(BATCH).cookies);

      await page.goto(`${BATCH.origin}/app/orders`);
      await page.waitForLoadState('load');
      await expect(page.getByRole('heading', { name: 'Orders', exact: true })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Export CSV', exact: true })).toBeVisible();
      shots.push({ name: '09-orders', wide: await shot(page, 1440), narrow: await shot(page, 390) });

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${BATCH.origin}/app/orders/${'b5e2e501'.padStart(32, '0')}`);
      await page.waitForLoadState('load');
      await expect(page.getByRole('heading', { name: /^Order #/ })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Items', exact: true })).toBeVisible();
      shots.push({ name: '11-order-detail', wide: await shot(page, 1440), narrow: await shot(page, 390) });

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${BATCH.origin}/app/customers`);
      await page.waitForLoadState('load');
      await expect(page.getByRole('heading', { name: 'Customers', exact: true })).toBeVisible();
      await expect(page.getByRole('link', { name: 'aya.batch5@e2e.test' }).first()).toBeVisible();
      shots.push({ name: '12-customers', wide: await shot(page, 1440), narrow: await shot(page, 390) });

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${BATCH.origin}/app/customers/${encodeURIComponent('aya.batch5@e2e.test')}`);
      await page.waitForLoadState('load');
      await expect(page.getByRole('heading', { name: 'aya.batch5@e2e.test', exact: true })).toBeVisible();
      await expect(page.getByText('Total spent', { exact: true })).toBeVisible();
      shots.push({ name: '14-customer-detail', wide: await shot(page, 1440), narrow: await shot(page, 390) });

      withPool(seedEmpty);
      await page.context().addCookies(sessionFor(EMPTY).cookies);

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${EMPTY.origin}/app/orders`);
      await page.waitForLoadState('load');
      await expect(page.getByRole('heading', { name: 'Orders', exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'No orders yet', exact: true })).toBeVisible();
      shots.push({ name: '10-orders-empty', wide: await shot(page, 1440), narrow: await shot(page, 390) });

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${EMPTY.origin}/app/customers`);
      await page.waitForLoadState('load');
      await expect(page.getByRole('heading', { name: 'Customers', exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'No customers yet', exact: true })).toBeVisible();
      shots.push({ name: '13-customers-empty', wide: await shot(page, 1440), narrow: await shot(page, 390) });

      for (const item of shots) {
        await writeShot(page, item.name, 1440, item.wide, join(MOCK, `${item.name}-1440.png`));
        await writeShot(page, item.name, 390, item.narrow, join(MOCK, `${item.name}-390.png`));
      }
    } finally {
      withPool((db) => {
        resetBatch(db);
        resetEmpty(db);
      });
    }
  });
});
