import type { APIRoute } from 'astro';
import { TURNSTILE_FIELD } from '../../../../features/auth/turnstile';
import { tenantDb } from '../../../../features/tenant/context';
import { getSecret } from '../../../../features/secrets/store';
import { HONEYPOT_FIELD, processSignup } from '../../../../features/popups/signups';
import { POPUP_BOT_CHECK, popupTurnstileOk } from '../../../../features/popups/turnstile';

export const prerender = false;

const HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store' };

/**
 * POST /api/popups/<pop_id>/signup: a newsletter popup's form (public; store-addressed like every storefront URL, so
 * `/s/<slug>/api/popups/...` in path mode). A filled honeypot still goes straight to processSignup's quiet success,
 * with no siteverify call and no database work. An empty honeypot is checked against Turnstile first when the store
 * has it on, and a refusal writes no rate-limit row and no signup. The rest of the decision (per-address rate limit,
 * email check, dedupe) is processSignup(). Answers JSON for the popup's script.
 * Browsers send Origin on this fetch, so Astro's cross-origin guard (src/features/auth/formOrigin.ts) covers it.
 */
export const POST: APIRoute = async ({ request, params, locals }) => {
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

  const ip = request.headers.get('cf-connecting-ip')?.trim() ?? '';
  if (
    field(HONEYPOT_FIELD).trim() === '' &&
    !(await popupTurnstileOk({
      enabled: locals.settings?.turnstileEnabled === true,
      secret: locals.settings?.turnstileEnabled ? await getSecret(tenantDb(), 'turnstile_secret_key') : null,
      token: field(TURNSTILE_FIELD),
      ip,
    }))
  ) {
    return new Response(JSON.stringify({ ok: false, error: POPUP_BOT_CHECK }), { status: 400, headers: HEADERS });
  }

  const result = await processSignup(tenantDb(), {
    popupId: params.id ?? '',
    email: field('email'),
    honeypot: field(HONEYPOT_FIELD),
    ip,
  });
  return new Response(JSON.stringify(result.body), { status: result.status, headers: HEADERS });
};
