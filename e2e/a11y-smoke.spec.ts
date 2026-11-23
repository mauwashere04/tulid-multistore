import { expect, test } from '@playwright/test';
import { A, shot, storeUrl } from './support/helpers';

// A light accessibility and layout smoke test on the pages every visitor meets. It runs at both sizes (the desktop and mobile
// projects): no sideways scrolling, every image carries an alt attribute, and each page has the basics a screen reader needs.
const PAGES: Array<[name: string, url: string]> = [
  ['home', storeUrl(A, '/')],
  ['product', storeUrl(A, '/products/alpha-mug')],
  ['blog', storeUrl(A, '/blog')],
  ['admin-login', `${A.origin}/app/login`],
];

for (const [name, url] of PAGES) {
  test(`${name}: no horizontal scroll, every image has alt text, page basics are present`, async ({ page }, testInfo) => {
    const res = await page.goto(url);
    expect(res!.status()).toBe(200);
    await page.waitForLoadState('load');
    const landmark =
      name === 'product'
        ? page.getByRole('button', { name: 'Add to cart' })
        : name === 'admin-login'
          ? page.getByRole('button', { name: 'Sign in', exact: true })
          : page.getByRole('heading', { level: 1 }).first();
    await expect(landmark).toBeVisible();

    // No sideways scroll at this viewport (390 wide on the mobile project).
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(overflow.scrollWidth, `page is ${overflow.scrollWidth}px wide in a ${overflow.innerWidth}px window`).toBeLessThanOrEqual(overflow.innerWidth);

    // Every <img> has an alt attribute (an empty one is right for a decorative picture, a missing one is a bug).
    const missingAlt = await page.locator('img:not([alt])').evaluateAll((imgs) => imgs.map((img) => (img as HTMLImageElement).src));
    expect(missingAlt, 'images without an alt attribute').toEqual([]);

    // The basics: language, title, one main heading.
    await expect(page.locator('html')).toHaveAttribute('lang', /.+/);
    await expect(page).toHaveTitle(/.+/);
    expect(await page.getByRole('heading', { level: 1 }).count()).toBeGreaterThanOrEqual(1);

    // Every form field on the page has a name a screen reader can announce.
    const unlabelled = await page.locator('input:not([type="hidden"]):not([type="submit"]), select, textarea').evaluateAll((els) =>
      els
        .filter((el) => {
          // `astro dev` injects its own toolbar (inside a shadow root); only the app's own fields are checked.
          if (el.getRootNode() instanceof ShadowRoot) return false;
          const input = el as HTMLInputElement;
          const labelled = (input.labels?.length ?? 0) > 0 || input.getAttribute('aria-label') || input.getAttribute('aria-labelledby') || input.title;
          return !labelled;
        })
        .map((el) => (el as HTMLInputElement).name || el.tagName),
    );
    expect(unlabelled, 'form fields without a label').toEqual([]);
    await shot(page, testInfo, `a11y-${name}`);
  });
}
