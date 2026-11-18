import type { APIRoute } from 'astro';
import { platformAudit } from '../../features/platform/actions';
import { bumpPlatformVersion, clearOperatorSession } from '../../features/platform/platformAuth';
import { operatorPath } from '../../config/addressing';

export const prerender = false;

// POST /op/logout   clears this browser's session. With everywhere=1 it also ends every operator session.
// (The middleware has already required a valid operator session and a same-origin POST.)
export const POST: APIRoute = async ({ cookies, locals, redirect, request }) => {
  const operator = locals.platformAdmin ?? 'unknown';
  const form = await request.formData().catch(() => null);
  if (form?.get('everywhere') === '1') await bumpPlatformVersion();
  clearOperatorSession(cookies);
  await platformAudit(operator, 'logout', null, form?.get('everywhere') === '1' ? { everywhere: true } : undefined);
  return redirect(operatorPath('/login'), 303);
};
