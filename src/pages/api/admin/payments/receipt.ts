import type { APIRoute } from 'astro';
import { currentTenant, tenantDb } from '../../../../features/tenant/context';
import { getStoreSettings } from '../../../../features/settings/db';
import { getStorage } from '../../../../features/storage';
import { validateUpload } from '../../../../features/media/upload';
import { approveReceipt, submitReceipt } from '../../../../features/payments/railEvents';
import { isManualRail } from '../../../../features/payments/rails';

export const prerender = false;

const EVENT = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * POST /api/admin/payments/receipt
 * Manual GCash or bank transfer. `_action=submit` stores a receipt image as pending_review.
 * `_action=approve` pays that receipt once. A second approve does not pay again.
 */
export const POST: APIRoute = async ({ request }) => {
  const form = await request.formData();
  const action = String(form.get('_action') ?? '');
  const rail = String(form.get('rail') ?? '');
  const eventId = String(form.get('event_id') ?? '');
  if (!isManualRail(rail) || !EVENT.test(eventId)) return new Response('Bad receipt', { status: 400 });
  const settings = await getStoreSettings(tenantDb());
  if (!settings.enabledRails.includes(rail)) return new Response('Rail is off for this store', { status: 404 });
  const db = tenantDb();

  if (action === 'approve') {
    const paid = await approveReceipt(db, rail, eventId);
    return Response.json({ paid, duplicate: !paid });
  }
  if (action !== 'submit') return new Response('Unknown action', { status: 400 });

  const amount = Number(form.get('amount_cents') ?? '');
  if (!Number.isInteger(amount) || amount < 0) return new Response('Bad amount', { status: 400 });
  const file = form.get('receipt');
  if (!(file instanceof File) || file.size === 0) return new Response('Receipt file is required', { status: 400 });
  const problem = validateUpload(file);
  if (problem) return new Response(problem, { status: 400 });
  const ext = file.type === 'image/png' ? 'png' : file.type === 'image/jpeg' ? 'jpg' : file.type === 'image/webp' ? 'webp' : 'gif';
  const key = `receipts/${eventId}.${ext}`;
  await getStorage().put(key, await file.arrayBuffer(), file.type);
  const created = await submitReceipt(db, rail, eventId, amount, currentTenant().currency, key);
  return Response.json({ pending: created, duplicate: !created });
};
