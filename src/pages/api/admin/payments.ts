import type { APIRoute } from 'astro';
import { tenantDb } from '../../../features/tenant/context';
import { can } from '../../../features/auth/roles';
import { getPendingByPublicId, pendingToPaidOrder } from '../../../features/payments/lightning/pending';
import { getOrderByProviderSessionId } from '../../../features/orders/db';
import { recordPaidWebhookOrder } from '../../../features/orders/recordWebhook';
import { getStoreSettings } from '../../../features/settings/db';

export const prerender = false;

/** Approve one manual transfer. A second approve does not create a second order. */
export const POST: APIRoute = async ({ request, redirect, locals }) => {
  if (!locals.admin || !can(locals.admin.role, 'verify')) return new Response('Forbidden.', { status: 403 });
  const form = await request.formData();
  const publicId = String(form.get('public_id') ?? '');
  const pending = await getPendingByPublicId(tenantDb(), publicId);
  if (!pending || (pending.backend !== 'gcash' && pending.backend !== 'bank')) {
    return redirect('/admin/payments?error=missing', 303);
  }
  const receipt = await tenantDb()
    .prepare('SELECT receipt_key FROM pending_payments WHERE public_id = ?1')
    .bind(publicId)
    .first<{ receipt_key: string | null }>();
  if (!receipt?.receipt_key) return redirect('/admin/payments?error=receipt', 303);

  const existing = await getOrderByProviderSessionId(tenantDb(), pending.payment_hash);
  if (existing || pending.status === 'settled') return redirect('/admin/payments?notice=already', 303);

  const settings = await getStoreSettings(tenantDb());
  const order = pendingToPaidOrder(pending);
  if (pending.reservation_id) order.publicId = pending.reservation_id;
  await recordPaidWebhookOrder(
    { type: `${pending.backend}.approved`, order: { ...order, paymentMethod: pending.backend } },
    new URL(request.url).origin,
    pending.backend,
    settings,
  );
  return redirect(`/admin/orders?notice=paid`, 303);
};
