import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { A, DEV_PASSWORD, authAccount } from './support/helpers';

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
    await page.getByRole('link', { name: 'Sign out', exact: true }).click();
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

test.describe('store dashboard', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('home, a new store and the products shell', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const email = authAccount('a', testInfo.project.name);
    await page.goto(`${A.origin}/app/login`);
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(DEV_PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();
    const dashWide = await shot(page, 1440);
    const dashNarrow = await shot(page, 390);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${A.origin}/app?preview=new`);
    await expect(page.getByRole('heading', { name: 'Set up your store' })).toBeVisible();
    await expect(page.getByText('Your first sale will show here')).toBeVisible();
    await expect(page.getByText('No orders yet.')).toBeVisible();
    const freshWide = await shot(page, 1440);
    const freshNarrow = await shot(page, 390);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${A.origin}/app/products`);
    await expect(page.getByRole('heading', { name: 'Products' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Home', exact: true })).toBeVisible();
    const productsWide = await shot(page, 1440);
    const productsNarrow = await shot(page, 390);

    await writeShot(page, 'app-dashboard', 1440, dashWide, join(MOCK, 'admin', '03-dashboard-1440.png'));
    await writeShot(page, 'app-dashboard', 390, dashNarrow, join(MOCK, 'admin', '03-dashboard-390.png'));
    await writeShot(page, 'app-dashboard-new', 1440, freshWide, join(MOCK, 'admin', '04-dashboard-new-store-1440.png'));
    await writeShot(page, 'app-dashboard-new', 390, freshNarrow, join(MOCK, 'admin', '04-dashboard-new-store-390.png'));
    await writeShot(page, 'app-products', 1440, productsWide, null);
    await writeShot(page, 'app-products', 390, productsNarrow, null);
  });
});
