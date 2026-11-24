import type { APIRoute } from 'astro';
import type { KVNamespace } from '@cloudflare/workers-types';
import { env } from 'cloudflare:workers';
import { platformDb } from '../features/tenant/context';
import { isLoopbackHost } from '../features/tenant/registry';

export const prerender = false;

// DEV-ONLY test fixture for tools/platform-check.mjs. Same guard as the other /api/dev-* routes: BENCH_ENABLED=1
// (gitignored .dev.vars) AND a loopback / *.localhost host, else a plain 404. Served on the platform host only.
//   POST /api/dev-platform  action=reset   forget the mock provisioner's state, the job list, the platform audit
//                                          rows and the sign-in cooldowns, so a check run starts from a known state.
// Job state stays in PLATFORM_KV. The audit list is platform_audit in D1. No store database, no Cloudflare.
export const POST: APIRoute = async ({ request, url, locals }) => {
  const flag = (env as unknown as Record<string, unknown>).BENCH_ENABLED;
  if (flag !== '1' || !isLoopbackHost(url.hostname) || !locals.platform) return new Response('Not found', { status: 404 });
  const form = await request.formData();
  if (String(form.get('action') ?? '') !== 'reset') return new Response('Unknown action', { status: 400 });

  const kv = (env as unknown as { PLATFORM_KV: KVNamespace }).PLATFORM_KV;
  const ids = ((await kv.get('jobs:index', 'json')) as string[] | null) ?? [];
  const operators = String((env as unknown as { PLATFORM_ADMINS?: string }).PLATFORM_ADMINS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  await Promise.all([
    ...ids.map((id) => kv.delete(`job:${id}`)),
    kv.delete('jobs:index'),
    kv.delete('mock:state'),
    ...operators.map((e) => kv.delete(`plcool:${e}`)),
  ]);
  await platformDb().prepare('DELETE FROM platform_audit').run();
  return Response.json({ ok: true, jobsCleared: ids.length });
};
