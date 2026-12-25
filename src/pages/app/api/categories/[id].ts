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
import { ITEM_SEO_FIELDS } from '../../../../features/seo/seo';
import { hasCategoryContentFields, readCategoryContentForm } from '../../../../features/categories/contentForm';
import { stashCategoryDraft } from '../../../../features/categories/contentDraft';
import { saveCategoryContent } from '../../../../features/categories/contentStore';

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
    return redirect(adminPath('/categories?saved=deleted'), 303);
  }

  const fail = (msg: string) =>
    redirect(adminPath(`/categories/${publicId}/edit?error=${encodeURIComponent(msg)}`), 303);

  const parsed = parseCategoryForm(form);
  if ('error' in parsed) return fail(parsed.error);

  // "Image & description" and "Search & sharing" fields, both checked before ANY write (see the product route). When
  // either is refused, nothing is saved and BOTH blocks come back as typed, the refused one with its errors.
  const content = hasCategoryContentFields(form) ? await readCategoryContentForm(tenantDb(), form) : null;
  const seo = hasItemSeoFields(form) ? await readItemSeoForm(tenantDb(), form) : null;
  if ((content && !content.ok) || (seo && !seo.ok)) {
    if (content) stashCategoryDraft(cookies, content.draft);
    if (seo) {
      stashSeoDraft(
        cookies,
        seo.ok
          ? {
              values: {
                [ITEM_SEO_FIELDS.title]: seo.value.metaTitle,
                [ITEM_SEO_FIELDS.description]: seo.value.metaDescription,
                [ITEM_SEO_FIELDS.image]: seo.value.shareImageKey,
              },
              errors: {},
            }
          : seo.draft,
      );
    }
    const refused = [
      content && !content.ok ? 'Image & description' : null,
      seo && !seo.ok ? 'Search & sharing' : null,
    ].filter(Boolean);
    return fail(`Nothing was saved. Fix the highlighted ${refused.join(' and ')} fields.`);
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
  // Each guarded write re-checks its image against the library in the same statement as the update.
  const gone: string[] = [];
  if (content?.ok && (await saveCategoryContent(tenantDb(), id, content.value)) === 'image') gone.push('category image');
  if (seo?.ok && (await saveItemSeo(tenantDb(), 'category', id, seo.value)) === 'image') gone.push('share image');
  await purgeCacheTags([CACHE_TAG.catalog]);
  if (gone.length > 0) {
    return fail(`The ${gone.join(' and ')} ${gone.length > 1 ? 'are' : 'is'} no longer in your media library. The rest was saved.`);
  }
  return redirect(adminPath('/categories?saved=updated'), 303);
};
