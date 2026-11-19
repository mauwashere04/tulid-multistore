import type { APIRoute } from 'astro';
import { tenantDb } from '../../../../features/tenant/context';
import { buildSignupsExport } from '../../../../features/popups/signups';

export const prerender = false;

// GET /app/popups/<pop_id>/signups.csv: one newsletter popup's sign-ups, as a download. Only this store's popup and
// this store's rows (buildSignupsExport reads through tenantDb); another store's id is a 404.
export const GET: APIRoute = async ({ params }) => {
  const exported = await buildSignupsExport(tenantDb(), params.id ?? '');
  if (!exported) return new Response('Not found', { status: 404 });
  return new Response(exported.csv, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${exported.filename}"`,
      'cache-control': 'private, no-store',
    },
  });
};
