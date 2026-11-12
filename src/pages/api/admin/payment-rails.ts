import type { APIRoute } from 'astro';
import { tenantDb } from '../../../features/tenant/context';
import { can } from '../../../features/auth/roles';
import { setSetting } from '../../../features/settings/db';
import { TEST_PAYMENT_RAILS } from '../../../features/payments/testRails';
import { liveKeyError } from '../../../features/payments/paymongo';

export const prerender = false;

/** Which test-mode rails this store offers. The secret is stored and never sent back. */
export const POST: APIRoute = async ({ request, redirect, locals }) => {
  if (!locals.admin || !can(locals.admin.role, 'settings')) return new Response('Forbidden.', { status: 403 });
  const form = await request.formData();
  const rails = TEST_PAYMENT_RAILS.filter((rail) => form.get(rail) === 'on');
  await setSetting(tenantDb(), 'enabled_payment_rails', rails.join(','));
  await setSetting(tenantDb(), 'payment_test_mode', form.get('payment_test_mode') === 'on' ? '1' : null);
  const secret = String(form.get('test_payment_secret') ?? '').trim();
  if (secret) {
    if (liveKeyError(secret)) return redirect('/admin/payments?error=live-key', 303);
    if (secret.length < 8 || secret.length > 200) return redirect('/admin/payments?error=secret', 303);
    await setSetting(tenantDb(), 'test_payment_secret', secret);
  }
  return redirect('/admin/payments?notice=saved', 303);
};
