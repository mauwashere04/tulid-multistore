import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { adminPath, getBaseOrigin } from '../../../config/addressing';
import { audit } from '../../../features/auth/audit';
import { can } from '../../../features/auth/roles';
import { loadSelfServeStatus } from '../../../features/domains/policy';
import { connectSelfServe, makeOwnedPrimary, refreshOwnedDomain, removeOwnedDomain } from '../../../features/domains/owner';
import { platformDb } from '../../../features/tenant/context';

export const prerender = false;

// POST /app/api/domains — connect, refresh, remove or make primary, then return to the domain page.
export const POST: APIRoute = async ({ request, redirect, locals }) => {
  if (!can(locals.admin?.role, 'owner-admin')) {
    return new Response('Forbidden', { status: 403 });
  }
  const actor = locals.admin!;
  const tenantId = locals.tenant?.id;
  if (!tenantId) return new Response('Not found', { status: 404 });
  const form = await request.formData();
  const action = String(form.get('action') ?? '');
  const hostname = String(form.get('hostname') ?? '');
  const gate = await loadSelfServeStatus(tenantId);
  const back = (message: string, ok = false) =>
    redirect(`${adminPath('/settings/domain')}?${ok ? 'notice' : 'error'}=${encodeURIComponent(message)}`, 303);

  if (!gate.available) {
    if (action === 'connect') await audit(actor, 'domain_connected', hostname || null, { refused: true }, request);
    return back(gate.reason);
  }

  const platform = platformDb();
  const shared = {
    platform,
    tenantId,
    hostname,
    actor,
    env,
    fetchFn: fetch,
    request,
  };
  let result: { error?: string; notice?: string } = { error: 'Unknown action.' };
  if (action === 'connect') {
    result = await connectSelfServe({
      ...shared,
      raw: hostname,
      platformOn: gate.platformOn,
      storeAllowed: gate.storeAllowed,
    });
  } else if (action === 'refresh') {
    if (!gate.available) return back(gate.reason);
    result = await refreshOwnedDomain({ ...shared, patch: true });
  } else if (action === 'remove') {
    result = await removeOwnedDomain({ ...shared, platformOrigin: getBaseOrigin() || new URL(request.url).origin });
  } else if (action === 'make_primary') {
    result = await makeOwnedPrimary({ platform, tenantId, hostname, actor, request });
  }
  if (result.error) return back(result.error);
  return back(result.notice ?? 'Saved.', true);
};
