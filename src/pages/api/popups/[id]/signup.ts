import type { APIRoute } from 'astro';
import { tenantDb } from '../../../../features/tenant/context';
import { HONEYPOT_FIELD, processSignup } from '../../../../features/popups/signups';

export const prerender = false;

const HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store' };

/**
 * POST /api/popups/<pop_id>/signup: a newsletter popup's form (public; store-addressed like every storefront URL, so
 * `/s/<slug>/api/popups/...` in path mode). The decision (honeypot, per-address rate limit, email check, dedupe) is
 * processSignup(); this route only reads the form and the client address. Answers JSON for the popup's script.
 * Browsers send Origin on this fetch, so Astro's cross-origin guard (src/features/auth/formOrigin.ts) covers it.
 */
export const POST: APIRoute = async ({ request, params }) => {
  let form: FormData | null = null;
  try {
    form = await request.formData();
  } catch {
    // Not a form body: treated as an empty one, which fails the email check below.
  }
  const field = (name: string): string => {
    const value = form?.get(name);
    return typeof value === 'string' ? value : '';
  };

  const result = await processSignup(tenantDb(), {
    popupId: params.id ?? '',
    email: field('email'),
    honeypot: field(HONEYPOT_FIELD),
    ip: request.headers.get('cf-connecting-ip')?.trim() ?? '',
  });
  return new Response(JSON.stringify(result.body), { status: result.status, headers: HEADERS });
};
