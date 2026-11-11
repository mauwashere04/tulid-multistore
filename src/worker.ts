import { handle } from '@astrojs/cloudflare/handler';
import { env } from 'cloudflare:workers';
import { sweepStaleNotifications } from './features/email/outbox';
import { releaseExpiredReservations } from './features/orders/reservations';
import { getSetting } from './features/settings/db';
import { TENANTS, cronRuns, tenantDatabase } from './features/tenant/registry';

/**
 * Worker entrypoint.
 *
 * `fetch` is Astro's, unchanged — this file exists only so the Worker can also
 * export `scheduled`. (Astro's adapter generates the entry otherwise; the
 * wrangler `main` pointing here is what swaps it. See the Cloudflare adapter's
 * custom-entrypoint docs.)
 *
 * WHY a cron at all: every recurring job in minshop was previously driven by
 * incoming traffic — the notification sweep piggybacks on live settlements, and
 * expired inventory holds are released by the NEXT shopper's reservation. That
 * inverts the risk: the quieter the store, the longer a failed confirmation
 * email goes unretried and the longer sold-out-looking stock stays locked. A
 * store with one order a day could sit a full day in that state.
 *
 * Everything here is idempotent and bounded, because a cron can overlap a live
 * request doing the same work: the notification claim is a conditional UPDATE,
 * and reservation release is guarded per row. Nothing below is exclusive to the
 * cron — it is the same code the request paths call, just on a clock.
 */
async function runScheduledSweeps(db: D1Database, label = 'legacy'): Promise<void> {
  // Inventory first: it needs no configuration and it is the one that silently
  // costs sales, since held stock reads as sold out to every shopper.
  try {
    await releaseExpiredReservations(db, 50);
  } catch (err) {
    console.error(`Scheduled reservation sweep failed (${label}):`, err);
  }

  // Notification retry needs an origin to build order links with, and a cron
  // has no request to take one from. rememberStoreUrl records it from live
  // traffic; until a first order has flowed there is nothing queued to retry
  // anyway, so skipping is correct rather than merely safe. Never guess here —
  // a wrong origin sends real customers dead links.
  try {
    const origin = await getSetting(db, 'store_url');
    if (origin) {
      await sweepStaleNotifications(db, origin);
    }
  } catch (err) {
    console.error(`Scheduled notification sweep failed (${label}):`, err);
  }
}

/**
 * M0 spike: the cron loops over every tenant. Each tenant's sweep is isolated, so one failing database never
 * strands the other. After a tenant's sweep a marker row (`cron_last_run`) is written into THAT tenant's own
 * settings table and a log line is emitted, which is what tools/isolation-check.mjs reads to prove both
 * databases were touched. The legacy env.DB sweep stays until M1 converts the remaining env.DB uses.
 */
async function runTenantSweeps(): Promise<void> {
  for (const tenant of TENANTS) {
    try {
      const db = tenantDatabase(tenant, env);
      await runScheduledSweeps(db, tenant.id);
      await db
        .prepare(
          "INSERT INTO settings (key, value) VALUES ('cron_last_run', ?1) " +
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')",
        )
        .bind(new Date().toISOString())
        .run();
      cronRuns[tenant.id] = (cronRuns[tenant.id] ?? 0) + 1;
      console.log(JSON.stringify({ event: 'cron_tenant_sweep', tenant: tenant.id, binding: tenant.binding }));
    } catch (err) {
      console.error(`Scheduled sweep failed for tenant ${tenant.id}:`, err);
    }
  }
}

async function runAllSweeps(): Promise<void> {
  await runScheduledSweeps(env.DB);
  await runTenantSweeps();
}

export default {
  fetch: handle,

  // Each sweep catches its own errors, so one failing job never strands the
  // others. waitUntil keeps the invocation alive for the whole pass.
  scheduled(_controller, _env, ctx) {
    ctx.waitUntil(runAllSweeps());
  },
  // Bindings are reached through the `cloudflare:workers` env import (as every
  // other module here does), so the handler itself needs no Env generic.
} satisfies ExportedHandler<Cloudflare.Env>;
