import type { APIRoute } from 'astro';
import { tenantDb } from '../../../features/tenant/context';
import { can } from '../../../features/auth/roles';
import { createDraft, updatePage } from '../../../features/pages/db';

export const prerender = false;

const SLUGS = ['privacy', 'terms', 'refund-policy', 'shipping-policy'] as const;

/** Save one policy page. An empty body stays unpublished so the footer does not link it. */
export const POST: APIRoute = async ({ request, redirect, locals }) => {
  if (!locals.admin || !can(locals.admin.role, 'settings')) return new Response('Forbidden.', { status: 403 });
  const form = await request.formData();
  const slug = String(form.get('slug') ?? '');
  if (!(SLUGS as readonly string[]).includes(slug)) return redirect('/admin/policies?error=policy', 303);
  const title = String(form.get('title') ?? '').trim().slice(0, 120);
  const body = String(form.get('body') ?? '').trim().slice(0, 20000);
  if (!title) return redirect('/admin/policies?error=title', 303);
  const published = body && form.get('published') === 'on' ? 1 : 0;
  const existing = await tenantDb().prepare('SELECT id FROM pages WHERE slug = ?').bind(slug).first<{ id: number }>();
  const id = existing?.id ?? (await createDraft(tenantDb(), title, slug));
  await updatePage(tenantDb(), id, { title, slug, body_markdown: body, published, layout: 'standard' });
  return redirect('/admin/policies?notice=saved', 303);
};
