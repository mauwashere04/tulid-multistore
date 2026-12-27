import type { TenantDb } from '../../tenant/tenantDb';
import { getSecret } from '../../secrets/store';
import { getConfig } from '../../../config';
import { orderReference } from '../../orders/number';
import type { Order } from '../../orders/db';
import { EproloClient, type FetchLike } from './client';
import { eproloCredentials, parseEproloSettings, type EproloSettings } from './mode';
import { pushOrderToEprolo, type PushOutcome } from './push';

/** EPROLO settings for the store behind `db`, in one read. */
export async function loadEproloSettings(db: TenantDb): Promise<EproloSettings> {
  const { results } = await db
    .prepare(
      `SELECT key, value FROM settings WHERE tenant_id = :tenant
         AND key IN ('eprolo_enabled', 'eprolo_auto_push', 'eprolo_mode', 'eprolo_webhook_url')`,
    )
    .all<{ key: string; value: string }>();
  const map = new Map((results ?? []).map((r) => [r.key, r.value]));
  return parseEproloSettings((k) => map.get(k));
}

/** Whether both live keys are stored (without exposing them). */
export async function hasEproloLiveKeys(db: TenantDb): Promise<boolean> {
  return !!(await getSecret(db, 'eprolo_api_key')) && !!(await getSecret(db, 'eprolo_api_secret'));
}

/** A client for the store's current mode, or null when live keys are missing. */
export async function eproloClientFor(
  db: TenantDb,
  settings: Pick<EproloSettings, 'mode'>,
  fetchFn?: FetchLike,
): Promise<EproloClient | null> {
  const creds =
    settings.mode === 'sandbox'
      ? eproloCredentials('sandbox', null, null)
      : eproloCredentials('live', await getSecret(db, 'eprolo_api_key'), await getSecret(db, 'eprolo_api_secret'));
  return creds ? new EproloClient({ ...creds, fetch: fetchFn }) : null;
}

export function eproloOrderNumber(order: Pick<Order, 'public_id' | 'id'>): string {
  return orderReference(order.public_id, order.id, getConfig().orderNumber);
}

/** Push an order now, whatever the auto-push setting (the admin's "Push to EPROLO" / "Retry push"). */
export async function pushOrderNow(db: TenantDb, orderId: number, fetchFn?: FetchLike): Promise<PushOutcome> {
  const settings = await loadEproloSettings(db);
  const client = await eproloClientFor(db, settings, fetchFn);
  return pushOrderToEprolo({ db, client, orderNumber: eproloOrderNumber }, orderId);
}

/**
 * The paid-order hook: push when the store has EPROLO on with auto-push, unless the order is a demo. Never throws and
 * never rejects — anything that goes wrong is logged (and, after the claim, stored in supplier_orders.last_error) so
 * the payment webhook that called it still answers 200.
 */
export async function autoPushPaidOrder(
  db: TenantDb,
  orderId: number,
  paymentMethod: string,
  fetchFn?: FetchLike,
): Promise<PushOutcome | null> {
  if (paymentMethod === 'demo') return null;
  try {
    const settings = await loadEproloSettings(db);
    if (!settings.enabled || !settings.autoPush) return null;
    const client = await eproloClientFor(db, settings, fetchFn);
    const outcome = await pushOrderToEprolo({ db, client, orderNumber: eproloOrderNumber }, orderId);
    if (outcome.status === 'failed') console.error(`EPROLO push failed for order ${orderId}: ${outcome.error}`);
    return outcome;
  } catch (err) {
    console.error(`EPROLO auto-push errored for order ${orderId}:`, err);
    return null;
  }
}
