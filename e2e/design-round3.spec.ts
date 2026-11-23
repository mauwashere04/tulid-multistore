import { expect, test, type Page } from '@playwright/test';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { A, DEV_PASSWORD, authAccount, sessionFor, type Store } from './support/helpers';

// Design-match shots for round 3. Both widths are taken here so the mobile project does not repeat them.
const OUT = join(process.cwd(), 'e2e-results', 'design-match', 'round3');
const MOCK = join('C:\\dev\\grok-bot-assets\\tulid\\storepier\\design\\screens');

test.describe.configure({ mode: 'serial' });
test.beforeEach(({ }, testInfo) => {
  testInfo.skip(testInfo.project.name !== 'desktop', 'both widths are captured in the desktop project');
});

function frame(width: number): { width: number; height: number } {
  return { width, height: width === 1440 ? 900 : 844 };
}

/** Viewport shot at CSS pixels, so a pair is the same size as the mockup at this width. */
async function shot(page: Page, width: number): Promise<Buffer> {
  await page.setViewportSize(frame(width));
  return page.screenshot({ scale: 'css' });
}

/**
 * A pair is both images drawn at the same CSS width and height, then captured at this page's deviceScaleFactor.
 * object-fit cover keeps the top of a taller shot and does not scale one side to fit the other.
 */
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

test.describe('store admin sign-in', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('sign-in, code, resend, error, cooldown, expired, forgot, reset, password changed and signed out', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const email = authAccount('a', testInfo.project.name);
    const login = `${A.origin}/app/login`;

    await page.goto(login);
    await expect(page.getByRole('heading', { name: 'Sign in to your store' })).toBeVisible();
    await expect(page.locator('.auth-store')).toContainText(A.name);
    await expect(page.getByText('Local dev:')).toBeVisible();
    const signinWide = await shot(page, 1440);
    const signinNarrow = await shot(page, 390);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(login);
    await page.locator('#email').fill('nobody-round3@e2e.test');
    await page.locator('#password').fill('not-the-password-1');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.locator('.note.er')).toHaveText('Email or password is incorrect.');
    const errorWide = await shot(page, 1440);
    const errorNarrow = await shot(page, 390);

    await page.goto(`${login}?preview=cooldown`);
    await expect(page.locator('.note.er')).toContainText('Too many attempts.');
    const coolWide = await shot(page, 1440);
    const coolNarrow = await shot(page, 390);

    await page.goto(`${A.origin}/app/forgot`);
    await expect(page.getByRole('heading', { name: 'Forgot password' })).toBeVisible();
    const forgotWide = await shot(page, 1440);
    const forgotNarrow = await shot(page, 390);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(login);
    await page.locator('#email').fill(email);
    await page.getByRole('button', { name: 'Email me a code' }).click();
    await expect(page.getByTestId('dev-code')).toBeVisible();
    await expect(page.getByRole('button', { name: /Resend code/ })).toBeVisible();
    const codeWide = await shot(page, 1440);
    const codeNarrow = await shot(page, 390);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('#code').fill('000000');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.locator('.note.er')).toHaveText('That code is invalid, expired, or already used.');
    const expiredWide = await shot(page, 1440);
    const expiredNarrow = await shot(page, 390);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${A.origin}/app/forgot`);
    await page.locator('#email').fill(email);
    await page.getByRole('button', { name: 'Email me a code' }).click();
    await expect(page.getByTestId('dev-code')).toBeVisible();
    await page.getByRole('button', { name: 'Fill in code' }).click();
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Set a password' })).toBeVisible();
    const resetWide = await shot(page, 1440);
    const resetNarrow = await shot(page, 390);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${login}?saved=1`);
    await expect(page.getByText('Password saved. Sign in with it.')).toBeVisible();
    const savedWide = await shot(page, 1440);
    const savedNarrow = await shot(page, 390);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(login);
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(DEV_PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).toHaveURL(`${A.origin}/app`);
    await page.goto(`${A.origin}/app/logout`);
    await expect(page.getByRole('heading', { name: 'Sign out' })).toBeVisible();
    const outWide = await shot(page, 1440);
    const outNarrow = await shot(page, 390);

    await writeShot(page, 'app-signin', 1440, signinWide, join(MOCK, 'admin', '01-signin-request-1440.png'));
    await writeShot(page, 'app-signin', 390, signinNarrow, join(MOCK, 'admin', '01-signin-request-390.png'));
    await writeShot(page, 'app-code', 1440, codeWide, join(MOCK, 'admin', '02-signin-check-email-1440.png'));
    await writeShot(page, 'app-code', 390, codeNarrow, join(MOCK, 'admin', '02-signin-check-email-390.png'));
    await writeShot(page, 'app-resend', 1440, codeWide, null);
    await writeShot(page, 'app-resend', 390, codeNarrow, null);
    await writeShot(page, 'app-error', 1440, errorWide, null);
    await writeShot(page, 'app-error', 390, errorNarrow, null);
    await writeShot(page, 'app-cooldown', 1440, coolWide, null);
    await writeShot(page, 'app-cooldown', 390, coolNarrow, null);
    await writeShot(page, 'app-forgot', 1440, forgotWide, null);
    await writeShot(page, 'app-forgot', 390, forgotNarrow, null);
    await writeShot(page, 'app-expired', 1440, expiredWide, null);
    await writeShot(page, 'app-expired', 390, expiredNarrow, null);
    await writeShot(page, 'app-reset', 1440, resetWide, null);
    await writeShot(page, 'app-reset', 390, resetNarrow, null);
    await writeShot(page, 'app-password-changed', 1440, savedWide, null);
    await writeShot(page, 'app-password-changed', 390, savedNarrow, null);
    await writeShot(page, 'app-signed-out', 1440, outWide, null);
    await writeShot(page, 'app-signed-out', 390, outNarrow, null);
  });
});

/** A store that exists only for these shots. It is written to the local pool and removed before the test returns. */
const DASH: Store = {
  slug: 'e2e-dash',
  name: 'Design Dashboard',
  host: 'e2e-dash.localhost:8787',
  origin: 'http://e2e-dash.localhost:8787',
  owner: 'dash-owner@e2e.test',
  userId: 9001,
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

function resetDash(db: DatabaseSync): void {
  const id = DASH.slug;
  db.prepare('DELETE FROM order_items WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM order_item_ids WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM orders WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM products WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM theme_installs WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM settings WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM admin_users WHERE tenant_id = ? OR id = ?').run(id, DASH.userId);
  db.prepare('DELETE FROM auth_sessions WHERE active_tenant_id = ? OR email = ?').run(id, DASH.owner);
  db.prepare('DELETE FROM tenant_hostnames WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM tenants WHERE id = ?').run(id);
}

/** Orders across the last 14 UTC days, a few products, and some unfulfilled lines. Local sqlite only. */
function seedDash(db: DatabaseSync): void {
  const id = DASH.slug;
  const stamp = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10) + ' 12:00:00';
  db.exec('BEGIN');
  try {
    resetDash(db);
    db.prepare(
      `INSERT INTO tenants (id, slug, name, status, shard, currency, theme_id, canonical_origin, created_at)
       VALUES (?, ?, ?, 'active', 'DB_POOL', 'usd', 'essentials', ?, '2026-11-12')`,
    ).run(id, id, DASH.name, DASH.origin);
    db.prepare('INSERT INTO tenant_hostnames (hostname, tenant_id, is_primary) VALUES (?, ?, 1)').run('e2e-dash.localhost', id);
    const setting = db.prepare('INSERT INTO settings (tenant_id, key, value) VALUES (?, ?, ?)');
    for (const [key, value] of [
      ['store_name', DASH.name],
      ['time_zone', 'UTC'],
      ['setup_complete', '1'],
    ] as const) setting.run(id, key, value);
    const product = db.prepare(
      `INSERT INTO products (tenant_id, name, slug, description, price_cents, stock, public_id, active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    product.run(id, 'Dash Mug', 'dash-mug', 'A mug for the design shot.', 1800, 20, 'dash_prod_mug', 1);
    product.run(id, 'Dash Poster', 'dash-poster', 'A poster for the design shot.', 2400, 4, 'dash_prod_poster', 1);
    product.run(id, 'Dash Card', 'dash-card', 'Hidden from the catalog.', 500, 10, 'dash_prod_card', 0);
    db.prepare(
      `INSERT INTO theme_installs (tenant_id, id, theme_id, theme_version, name, role, settings_json, sections_json)
       VALUES (?, ?, 'essentials', '1.0.0', 'Essentials', 'live', '{}', '[]')`,
    ).run(id, 'ti_e2e-dash_live');
    db.prepare(
      `INSERT INTO admin_users (id, tenant_id, email, role, status, credential_version)
       VALUES (?, ?, ?, 'owner', 'active', 1)`,
    ).run(DASH.userId, id, DASH.owner);
    const order = db.prepare(
      `INSERT INTO orders (tenant_id, provider_session_id, email, amount_total_cents, currency, status, created_at, public_id, fulfillment_status)
       VALUES (?, ?, ?, ?, 'usd', 'paid', ?, ?, ?)`,
    );
    const item = db.prepare(
      `INSERT INTO order_items (tenant_id, order_id, product_id, name, price_cents, quantity)
       SELECT ?, ?, id, ?, ?, ? FROM products WHERE tenant_id = ? AND slug = ?`,
    );
    const place = (key: string, daysAgo: number, email: string, cents: number, fulfillment: string, slug: string, qty: number, price: number) => {
      const row = order.run(id, `dash-${key}`, email, cents, stamp(daysAgo), `dash_ord_${key}`, fulfillment);
      item.run(id, Number(row.lastInsertRowid), slug === 'dash-mug' ? 'Dash Mug' : 'Dash Poster', price, qty, id, slug);
    };
    place('1', 1, 'aya@e2e.test', 3600, 'unfulfilled', 'dash-mug', 2, 1800);
    place('2', 3, 'ben@e2e.test', 2400, 'fulfilled', 'dash-poster', 1, 2400);
    place('3', 6, 'cam@e2e.test', 5400, 'unfulfilled', 'dash-mug', 3, 1800);
    place('4', 10, 'dia@e2e.test', 4800, 'fulfilled', 'dash-poster', 2, 2400);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

async function openAccount(page: Page): Promise<void> {
  const menu = page.locator('#admin-account-menu');
  if (await menu.isHidden()) await page.getByRole('button', { name: 'Account menu' }).click();
  await expect(menu).toBeVisible();
}

test.describe('store dashboard', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('populated dashboard, new store, products and account menu @smoke', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    try {
      withPool(seedDash);
      await page.context().addCookies(sessionFor(DASH).cookies);
      await page.goto(`${DASH.origin}/app`);
      await expect(page.getByRole('heading', { name: /Good (morning|afternoon|evening)/ })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Add product', exact: true })).toBeVisible();
      await expect(page.locator('svg.chart .bar')).toHaveCount(14);
      const tall = await page.locator('svg.chart .bar').evaluateAll((nodes) =>
        nodes.some((node) => Number(node.getAttribute('data-cents')) > 0),
      );
      expect(tall).toBe(true);
      await expect(page.getByRole('heading', { name: 'Needs attention' })).toBeVisible();
      await expect(page.getByRole('link', { name: /to fulfil/ })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Set up', exact: true })).toBeVisible();
      await expect(page.locator('table.tbl tbody tr')).toHaveCount(4);
      await expect(page.getByRole('link', { name: 'Dash Mug' })).toBeVisible();
      await expect(page.locator('.top .ttl')).toBeHidden();
      const dashWide = await shot(page, 1440);
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.locator('.top .ttl')).toHaveText('Home');
      await expect(page.getByRole('heading', { name: 'Home', exact: true })).toHaveCount(0);
      await expect(page.locator('svg.chart .bar')).toHaveCount(14);
      await expect(page.locator('svg.chart .axis').first()).toBeVisible();
      await expect(page.locator('table.tbl tbody tr')).toHaveCount(4);
      await expect(page.getByRole('link', { name: 'Dash Mug' })).toBeVisible();
      const dashNarrow = await shot(page, 390);

      const email = authAccount('a', testInfo.project.name);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${A.origin}/app/login`);
      await page.locator('#email').fill(email);
      await page.locator('#password').fill(DEV_PASSWORD);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Welcome' })).toBeVisible();
      await expect(page.getByText(`Your store is live at ${A.host.replace(/:\d+$/, '')}`)).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Get ready for your first sale' })).toBeVisible();
      await expect(page.getByText(/\d+ of \d+ done/)).toBeVisible();
      await expect(page.getByText('No orders yet.')).toBeVisible();
      await expect(page.getByText('Your first sale will show here')).toBeVisible();
      await expect(page.getByRole('link', { name: 'Add product', exact: true })).toHaveCount(0);
      await expect(page.getByText('No real payment method configured')).toHaveCount(0);
      await expect(page.getByRole('link', { name: 'Set up payments' })).toHaveClass(/btn-p/);
      const freshWide = await shot(page, 1440);
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.locator('.top .ttl')).toHaveText('Home');
      await expect(page.getByRole('heading', { name: 'Welcome' })).toBeVisible();
      const row = page.locator('.ready .steps li').first();
      const aligned = await row.evaluate((li) => {
        const text = li.querySelector(':scope > span');
        const button = li.querySelector('.btn');
        if (!text || !button) return false;
        const words = text.getBoundingClientRect();
        const control = button.getBoundingClientRect();
        return control.left >= words.left && Math.abs(words.top - control.top) < 48;
      });
      expect(aligned).toBe(true);
      const freshNarrow = await shot(page, 390);

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${A.origin}/app/products`);
      await expect(page.getByRole('heading', { name: 'Products' })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Home', exact: true })).toBeVisible();
      await expect(page.locator('details.more')).not.toHaveAttribute('open', '');
      const productsWide = await shot(page, 1440);
      const productsNarrow = await shot(page, 390);

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${A.origin}/app/emails`);
      await expect(page.locator('details.more')).toHaveAttribute('open', '');
      await expect(page.getByRole('link', { name: 'Emails', exact: true })).toHaveAttribute('aria-current', 'page');

      await page.goto(`${A.origin}/app/products`);
      await openAccount(page);
      await expect(page.locator('#admin-account-menu')).toContainText(email);
      await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Sign out of all sessions' })).toBeVisible();
      const menuWide = await shot(page, 1440);
      await page.setViewportSize({ width: 390, height: 844 });
      await openAccount(page);
      const menuNarrow = await shot(page, 390);

      await writeShot(page, 'app-dashboard', 1440, dashWide, join(MOCK, 'admin', '03-dashboard-1440.png'));
      await writeShot(page, 'app-dashboard', 390, dashNarrow, join(MOCK, 'admin', '03-dashboard-390.png'));
      await writeShot(page, 'app-dashboard-new', 1440, freshWide, join(MOCK, 'admin', '04-dashboard-new-store-1440.png'));
      await writeShot(page, 'app-dashboard-new', 390, freshNarrow, join(MOCK, 'admin', '04-dashboard-new-store-390.png'));
      await writeShot(page, 'app-products', 1440, productsWide, null);
      await writeShot(page, 'app-products', 390, productsNarrow, null);
      await writeShot(page, 'app-account-menu', 1440, menuWide, null);
      await writeShot(page, 'app-account-menu', 390, menuNarrow, null);
    } finally {
      withPool(resetDash);
    }
  });
});
