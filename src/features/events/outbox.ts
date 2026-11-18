import type { D1PreparedStatement } from '@cloudflare/workers-types';
import type { TenantDb } from '../tenant/tenantDb';

/**
 * Domain events, written through the outbox table (migrations-pool/0003_outbox_secrets.sql).
 *
 * emitEvent() does not write anything itself. It returns the INSERT as a statement, to be put in the SAME D1 batch as
 * the change it describes:
 *
 *   await db.batch([
 *     db.prepare('UPDATE orders SET status = ?1 WHERE tenant_id = :tenant AND id = ?2').bind('paid', id),
 *     emitEvent(db, 'order.paid', { orderId: id }),
 *   ]);
 *
 * D1 runs a batch as one transaction, so the event exists if and only if the change does: no lost events, no events
 * for changes that rolled back. Nothing in the app calls this yet.
 */
const EVENT_TYPE = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/;
export const MAX_PAYLOAD_BYTES = 64 * 1024;

/** `domain.action`, lowercase, e.g. order.created or lead.status_changed. */
export function isEventType(type: string): boolean {
  return EVENT_TYPE.test(type);
}

export function emitEvent(tenant: TenantDb, type: string, payload: Record<string, unknown> = {}): D1PreparedStatement {
  if (!isEventType(type)) throw new Error(`Invalid event type ${JSON.stringify(type)}: use lowercase "domain.action", e.g. order.created.`);
  const json = JSON.stringify(payload);
  if (json === undefined) throw new Error('Event payload must be JSON-serialisable.');
  if (new TextEncoder().encode(json).length > MAX_PAYLOAD_BYTES) {
    throw new Error(`Event payload for ${type} is over ${MAX_PAYLOAD_BYTES} bytes.`);
  }
  return tenant
    .prepare('INSERT INTO outbox (tenant_id, id, type, payload) VALUES (:tenant, ?1, ?2, ?3)')
    .bind(crypto.randomUUID(), type, json);
}
