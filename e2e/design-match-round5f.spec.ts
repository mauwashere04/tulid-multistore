import { expect, test, type Page } from '@playwright/test';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sessionFor, type Store } from './support/helpers';

const OUT = join(process.cwd(), 'e2e-results', 'design-match', 'round5f');
const MOCK = join('C:\\dev\\grok-bot-assets\\tulid\\storepier\\design\\screens\\admin');
const ORDER = 'a5e2e5f1'.padStart(32, '0');

test.describe.configure({ mode: 'serial' });
test.beforeEach(({ }, testInfo) => {
  testInfo.skip(testInfo.project.name !== 'desktop', 'widths are captured in the desktop project');
});

function frame(width: number): { width: number; height: number } {
  return { width, height: width === 390 ? 844 : width === 768 ? 1024 : 900 };
}

function shotFile(name: string, width: number): string {
  return name.endsWith(String(width)) || name.endsWith('-bottom') ? `${name}.png` : `${name}-${width}.png`;
}

async function writeShot(page: Page, name: string, width: number, ours: Buffer): Promise<void> {
  const dest = join(OUT, shotFile(name, width));
  mkdirSync(dirname(dest), { recursive: true });
  const mockName = shotFile(name, width).replace(/\.png$/, '');
  const mock = join(MOCK, `${mockName}.png`);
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
  slug: 'e2e-switch5f',
  name: 'Switch Five F',
  host: 'e2e-switch5f.localhost:8787',
  origin: 'http://e2e-switch5f.localhost:8787',
  owner: 'switch5f-owner@e2e.test',
  userId: 9010,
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
    db.prepare('INSERT INTO tenant_hostnames (hostname, tenant_id, is_primary) VALUES (?, ?, 1)').run('e2e-switch5f.localhost', id);
    const setting = db.prepare('INSERT INTO settings (tenant_id, key, value) VALUES (?, ?, ?)');
    for (const [key, value] of [['store_name', STORE.name], ['time_zone', 'UTC'], ['setup_complete', '1']] as const) setting.run(id, key, value);
    db.prepare(
      `INSERT INTO admin_users (id, tenant_id, email, role, status, credential_version) VALUES (?, ?, ?, 'owner', 'active', 1)`,
    ).run(STORE.userId, id, STORE.owner);
    db.prepare(
      `INSERT INTO products (tenant_id, name, slug, description, price_cents, stock, public_id, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, 'Stoneware mug', 'stoneware-mug', 'A mug.', 177000, 20, 'prod_s5faaaaa01', 1);
    db.prepare(
      `INSERT INTO theme_installs (tenant_id, id, theme_id, theme_version, name, role, settings_json, sections_json, updated_at)
       VALUES (?, 'ti_e2eswitch5f_live', 'essentials', '1.0.0', 'Essentials', 'live', '{}', '[]', '2026-11-13 16:10:00')`,
    ).run(id);
    const order = db.prepare(
      `INSERT INTO orders (tenant_id, provider_session_id, email, amount_total_cents, currency, status, created_at, public_id,
         fulfillment_status, fulfilled_at, shipping_cents, ship_address, payment_method, provider_refunded_cents, shipping_label, delivery_method)
       VALUES (?, ?, ?, ?, 'php', 'paid', ?, ?, ?, ?, ?, ?, 'stripe', ?, 'Standard', 'shipping')`,
    );
    const row = order.run(id, 's5f-01', 'maria.lopez@e2e.test', 354000, '2026-11-02 04:00:00', ORDER, 'unfulfilled', null, 0, ship, 0);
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

async function itemsFit(page: Page): Promise<void> {
  const over = await page.evaluate(() => {
    const card = document.querySelector('.sp-items-card');
    const doc = document.documentElement;
    const lines = [...document.querySelectorAll('.sp-line')].filter((el) => getComputedStyle(el).display !== 'none');
    let lineOverlap = false;
    for (const line of lines) {
      const kids = [...line.children];
      if (kids.length < 2) continue;
      const a = kids[0].getBoundingClientRect();
      const b = kids[1].getBoundingClientRect();
      if (a.width > 0 && b.width > 0 && a.right > b.left + 1) lineOverlap = true;
    }
    const table = document.querySelector('.sp-items-table');
    let cellOverlap = false;
    if (table && getComputedStyle(table).display !== 'none') {
      const rows = [...table.querySelectorAll('tr')];
      for (const row of rows) {
        const cells = [...row.children].map((cell) => cell.getBoundingClientRect()).filter((box) => box.width > 0);
        for (let i = 0; i < cells.length; i++) {
          for (let j = i + 1; j < cells.length; j++) {
            const a = cells[i];
            const b = cells[j];
            const overlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
            if (overlap > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2) cellOverlap = true;
          }
        }
      }
    }
    return {
      card: card ? card.scrollWidth - card.clientWidth : 0,
      doc: doc.scrollWidth - doc.clientWidth,
      lineOverlap,
      cellOverlap,
    };
  });
  expect(over.card).toBeLessThanOrEqual(1);
  expect(over.doc).toBeLessThanOrEqual(1);
  expect(over.lineOverlap).toBe(false);
  expect(over.cellOverlap).toBe(false);
}

async function listsFit(page: Page): Promise<void> {
  const fit = await page.locator('#site-type-dialog').evaluate((dialog) => ({
    groups: [...dialog.querySelectorAll('.sp-switch-group')].map((el) => el.scrollHeight <= el.clientHeight + 1),
    rows: [...dialog.querySelectorAll('.sp-switch-row')].map((el) => el.getBoundingClientRect().height),
  }));
  expect(fit.groups).toEqual([true, true, true]);
  expect(fit.rows).toHaveLength(10);
  for (const height of fit.rows) expect(height).toBeGreaterThanOrEqual(36);
}

async function footerInView(page: Page): Promise<void> {
  const boxes = await page.locator('#site-type-dialog .sp-switch-f .btn').evaluateAll((buttons) =>
    buttons.map((button) => {
      const box = button.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, left: box.left, right: box.right, vh: window.innerHeight, vw: window.innerWidth };
    }),
  );
  expect(boxes).toHaveLength(2);
  for (const box of boxes) {
    expect(box.top).toBeGreaterThanOrEqual(0);
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.bottom).toBeLessThanOrEqual(box.vh + 1);
    expect(box.right).toBeLessThanOrEqual(box.vw + 1);
  }
}

test('admin round 5f polish', async ({ page }) => {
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
      await itemsFit(page);
      shots.push({ name: '11-order-detail', width, buf: await shot(page, width) });
    }

    await page.goto(`${STORE.origin}/app/settings`);
    await page.waitForLoadState('load');
    const siteCard = page.locator('section.card', { has: page.getByRole('heading', { name: 'Site type', exact: true }) });
    for (const width of [1440, 390]) {
      await page.setViewportSize(frame(width));
      await siteCard.scrollIntoViewIfNeeded();
      await expect(siteCard.locator('.sp-site-ico svg')).toBeVisible();
      await expect(siteCard.getByRole('button', { name: 'Change site type', exact: true })).toBeVisible();
      shots.push({ name: '20-settings-site-type-card', width, buf: await shot(page, width) });
    }

    await page.getByRole('button', { name: 'Change site type', exact: true }).click();
    await expect(page.locator('#site-type-dialog')).toBeVisible();
    const tiles = await page.locator('#site-type-dialog .sp-switch-ico').evaluateAll((nodes) =>
      nodes.map((node) => (node.querySelector('svg')?.innerHTML ?? '').trim().length),
    );
    expect(tiles.length).toBe(10);
    for (const length of tiles) expect(length).toBeGreaterThan(0);
    const body = page.locator('#site-type-dialog .card-b');
    for (const width of [1440, 1024, 768, 390]) {
      await page.setViewportSize(frame(width));
      await body.evaluate((el) => { el.scrollTop = 0; });
      await listsFit(page);
      if (width === 390) {
        const scrolled = await body.evaluate((el) => el.scrollHeight > el.clientHeight);
        expect(scrolled).toBe(true);
      }
      await footerInView(page);
      shots.push({ name: '24-site-type-switch', width, buf: await shot(page, width) });
      if (width === 1440) {
        await body.evaluate((el) => { el.scrollTop = el.scrollHeight; });
        shots.push({ name: '24-site-type-switch-1440-bottom', width, buf: await shot(page, width) });
      }
    }

    await page.setViewportSize(frame(1440));
    const responsePromise = page.waitForResponse((response) => response.url().includes('/site-type'));
    await page.getByRole('button', { name: 'Switch to Business site', exact: true }).click();
    expect((await responsePromise).status()).toBe(501);
    await expect(page.locator('#site-type-dialog').getByRole('alert')).toBeVisible();
    shots.push({ name: '24-site-type-switch-501-1440', width: 1440, buf: await shot(page, 1440) });
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.locator('#site-type-dialog')).toBeHidden();
    await expect(siteCard.locator('.card-h')).toContainText('Online store');

    for (const item of shots) await writeShot(page, item.name, item.width, item.buf);
  } finally {
    withPool(resetStore);
  }
});
