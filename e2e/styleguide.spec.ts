import { mkdirSync } from 'node:fs';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { A } from './support/helpers';

const OUT = 'e2e-results/design-match/round1b';
const ROOT = 'C:/dev/grok-bot-assets/tulid/storepier/design/handoff/html/admin';

async function hideToolbar(page: Page): Promise<void> {
  await page.addStyleTag({ content: 'astro-dev-toolbar{display:none!important}' });
}

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: `${OUT}/${name}-${testInfo.project.name}.png`, fullPage: true });
}

async function beside(page: Page, testInfo: TestInfo, name: string, width: number, left: Buffer, right: Buffer): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const view = await page.context().newPage();
  await view.setViewportSize({ width: 1600, height: 1000 });
  await view.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>
    body{margin:0;background:#fff;display:flex;gap:16px;align-items:flex-start;padding:12px;font:600 13px/1.4 sans-serif}
    figure{margin:0} figcaption{margin:0 0 8px} img{display:block}
  </style></head><body>
    <figure><figcaption>Styleguide</figcaption><img alt="" src="data:image/png;base64,${left.toString('base64')}"></figure>
    <figure><figcaption>Mockup</figcaption><img alt="" src="data:image/png;base64,${right.toString('base64')}"></figure>
  </body></html>`);
  await view.locator('img').nth(1).waitFor();
  await view.screenshot({ path: `${OUT}/${name}-${width}-${testInfo.project.name}.png`, fullPage: true });
  await view.close();
}

async function grab(locator: Locator): Promise<Buffer> {
  await expect(locator).toBeVisible();
  return locator.screenshot();
}

test('the admin styleguide renders at 1440 and 390 with no console errors @smoke', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  let watch = true;
  page.on('console', (msg) => {
    if (watch && msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (error) => {
    if (watch) errors.push(error.message);
  });

  const guideShots: Record<number, Record<string, Buffer>> = { 1440: {}, 390: {} };

  async function guide(width: number, height: number): Promise<void> {
    await page.setViewportSize({ width, height });
    const res = await page.goto(`${A.origin}/app/_styleguide`);
    expect(res?.status()).toBe(200);
    await hideToolbar(page);
    await expect(page.getByRole('heading', { name: 'Admin components' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add product' }).first()).toBeVisible();
    const step = page.locator('[data-shot="empty"] .steps li').first();
    await expect(step.locator('b')).toHaveText('Add a photo, price and stock');
    const text = await step.locator('span').first().boundingBox();
    expect(text?.width ?? 0).toBeGreaterThan(120);
    const badge = await page.locator('[data-shot="badges"] .chip.skel').boundingBox();
    expect(badge?.width ?? 0).toBeGreaterThan(40);
    expect(badge?.height ?? 0).toBeGreaterThan(16);
    const bar = await page.locator('.switch[aria-busy="true"] .skel').first().boundingBox();
    expect(bar?.width ?? 0).toBeGreaterThan(24);
    if (width === 1440) {
      const headers = page.locator('[data-shot="table"]');
      await expect(page.getByRole('heading', { name: 'KPI cards' })).toBeVisible();
      await expect(headers.getByRole('columnheader', { name: 'Product', exact: true })).toBeVisible();
      await expect(headers.getByRole('columnheader', { name: 'Price', exact: true })).toBeVisible();
      await expect(headers.getByRole('columnheader', { name: 'Units, 14 days', exact: true })).toBeVisible();
      await expect(headers.locator('thead input')).toHaveJSProperty('indeterminate', true);
    }
    guideShots[width] = {
      table: await grab(page.locator('[data-shot="table"] table.tbl')),
      kpi: await grab(page.locator('[data-shot="kpi-row"]')),
      empty: await grab(page.locator('[data-shot="empty"] .empty')),
      buttons: await grab(page.locator('[data-shot="buttons"]')),
      fields: await grab(page.locator('[data-shot="inputs"]')),
      badges: await grab(page.locator('[data-shot="badges"]')),
    };
    await shot(page, testInfo, `styleguide-${width}`);
  }

  await guide(1440, 900);
  await guide(390, 844);
  expect(errors, errors.join('\n')).toEqual([]);
  watch = false;

  const refs: Record<string, { file: string; selector: string; nth?: number }> = {
    table: { file: '05-products.html', selector: 'table.tbl' },
    kpi: { file: '03-dashboard.html', selector: '.grid.g4' },
    empty: { file: '06-products-empty.html', selector: '.empty' },
    buttons: { file: '05-products.html', selector: '.ph .acts' },
    fields: { file: '07-product-edit.html', selector: 'section.card', nth: 2 },
    badges: { file: '07-product-edit.html', selector: 'table.tbl' },
  };

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    const mock: Record<string, Buffer> = {};
    for (const [name, ref] of Object.entries(refs)) {
      await page.goto(`file:///${ROOT}/${ref.file}`);
      const locator = ref.nth === undefined ? page.locator(ref.selector).first() : page.locator(ref.selector).nth(ref.nth);
      mock[name] = await grab(locator);
    }
    for (const name of Object.keys(refs)) {
      await beside(page, testInfo, name, width, guideShots[width][name], mock[name]);
    }
  }
});
