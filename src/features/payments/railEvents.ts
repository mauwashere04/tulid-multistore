import type { D1Database } from '@cloudflare/workers-types';
import type { Rail } from './rails';

/**
 * Record a paid test-mode event. Returns true only the first time this rail + event id is seen.
 * The primary key is the lock: a replay inserts nothing and must not create a second order.
 */
export async function claimPaidEvent(
  db: D1Database,
  rail: Rail,
  eventId: string,
  amountCents: number,
  currency: string,
): Promise<boolean> {
  const result = await db
    .prepare(
      `INSERT INTO payment_events (rail, event_id, amount_cents, currency, status)
       VALUES (?1, ?2, ?3, ?4, 'paid')
       ON CONFLICT(rail, event_id) DO NOTHING`,
    )
    .bind(rail, eventId, amountCents, currency)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

/** Store a manual receipt as pending. False when that receipt id was already submitted. */
export async function submitReceipt(
  db: D1Database,
  rail: Rail,
  eventId: string,
  amountCents: number,
  currency: string,
  receiptKey: string,
): Promise<boolean> {
  const result = await db
    .prepare(
      `INSERT INTO payment_events (rail, event_id, amount_cents, currency, status, receipt_key)
       VALUES (?1, ?2, ?3, ?4, 'pending_review', ?5)
       ON CONFLICT(rail, event_id) DO NOTHING`,
    )
    .bind(rail, eventId, amountCents, currency, receiptKey)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

/** Approve a pending receipt. False when it was not pending (already paid, rejected, or missing). */
export async function approveReceipt(db: D1Database, rail: Rail, eventId: string): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE payment_events SET status = 'paid'
       WHERE rail = ?1 AND event_id = ?2 AND status = 'pending_review'`,
    )
    .bind(rail, eventId)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}
