import type { TenantDb } from '../tenant/tenantDb';
import { CONTENT_FIELDS, parseCategoryContent, type CategoryContent } from './content';
import type { CategoryContentDraft } from './contentDraft';
import { checkCategoryImage } from './contentStore';

/**
 * The "Image and description" block of the category form, read and checked by the API route BEFORE it writes anything.
 * A refused block comes back as a draft (what was typed, with its errors) for the route to stash and the edit page to show
 * inline. See contentDraft.ts.
 */

/** Does the posted form carry this block at all? A post without it (another client) must not wipe saved values. */
export function hasCategoryContentFields(form: FormData): boolean {
  return form.has(CONTENT_FIELDS.image) || form.has(CONTENT_FIELDS.alt) || form.has(CONTENT_FIELDS.description);
}

export type CategoryContentForm = { ok: true; value: CategoryContent; draft: CategoryContentDraft } | { ok: false; draft: CategoryContentDraft };

export async function readCategoryContentForm(db: TenantDb, form: FormData): Promise<CategoryContentForm> {
  const field = (name: string): string => {
    const value = form.get(name);
    return typeof value === 'string' ? value : '';
  };
  const parsed = parseCategoryContent({
    image: field(CONTENT_FIELDS.image),
    alt: field(CONTENT_FIELDS.alt),
    description: field(CONTENT_FIELDS.description),
    // A checkbox: present when ticked, absent when not.
    showBanner: form.has(CONTENT_FIELDS.banner) ? field(CONTENT_FIELDS.banner) || 'on' : null,
  });
  const errors = parsed.ok ? {} : { ...parsed.errors };

  // The image must be an existing item of THIS store's library (tenantDb scopes the lookup).
  if (parsed.values.image && !errors.image) {
    const checked = await checkCategoryImage(db, parsed.values.image);
    if (checked.error) errors.image = checked.error;
  }

  const draft: CategoryContentDraft = { values: parsed.values, errors };
  if (Object.keys(errors).length > 0 || !parsed.ok) return { ok: false, draft };
  return { ok: true, value: parsed.value, draft };
}
