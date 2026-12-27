import type { TenantDb } from '../../tenant/tenantDb';
import { getOrder, listOrderItems, type Order } from '../../orders/db';
import type { EproloClient } from './client';
import { buildEproloOrder } from './orderPayload';
import {
  claimSupplierOrder,
  listLinksForProducts,
  markSupplierOrderFailed,
  markSupplierOrderPushed,
} from './store';

/**
 * Push one paid order to EPROLO (New Order), at most once. Pure apart from `db` and `client`, which are parameters.
 *
 * Order of checks: demo orders and unpaid orders never go out; an order with no EPROLO-linked line is not EPROLO's;
 * then the order is claimed (store.ts) so concurrent or repeated calls cannot both send it. Every failure after the
 * claim is recorded in supplier_orders.last_error and reported as 'failed' — this never throws for an EPROLO problem,
 * so a payment webhook that triggered it is never failed by it.
 */
export type PushOutcome =
  | { status: 'pushed'; externalOrderId: string | null }
  | { status: 'failed'; error: string }
  | { status: 'skipped'; reason: 'missing' | 'demo' | 'not_paid' | 'not_linked' | 'already' };

export interface PushDeps {
  db: TenantDb;
  /** Null when EPROLO is not connected (live mode without keys): the attempt is recorded as failed. */
  client: Pick<EproloClient, 'createOrder'> | null;
  orderNumber: (order: Order) => string;
}

export const NOT_CONNECTED_ERROR = 'EPROLO is not connected: add your API key and secret, or switch to Sandbox.';

export async function pushOrderToEprolo(deps: PushDeps, orderId: number): Promise<PushOutcome> {
  const { db } = deps;
  const order = await getOrder(db, orderId);
  if (!order) return { status: 'skipped', reason: 'missing' };
  if (order.payment_method === 'demo') return { status: 'skipped', reason: 'demo' };
  if (order.status !== 'paid') return { status: 'skipped', reason: 'not_paid' };

  const items = await listOrderItems(db, order.id);
  const productIds = items.map((i) => i.product_id).filter((id): id is number => id != null);
  const links = await listLinksForProducts(db, productIds);
  const built = buildEproloOrder({ order, orderNumber: deps.orderNumber(order), items, links });
  if (built.kind === 'not_linked') return { status: 'skipped', reason: 'not_linked' };

  if (!(await claimSupplierOrder(db, order.id))) return { status: 'skipped', reason: 'already' };

  const fail = async (error: string): Promise<PushOutcome> => {
    await markSupplierOrderFailed(db, order.id, error);
    return { status: 'failed', error };
  };
  if (built.kind === 'error') return fail(built.error);
  if (!deps.client) return fail(NOT_CONNECTED_ERROR);

  try {
    const created = await deps.client.createOrder(built.payload);
    const externalOrderId = String(created.orderid ?? created.order_no ?? '') || null;
    await markSupplierOrderPushed(db, order.id, externalOrderId);
    return { status: 'pushed', externalOrderId };
  } catch (err) {
    return fail((err as Error)?.message || 'EPROLO order push failed.');
  }
}
