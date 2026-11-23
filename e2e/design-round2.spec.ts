import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { OPERATOR, PLATFORM_ORIGIN, authFile, operatorEmail, signIn } from './support/helpers';

// Design-match shots for round 2. Both widths are taken here so the mobile project does not repeat them.
const OUT = join(process.cwd(), 'e2e-results', 'design-match', 'round2');
const MOCK = join('C:\\dev\\grok-bot-assets\\tulid\\storepier\\design\\screens');

test.describe.configure({ mode: 'serial' });
test.beforeEach(({ }, testInfo) => {
  testInfo.skip(testInfo.project.name !== 'desktop', 'both widths are captured in the desktop project');
});

function frame(width: number): { width: number; height: number } {
  return { width, height: width === 1440 ? 900 : 844 };
}

/** Viewport shot at CSS pixels, so a pair is the same size as the mockup at this width. */
async function shot(page: Page, width: number, fullPage = false): Promise<Buffer> {
  await page.setViewportSize(frame(width));
  return page.screenshot({ fullPage, scale: 'css' });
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

test.describe('signed-out operator screens', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('sign-in, code, forgot, reset, cooldown, expired and signed out', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const email = operatorEmail(testInfo.project.name);

    await page.goto(`${PLATFORM_ORIGIN}/op/login`);
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await expect(page.getByText('Local dev:')).toBeVisible();
    const signinWide = await shot(page, 1440);
    const signinNarrow = await shot(page, 390);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${PLATFORM_ORIGIN}/op/login`);
    await page.locator('#email').fill('nobody-round2@e2e.test');
    await page.locator('#password').fill('not-the-password-1');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.locator('.note.er')).toHaveText('Email or password is incorrect.');
    const errorWide = await shot(page, 1440);
    const errorNarrow = await shot(page, 390);

    await page.goto(`${PLATFORM_ORIGIN}/op/login?preview=cooldown`);
    await expect(page.locator('.note.er')).toContainText('Too many attempts.');
    const coolWide = await shot(page, 1440);
    const coolNarrow = await shot(page, 390);

    await page.goto(`${PLATFORM_ORIGIN}/op/forgot`);
    await expect(page.getByRole('heading', { name: 'Forgot password' })).toBeVisible();
    const forgotWide = await shot(page, 1440);
    const forgotNarrow = await shot(page, 390);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${PLATFORM_ORIGIN}/op/login`);
    await page.locator('#email').fill(email);
    await page.getByRole('button', { name: 'Email me a code' }).click();
    await expect(page.getByTestId('dev-code')).toBeVisible();
    const codeWide = await shot(page, 1440);
    const codeNarrow = await shot(page, 390);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('#code').fill('000000');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.locator('.note.er')).toHaveText('That code is invalid, expired, or already used.');
    const expiredWide = await shot(page, 1440);
    const expiredNarrow = await shot(page, 390);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${PLATFORM_ORIGIN}/op/forgot`);
    await page.locator('#email').fill(email);
    await page.getByRole('button', { name: 'Email me a code' }).click();
    await expect(page.getByTestId('dev-code')).toBeVisible();
    await page.getByRole('button', { name: 'Fill in code' }).click();
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Set a password' })).toBeVisible();
    const resetWide = await shot(page, 1440);
    const resetNarrow = await shot(page, 390);

    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page, page.request, {
      loginUrl: `${PLATFORM_ORIGIN}/op/login`,
      who: 'operator',
      email: OPERATOR,
      landing: /\/op\/?$/,
    });
    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('link', { name: 'Sign out', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Sign out' })).toBeVisible();
    const outWide = await shot(page, 1440);
    const outNarrow = await shot(page, 390);

    await writeShot(page, 'signin', 1440, signinWide, join(MOCK, 'admin', '01-signin-request-1440.png'));
    await writeShot(page, 'signin', 390, signinNarrow, join(MOCK, 'admin', '01-signin-request-390.png'));
    await writeShot(page, 'code', 1440, codeWide, join(MOCK, 'admin', '02-signin-check-email-1440.png'));
    await writeShot(page, 'code', 390, codeNarrow, join(MOCK, 'admin', '02-signin-check-email-390.png'));
    await writeShot(page, 'error', 1440, errorWide, null);
    await writeShot(page, 'error', 390, errorNarrow, null);
    await writeShot(page, 'cooldown', 1440, coolWide, null);
    await writeShot(page, 'cooldown', 390, coolNarrow, null);
    await writeShot(page, 'forgot', 1440, forgotWide, null);
    await writeShot(page, 'forgot', 390, forgotNarrow, null);
    await writeShot(page, 'expired', 1440, expiredWide, null);
    await writeShot(page, 'expired', 390, expiredNarrow, null);
    await writeShot(page, 'reset', 1440, resetWide, null);
    await writeShot(page, 'reset', 390, resetNarrow, null);
    await writeShot(page, 'signed-out', 1440, outWide, null);
    await writeShot(page, 'signed-out', 390, outNarrow, null);
  });
});

test.describe('operator dashboard', () => {
  test.use({ storageState: authFile('operator') });

  test('stores dashboard, create site, platform tools and the empty state', async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto(`${PLATFORM_ORIGIN}/op`);
    await expect(page.getByRole('heading', { name: 'Stores and sites' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Provisioning jobs' })).toHaveCount(0);
    const dashWide = await shot(page, 1440);
    const dashNarrow = await shot(page, 390);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${PLATFORM_ORIGIN}/op/stores/new`);
    await expect(page.getByRole('heading', { name: 'Create a site' })).toBeVisible();
    const createWide = await shot(page, 1440);
    const createNarrow = await shot(page, 390);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${PLATFORM_ORIGIN}/op/tools`);
    await expect(page.getByRole('heading', { name: 'Platform tools' })).toBeVisible();
    await expect(page.locator('#d1-counter')).toBeVisible();
    const toolsWide = await shot(page, 1440, true);
    const toolsNarrow = await shot(page, 390, true);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${PLATFORM_ORIGIN}/op?preview=empty`);
    await expect(page.getByRole('heading', { name: 'No stores yet' })).toBeVisible();
    const emptyWide = await shot(page, 1440);
    const emptyNarrow = await shot(page, 390);

    await writeShot(page, 'op-dashboard', 1440, dashWide, join(MOCK, 'operator', '01-stores-1440.png'));
    await writeShot(page, 'op-dashboard', 390, dashNarrow, join(MOCK, 'operator', '01-stores-390.png'));
    await writeShot(page, 'op-create', 1440, createWide, join(MOCK, 'operator', '02-create-store-1440.png'));
    await writeShot(page, 'op-create', 390, createNarrow, join(MOCK, 'operator', '02-create-store-390.png'));
    await writeShot(page, 'op-tools', 1440, toolsWide, null);
    await writeShot(page, 'op-tools', 390, toolsNarrow, null);
    await writeShot(page, 'op-dashboard-empty', 1440, emptyWide, null);
    await writeShot(page, 'op-dashboard-empty', 390, emptyNarrow, null);
  });
});
