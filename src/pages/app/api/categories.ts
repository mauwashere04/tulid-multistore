import { tenantDb } from '../../../features/tenant/context';
import type { APIRoute } from 'astro';
import { createCategory, getCategoryByPublicId } from '../../../features/categories/db';
import { parseCategoryForm } from '../../../features/categories/form';
import { uniqueCategorySlug } from '../../../features/categories/slug';
import { CACHE_TAG } from '../../../features/cache/tags';
import { purgeCacheTags } from '../../../features/cache/purge';
import { adminPath } from '../../../config/addressing';
import { hasCategoryContentFields, readCategoryContentForm } from '../../../features/categories/contentForm';
import { stashCategoryDraft } from '../../../features/categories/contentDraft';
import { saveCategoryContent } from '../../../features/categories/contentStore';

export const prerender = false;

const fail = (msg: string) => adminPath(`/categories/new?error=${encodeURIComponent(msg)}`);

// POST /app/api/categories — create a category, then redirect to the list.
export const POST: APIRoute = async ({ request, redirect, cookies }) => {
  const form = await request.formData();
  const parsed = parseCategoryForm(form);
  if ('error' in parsed) return redirect(fail(parsed.error), 303);

  // The "Image & description" fields are checked before anything is written, as on edit: a refused create saves nothing
  // and the form comes back as typed, with the errors on the fields.
  const content = hasCategoryContentFields(form) ? await readCategoryContentForm(tenantDb(), form) : null;
  if (content && !content.ok) {
    stashCategoryDraft(cookies, content.draft);
    return redirect(fail('Nothing was saved. Fix the highlighted Image & description fields.'), 303);
  }

  // The parent selector submits a cat_ public ID; resolve it to the row id here
  // at the boundary — relationship writes stay integer internally.
  let parentId: number | null = null;
  if (parsed.data.parentPublicId) {
    const parent = await getCategoryByPublicId(tenantDb(), parsed.data.parentPublicId);
    if (!parent) return redirect(fail('That parent category no longer exists.'), 303);
    parentId = parent.id;
  }

  const slug = await uniqueCategorySlug(tenantDb(), parsed.data.slugInput || parsed.data.name);
  const id = await createCategory(tenantDb(), {
    name: parsed.data.name,
    slug,
    parent_id: parentId,
  });
  // The guarded write re-checks the image against the library in the same statement as the update.
  const imageGone = content?.ok ? (await saveCategoryContent(tenantDb(), id, content.value)) === 'image' : false;
  await purgeCacheTags([CACHE_TAG.catalog]);
  if (imageGone) {
    return redirect(adminPath(`/categories?error=${encodeURIComponent('The category was created, but its image is no longer in your media library.')}`), 303);
  }
  return redirect(adminPath('/categories?saved=created'), 303);
};
