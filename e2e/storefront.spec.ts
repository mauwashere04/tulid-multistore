import { expect, test } from '@playwright/test';
import { A, B, PLATFORM_ORIGIN, shot, storeUrl } from './support/helpers';

// The public storefront of store A (own host) and store B (slug-only, /s/e2e-b): browsing, search, cart, the start of checkout,
// robots.txt, sitemaps and the mobile menu. No sign-in needed.

test.describe('store A (custom host)', () => {
  test('home page shows the store, its hero and its products', async ({ page }, testInfo) => {
    const res = await page.goto(storeUrl(A, '/'));
    expect(res!.status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(A.name);
    for (const name of ['Alpha Mug', 'Alpha Poster', 'Alpha Sticker']) {
      await expect(page.getByRole('link', { name: new RegExp(name) }).first()).toBeVisible();
    }
    // Store B's products are nowhere on store A.
    await expect(page.getByText('Bravo Bell')).toHaveCount(0);
    await shot(page, testInfo, 'storefront-home', { fullPage: true });
  });

  test('a category page lists only its own products and shows its description', async ({ page }, testInfo) => {
    await page.goto(storeUrl(A, '/categories/mugs'));
    await expect(page.getByRole('heading', { level: 1, name: 'Mugs' })).toBeVisible();
    await expect(page.locator('[data-category-description]')).toContainText('Everything you drink from.');
    await expect(page.getByRole('link', { name: /Alpha Mug/ }).first()).toBeVisible();
    await expect(page.getByRole('link', { name: /Alpha Poster/ })).toHaveCount(0);
    await shot(page, testInfo, 'storefront-category');
  });

  test('a product page shows name, price, description and an Add to cart button', async ({ page }, testInfo) => {
    await page.goto(storeUrl(A, '/products/alpha-mug'));
    await expect(page.getByRole('heading', { level: 1, name: 'Alpha Mug' })).toBeVisible();
    await expect(page.getByText('$12.00').first()).toBeVisible();
    await expect(page.getByText('A sturdy ceramic mug sold by the Alpha shop.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add to cart' })).toBeVisible();
    await shot(page, testInfo, 'storefront-product');
  });

  test('the old /product/<slug> address redirects to /products/<slug>', async ({ request }) => {
    const res = await request.get(storeUrl(A, '/product/alpha-mug'), { maxRedirects: 0 });
    expect(res.status()).toBe(301);
    expect(res.headers()['location']).toBe('/products/alpha-mug');
  });

  test('search finds products by word and says so when nothing matches', async ({ page }, testInfo) => {
    await page.goto(storeUrl(A, '/search?q=mug'));
    await expect(page.getByRole('link', { name: /Alpha Mug/ }).first()).toBeVisible();
    await expect(page.getByRole('link', { name: /Alpha Poster/ })).toHaveCount(0);
    await shot(page, testInfo, 'storefront-search');

    await page.goto(storeUrl(A, '/search?q=zzzzqqqq'));
    await expect(page.getByText(/No products match/)).toBeVisible();
  });

  test('cart: add a product, change its quantity, remove it @smoke', async ({ page }, testInfo) => {
    await page.goto(storeUrl(A, '/products/alpha-mug'));
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/api/cart') && r.request().method() === 'POST'),
      page.getByRole('button', { name: 'Add to cart' }).click(),
    ]);

    await page.goto(storeUrl(A, '/cart'));
    await expect(page.getByRole('heading', { name: 'Your cart' })).toBeVisible();
    await expect(page.getByRole('link', { name: /Alpha Mug/ }).first()).toBeVisible();
    await expect(page.getByLabel('Quantity', { exact: true })).toHaveValue('1');
    await expect(page.getByText('$12.00').first()).toBeVisible();
    await shot(page, testInfo, 'storefront-cart');

    // Update: three mugs make $36.00.
    await page.getByLabel('Quantity', { exact: true }).fill('3');
    await page.getByRole('button', { name: 'Update' }).click();
    await expect(page.getByLabel('Quantity', { exact: true })).toHaveValue('3');
    await expect(page.getByText('$36.00').first()).toBeVisible();

    // Remove: the cart is empty again.
    await page.getByRole('button', { name: 'Remove' }).click();
    await expect(page.getByText('Your cart is empty.')).toBeVisible();
  });

  test('checkout opens from the cart with the order and the shipping form (stops before payment)', async ({ page }, testInfo) => {
    await page.goto(storeUrl(A, '/products/alpha-sticker'));
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/api/cart') && r.request().method() === 'POST'),
      page.getByRole('button', { name: 'Add to cart' }).click(),
    ]);
    await page.goto(storeUrl(A, '/cart'));
    const methods = page.locator('form[action="/api/checkout"] button[name="method"]');
    test.skip((await methods.count()) === 0, 'No checkout method is configured in this local environment.');
    await methods.first().click();

    await expect(page).toHaveURL(/\/checkout/);
    await expect(page.getByRole('heading', { name: 'Checkout' })).toBeVisible();
    await expect(page.getByText('Subtotal $3.00 · 1 item')).toBeVisible();
    await expect(page.getByRole('button', { name: /Continue to shipping/ })).toBeVisible();
    await shot(page, testInfo, 'storefront-checkout', { fullPage: true });
    // Deliberately not submitted: nothing is paid and no order is created.
  });

  test('mobile: the menu opens from the hamburger; desktop: the links are inline', async ({ page }, testInfo) => {
    await page.goto(storeUrl(A, '/'));
    const phone = testInfo.project.name === 'mobile';
    const toggle = page.locator('details[data-nav-disclosure] > summary');
    if (phone) {
      expect(page.viewportSize()!.width).toBe(390);
      await expect(toggle).toBeVisible();
      await toggle.click();
      const menu = page.locator('details[data-nav-disclosure]');
      await expect(menu.getByRole('link', { name: 'Shop' })).toBeVisible();
      await shot(page, testInfo, 'storefront-mobile-menu');
      await menu.getByRole('link', { name: 'Shop' }).click();
      // "Shop" is the catalog link: on this theme the catalog is the home page, or /products.
      await expect(page).toHaveURL(/^http:\/\/e2e-a\.localhost:8787\/(products)?$/);
      await expect(page.getByRole('link', { name: /Alpha Mug/ }).first()).toBeVisible();
    } else {
      await expect(toggle).toBeHidden();
      await expect(page.getByRole('link', { name: 'Shop', exact: true }).first()).toBeVisible();
    }
  });
});

test.describe('store B (slug-only, /s/e2e-b)', () => {
  test('is served at /s/<slug>, keeps its links under that address, and has its own products', async ({ page }, testInfo) => {
    const res = await page.goto(storeUrl(B, '/'));
    expect(res!.status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(B.name);
    await expect(page.getByText('Alpha Mug')).toHaveCount(0);
    await page.getByRole('link', { name: /Bravo Bell/ }).first().click();
    await expect(page).toHaveURL(`${PLATFORM_ORIGIN}/s/${B.slug}/products/bravo-bell`);
    await expect(page.getByRole('heading', { level: 1, name: 'Bravo Bell' })).toBeVisible();
    await shot(page, testInfo, 'storefront-store-b-product');
  });

  test('every page links its sitemap from <head> (no per-slug robots.txt exists)', async ({ page, request }) => {
    await page.goto(storeUrl(B, '/'));
    await expect(page.locator('link[rel="sitemap"]')).toHaveAttribute('href', `/s/${B.slug}/sitemap.xml`);
    expect((await request.get(storeUrl(B, '/robots.txt'))).status()).toBe(404);
    const sitemap = await request.get(storeUrl(B, '/sitemap.xml'));
    expect(sitemap.status()).toBe(200);
    const xml = await sitemap.text();
    const locs = [...xml.matchAll(/<loc>([^<]*)<\/loc>/g)].map((match) => match[1] ?? '');
    expect(locs.some((loc) => loc.endsWith('/products/bravo-bell'))).toBe(true);
    for (const loc of locs) expect(loc.startsWith(`${PLATFORM_ORIGIN}/s/${B.slug}/`), loc).toBe(true);
    expect(xml).not.toContain('alpha-mug');
    expect(xml).not.toContain('/blog/');
  });
});

test.describe('robots.txt and sitemaps', () => {
  test('the platform robots.txt lists no store and no sitemap, and keeps crawlers out of /app and /op', async ({ request }) => {
    const res = await request.get(`${PLATFORM_ORIGIN}/robots.txt`);
    expect(res.status()).toBe(200);
    const body = await res.text();
    expect(body).toMatch(/Disallow: \/app\//);
    expect(body).toMatch(/Disallow: \/op\//);
    expect(body).not.toMatch(/e2e|alpha|beta|gamma|localhost|sitemap/i);
  });

  test("a store on its own host lists only its own sitemap in robots.txt", async ({ request }) => {
    const body = await (await request.get(`${A.origin}/robots.txt`)).text();
    const sitemaps = body.match(/^Sitemap:.*$/gm) ?? [];
    expect(sitemaps).toEqual([`Sitemap: ${A.origin}/sitemap.xml`]);
    expect(body).not.toContain('e2e-b');
  });

  test("a store's sitemap lists only that store's products and categories, and no blog while that store has no posts", async ({ request }) => {
    const xml = await (await request.get(`${A.origin}/sitemap.xml`)).text();
    const locs = [...xml.matchAll(/<loc>([^<]*)<\/loc>/g)].map((match) => match[1] ?? '');
    expect(locs.some((loc) => loc.endsWith('/products/alpha-mug'))).toBe(true);
    expect(locs.some((loc) => loc.endsWith('/categories/mugs'))).toBe(true);
    for (const loc of locs) expect(loc.startsWith(`${A.origin}/`), loc).toBe(true);
    expect(xml).not.toContain('/blog');
    expect(xml).not.toContain('bravo');
  });
});
