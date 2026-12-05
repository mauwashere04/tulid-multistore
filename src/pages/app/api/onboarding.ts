import type { APIRoute } from 'astro';
import { adminPath } from '../../../config/addressing';
import { can } from '../../../features/auth/roles';
import { applyGuideAction } from '../../../features/onboarding/state';
import { tenantDb } from '../../../features/tenant/context';

export const prerender = false;

// POST /app/api/onboarding — hide, restore, skip, or mark a setup step, then return home.
export const POST: APIRoute = async ({ request, redirect, locals }) => {
  if (!can(locals.admin?.role, 'owner-admin')) {
    return new Response('Forbidden', { status: 403 });
  }
  const form = await request.formData();
  const action = String(form.get('_action') ?? '');
  const step = String(form.get('step') ?? '');
  const saved = await applyGuideAction(tenantDb(), action, step);
  if (!saved) return new Response('Bad request', { status: 400 });
  return redirect(`${adminPath('/')}#setup-guide`, 303);
};
