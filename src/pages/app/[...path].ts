import type { APIRoute } from 'astro';

/**
 * /app/...: the store admin (and /app/api/... for its API).
 *
 * This file only makes the public path a route. The first middleware (src/middleware.ts) maps it onto the page tree
 * (src/pages/admin and src/pages/api/admin) before any handler runs, so this handler is reached only if that mapping is ever bypassed, and then it
 * answers 404 rather than serving anything. The public layout is defined in src/config/addressing.ts.
 */
export const prerender = false;

export const ALL: APIRoute = () =>
  new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
