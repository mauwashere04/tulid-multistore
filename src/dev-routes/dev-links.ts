import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { capturedLinks } from '../features/auth/delivery';
import { escapeHtml } from '../features/auth/signinPages';
import { isLoopbackHost } from '../features/tenant/registry';

export const prerender = false;

// DEV-ONLY. Same guard as /api/dev-bench: BENCH_ENABLED=1 and a loopback / *.localhost host, else 404.
// HTML is newest first, one button each. JSON stays oldest first at ?format=json so tests can take the last item.
export const GET: APIRoute = ({ url, locals }) => {
  const flag = (env as unknown as Record<string, unknown>).BENCH_ENABLED;
  if (flag !== '1' || !isLoopbackHost(url.hostname)) return new Response('Not found', { status: 404 });
  const email = url.searchParams.get('email')?.toLowerCase();
  const kind = url.searchParams.get('kind');
  const slug = locals.platform ? (url.searchParams.get('slug') ?? '_platform') : locals.tenant?.slug;
  const links = capturedLinks().filter(
    (l) => l.slug === slug && (!email || l.email === email) && (!kind || l.kind === kind),
  );
  if (url.searchParams.get('format') === 'json') return Response.json({ links });
  const rows = [...links].reverse().map((link) => {
    const label = link.code ? `Code ${link.code}` : link.kind === 'invite' ? 'Open invite' : 'Open code page';
    return `<li><a class="auth-btn" href="${escapeHtml(link.url)}">${escapeHtml(label)}</a><p class="auth-fine">${escapeHtml(link.email)}</p></li>`;
  });
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign-in links</title><link rel="stylesheet" href="/auth.css"></head><body class="auth"><main class="auth-main"><p class="auth-brand">Storepier</p><h1 class="auth-h1">Sign-in links</h1><p class="auth-lead">Newest first. These exist only on this machine.</p><ul class="auth-list">${rows.join('') || '<li><p class="auth-lead">None yet.</p></li>'}</ul></main></body></html>`;
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
};
