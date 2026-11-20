import { expect, test, type Locator, type Page } from '@playwright/test';
import { A, adminUrl, authFile, shot, unique } from './support/helpers';

// C6: editable customer-email wording (Admin -> Emails): the owner replaces the subject, heading, intro, button label and
// footer note of each email the store sends, with {{merge_tags}} and a live preview.
//
// What this suite cannot do: the app's local mail capture (BENCH_ENABLED=1) records only ADMIN sign-in links, and those use
// a fixed template. Customer emails (order confirmation, shipped, refund, customer sign-in) need a real email provider,
// which a local run does not have, so there is no captured outbox message to read. The wording is therefore asserted where
// it is observable locally: in the editor's preview (built by the same functions the message builders use), after saving, and
// after a reload.
test.use({ storageState: authFile('owner-a') });

const KINDS = ['order_confirmation', 'customer_sign_in'] as const;
const section = (page: Page, kind: string): Locator => page.locator(`section#${kind}`);

async function clearKind(page: Page, kind: string): Promise<void> {
  await page.goto(adminUrl(A, '/emails'));
  const form = section(page, kind);
  for (const label of ['Subject', 'Heading', 'Intro text', 'Button label', 'Footer note']) await form.getByLabel(label, { exact: true }).fill('');
  await form.getByRole('button', { name: /^Save the/ }).click();
  await expect(page.locator('[data-flash]')).toContainText('saved');
}

test.afterEach(async ({ page }) => {
  for (const kind of KINDS) await clearKind(page, kind);
});

test('custom wording previews live, saves, and is still there after a reload', async ({ page }, testInfo) => {
  const id = unique();
  const wording = {
    subject: `E2E subject ${id} for {{store_name}}`,
    heading: `E2E heading ${id}`,
    intro: `E2E intro ${id}: thanks for shopping with {{store_name}}.`,
    button: `E2E button ${id}`,
    footer: `E2E footer note ${id}`,
  };

  await page.goto(adminUrl(A, '/emails'));
  const form = section(page, 'order_confirmation');
  await form.getByLabel('Subject', { exact: true }).fill(wording.subject);
  await form.getByLabel('Heading', { exact: true }).fill(wording.heading);
  await form.getByLabel('Intro text', { exact: true }).fill(wording.intro);
  await form.getByLabel('Button label', { exact: true }).fill(wording.button);
  await form.getByLabel('Footer note', { exact: true }).fill(wording.footer);

  // The preview follows what is typed, and fills the merge tag with the store's name.
  const preview = form.getByRole('complementary');
  await expect(preview.locator('[data-preview="subject"]')).toHaveText(`E2E subject ${id} for ${A.name}`);
  await expect(preview.locator('[data-preview="heading"]')).toHaveText(wording.heading);
  await expect(preview.locator('[data-preview="intro"]')).toContainText(`thanks for shopping with ${A.name}.`);
  await expect(preview.locator('[data-preview="buttonLabel"]')).toHaveText(wording.button);
  await expect(preview.locator('[data-preview="footerNote"]')).toHaveText(wording.footer);
  await shot(page, testInfo, 'c6-email-wording-preview', { fullPage: true });

  await form.getByRole('button', { name: /^Save the/ }).click();
  await expect(page.locator('[data-flash]')).toHaveText('Order confirmation saved.');

  // Saved for real: a fresh load shows the same text in the fields and in the preview (rendered by the server).
  await page.goto(adminUrl(A, '/emails'));
  const again = section(page, 'order_confirmation');
  await expect(again.getByLabel('Subject', { exact: true })).toHaveValue(wording.subject);
  await expect(again.getByLabel('Heading', { exact: true })).toHaveValue(wording.heading);
  await expect(again.getByLabel('Button label', { exact: true })).toHaveValue(wording.button);
  await expect(again.getByRole('complementary').locator('[data-preview="subject"]')).toHaveText(`E2E subject ${id} for ${A.name}`);
  await expect(again.getByRole('complementary').locator('[data-preview="heading"]')).toHaveText(wording.heading);

  // One email's wording does not leak into another's.
  await expect(section(page, 'customer_sign_in').getByLabel('Heading', { exact: true })).not.toHaveValue(wording.heading);
});

test('the customer sign-in email can be reworded too, and a merge tag can be inserted by clicking it', async ({ page }) => {
  const id = unique();
  await page.goto(adminUrl(A, '/emails'));
  const form = section(page, 'customer_sign_in');
  const subject = form.getByLabel('Subject', { exact: true });
  await subject.fill('E2E sign in to ');
  await form.locator('[data-field-block="subject"] [data-tag="{{store_name}}"]').click();
  await expect(subject).toHaveValue('E2E sign in to {{store_name}}');
  await form.getByLabel('Heading', { exact: true }).fill(`E2E welcome back ${id}`);
  await form.getByRole('button', { name: /^Save the/ }).click();
  await expect(page.locator('[data-flash]')).toHaveText('Customer sign-in link saved.');
  await expect(section(page, 'customer_sign_in').getByRole('complementary').locator('[data-preview="subject"]')).toHaveText(`E2E sign in to ${A.name}`);
  await expect(section(page, 'customer_sign_in').getByRole('complementary').locator('[data-preview="heading"]')).toHaveText(`E2E welcome back ${id}`);
});

test('"Reset to default" puts one part back to the built-in text', async ({ page }) => {
  await page.goto(adminUrl(A, '/emails'));
  const form = section(page, 'order_confirmation');
  await form.getByLabel('Heading', { exact: true }).fill('E2E heading to be reset');
  await form.getByRole('button', { name: /^Save the/ }).click();
  await expect(page.locator('[data-flash]')).toHaveText('Order confirmation saved.');

  await section(page, 'order_confirmation').locator('[data-field-block="heading"]').getByRole('button', { name: 'Reset to default' }).click();
  await expect(page.locator('[data-flash]')).toContainText('back to the built-in text');
  await page.goto(adminUrl(A, '/emails'));
  await expect(section(page, 'order_confirmation').getByLabel('Heading', { exact: true })).toHaveValue('');
  // With nothing typed, the preview shows the built-in heading.
  await expect(section(page, 'order_confirmation').getByRole('complementary').locator('[data-preview="heading"]')).toHaveText('Thanks for your order');
});

test('a subject past the length limit is flagged and not posted', async ({ page }) => {
  await page.goto(adminUrl(A, '/emails'));
  const form = section(page, 'order_confirmation');
  await form.getByLabel('Subject', { exact: true }).fill('x'.repeat(200));
  await expect(form.locator('[data-error-for="subject"]')).toBeVisible();
  // Enter in a field submits the form (the first, hidden, submit button is Save).
  await form.getByLabel('Subject', { exact: true }).press('Enter');
  await expect(page.locator('[data-flash]')).toHaveCount(0);
});

test.skip('the reworded customer emails arrive with the custom wording (captured outbox)', async () => {
  // SKIPPED: a local run has no email provider and the dev capture holds admin sign-in links only, so no customer email
  // message exists to read. See the note at the top of this file.
});
