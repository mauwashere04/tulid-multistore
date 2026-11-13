import type { APIRoute } from 'astro';
import { tenantDb } from '../../../../features/tenant/context';
import { isAccessToken } from '../../../../features/ids/token';
import { resolveAccessToken } from '../../../../features/orders/guestAccess';
import { getOrderByPublicId } from '../../../../features/orders/db';
import { getStoreSettings } from '../../../../features/settings/db';
import { PROOF_MAX_BYTES, PROOF_TYPES } from '../../../../features/payments/transfer';
import { getStorage } from '../../../../features/storage';
import { deliverTransferStore } from '../../../../features/email/transferNotice';
import { formatPrice } from '../../../../config';

export const prerender = false;

/** POST proof or a reference for a pending bank-transfer order. The file stays in private storage. */
export const POST: APIRoute = async ({ params, request, redirect }) => {
  const token = params.token ?? '';
  if (!isAccessToken(token)) return new Response('Not found', { status: 404 });
  const access = await resolveAccessToken(tenantDb(), token);
  const order = access ? await getOrderByPublicId(tenantDb(), access.order_public_id) : null;
  const back = `/order/${token}`;
  if (!order || order.payment_method !== 'transfer' || order.status !== 'pending') return redirect(back, 303);
  const form = await request.formData();
  const reference = String(form.get('transfer_reference') ?? '').trim().slice(0, 80);
  const file = form.get('proof');
  let proofKey = order.transfer_proof_key ?? '';
  if (file instanceof File && file.size > 0) {
    if (!PROOF_TYPES.has(file.type) || file.size > PROOF_MAX_BYTES) return redirect(`${back}?error=proof`, 303);
    proofKey = `transfer-proof/${order.public_id}/${Date.now()}`;
    await getStorage().put(proofKey, await file.arrayBuffer(), file.type, { cacheControl: 'private, no-store' });
  }
  const nextRef = reference || order.transfer_reference || '';
  if (!nextRef && !proofKey) return redirect(back, 303);
  await tenantDb()
    .prepare("UPDATE orders SET transfer_reference = ?, transfer_proof_key = ?, transfer_review = 'awaiting' WHERE id = ?")
    .bind(nextRef, proofKey, order.id)
    .run();
  const settings = await getStoreSettings(tenantDb());
  const owner = settings.emailNotifyTo || settings.emailFrom || '';
  await deliverTransferStore({
    settings,
    to: owner,
    orderNumber: order.public_id ?? String(order.id),
    total: formatPrice(order.amount_total_cents, order.currency),
    email: order.email ?? '',
    reference: nextRef,
    proofUrl: `${new URL(request.url).origin}/admin/orders/${order.public_id}`,
  });
  return redirect(`${back}?notice=received`, 303);
};
