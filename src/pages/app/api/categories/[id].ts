import { tenantDb } from '../../../../features/tenant/context';
import type { APIRoute } from 'astro';
import {
  updateCategory,
  deleteCategory,
  descendantIds,
  getCategoryByPublicId,
} from '../../../../features/categories/db';
import { parseCategoryForm } from '../../../../features/categories/form';
import { uniqueCategorySlug } from '../../../../features/categories/slug';
import { parsePublicId } from '../../../../features/ids/publicId';
import { CACHE_TAG } from '../../../../features/cache/tags';
import { purgeCacheTags } from '../../../../features/cache/purge';
import { adminPath } from '../../../../config/addressing';
import { hasItemSeoFields, readItemSeoForm } from '../../../../features/seo/itemForm';
import { stashSeoDraft } from '../../../../features/seo/draft';
import { saveItemSeo } from '../../../../features/seo/store';

export const prerender = false;

// POST /app/api/categories/:id — update, or delete when `_action=delete`.
// :id is the cat_ public ID; numeric row ids are not accepted.
export const POST: APIRoute = async ({ request, params, redirect, cookies }) => {
  const publicId = parsePublicId(params.id, 'category');
  const category = publicId ? await getCategoryByPublicId(tenantDb(), publicId) : null;
  if (!category) return new Response('Not found', { status: 404 });
  const id = category.id;

  const form = await request.formData();

  if (String(form.get('_action')) === 'delete') {
    await deleteCategory(tenantDb(), id);
    await purgeCacheTags([CACHE_TAG.catalog]);
    return redirect(adminPath('/categories'), 303);
  }

  const fail = (msg: string) =>
    redirect(adminPath(`/categories/${publicId}/edit?error=${encodeURIComponent(msg)}`), 303);

  const parsed = parseCategoryForm(form);
  if ('error' in parsed) return fail(parsed.error);

  // "Search & sharing" fields, checked before ANY write (see the product route).
  const seo = hasItemSeoFields(form) ? await readItemSeoForm(tenantDb(), form) : null;
  if (seo && !seo.ok) {
    stashSeoDraft(cookies, seo.draft);
    return fail('Nothing was saved. Fix the highlighted Search & sharing fields.');
  }

  // The parent selector submits a cat_ public ID; resolve it once, here.
  let parentId: number | null = null;
  if (parsed.data.parentPublicId) {
    const parent = await getCategoryByPublicId(tenantDb(), parsed.data.parentPublicId);
    if (!parent) return fail('That parent category no longer exists.');
    parentId = parent.id;
  }

  // Cycle guard: a category can't be its own ancestor.
  if (parentId != null) {
    const blocked = new Set(await descendantIds(tenantDb(), id));
    if (blocked.has(parentId)) {
      return fail('A category cannot be moved under itself or one of its sub-categories.');
    }
  }

  const slug = await uniqueCategorySlug(tenantDb(), parsed.data.slugInput || parsed.data.name, id);
  await updateCategory(tenantDb(), id, {
    name: parsed.data.name,
    slug,
    parent_id: parentId,
  });
  if (seo?.ok && (await saveItemSeo(tenantDb(), 'category', id, seo.value)) === 'image') {
    return fail('The share image is no longer in your media library. The rest was saved.');
  }
  await purgeCacheTags([CACHE_TAG.catalog]);
  return redirect(adminPath('/categories'), 303);
};
