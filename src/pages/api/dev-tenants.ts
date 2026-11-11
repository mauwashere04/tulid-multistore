import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { cronRuns, dbCalls, isLoopbackHost } from '../../features/tenant/registry';

export const prerender = false;

// DEV-ONLY (tulid M0 spike): counters for tools/isolation-check.mjs. Same guard as /api/dev-bench: answers only
// when BENCH_ENABLED=1 (gitignored .dev.vars) AND the host is loopback or *.localhost; otherwise a plain 404.
//   GET /api/dev-tenants  ->  { tenant, dbCalls: { alpha: n, beta: n }, cronRuns: { alpha: n, beta: n } }
export const GET: APIRoute = ({ url, locals }) => {
  const flag = (env as unknown as Record<string, unknown>).BENCH_ENABLED;
  if (flag !== '1' || !isLoopbackHost(url.hostname)) return new Response('Not found', { status: 404 });
  return Response.json({ tenant: locals.tenant?.slug ?? null, dbCalls, cronRuns });
};
