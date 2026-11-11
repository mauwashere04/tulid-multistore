import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { cronRuns, dbCalls, isLoopbackHost, legacy } from '../../features/tenant/registry';

export const prerender = false;

// DEV-ONLY (tulid M0/M1): counters for tools/isolation-check.mjs. Same guard as /api/dev-bench: answers only when
// BENCH_ENABLED=1 (gitignored .dev.vars) AND the host is loopback or *.localhost; otherwise a plain 404.
//   GET /api/dev-tenants -> { tenant, dbCalls: { alpha: n, beta: n }, cronRuns: { alpha: n, beta: n },
//                             legacy: { reads, trapInstalled, trapError } }
// `legacy.reads` counts reads of the removed shared env.DB binding; it must stay 0.
export const GET: APIRoute = ({ url, locals }) => {
  const flag = (env as unknown as Record<string, unknown>).BENCH_ENABLED;
  if (flag !== '1' || !isLoopbackHost(url.hostname)) return new Response('Not found', { status: 404 });
  return Response.json({ tenant: locals.tenant?.slug ?? null, dbCalls, cronRuns, legacy });
};

// POST (action=reset-legacy) zeroes the legacy read counter, so a check run starts from a known baseline even after
// the negative control of a previous run fired the trap on purpose.
export const POST: APIRoute = async ({ url, request }) => {
  const flag = (env as unknown as Record<string, unknown>).BENCH_ENABLED;
  if (flag !== '1' || !isLoopbackHost(url.hostname)) return new Response('Not found', { status: 404 });
  const form = await request.formData();
  if (form.get('action') !== 'reset-legacy') return new Response('Unknown action', { status: 400 });
  legacy.reads = 0;
  return Response.json({ ok: true, legacy });
};
