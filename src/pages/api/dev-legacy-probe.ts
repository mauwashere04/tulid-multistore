import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { isLoopbackHost, legacy, probeLegacyDb } from '../../features/tenant/registry';

export const prerender = false;

// DEV-ONLY negative control for the legacy-DB trap (tools/isolation-check.mjs). It reads env.DB on purpose; the
// trap must fire (count it and throw). If this route ever answers `threw: false`, the trap is not protecting anything.
// Same guard as /api/dev-bench: BENCH_ENABLED=1 (gitignored .dev.vars) AND a loopback / *.localhost host, else 404.
export const POST: APIRoute = ({ url }) => {
  const flag = (env as unknown as Record<string, unknown>).BENCH_ENABLED;
  if (flag !== '1' || !isLoopbackHost(url.hostname)) return new Response('Not found', { status: 404 });
  return Response.json({ ...probeLegacyDb(env), trapInstalled: legacy.trapInstalled, trapError: legacy.trapError });
};
