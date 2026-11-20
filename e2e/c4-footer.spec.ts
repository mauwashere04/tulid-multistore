import { expect, test, type Page } from '@playwright/test';
import { A, adminUrl, authFile, shot, storeUrl } from './support/helpers';

// C4: footer (Admin -> Footer): social links with icons, about text, contact line and the copyright line.
test.use({ storageState: authFile('owner-a') });

const SOCIALS: Array<[id: string, label: string, url: string]> = [
  ['facebook', 'Facebook', 'https://facebook.com/e2eshop'],
  ['instagram', 'Instagram', 'https://instagram.com/e2eshop'],
  ['tiktok', 'TikTok', 'https://tiktok.com/@e2eshop'],
  ['x', 'X', 'https://x.com/e2eshop'],
  ['youtube', 'YouTube', 'https://youtube.com/@e2eshop'],
  ['pinterest', 'Pinterest', 'https://pinterest.com/e2eshop'],
  ['linkedin', 'LinkedIn', 'https://linkedin.com/company/e2eshop'],
  ['whatsapp', 'WhatsApp', 'https://wa.me/639171234567'],
  ['shopee', 'Shopee', 'https://shopee.ph/e2eshop'],
  ['lazada', 'Lazada', 'https://lazada.com.ph/shop/e2eshop'],
];

async function clearFooter(page: Page): Promise<void> {
  await page.goto(adminUrl(A, '/footer'));
  for (const [id] of SOCIALS) await page.locator(`input[name="social_${id}"]`).fill('');
  for (const name of ['email', 'phone', 'copyright']) await page.locator(`input[name="${name}"]`).fill('');
  for (const name of ['about', 'address']) await page.locator(`textarea[name="${name}"]`).fill('');
  await page.getByRole('button', { name: 'Save', exact: true }).last().click();
  await expect(page.locator('[data-flash]')).toHaveText('Footer saved');
}

test.afterEach(async ({ page }) => clearFooter(page));

test('every social link shows with its icon, an accessible label and safe link attributes', async ({ page }, testInfo) => {
  await page.goto(adminUrl(A, '/footer'));
  for (const [id, , url] of SOCIALS) await page.locator(`input[name="social_${id}"]`).fill(url);
  await shot(page, testInfo, 'c4-footer-admin', { fullPage: true });
  await page.getByRole('button', { name: 'Save', exact: true }).last().click();
  await expect(page.locator('[data-flash]')).toHaveText('Footer saved');

  await page.goto(storeUrl(A, '/'));
  const socials = page.locator('[data-footer-socials]');
  await expect(socials).toBeVisible();
  const links = socials.getByRole('link');
  await expect(links).toHaveCount(SOCIALS.length);

  for (const [id, label, url] of SOCIALS) {
    const link = socials.getByRole('link', { name: `${A.name} on ${label}` });
    await expect(link, `${label} link`).toHaveAttribute('href', url);
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', /noopener/);
    await expect(link).toHaveAttribute('data-network', id);
    // An inline icon, hidden from assistive technology so the link is announced once, by its label.
    await expect(link.locator('svg')).toHaveCount(1);
    await expect(link.locator('svg')).toHaveAttribute('aria-hidden', 'true');
    const box = (await link.boundingBox())!;
    expect(box.width, `${label} tap target width`).toBeGreaterThanOrEqual(43);
    expect(box.height, `${label} tap target height`).toBeGreaterThanOrEqual(43);
  }

  // For the visual check of the icons: a close-up of the icon row, attached to the report.
  await socials.scrollIntoViewIfNeeded();
  const file = testInfo.outputPath(`c4-footer-social-icons-${testInfo.project.name}.png`);
  await socials.screenshot({ path: file });
  await testInfo.attach(`c4-footer-social-icons-${testInfo.project.name}.png`, { path: file, contentType: 'image/png' });
  await shot(page, testInfo, 'c4-footer-page', { fullPage: true });
});

test('the order of the social icons follows the order set in the admin', async ({ page }) => {
  await page.goto(adminUrl(A, '/footer'));
  await page.locator('input[name="social_facebook"]').fill('https://facebook.com/e2eshop');
  await page.locator('input[name="social_instagram"]').fill('https://instagram.com/e2eshop');
  await page.getByRole('button', { name: 'Move Instagram up' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).last().click();
  await expect(page.locator('[data-flash]')).toHaveText('Footer saved');

  await page.goto(storeUrl(A, '/'));
  const order = await page.locator('[data-footer-socials] a').evaluateAll((els) => els.map((el) => el.getAttribute('data-network')));
  expect(order).toEqual(['instagram', 'facebook']);
});

test('custom footer text, email, phone and address are shown; email and phone are links', async ({ page }, testInfo) => {
  // Several footer saves on a dev server: can pass 60 s when the machine is busy.
  test.setTimeout(240_000);
  await page.goto(adminUrl(A, '/footer'));
  await page.locator('textarea[name="about"]').fill('We make mugs and posters in a small workshop.');
  await page.locator('input[name="email"]').fill('hello@e2e-alpha.test');
  await page.locator('input[name="phone"]').fill('+63 917 123 4567');
  await page.locator('textarea[name="address"]').fill('1 Test Street, Testville');
  await page.locator('input[name="copyright"]').fill('(c) {year} {store}. All e2e rights reserved.');
  await page.getByRole('button', { name: 'Save', exact: true }).last().click();
  await expect(page.locator('[data-flash]')).toHaveText('Footer saved');

  await page.goto(storeUrl(A, '/'));
  const year = new Date().getUTCFullYear();
  await expect(page.locator('[data-footer-about]')).toHaveText('We make mugs and posters in a small workshop.');
  await expect(page.locator('[data-footer-email] a')).toHaveAttribute('href', 'mailto:hello@e2e-alpha.test');
  await expect(page.locator('[data-footer-phone] a')).toHaveAttribute('href', /^tel:/);
  await expect(page.locator('[data-footer-address]')).toContainText('1 Test Street, Testville');
  await expect(page.locator('[data-footer-copyright]')).toHaveText(`(c) ${year} ${A.name}. All e2e rights reserved.`);
  await shot(page, testInfo, 'c4-footer-text', { fullPage: true });
});

test('with the copyright text left empty the footer says "© <year> <store>"', async ({ page }) => {
  await clearFooter(page);
  await page.goto(storeUrl(A, '/'));
  await expect(page.locator('[data-footer-copyright]')).toHaveText(`© ${new Date().getUTCFullYear()} ${A.name}`);
  // Nothing else was left in the footer block: no social row, no contact row, no about text.
  await expect(page.locator('[data-footer-socials]')).toHaveCount(0);
  await expect(page.locator('[data-footer-contact]')).toHaveCount(0);
  await expect(page.locator('[data-footer-about]')).toHaveCount(0);
});

test('a social link that is not on the right network is refused', async ({ page }) => {
  await page.goto(adminUrl(A, '/footer'));
  await page.locator('input[name="social_facebook"]').fill('https://not-facebook.example.com/page');
  await page.getByRole('button', { name: 'Save', exact: true }).last().click();
  await expect(page.locator('[data-error-for="social_facebook"]')).toBeVisible();
  await expect(page.locator('[data-flash]')).toHaveCount(0);
});
