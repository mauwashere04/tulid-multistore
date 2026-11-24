import { expect, test, type Page } from '@playwright/test';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sessionFor, type Store } from './support/helpers';

const OUT = join(process.cwd(), 'e2e-results', 'design-match', 'round5c');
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

const STORE: Store = {
  slug: 'e2e-settings5',
  name: 'Settings Five',
  host: 'e2e-settings5.localhost:8787',
  origin: 'http://e2e-settings5.localhost:8787',
  owner: 'settings5-owner@e2e.test',
  userId: 9007,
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
  db.prepare('DELETE FROM theme_installs WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM settings WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM admin_users WHERE tenant_id = ? OR id = ?').run(id, STORE.userId);
  db.prepare('DELETE FROM auth_sessions WHERE active_tenant_id = ? OR email = ?').run(id, STORE.owner);
  db.prepare('DELETE FROM tenant_hostnames WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM tenants WHERE id = ?').run(id);
}

function seedStore(db: DatabaseSync): void {
  const id = STORE.slug;
  db.exec('BEGIN');
  try {
    resetStore(db);
    db.prepare(
      `INSERT INTO tenants (id, slug, name, status, shard, currency, theme_id, canonical_origin, created_at)
       VALUES (?, ?, ?, 'active', 'DB_POOL', 'php', 'essentials', ?, '2026-11-12')`,
    ).run(id, id, STORE.name, STORE.origin);
    db.prepare('INSERT INTO tenant_hostnames (hostname, tenant_id, is_primary) VALUES (?, ?, 1)').run('e2e-settings5.localhost', id);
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
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

test.describe('design round 5c', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('admin round 5c settings @round', async ({ page }) => {
    test.setTimeout(180_000);
    const shots: { name: string; wide: Buffer; narrow: Buffer }[] = [];
    try {
      withPool(seedStore);
      await page.context().addCookies(sessionFor(STORE).cookies);

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${STORE.origin}/app/settings`);
      await page.waitForLoadState('load');
      await expect(page.getByRole('heading', { name: 'General', exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Store details', exact: true })).toBeVisible();
      shots.push({ name: '20-settings-general', wide: await shot(page, 1440), narrow: await shot(page, 390) });

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${STORE.origin}/app/settings/payments`);
      await page.waitForLoadState('load');
      await expect(page.getByRole('heading', { name: 'Payments', exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Card (Stripe)', exact: true })).toBeVisible();
      shots.push({ name: '21-settings-payments', wide: await shot(page, 1440), narrow: await shot(page, 390) });

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${STORE.origin}/app/settings/currency`);
      await page.waitForLoadState('load');
      await expect(page.getByRole('heading', { name: 'Currency', exact: true })).toBeVisible();
      await expect(page.getByText('Current', { exact: true })).toBeVisible();
      shots.push({ name: '22-settings-currency', wide: await shot(page, 1440), narrow: await shot(page, 390) });

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${STORE.origin}/app/settings/domain`);
      await page.waitForLoadState('load');
      await expect(page.getByRole('heading', { name: 'Domain', exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Storepier address', exact: true })).toBeVisible();
      shots.push({ name: '23-settings-domain', wide: await shot(page, 1440), narrow: await shot(page, 390) });

      for (const item of shots) {
        await writeShot(page, item.name, 1440, item.wide, join(MOCK, `${item.name}-1440.png`));
        await writeShot(page, item.name, 390, item.narrow, join(MOCK, `${item.name}-390.png`));
      }
    } finally {
      withPool(resetStore);
    }
  });
});
