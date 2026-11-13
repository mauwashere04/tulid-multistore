import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { capturedEmails } from '../features/email/localStub';
import { capturedOwnerMail } from '../features/email/localMail';
import { isLoopbackHost } from '../features/tenant/registry';

export const prerender = false;

// DEV-ONLY. Owner "new order" messages captured instead of sent. Same guard as the other dev routes.
export const GET: APIRoute = ({ url }) => {
  const flag = (env as unknown as Record<string, unknown>).BENCH_ENABLED;
  if (flag !== '1' || !isLoopbackHost(url.hostname)) return new Response('Not found', { status: 404 });
  return Response.json({ messages: capturedEmails(), ownerNotices: capturedOwnerMail() });
};
