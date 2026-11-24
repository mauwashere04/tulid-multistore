import type { APIRoute } from 'astro';
import { can } from '../../../features/auth/roles';
import { siteTypeSwitchResult } from '../../../features/settings/siteType';

export const prerender = false;

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store' },
  });

/** Same-origin rule for a JSON body. Form posts are already checked in middleware. */
function jsonOriginForbidden(request: Request, url: URL): boolean {
  const origin = request.headers.get('origin');
  if ((origin === null || origin === 'null') && request.headers.get('sec-fetch-site') === 'same-origin') return false;
  return origin !== url.origin;
}

// POST /app/api/site-type — owner/platform only. The flip is refused until Business admin exists.
export const POST: APIRoute = async ({ request, locals, url }) => {
  const admin = locals.admin;
  if (!admin || !can(admin.role, 'settings')) return json({ ok: false, error: 'Forbidden.' }, 403);
  if (jsonOriginForbidden(request, url)) return json({ ok: false, error: 'Forbidden.' }, 403);

  let targetType: unknown;
  try {
    const body = await request.json();
    targetType = body && typeof body === 'object' && 'targetType' in body ? body.targetType : undefined;
  } catch {
    targetType = undefined;
  }

  const result = siteTypeSwitchResult(targetType);
  if (result.status === 400) return json({ ok: false, error: result.error }, 400);
  return json({ ok: false, code: result.code, error: result.error }, 501);
};
