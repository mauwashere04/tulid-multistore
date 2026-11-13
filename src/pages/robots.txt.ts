import { canonicalOrigin } from '../features/tenant/context';
import type { APIRoute } from 'astro';
import { publicOrigin } from '../features/http/origin';

export const prerender = false;

export const GET: APIRoute = ({ url }) => {
  const origin = publicOrigin(url.origin, canonicalOrigin());
  const body = `User-agent: *
Allow: /
Disallow: /admin
Disallow: /api/
Sitemap: ${origin}/sitemap.xml
`;
  return new Response(body, {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
};
