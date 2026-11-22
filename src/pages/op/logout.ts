import type { APIRoute } from 'astro';
import { authResponse } from '../../features/auth/flow';
import { platformAudit } from '../../features/platform/actions';
import { deleteOtherSessions } from '../../features/auth/store';

export const prerender = false;

export const GET: APIRoute = (context) => authResponse('operator', 'logout', context);

// POST /op/logout clears this browser's session. everywhere=1 also ends every operator session for this email.
export const POST: APIRoute = async (context) => {
  const operator = context.locals.platformAdmin ?? 'unknown';
  const form = await context.request.clone().formData().catch(() => null);
  if (form?.get('everywhere') === '1' && operator !== 'unknown') {
    await deleteOtherSessions('operator', operator, null);
  }
  await platformAudit(operator, 'logout', null, form?.get('everywhere') === '1' ? { everywhere: true } : undefined);
  return authResponse('operator', 'logout', context);
};
