import type { TenantDb } from '../tenant/tenantDb';
import { checkItemShareImage } from './store';
import { ITEM_SEO_FIELDS, parseItemSeo, type ItemSeo, type ItemSeoErrors } from './seo';
import type { SeoDraft } from './draft';

/**
 * The SEO block of a product, category or page form, read and checked by the API route BEFORE it writes anything.
 * A refused block comes back as a draft (what was typed, with its errors) for the route to stash and the edit page to
 * show inline. See features/seo/draft.ts.
 */

/** Does the posted form carry the SEO block at all? A post without it (another client) must not wipe saved values. */
export function hasItemSeoFields(form: FormData): boolean {
  return Object.values(ITEM_SEO_FIELDS).some((field) => form.has(field));
}

export type ItemSeoForm = { ok: true; value: ItemSeo } | { ok: false; draft: SeoDraft };

export async function readItemSeoForm(db: TenantDb, form: FormData): Promise<ItemSeoForm> {
  const input: Record<string, string> = {};
  for (const field of Object.values(ITEM_SEO_FIELDS)) {
    const value = form.get(field);
    input[field] = typeof value === 'string' ? value : '';
  }
  const parsed = parseItemSeo(input);
  const errors: ItemSeoErrors = parsed.ok ? {} : { ...parsed.errors };
  const values = parsed.ok
    ? {
        [ITEM_SEO_FIELDS.title]: parsed.value.metaTitle,
        [ITEM_SEO_FIELDS.description]: parsed.value.metaDescription,
        [ITEM_SEO_FIELDS.image]: parsed.value.shareImageKey,
      }
    : parsed.values;

  // The image must be an existing item of THIS store's library (tenantDb scopes the lookup).
  const image = values[ITEM_SEO_FIELDS.image];
  if (image && !errors.image) {
    const checked = await checkItemShareImage(db, image);
    if (checked.error) errors.image = checked.error;
  }

  if (Object.keys(errors).length > 0) return { ok: false, draft: { values, errors } };
  if (!parsed.ok) return { ok: false, draft: { values, errors } };
  return { ok: true, value: parsed.value };
}
