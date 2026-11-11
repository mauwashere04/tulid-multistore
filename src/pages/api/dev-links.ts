import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { capturedLinks } from '../../features/auth/delivery';
import { isLoopbackHost } from '../../features/tenant/registry';

export const prerender = false;

// DEV-ONLY (tulid M1): the sign-in and invite links "sent" in local development, newest last.
// Same guard as /api/dev-bench: BENCH_ENABLED=1 (gitignored .dev.vars) AND a loopback / *.localhost host, else 404.
//   GET /api/dev-links?email=a@b.c&kind=login|invite   (both filters optional; only this store's links)
//   On the platform host also: &slug=<store> for the owner invites the dashboard issued for that store.
export const GET: APIRoute = ({ url, locals }) => {
  const flag = (env as unknown as Record<string, unknown>).BENCH_ENABLED;
  if (flag !== '1' || !isLoopbackHost(url.hostname)) return new Response('Not found', { status: 404 });
  const email = url.searchParams.get('email')?.toLowerCase();
  const kind = url.searchParams.get('kind');
  // On a store host: that store's links. On the platform host: operator sign-in links ('_platform') and, with
  // ?slug=, the owner invites the dashboard issued for that store.
  const slug = locals.platform ? (url.searchParams.get('slug') ?? '_platform') : locals.tenant?.slug;
  const links = capturedLinks().filter(
    (l) => l.slug === slug && (!email || l.email === email) && (!kind || l.kind === kind),
  );
  return Response.json({ links });
};
