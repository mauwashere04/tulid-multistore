import type { APIRoute } from 'astro';
import { tenantDb } from '../../../features/tenant/context';
import { audit } from '../../../features/auth/audit';
import { parsePublicId } from '../../../features/ids/publicId';
import { purgeCacheTags } from '../../../features/cache/purge';
import { CACHE_TAG } from '../../../features/cache/tags';
import { reorderPopups } from '../../../features/popups/db';

export const prerender = false;

/**
 * POST /app/api/popups: save the priority order the owner dragged the list into. The body is a urlencoded form with
 * one `order` field per popup, first = highest priority (a form body, not JSON, so Astro's cross-origin form guard
 * applies to it like every other admin write). Ids this store does not have are ignored by reorderPopups.
 */
export const POST: APIRoute = async ({ request, locals }) => {
  const form = await request.formData();
  const order = form
    .getAll('order')
    .map((value) => parsePublicId(value, 'popup'))
    .filter((id): id is string => id !== null);

  const saved = await reorderPopups(tenantDb(), order);
  await audit(locals.admin, 'settings_changed', 'popup:reorder', undefined, request);
  await purgeCacheTags([CACHE_TAG.shell, CACHE_TAG.catalog]);
  return new Response(JSON.stringify({ ok: true, order: saved }), {
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store' },
  });
};
