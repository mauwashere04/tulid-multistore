import { tenantDb } from '../../../features/tenant/context';
import type { APIRoute } from 'astro';
import { createDraft, getPage } from '../../../features/pages/db';
import { uniquePageSlug } from '../../../features/pages/slug';
import { adminPath } from '../../../config/addressing';

export const prerender = false;

// POST /app/api/pages — create an unpublished draft, then send the author to
// the editor. Two steps on purpose: attaching media needs a page id, so the
// editor only opens once the row exists.
export const POST: APIRoute = async ({ request, redirect }) => {
  const form = await request.formData();
  const title = String(form.get('title') ?? '').trim();
  if (!title) {
    return redirect(`${adminPath('/pages/new')}?error=${encodeURIComponent('Title is required.')}`, 303);
  }

  const slugBase = String(form.get('slug') ?? '').trim() || title;
  const slug = await uniquePageSlug(tenantDb(), slugBase);
  // The editor URL uses the page_ public ID — one read-back after the insert.
  const id = await createDraft(tenantDb(), title, slug);
  const created = await getPage(tenantDb(), id);
  return redirect(adminPath(`/pages/${created?.public_id}/edit`), 303);
};
