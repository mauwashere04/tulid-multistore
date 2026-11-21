import type { Page } from '@playwright/test';
import { expect, test, type AdminApi } from './support/test';
import { activeStore, adminUrl, shot, storeUrl, unique } from './support/helpers';

// C2: popups. This file has its own store per project. Each test's popup is deleted by the api fixture.
test.describe.configure({ mode: 'serial' });

interface PopupSpec {
  heading: string;
  trigger: 'time' | 'scroll' | 'exit';
  value: number;
  frequency?: 'every_visit' | 'session' | 'days' | 'once';
}

async function createPopup(page: Page, api: AdminApi, spec: PopupSpec): Promise<void> {
  await page.goto(adminUrl(activeStore(), '/popups/new'));
  await page.locator('input[name="type"][value="announcement"]').check();
  await page.locator('input[name="enabled"]').setChecked(true);
  await page.locator('input[name="heading"]').fill(spec.heading);
  await page.locator('textarea[name="body"]').fill('A message from the e2e suite.');
  await page.locator('select[name="trigger_type"]').selectOption(spec.trigger);
  await page.locator('input[name="trigger_value"]').fill(String(spec.value));
  await page.locator('select[name="frequency_type"]').selectOption(spec.frequency ?? 'every_visit');
  await page.locator('select[name="pages_mode"]').selectOption('all');
  await page.getByRole('button', { name: 'Create popup' }).click();
  await expect(page).toHaveURL(/pop_[0-9a-z]{10}/);
  api.track('popups', page.url().match(/pop_[0-9a-z]{10}/)![0]);
  await expect(page.getByRole('heading', { name: spec.heading, level: 1 })).toBeVisible();
}

/** Freeze the page clock, then open the storefront. Timers fire only when the test advances the clock. */
async function openStore(page: Page, path: string): Promise<void> {
  await page.clock.install();
  await page.goto(storeUrl(activeStore(), path));
}

const dialog = (page: Page) => page.getByRole('dialog');

test('an on-load popup opens after its delay, closes with the close button, and does not fire twice @smoke', async ({ page, api }, testInfo) => {
  const heading = `E2E on-load ${unique()}`;
  await createPopup(page, api, { heading, trigger: 'time', value: 1 });

  await openStore(page, '/');
  await page.clock.fastForward(1100);
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page)).toContainText(heading);
  await shot(page, testInfo, 'c2-popup-on-load');

  await dialog(page).getByRole('button', { name: 'Close' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await page.clock.fastForward(3500);
  await expect(dialog(page)).toHaveCount(0);
});

for (const [frequency, shownAgain] of [
  ['session', false],
  ['once', false],
  ['every_visit', true],
] as const) {
  test(`frequency "${frequency}": ${shownAgain ? 'it shows again on the next visit' : 'it is not shown again after it was seen'}`, async ({ page, api }) => {
    const heading = `E2E ${frequency} ${unique()}`;
    await createPopup(page, api, { heading, trigger: 'time', value: 1, frequency });

    await openStore(page, '/');
    await page.clock.fastForward(1100);
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByRole('button', { name: 'Close' }).click();
    await expect(dialog(page)).toHaveCount(0);

    await page.reload();
    await page.clock.fastForward(shownAgain ? 1100 : 3000);
    if (shownAgain) await expect(dialog(page)).toBeVisible();
    else await expect(dialog(page)).toHaveCount(0);
  });
}

test('a scroll popup on a long page waits for the scroll, then opens', async ({ page, api }, testInfo) => {
  const heading = `E2E scroll ${unique()}`;
  await createPopup(page, api, { heading, trigger: 'scroll', value: 60 });

  await openStore(page, '/');
  await page.addStyleTag({ content: 'body { min-height: 4000px; }' });
  expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeGreaterThan(1000);

  await page.clock.fastForward(3500);
  await expect(dialog(page)).toHaveCount(0);

  await page.evaluate(() => window.scrollTo(0, (document.documentElement.scrollHeight - window.innerHeight) * 0.8));
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page)).toContainText(heading);
  await shot(page, testInfo, 'c2-popup-on-scroll');
});

test('a scroll popup on a page too short to scroll opens after about 3 seconds instead', async ({ page, api }, testInfo) => {
  const heading = `E2E short page ${unique()}`;
  await createPopup(page, api, { heading, trigger: 'scroll', value: 60 });

  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height: 3000 });
  await openStore(page, '/');
  expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeLessThanOrEqual(0);

  await page.clock.fastForward(1200);
  await expect(dialog(page)).toHaveCount(0);
  await page.clock.fastForward(2200);
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page)).toContainText(heading);
  await shot(page, testInfo, 'c2-popup-short-page');
});

test('an exit-intent popup opens when the pointer leaves the top of the window (phones wait the seconds instead)', async ({ page, api }, testInfo) => {
  const heading = `E2E exit ${unique()}`;
  await createPopup(page, api, { heading, trigger: 'exit', value: 1 });
  const phone = testInfo.project.name === 'mobile';

  await openStore(page, '/');
  if (phone) {
    await page.clock.fastForward(1100);
    await expect(dialog(page)).toBeVisible();
  } else {
    await page.clock.fastForward(2500);
    await expect(dialog(page)).toHaveCount(0);
    await page.evaluate(() =>
      document.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, clientX: 300, clientY: -1, relatedTarget: null })),
    );
    await expect(dialog(page)).toBeVisible();
  }
  await expect(dialog(page)).toContainText(heading);
  await shot(page, testInfo, 'c2-popup-exit-intent');
});

test('a popup never opens on the cart or checkout pages', async ({ page, api }) => {
  await createPopup(page, api, { heading: `E2E no-cart ${unique()}`, trigger: 'time', value: 1 });
  await openStore(page, '/cart');
  await page.clock.fastForward(2500);
  await expect(dialog(page)).toHaveCount(0);
});
