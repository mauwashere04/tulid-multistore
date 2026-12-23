import { expect, test, type Page } from '@playwright/test';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sessionFor, type Store } from './support/helpers';

const OUT = join(process.cwd(), 'e2e-results', 'design-match', 'round5e');
const MOCK = join('C:\\dev\\grok-bot-assets\\tulid\\storepier\\design\\screens\\admin');
const SECTIONS =
  '[{"id":"s_hero01","type":"hero","settings":{"heading":"Welcome","subheading":"","image":null,"button_label":"Shop now","button_href":"/products"}},{"id":"s_grid01","type":"product-grid","settings":{"eyebrow":"Shop","heading":"Featured products","collection":"","limit":6}}]';
const ORDER = 'a5e2e5e1'.padStart(32, '0');

test.describe.configure({ mode: 'serial' });
test.beforeEach(({ }, testInfo) => {
  testInfo.skip(testInfo.project.name !== 'desktop', 'widths are captured in the desktop project');
});

function frame(width: number): { width: number; height: number } {
  return { width, height: width === 390 ? 844 : width === 768 ? 1024 : 900 };
}

async function writeShot(page: Page, name: string, width: number, ours: Buffer): Promise<void> {
  const dest = join(OUT, `${name}-${width}.png`);
  mkdirSync(dirname(dest), { recursive: true });
  const mock = join(MOCK, `${name}-${width}.png`);
  if (!existsSync(mock)) {
    writeFileSync(dest, ours);
    return;
  }
  const { height } = frame(width);
  const html = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#fff}.pair{display:flex;width:${width * 2}px;height:${height}px}img{width:${width}px;height:${height}px;object-fit:cover;object-position:top left;display:block}</style><body><div class="pair"><img alt="" src="data:image/png;base64,${ours.toString('base64')}"><img alt="" src="data:image/png;base64,${readFileSync(mock).toString('base64')}"></div></body>`;
  await page.setViewportSize({ width: width * 2, height });
  await page.setContent(html, { waitUntil: 'load' });
  await page.screenshot({ path: dest, clip: { x: 0, y: 0, width: width * 2, height }, scale: 'css' });
}

const STORE: Store = {
  slug: 'e2e-switch5',
  name: 'Switch Five',
  host: 'e2e-switch5.localhost:8787',
  origin: 'http://e2e-switch5.localhost:8787',
  owner: 'switch5-owner@e2e.test',
  userId: 9009,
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
  const ship = JSON.stringify({ name: 'Maria Lopez', line1: '1 Rizal St', line2: null, city: 'Quezon City', state: null, postal: '1100', country: 'PH', phone: '09170000001' });
  db.exec('BEGIN');
  try {
    resetStore(db);
    db.prepare(
      `INSERT INTO tenants (id, slug, name, status, shard, currency, theme_id, canonical_origin, created_at)
       VALUES (?, ?, ?, 'active', 'DB_POOL', 'php', 'essentials', ?, '2026-11-12')`,
    ).run(id, id, STORE.name, STORE.origin);
    db.prepare('INSERT INTO tenant_hostnames (hostname, tenant_id, is_primary) VALUES (?, ?, 1)').run('e2e-switch5.localhost', id);
    const setting = db.prepare('INSERT INTO settings (tenant_id, key, value) VALUES (?, ?, ?)');
    for (const [key, value] of [['store_name', STORE.name], ['time_zone', 'UTC'], ['setup_complete', '1']] as const) setting.run(id, key, value);
    db.prepare(
      `INSERT INTO admin_users (id, tenant_id, email, role, status, credential_version) VALUES (?, ?, ?, 'owner', 'active', 1)`,
    ).run(STORE.userId, id, STORE.owner);
    db.prepare(
      `INSERT INTO products (tenant_id, name, slug, description, price_cents, stock, public_id, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, 'Stoneware mug', 'stoneware-mug', 'A mug.', 177000, 20, 'prod_s5aaaaaa01', 1);
    const install = db.prepare(
      `INSERT INTO theme_installs (tenant_id, id, theme_id, theme_version, name, role, settings_json, sections_json, updated_at)
       VALUES (?, ?, 'essentials', '1.0.0', ?, ?, '{}', ?, ?)`,
    );
    install.run(id, 'ti_e2eswitch5_live', 'Essentials', 'live', SECTIONS, '2026-11-13 16:10:00');
    install.run(id, 'ti_e2eswitch5_draft', 'Essentials draft', 'draft', SECTIONS, '2026-11-22 10:24:00');
    const order = db.prepare(
      `INSERT INTO orders (tenant_id, provider_session_id, email, amount_total_cents, currency, status, created_at, public_id,
         fulfillment_status, fulfilled_at, shipping_cents, ship_address, payment_method, provider_refunded_cents, shipping_label, delivery_method)
       VALUES (?, ?, ?, ?, 'php', 'paid', ?, ?, ?, ?, ?, ?, 'stripe', ?, 'Standard', 'shipping')`,
    );
    const row = order.run(id, 's5-01', 'maria.lopez@e2e.test', 354000, '2026-11-02 04:00:00', ORDER, 'unfulfilled', null, 0, ship, 0);
    db.prepare(
      `INSERT INTO order_items (tenant_id, order_id, product_id, name, price_cents, quantity)
       SELECT ?, ?, id, ?, ?, ? FROM products WHERE tenant_id = ? AND slug = ?`,
    ).run(id, Number(row.lastInsertRowid), 'Stoneware mug', 177000, 2, id, 'stoneware-mug');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

async function shot(page: Page, width: number): Promise<Buffer> {
  await page.setViewportSize(frame(width));
  return page.screenshot({ scale: 'css' });
}

async function noOverflow(page: Page): Promise<void> {
  const over = await page.evaluate(() => {
    const card = document.querySelector('.card');
    const doc = document.documentElement;
    return {
      card: card ? card.scrollWidth - card.clientWidth : 0,
      doc: doc.scrollWidth - doc.clientWidth,
    };
  });
  expect(over.card).toBeLessThanOrEqual(1);
  expect(over.doc).toBeLessThanOrEqual(1);
}

test('admin round 5e polish', async ({ page }) => {
  test.setTimeout(180_000);
  const shots: { name: string; width: number; buf: Buffer }[] = [];
  try {
    withPool(seedStore);
    await page.context().addCookies(sessionFor(STORE).cookies);

    await page.goto(`${STORE.origin}/app/orders/${ORDER}`);
    await page.waitForLoadState('load');
    await expect(page.getByRole('heading', { name: /Order #/ })).toBeVisible();
    for (const width of [1440, 1024, 768, 390]) {
      await page.setViewportSize(frame(width));
      await noOverflow(page);
      shots.push({ name: '11-order-detail', width, buf: await shot(page, width) });
    }

    await page.setViewportSize(frame(1440));
    await page.goto(`${STORE.origin}/app/theme/editor?install=ti_e2eswitch5_draft`);
    await page.waitForLoadState('load');
    // M8C part B: the section list rows replaced the old Up / Down / Remove buttons. Each row is a drag handle, a label and an
    // actions menu button, so the check is that the label and the menu button sit side by side without overlapping.
    const row = page.locator('[data-ve-row]').first();
    await expect(row).toBeVisible();
    await expect(row.getByRole('button', { name: /^Actions for / })).toBeVisible();
    const gap = await row.evaluate((el) => {
      const label = el.querySelector('.ve-row-label')?.getBoundingClientRect();
      const menu = el.querySelector('[data-ve-menu]')?.getBoundingClientRect();
      return label && menu ? menu.left - label.right : -1;
    });
    expect(gap).toBeGreaterThanOrEqual(0);
    shots.push({ name: '16-theme-editor-draft', width: 1440, buf: await shot(page, 1440) });

    await page.getByRole('link', { name: 'Theme settings', exact: true }).click();
    await page.waitForLoadState('load');
    await expect(page.locator('.sp-swatch').first()).toBeVisible();
    shots.push({ name: '18-theme-settings-swatches', width: 1440, buf: await shot(page, 1440) });

    await page.goto(`${STORE.origin}/app/theme/preview?install=ti_e2eswitch5_draft`);
    await page.waitForLoadState('load');
    await expect(page.getByRole('heading', { name: 'Previewing draft', exact: true })).toBeVisible();
    for (const width of [1440, 1024, 768, 390]) {
      await page.setViewportSize(frame(width));
      const bar = await page.locator('.sp-preview-bar').evaluate((el) => {
        const kids = [...el.children].filter((node) => getComputedStyle(node).display !== 'none');
        const rects = kids.map((node) => node.getBoundingClientRect());
        let overlap = false;
        for (let i = 0; i < rects.length; i++) {
          for (let j = i + 1; j < rects.length; j++) {
            const a = rects[i];
            const b = rects[j];
            if (a.right > b.left + 1 && b.right > a.left + 1 && a.bottom > b.top + 1 && b.bottom > a.top + 1) overlap = true;
          }
        }
        return { overlap, overflow: el.scrollWidth - el.clientWidth };
      });
      expect(bar.overlap).toBe(false);
      expect(bar.overflow).toBeLessThanOrEqual(1);
      await noOverflow(page);
      shots.push({ name: '17-theme-preview', width, buf: await shot(page, width) });
    }

    await page.setViewportSize(frame(1440));
    await page.goto(`${STORE.origin}/app/settings/currency`);
    await page.waitForLoadState('load');
    await expect(page.locator('.sp-currency-current').getByText('Current', { exact: true })).toBeVisible();
    shots.push({ name: '22-settings-currency', width: 1440, buf: await shot(page, 1440) });

    await page.goto(`${STORE.origin}/app/settings`);
    await page.waitForLoadState('load');
    await page.getByRole('button', { name: 'Change site type', exact: true }).click();
    await expect(page.locator('#site-type-dialog')).toBeVisible();
    for (const width of [1440, 1024, 768, 390]) {
      await page.setViewportSize(frame(width));
      shots.push({ name: '24-site-type-switch', width, buf: await shot(page, width) });
    }
    const responsePromise = page.waitForResponse((response) => response.url().includes('/api/site-type'));
    await page.getByRole('button', { name: 'Switch to Business site', exact: true }).click();
    expect((await responsePromise).status()).toBe(501);
    await expect(page.locator('#site-type-dialog').getByRole('alert')).toBeVisible();
    await expect(page.getByText('Online store', { exact: true }).first()).toBeVisible();

    for (const item of shots) await writeShot(page, item.name, item.width, item.buf);
  } finally {
    withPool(resetStore);
  }
});
