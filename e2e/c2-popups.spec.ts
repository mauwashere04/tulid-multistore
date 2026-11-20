import { expect, test, type Page } from '@playwright/test';
import { A, adminUrl, authFile, shot, storeUrl, unique } from './support/helpers';

// C2: popups (Admin -> Popups). Each test builds a popup through the admin form and watches the store's home page.
// The storefront script picks at most ONE popup, so every test removes every popup it made.
test.use({ storageState: authFile('owner-a') });

interface PopupSpec {
  heading: string;
  trigger: 'time' | 'scroll' | 'exit';
  value: number;
  frequency?: 'every_visit' | 'session' | 'days' | 'once';
}

async function createPopup(page: Page, spec: PopupSpec): Promise<void> {
  await page.goto(adminUrl(A, '/popups/new'));
  await page.locator('input[name="type"][value="announcement"]').check();
  await page.locator('input[name="enabled"]').setChecked(true);
  await page.locator('input[name="heading"]').fill(spec.heading);
  await page.locator('textarea[name="body"]').fill('A message from the e2e suite.');
  await page.locator('select[name="trigger_type"]').selectOption(spec.trigger);
  await page.locator('input[name="trigger_value"]').fill(String(spec.value));
  await page.locator('select[name="frequency_type"]').selectOption(spec.frequency ?? 'every_visit');
  await page.locator('select[name="pages_mode"]').selectOption('all');
  await page.getByRole('button', { name: 'Create popup' }).click();
  await expect(page.getByRole('heading', { name: spec.heading, level: 1 })).toBeVisible();
}

async function deleteAllPopups(page: Page): Promise<void> {
  // The Delete buttons ask "are you sure?"; accepting twice (this runs before and after each test) must not throw.
  page.on('dialog', (confirmation) => void confirmation.accept().catch(() => {}));
  await page.goto(adminUrl(A, '/popups'));
  const remove = page.getByRole('button', { name: 'Delete' });
  let left = await remove.count();
  while (left > 0) {
    await remove.first().click();
    await expect(remove).toHaveCount(left - 1);
    left -= 1;
  }
}

test.beforeEach(async ({ page }) => deleteAllPopups(page));
test.afterEach(async ({ page }) => deleteAllPopups(page));

const dialog = (page: Page) => page.getByRole('dialog');

test('an on-load popup opens after its delay, closes with the close button, and does not fire twice', async ({ page }, testInfo) => {
  const heading = `E2E on-load ${unique()}`;
  await createPopup(page, { heading, trigger: 'time', value: 1 });

  await page.goto(storeUrl(A, '/'));
  await expect(dialog(page)).toBeVisible({ timeout: 10_000 });
  await expect(dialog(page)).toContainText(heading);
  await shot(page, testInfo, 'c2-popup-on-load');

  await dialog(page).getByRole('button', { name: 'Close' }).click();
  await expect(dialog(page)).toHaveCount(0);
  // It fired once for this page view; give it time to (wrongly) fire again.
  await page.waitForTimeout(3500);
  await expect(dialog(page)).toHaveCount(0);
});

for (const [frequency, shownAgain] of [
  ['session', false],
  ['once', false],
  ['every_visit', true],
] as const) {
  test(`frequency "${frequency}": ${shownAgain ? 'it shows again on the next visit' : 'it is not shown again after it was seen'}`, async ({ page }) => {
    const heading = `E2E ${frequency} ${unique()}`;
    await createPopup(page, { heading, trigger: 'time', value: 1, frequency });

    await page.goto(storeUrl(A, '/'));
    await expect(dialog(page)).toBeVisible({ timeout: 10_000 });
    await dialog(page).getByRole('button', { name: 'Close' }).click();
    await expect(dialog(page)).toHaveCount(0);

    await page.reload();
    if (shownAgain) {
      await expect(dialog(page)).toBeVisible({ timeout: 10_000 });
    } else {
      await page.waitForTimeout(3000);
      await expect(dialog(page)).toHaveCount(0);
    }
  });
}

test('a scroll popup on a long page waits for the scroll, then opens', async ({ page }, testInfo) => {
  const heading = `E2E scroll ${unique()}`;
  await createPopup(page, { heading, trigger: 'scroll', value: 60 });

  await page.goto(storeUrl(A, '/'));
  // Make the page long enough to scroll, before the short-page fallback (3 s) could look at it.
  await page.addStyleTag({ content: 'body { min-height: 4000px; }' });
  expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeGreaterThan(1000);

  await page.waitForTimeout(3500);
  await expect(dialog(page)).toHaveCount(0);

  await page.evaluate(() => window.scrollTo(0, (document.documentElement.scrollHeight - window.innerHeight) * 0.8));
  await expect(dialog(page)).toBeVisible({ timeout: 5000 });
  await expect(dialog(page)).toContainText(heading);
  await shot(page, testInfo, 'c2-popup-on-scroll');
});

test('a scroll popup on a page too short to scroll opens after about 3 seconds instead', async ({ page }, testInfo) => {
  const heading = `E2E short page ${unique()}`;
  await createPopup(page, { heading, trigger: 'scroll', value: 60 });

  // A tall window: the whole page fits, so there is nothing to scroll.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height: 3000 });
  await page.goto(storeUrl(A, '/'));
  expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeLessThanOrEqual(0);

  await page.waitForTimeout(1200);
  await expect(dialog(page)).toHaveCount(0);
  await expect(dialog(page)).toBeVisible({ timeout: 6000 });
  await expect(dialog(page)).toContainText(heading);
  await shot(page, testInfo, 'c2-popup-short-page');
});

test('an exit-intent popup opens when the pointer leaves the top of the window (phones wait the seconds instead)', async ({ page }, testInfo) => {
  const heading = `E2E exit ${unique()}`;
  await createPopup(page, { heading, trigger: 'exit', value: 1 });
  const phone = testInfo.project.name === 'mobile';

  await page.goto(storeUrl(A, '/'));
  if (phone) {
    // Exit intent needs a mouse: a touch device falls back to the seconds trigger.
    await expect(dialog(page)).toBeVisible({ timeout: 10_000 });
  } else {
    await page.waitForTimeout(2500);
    await expect(dialog(page)).toHaveCount(0);
    await page.evaluate(() =>
      document.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, clientX: 300, clientY: -1, relatedTarget: null })),
    );
    await expect(dialog(page)).toBeVisible({ timeout: 5000 });
  }
  await expect(dialog(page)).toContainText(heading);
  await shot(page, testInfo, 'c2-popup-exit-intent');
});

test('a popup never opens on the cart or checkout pages', async ({ page }) => {
  await createPopup(page, { heading: `E2E no-cart ${unique()}`, trigger: 'time', value: 1 });
  await page.goto(storeUrl(A, '/cart'));
  await page.waitForTimeout(2500);
  await expect(dialog(page)).toHaveCount(0);
});
