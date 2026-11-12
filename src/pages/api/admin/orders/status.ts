import type { APIRoute } from 'astro';
import { tenantDb } from '../../../../features/tenant/context';
import { getEmailProvider } from '../../../../features/email';
import { getStoreSettings } from '../../../../features/settings/db';
import { nextOrderStatus } from '../../../../features/orders/supplierExport';

export const prerender = false;

/**
 * POST /api/admin/orders/status  id, _action=pay
 * Moves a created (pending) order to paid and, when an owner address is set, captures an owner notice
 * on the local email stub. A second pay does not send another notice.
 */
export const POST: APIRoute = async ({ request }) => {
  const form = await request.formData();
  if (String(form.get('_action') ?? '') !== 'pay') return new Response('Unknown action', { status: 400 });
  const id = Number(form.get('id'));
  if (!Number.isInteger(id) || id <= 0) return new Response('Bad id', { status: 400 });
  const db = tenantDb();
  const row = await db
    .prepare('SELECT id, status, email, public_id, amount_total_cents, currency FROM orders WHERE id = ?1')
    .bind(id)
    .first<{ id: number; status: string; email: string | null; public_id: string | null; amount_total_cents: number; currency: string }>();
  if (!row) return new Response('Not found', { status: 404 });
  if (nextOrderStatus(row.status, 'pay') !== 'paid') return Response.json({ status: row.status, duplicate: true });
  const result = await db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?1 AND status = 'pending'").bind(id).run();
  if ((result.meta?.changes ?? 0) === 0) return Response.json({ status: row.status, duplicate: true });

  const settings = await getStoreSettings(db);
  let emailed = false;
  if (settings.emailNotifyTo) {
    const emailer = await getEmailProvider(settings);
    if (emailer) {
      const ref = row.public_id ?? String(row.id);
      await emailer.send({
        to: settings.emailNotifyTo,
        subject: `Paid order ${ref}`,
        text: `Order ${ref} is paid. ${row.amount_total_cents} ${row.currency}.`,
        html: `<p>Order ${ref} is paid.</p>`,
        idempotencyKey: `owner-paid/${id}`,
      });
      emailed = true;
    }
  }
  return Response.json({ status: 'paid', duplicate: false, emailed });
};
