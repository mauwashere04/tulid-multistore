import { tenantDb } from '../../../../features/tenant/context';
import type { APIRoute } from 'astro';
import { getConfig } from '../../../../config';
import { getPageByPublicId, deletePage } from '../../../../features/pages/db';
import { parsePageForm } from '../../../../features/pages/form';
import { uniquePageSlug } from '../../../../features/pages/slug';
import { savePageBody, saveWarning } from '../../../../features/pages/save';
import { parsePublicId } from '../../../../features/ids/publicId';
import { CACHE_TAG } from '../../../../features/cache/tags';
import { purgeCacheTags } from '../../../../features/cache/purge';
import { adminPath } from '../../../../config/addressing';
import { hasItemSeoFields, readItemSeoForm } from '../../../../features/seo/itemForm';
import { stashSeoDraft } from '../../../../features/seo/draft';
import { saveItemSeo } from '../../../../features/seo/store';

export const prerender = false;

// POST /app/api/pages/:id — save, or delete when `_action=delete`.
// :id is the page_ public ID; numeric row ids are not accepted.
export const POST: APIRoute = async ({ request, params, redirect, cookies }) => {
  const publicId = parsePublicId(params.id, 'page');
  const existing = publicId ? await getPageByPublicId(tenantDb(), publicId) : null;
  if (!existing) return new Response('Not found', { status: 404 });
  const id = existing.id;

  const form = await request.formData();

  if (String(form.get('_action')) === 'delete') {
    // Drops the page and its media associations. The files stay in the library.
    await deletePage(tenantDb(), id);
    await purgeCacheTags([CACHE_TAG.shell]);
    return redirect(adminPath('/pages'), 303);
  }

  const back = (query: string) => redirect(adminPath(`/pages/${publicId}/edit${query}`), 303);

  const parsed = parsePageForm(form);
  if ('error' in parsed) return back(`?error=${encodeURIComponent(parsed.error)}`);

  // "Search & sharing" fields, checked before ANY write (see the product route).
  const seo = hasItemSeoFields(form) ? await readItemSeoForm(tenantDb(), form) : null;
  if (seo && !seo.ok) {
    stashSeoDraft(cookies, seo.draft);
    return back(`?error=${encodeURIComponent('Nothing was saved. Fix the highlighted Search & sharing fields.')}`);
  }

  // Keep the slug stable on rename: the form pre-fills the current slug.
  const slugBase = parsed.data.slug || existing.slug || parsed.data.title;
  const slug = await uniquePageSlug(tenantDb(), slugBase, id);

  const result = await savePageBody(
    tenantDb(),
    existing,
    { ...parsed.data, slug },
    { baseUrl: getConfig().images.baseUrl },
  );

  if (seo?.ok && (await saveItemSeo(tenantDb(), 'page', id, seo.value)) === 'image') {
    return back(`?error=${encodeURIComponent('The share image is no longer in your media library. The rest was saved.')}`);
  }

  await purgeCacheTags([CACHE_TAG.shell]);
  const warning = saveWarning(result);
  return back(warning ? `?warning=${encodeURIComponent(warning)}` : '?saved=1');
};
