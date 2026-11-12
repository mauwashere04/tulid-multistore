import type { APIRoute } from 'astro';
import { tenantDb } from '../../../../../features/tenant/context';
import { can } from '../../../../../features/auth/roles';
import { parseOrderOrLegacyPublicId } from '../../../../../features/ids/publicId';
import { getOrderByPublicId } from '../../../../../features/orders/db';
import { getStorage } from '../../../../../features/storage';

export const prerender = false;

/** GET the proof file for one order. Admin session only. The key is never taken from the query. */
export const GET: APIRoute = async ({ params, locals }) => {
  if (!locals.admin || !can(locals.admin.role, 'orders')) return new Response('Forbidden.', { status: 403 });
  const publicId = parseOrderOrLegacyPublicId(params.id, 'order');
  const order = publicId ? await getOrderByPublicId(tenantDb(), publicId) : null;
  if (!order?.transfer_proof_key) return new Response('Not found', { status: 404 });
  const object = await getStorage().get(order.transfer_proof_key);
  if (!object) return new Response('Not found', { status: 404 });
  return new Response(object.body, {
    headers: {
      'content-type': object.contentType,
      'content-disposition': 'inline',
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    },
  });
};
