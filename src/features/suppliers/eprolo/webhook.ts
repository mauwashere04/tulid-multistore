import type { TenantDb } from '../../tenant/tenantDb';
import { fulfillOrder, getOrderByPublicId } from '../../orders/db';
import { carrierCodeFromName } from '../../orders/tracking';
import { md5 } from './md5';
import { recordSupplierTracking } from './store';

/**
 * EPROLO's "Webhook Order Push" (/hooks/eprolo). Pure apart from `db`; the route supplies the shipped-email step.
 *
 * EPROLO posts a JSON array of shipments and signs it in the `md5sign` header as MD5(body + sign_key), where
 * sign_key is the key this store chose when it registered the webhook. Each entry names our order by the order_id we
 * sent (the order's public ID). An entry is applied only when that order exists in THIS store and was pushed to
 * EPROLO from here. Applying the same tracking twice changes nothing, so a re-delivered push never re-sends the
 * shipped email. Quotation and product pushes share the URL and are acknowledged without action.
 */
export const EPROLO_WEBHOOK_OK = { code: '0', msg: 'success' } as const;

export interface EproloShipment {
  order_id?: unknown;
  line_items_ids?: unknown;
  tracking_number?: unknown;
  tracking_company?: unknown;
  tracking_channel?: unknown;
  tracking_url?: unknown;
  stock_status?: unknown;
  createtime?: unknown;
}

export interface WebhookResult {
  status: 200 | 400 | 401 | 404;
  /** What EPROLO receives: its own success envelope, or code -1 with a reason. */
  body: { code: string; msg: string };
  applied: number;
  ignored: number;
}

export interface WebhookDeps {
  db: TenantDb;
  /** The sign_key stored when the webhook was registered, or null when this store never registered one. */
  signKey: string | null;
  /** Queue and send the customer's shipped email for a newly fulfilled order. Errors are the caller's to swallow. */
  onShipped: (orderId: number) => Promise<void>;
}

/** md5sign = MD5(body + sign_key), compared case-insensitively. */
export function verifyEproloSignature(body: string, signKey: string, header: string | null): boolean {
  if (!header) return false;
  const expected = md5(body + signKey);
  const got = header.trim().toLowerCase();
  if (got.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');

export async function processEproloWebhook(deps: WebhookDeps, body: string, md5sign: string | null): Promise<WebhookResult> {
  const refuse = (status: 400 | 401 | 404, msg: string): WebhookResult => ({
    status,
    body: { code: '-1', msg },
    applied: 0,
    ignored: 0,
  });
  if (!deps.signKey) return refuse(404, 'EPROLO webhook is not registered for this store');
  if (!verifyEproloSignature(body, deps.signKey, md5sign)) return refuse(401, 'invalid signature');

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return refuse(400, 'invalid JSON');
  }
  const entries = (Array.isArray(parsed) ? parsed : [parsed]).filter(
    (e): e is EproloShipment => typeof e === 'object' && e !== null,
  );

  let applied = 0;
  let ignored = 0;
  for (const entry of entries) {
    const publicId = str(entry.order_id);
    const trackingNumber = str(entry.tracking_number);
    // Quotation/product pushes carry no tracking number; a shipment without one has nothing to apply yet.
    if (!publicId || !trackingNumber) {
      ignored++;
      continue;
    }
    const order = await getOrderByPublicId(deps.db, publicId);
    if (!order) {
      ignored++;
      continue;
    }
    const company = str(entry.tracking_company) || str(entry.tracking_channel) || null;
    const changed = await recordSupplierTracking(deps.db, order.id, {
      trackingNumber,
      trackingCompany: company,
      trackingUrl: str(entry.tracking_url) || null,
    });
    if (!changed) {
      ignored++;
      continue;
    }
    applied++;
    if (order.fulfillment_status === 'fulfilled' && order.tracking_number === trackingNumber) continue;
    const carrier = carrierCodeFromName(`${company ?? ''} ${str(entry.tracking_channel)}`);
    if (await fulfillOrder(deps.db, order.id, carrier, trackingNumber)) {
      await deps.onShipped(order.id);
    }
  }
  return { status: 200, body: { ...EPROLO_WEBHOOK_OK }, applied, ignored };
}
