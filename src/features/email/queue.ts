import type { CronJob } from '../cron/dispatcher';
import { emitEvent } from '../events/outbox';
import type { TenantDb } from '../tenant/tenantDb';
import { EmailCapReachedError } from './dailyCap';
import type { EmailMessage, EmailProvider } from './provider';

/**
 * What happens to an email over the daily cap: it waits in the store's outbox and goes out when there is room.
 *
 * The outbox table (migrations-pool/0003_outbox_secrets.sql) holds domain events; a queued email is the event
 * `email.send` with the message as its payload. Rows are per store (tenant_id), so the queue is drained through each
 * store's own tenantDb and one store's backlog is invisible to another.
 *
 *   send over the cap   -> withOverflowQueue() writes the row and resolves: the caller's send "succeeded", late.
 *   every 2 minutes     -> the 'email-outbox' cron job (src/worker.ts) calls drainEmailQueue() for a few stores.
 *   a slot is free      -> the row is sent and marked 'delivered'.
 *   still over the cap  -> the pass stops; rows stay 'pending' (tomorrow's first tick sends them, oldest first).
 *   the provider fails  -> attempts + 1; after MAX_ATTEMPTS the row is 'failed' and left for a person to look at.
 */
export const EMAIL_EVENT = 'email.send';
export const MAX_ATTEMPTS = 5;
export const DRAIN_BATCH = 5;
export const EMAIL_OUTBOX_JOB = 'email-outbox';

type QueuedMessage = Pick<EmailMessage, 'to' | 'subject' | 'html' | 'text' | 'idempotencyKey' | 'category'>;

/** Put a message in the store's outbox. Throws if it is too large to queue (emitEvent's payload limit). */
export async function enqueueEmail(db: TenantDb, msg: EmailMessage): Promise<void> {
  const payload: QueuedMessage = { to: msg.to, subject: msg.subject, html: msg.html, text: msg.text };
  if (msg.idempotencyKey) payload.idempotencyKey = msg.idempotencyKey;
  if (msg.category) payload.category = msg.category;
  await emitEvent(db, EMAIL_EVENT, payload as unknown as Record<string, unknown>).run();
}

/**
 * Wrap a capped provider so a send over the cap is queued instead of failing. Any other error still reaches the
 * caller, and so does the cap error itself when the message cannot be queued.
 */
export function withOverflowQueue(provider: EmailProvider, db: TenantDb): EmailProvider {
  return {
    async send(msg) {
      try {
        await provider.send(msg);
      } catch (err) {
        if (!(err instanceof EmailCapReachedError)) throw err;
        try {
          await enqueueEmail(db, msg);
        } catch (queueError) {
          console.error('Email over the daily cap could not be queued:', queueError instanceof Error ? queueError.message : queueError);
          throw err;
        }
        console.warn(JSON.stringify({ event: 'email_queued_over_cap', tenant: db.tenantId }));
      }
    },
  };
}

export interface DrainResult {
  sent: number;
  failed: number;
  /** True when the pass stopped because the daily cap was reached; the remaining rows are still pending. */
  capped: boolean;
}

/**
 * Send up to `limit` of this store's queued emails, oldest first, through `provider` (a capped provider that THROWS
 * over the cap; never one wrapped in withOverflowQueue, which would re-queue what it is draining).
 */
export async function drainEmailQueue(db: TenantDb, provider: EmailProvider, limit = DRAIN_BATCH): Promise<DrainResult> {
  const result: DrainResult = { sent: 0, failed: 0, capped: false };
  const { results } = await db
    .prepare(
      `SELECT id, payload, attempts FROM outbox
        WHERE tenant_id = :tenant AND type = ?1 AND delivery_state = 'pending'
        ORDER BY created_at, rowid
        LIMIT ${Math.max(1, Math.floor(limit))}`,
    )
    .bind(EMAIL_EVENT)
    .all<{ id: string; payload: string; attempts: number }>();

  for (const row of results ?? []) {
    let msg: QueuedMessage | null = null;
    try {
      msg = JSON.parse(row.payload) as QueuedMessage;
    } catch {
      msg = null;
    }
    if (!msg || typeof msg.to !== 'string' || typeof msg.subject !== 'string') {
      await setState(db, row.id, 'failed', row.attempts + 1);
      result.failed++;
      continue;
    }
    try {
      await provider.send({ to: msg.to, subject: msg.subject, html: msg.html ?? '', text: msg.text ?? '', idempotencyKey: msg.idempotencyKey, category: msg.category });
      await setState(db, row.id, 'delivered', row.attempts + 1);
      result.sent++;
    } catch (err) {
      if (err instanceof EmailCapReachedError) {
        result.capped = true;
        break;
      }
      const attempts = row.attempts + 1;
      await setState(db, row.id, attempts >= MAX_ATTEMPTS ? 'failed' : 'pending', attempts);
      result.failed++;
      console.error('Queued email failed:', err instanceof Error ? err.message : err);
    }
  }
  return result;
}

async function setState(db: TenantDb, id: string, state: 'pending' | 'delivered' | 'failed', attempts: number): Promise<void> {
  await db
    .prepare('UPDATE outbox SET delivery_state = ?1, attempts = ?2 WHERE tenant_id = :tenant AND id = ?3')
    .bind(state, attempts, id)
    .run();
}

/**
 * The cron job that sends queued email. `tenants` picks the stores for this tick (a few at a time: the Free plan
 * allows 50 D1 queries per invocation) and `drain` runs drainEmailQueue inside one store's scope. A store that
 * throws is logged and the rest still run; the pass ends early once the cap is hit, since no store can send after it.
 */
export function createEmailOutboxJob<T>(deps: {
  tenants(scheduledTime: number): Promise<readonly T[]>;
  drain(tenant: T): Promise<DrainResult>;
  everyMinutes?: number;
}): CronJob {
  return {
    name: EMAIL_OUTBOX_JOB,
    everyMinutes: deps.everyMinutes ?? 2,
    async run(scheduledTime) {
      for (const tenant of await deps.tenants(scheduledTime)) {
        try {
          if ((await deps.drain(tenant)).capped) return;
        } catch (err) {
          console.error('Email outbox drain failed:', err instanceof Error ? err.message : err);
        }
      }
    },
  };
}
