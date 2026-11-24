import { expect, test, type Page } from '@playwright/test';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sessionFor, type Store } from './support/helpers';

const OUT = join(process.cwd(), 'e2e-results', 'design-match', 'round5b');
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

const THEME: Store = {
  slug: 'e2e-theme5',
  name: 'Theme Five',
  host: 'e2e-theme5.localhost:8787',
  origin: 'http://e2e-theme5.localhost:8787',
  owner: 'theme5-owner@e2e.test',
  userId: 9006,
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

function resetTheme(db: DatabaseSync): void {
  const id = THEME.slug;
  db.prepare('DELETE FROM theme_installs WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM settings WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM admin_users WHERE tenant_id = ? OR id = ?').run(id, THEME.userId);
  db.prepare('DELETE FROM auth_sessions WHERE active_tenant_id = ? OR email = ?').run(id, THEME.owner);
  db.prepare('DELETE FROM tenant_hostnames WHERE tenant_id = ?').run(id);
  db.prepare('DELETE FROM tenants WHERE id = ?').run(id);
}

function seedTheme(db: DatabaseSync): void {
  const id = THEME.slug;
  db.exec('BEGIN');
  try {
    resetTheme(db);
    db.prepare(
      `INSERT INTO tenants (id, slug, name, status, shard, currency, theme_id, canonical_origin, created_at)
       VALUES (?, ?, ?, 'active', 'DB_POOL', 'php', 'essentials', ?, '2026-11-12')`,
    ).run(id, id, THEME.name, THEME.origin);
    db.prepare('INSERT INTO tenant_hostnames (hostname, tenant_id, is_primary) VALUES (?, ?, 1)').run('e2e-theme5.localhost', id);
    const setting = db.prepare('INSERT INTO settings (tenant_id, key, value) VALUES (?, ?, ?)');
    for (const [key, value] of [
      ['store_name', THEME.name],
      ['time_zone', 'UTC'],
      ['setup_complete', '1'],
    ] as const) setting.run(id, key, value);
    db.prepare(
      `INSERT INTO admin_users (id, tenant_id, email, role, status, credential_version)
       VALUES (?, ?, ?, 'owner', 'active', 1)`,
    ).run(THEME.userId, id, THEME.owner);
    const install = db.prepare(
      `INSERT INTO theme_installs (tenant_id, id, theme_id, theme_version, name, role, settings_json, sections_json, updated_at)
       VALUES (?, ?, 'essentials', '1.0.0', ?, ?, '{}', '[{"id":"s_hero01","type":"hero","settings":{"heading":"Welcome","subheading":"","image":null,"button_label":"Shop now","button_href":"/products"}},{"id":"s_grid01","type":"product-grid","settings":{"eyebrow":"Shop","heading":"Featured products","collection":"","limit":6}}]', ?)`,
    );
    install.run(id, 'ti_e2etheme5_live', 'Essentials', 'live', '2026-11-13 16:10:00');
    install.run(id, 'ti_e2etheme5_draft', 'Essentials draft', 'draft', '2026-11-22 10:24:00');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

test.describe('design round 5b', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('admin round 5b theme', async ({ page }) => {
    test.setTimeout(180_000);
    const shots: { name: string; wide: Buffer; narrow: Buffer }[] = [];
    try {
      withPool(seedTheme);
      await page.context().addCookies(sessionFor(THEME).cookies);

      await page.goto(`${THEME.origin}/app/theme`);
      await page.waitForLoadState('load');
      await expect(page.getByRole('heading', { name: 'Theme', exact: true })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Customize', exact: true })).toBeVisible();
      shots.push({ name: '15-theme-gallery', wide: await shot(page, 1440), narrow: await shot(page, 390) });

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${THEME.origin}/app/theme/editor?install=ti_e2etheme5_draft`);
      await page.waitForLoadState('load');
      await expect(page.getByRole('heading', { name: 'Essentials draft', exact: true })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Exit', exact: true })).toBeVisible();
      shots.push({ name: '16-theme-editor-draft', wide: await shot(page, 1440), narrow: await shot(page, 390) });

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${THEME.origin}/app/theme/preview?install=ti_e2etheme5_draft`);
      await page.waitForLoadState('load');
      await expect(page.getByRole('heading', { name: 'Previewing draft', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Desktop', exact: true })).toBeVisible();
      shots.push({ name: '17-theme-preview', wide: await shot(page, 1440), narrow: await shot(page, 390) });

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${THEME.origin}/app/theme/editor?install=ti_e2etheme5_draft&tab=settings`);
      await page.waitForLoadState('load');
      await page.getByRole('button', { name: 'Publish', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Publish your draft?', exact: true })).toBeVisible();
      shots.push({ name: '18-theme-publish-confirm', wide: await shot(page, 1440), narrow: await shot(page, 390) });

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${THEME.origin}/app/theme/versions?install=ti_e2etheme5_draft`);
      await page.waitForLoadState('load');
      await expect(page.getByRole('heading', { name: 'Version history', exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Publish your draft?', exact: true })).toBeVisible();
      shots.push({ name: '19-theme-version-history', wide: await shot(page, 1440), narrow: await shot(page, 390) });

      for (const item of shots) {
        await writeShot(page, item.name, 1440, item.wide, join(MOCK, `${item.name}-1440.png`));
        await writeShot(page, item.name, 390, item.narrow, join(MOCK, `${item.name}-390.png`));
      }
    } finally {
      withPool(resetTheme);
    }
  });
});
