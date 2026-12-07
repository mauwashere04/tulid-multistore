import type { APIRoute } from 'astro';
import { jobStatusBody, loadJob } from '../../../features/import/jobs';

export const prerender = false;

/** GET /op/tools/import-status?job=<id>. Operator session is required by the platform middleware. */
export const GET: APIRoute = async ({ url }) => {
  const id = url.searchParams.get('job') ?? '';
  const job = id ? await loadJob(id) : null;
  if (!job) {
    return new Response(JSON.stringify({ error: 'Not found' }), {
      status: 404,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store' },
    });
  }
  return new Response(JSON.stringify(jobStatusBody(job)), {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store' },
  });
};
