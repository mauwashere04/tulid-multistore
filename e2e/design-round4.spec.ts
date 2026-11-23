import { expect, test, type Page } from '@playwright/test';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { A, sessionFor, type Store } from './support/helpers';

const OUT = join(process.cwd(), 'e2e-results', 'design-match', 'round4');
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

test.describe('design round 4', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('products, product edit and categories @smoke @round', async ({ page }) => {
    test.setTimeout(180_000);
    try {
      await page.context().addCookies(sessionFor(A).cookies);
      await page.goto(`${A.origin}/app/products`);
      await expect(page.getByRole('heading', { name: 'Products', exact: true })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Add product', exact: true })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Alpha Mug' })).toBeVisible();
      await expect(page.getByText('5 left')).toBeVisible();
      const productsWide = await shot(page, 1440);
      const productsNarrow = await shot(page, 390);

      await page.setViewportSize({ width: 1440, height: 900 });
      const mug = page.locator('tr', { hasText: 'Alpha Mug' });
      await mug.getByRole('link', { name: 'Edit', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Alpha Mug' })).toBeVisible();
      await expect(page.locator('#name')).toHaveValue('Alpha Mug');
      const editWide = await shot(page, 1440);
      const editNarrow = await shot(page, 390);

      const editUrl = new URL(page.url());
      editUrl.searchParams.set('error', 'Price must be a non-negative number.');
      await page.goto(editUrl.toString());
      await expect(page.locator('#price-err')).toHaveText('Price must be a non-negative number.');
      await expect(page.locator('#price')).toHaveAttribute('aria-invalid', 'true');
      await expect(page.getByText('Fix 1 field to save')).toBeVisible();
      const errorWide = await shot(page, 1440);
      const errorNarrow = await shot(page, 390);
      expect(Buffer.compare(errorWide, editWide)).not.toBe(0);
      expect(Buffer.compare(errorNarrow, editNarrow)).not.toBe(0);

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${A.origin}/app/products/new`);
      await expect(page.getByRole('heading', { name: 'New product' })).toBeVisible();
      await expect(page.locator('#name')).toBeVisible();
      const newWide = await shot(page, 1440);
      const newNarrow = await shot(page, 390);

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${A.origin}/app/products`);
      await mug.getByRole('button', { name: 'Delete', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Delete this product?' })).toBeVisible();
      const deleteWide = await shot(page, 1440);
      const deleteNarrow = await shot(page, 390);
      await page.keyboard.press('Escape');

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${A.origin}/app/categories`);
      await expect(page.getByRole('heading', { name: 'Categories', exact: true })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Mugs' })).toBeVisible();
      const categoriesWide = await shot(page, 1440);
      const categoriesNarrow = await shot(page, 390);

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${A.origin}/app/categories/new`);
      await expect(page.getByRole('heading', { name: 'New category' })).toBeVisible();
      await expect(page.getByLabel('Name', { exact: true })).toBeVisible();
      await expect(page.locator('summary', { hasText: 'More options' })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Close', exact: true })).toBeVisible();
      await expect(page).toHaveURL(/\/app\/categories\/new/);
      const panelWide = await shot(page, 1440);
      const panelNarrow = await shot(page, 390);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.locator('summary', { hasText: 'More options' }).click();
      await expect(page.getByLabel('Parent category')).toBeVisible();

      withPool(seedEmpty);
      await page.context().clearCookies();
      await page.context().addCookies(sessionFor(EMPTY).cookies);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${EMPTY.origin}/app/products`);
      await expect(page.getByRole('heading', { name: 'Add your first product' })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Add category' })).toBeVisible();
      const emptyWide = await shot(page, 1440);
      const emptyNarrow = await shot(page, 390);

      await writeShot(page, 'products', 1440, productsWide, join(MOCK, '05-products-1440.png'));
      await writeShot(page, 'products', 390, productsNarrow, join(MOCK, '05-products-390.png'));
      await writeShot(page, 'products-empty', 1440, emptyWide, join(MOCK, '06-products-empty-1440.png'));
      await writeShot(page, 'products-empty', 390, emptyNarrow, join(MOCK, '06-products-empty-390.png'));
      await writeShot(page, 'product-edit', 1440, editWide, join(MOCK, '07-product-edit-1440.png'));
      await writeShot(page, 'product-edit', 390, editNarrow, join(MOCK, '07-product-edit-390.png'));
      await writeShot(page, 'product-edit-error', 1440, errorWide, join(MOCK, '07-product-edit-1440.png'));
      await writeShot(page, 'product-edit-error', 390, errorNarrow, join(MOCK, '07-product-edit-390.png'));
      await writeShot(page, 'categories', 1440, categoriesWide, join(MOCK, '08-categories-1440.png'));
      await writeShot(page, 'categories', 390, categoriesNarrow, join(MOCK, '08-categories-390.png'));
      await writeShot(page, 'categories-panel', 1440, panelWide, join(MOCK, '08-categories-1440.png'));
      await writeShot(page, 'categories-panel', 390, panelNarrow, join(MOCK, '08-categories-390.png'));
      await writeShot(page, 'product-new', 1440, newWide, null);
      await writeShot(page, 'product-new', 390, newNarrow, null);
      await writeShot(page, 'delete-dialog', 1440, deleteWide, null);
      await writeShot(page, 'delete-dialog', 390, deleteNarrow, null);
    } finally {
      withPool(resetEmpty);
    }
  });
});
