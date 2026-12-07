import type { APIRoute } from 'astro';

export const prerender = false;

/**
 * GET /api/domain-check on a store's own host. Proves the hostname reaches this Worker
 * and names that store. No auth. The platform host never resolves this path (404).
 */
export const GET: APIRoute = async ({ locals }) => {
  const slug = locals.tenant?.slug;
  if (!slug) {
    return new Response('Not found', {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
    });
  }
  return new Response(JSON.stringify({ storepier: true, store: slug }), {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
};
