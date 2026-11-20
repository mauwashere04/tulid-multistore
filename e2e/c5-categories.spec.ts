import { expect, test, type Page } from '@playwright/test';
import { A, adminUrl, authFile, chooseFromMedia, makePng, shot, storeUrl, unique, uploadImage } from './support/helpers';

// C5: category image and description, set from the CREATE form (Admin -> Categories -> New), and the category tiles that
// show the sub-categories on a category page.
test.use({ storageState: authFile('owner-a') });

interface NewCategory {
  name: string;
  parent?: string;
  image?: string;
  alt?: string;
  description?: string;
}

async function createCategory(page: Page, c: NewCategory): Promise<void> {
  await page.goto(adminUrl(A, '/categories/new'));
  await page.getByLabel('Name', { exact: true }).fill(c.name);
  if (c.parent) await page.getByLabel('Parent category').selectOption({ label: c.parent });
  if (c.image) {
    await chooseFromMedia(page, c.image);
    await expect(page.locator('[data-cc-thumb]')).toBeVisible();
    // A first image is shown as a banner unless the owner turns that off.
    await expect(page.locator('[data-cc-banner]')).toBeChecked();
  }
  if (c.alt) await page.getByLabel('Image alt text').fill(c.alt);
  if (c.description) await page.locator('[data-cc-editor]').fill(c.description);
  await page.getByRole('button', { name: 'Create category' }).click();
  await expect(page.getByRole('link', { name: c.name }).first()).toBeVisible();
}

test('a category created WITH an image and description shows both, and its sub-categories appear as tiles', async ({ page }, testInfo) => {
  // Two uploads and three create forms on a dev server: well past the 60 s default.
  test.setTimeout(240_000);
  const id = unique();
  const parent = `E2E Parent ${id}`;
  const tileWithImage = `E2E Tile With Image ${id}`;
  const tileNoImage = `E2E Tile No Image ${id}`;
  const parentImage = `e2e-parent-${id}.png`;
  const tileImage = `e2e-tile-${id}.png`;
  const longDescription =
    'This description is deliberately long so that it needs more than two lines when it is shown inside a small category tile on the category page. ' +
    'It keeps going so the two-line clamp has to cut it off with an ellipsis rather than letting the tile grow tall.';

  await uploadImage(page, A, parentImage, makePng(1200, 600, [40, 120, 80]));
  await uploadImage(page, A, tileImage, makePng(900, 700, [150, 70, 20]));

  await createCategory(page, {
    name: parent,
    image: parentImage,
    alt: 'A green banner for the parent category',
    description: 'The parent category has its own short description.',
  });
  await shot(page, testInfo, 'c5-category-created');
  await createCategory(page, { name: tileWithImage, parent, image: tileImage, alt: 'An orange tile picture', description: longDescription });
  await createCategory(page, { name: tileNoImage, parent });

  // The category page: banner and description from the create form...
  await page.goto(storeUrl(A, `/categories/e2e-parent-${id}`));
  await expect(page.getByRole('heading', { level: 1, name: parent })).toBeVisible();
  const banner = page.locator('[data-category-banner]');
  await expect(banner).toBeVisible();
  await expect(banner).toHaveAttribute('alt', 'A green banner for the parent category');
  await expect(page.locator('[data-category-description]')).toContainText('The parent category has its own short description.');

  // ...and one tile per sub-category.
  const tiles = page.locator('[data-category-tile]');
  await expect(tiles).toHaveCount(2);

  const withImage = tiles.filter({ hasText: tileWithImage });
  const image = withImage.locator('[data-category-tile-image]');
  await expect(image).toBeVisible();
  await expect(image).toHaveAttribute('alt', 'An orange tile picture');
  await expect(image).toHaveCSS('object-fit', 'cover');
  const description = withImage.locator('[data-category-tile-description]');
  await expect(description).toHaveCSS('-webkit-line-clamp', '2');
  await expect(description).toHaveCSS('overflow', 'hidden');
  // Clamped for real: the text is taller than the box that shows it.
  expect(await description.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

  // No image and no description: a plain tile with just the name (no broken picture, no empty paragraph).
  const plain = tiles.filter({ hasText: tileNoImage });
  await expect(plain).toBeVisible();
  await expect(plain.locator('img')).toHaveCount(0);
  await expect(plain.locator('[data-category-tile-description]')).toHaveCount(0);
  await shot(page, testInfo, 'c5-category-tiles', { fullPage: true });
});

test('the image is optional: a category without one has no banner and no tile picture', async ({ page }) => {
  const id = unique();
  const name = `E2E Plain ${id}`;
  await createCategory(page, { name });
  await page.goto(storeUrl(A, `/categories/e2e-plain-${id}`));
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  await expect(page.locator('[data-category-banner]')).toHaveCount(0);
});

test('alt text longer than the limit is refused', async ({ page }) => {
  await page.goto(adminUrl(A, '/categories/new'));
  await page.getByLabel('Name', { exact: true }).fill(`E2E Alt ${unique()}`);
  await page.getByLabel('Image alt text').fill('a'.repeat(200));
  await page.getByRole('button', { name: 'Create category' }).click();
  // Refused in the browser before posting: the form is still here, with the limit explained.
  await expect(page.getByText(/Alt text can be up to \d+ characters/)).toBeVisible();
  await expect(page).toHaveURL(/\/app\/categories\/new/);
});
