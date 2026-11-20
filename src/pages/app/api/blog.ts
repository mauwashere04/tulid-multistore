import { tenantDb } from '../../../features/tenant/context';
import type { APIRoute } from 'astro';
import { createDraftPost, getPost } from '../../../features/blog/db';
import { MAX_TITLE } from '../../../features/blog/validation';
import { slugProblem, uniquePostSlug } from '../../../features/blog/slug';
import { adminPath } from '../../../config/addressing';

export const prerender = false;

// POST /app/api/blog — create an unpublished draft, then send the author to the editor. Two steps on purpose, as for
// pages: the editor needs a post id to attach media to.
export const POST: APIRoute = async ({ request, redirect }) => {
  const form = await request.formData();
  const fail = (message: string) => redirect(`${adminPath('/blog/new')}?error=${encodeURIComponent(message)}`, 303);

  const title = String(form.get('title') ?? '').trim();
  if (!title) return fail('Title is required.');
  if (title.length > MAX_TITLE) return fail(`Title must be ${MAX_TITLE} characters or fewer.`);

  const typedSlug = String(form.get('slug') ?? '').trim();
  const problem = slugProblem(typedSlug);
  if (problem) return fail(problem);

  const slug = await uniquePostSlug(tenantDb(), typedSlug || title);
  let id: number;
  try {
    id = await createDraftPost(tenantDb(), title, slug);
  } catch (error) {
    // Two requests took the same slug at once: the unique index caught it. Ask the author to try again.
    if (/UNIQUE/i.test(error instanceof Error ? error.message : String(error))) {
      return fail('Another post just took that address. Please try again.');
    }
    throw error;
  }
  const created = await getPost(tenantDb(), id);
  return redirect(adminPath(`/blog/${created?.public_id}/edit`), 303);
};
