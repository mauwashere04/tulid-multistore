import { handle } from '@astrojs/cloudflare/handler';
import { env } from 'cloudflare:workers';
import { sweepStaleNotifications } from './features/email/outbox';
import { releaseExpiredReservations } from './features/orders/reservations';
import { canonicalOrigin, runWithTenant, tenantDb } from './features/tenant/context';
import { activeTenants, cronRuns, ensureDevInstrumentation, type TenantEntry } from './features/tenant/registry';
import { tenantsForTick } from './features/tenant/rotation';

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
async function runScheduledSweeps(db: D1Database, label: string): Promise<void> {
  // Inventory first: it needs no configuration and it is the one that silently
  // costs sales, since held stock reads as sold out to every shopper.
  try {
    await releaseExpiredReservations(db, CRON_RESERVATIONS_PER_TENANT);
  } catch (err) {
    console.error(`Scheduled reservation sweep failed (${label}):`, err);
  }

  // Notification retry needs an origin to build order links with, and a cron has no request to take one from.
  // The store's canonicalOrigin comes from the tenant registry, so it is never guessed.
  try {
    await sweepStaleNotifications(db, canonicalOrigin());
  } catch (err) {
    console.error(`Scheduled notification sweep failed (${label}):`, err);
  }
}

/**
 * The cron loops over the tenants, one isolated sweep per store, so one failing database never strands the others.
 *
 * Budget: the Free plan allows 50 D1 queries per invocation and 10 ms CPU, and a quiet store's sweep costs about 6
 * queries (reservation select, guest-access sweep, notification select, marker write in dev, plus any rows). So one
 * tick sweeps at most 3 stores (tenantsForTick), rotating through the registry by schedule slot. With 2 to 3
 * stores every tick covers everyone; with 9 stores each is swept every third tick (15 minutes on a 5-minute cron).
 * Requests also release expired holds on their own, so a longer rotation only delays retries.
 */
const CRON_RESERVATIONS_PER_TENANT = 5;

async function sweepTenant(tenant: TenantEntry): Promise<void> {
  await runWithTenant(tenant, async () => {
    try {
      await runScheduledSweeps(tenantDb(), tenant.slug);
      // Dev-only evidence for tools/isolation-check.mjs: a marker row in THIS tenant's own settings table.
      // Skipped in production (it would cost one D1 write per store per tick).
      if ((env as unknown as { BENCH_ENABLED?: string }).BENCH_ENABLED === '1') {
        await tenantDb()
          .prepare(
            "INSERT INTO settings (key, value) VALUES ('cron_last_run', ?1) " +
              "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')",
          )
          .bind(new Date().toISOString())
          .run();
        cronRuns[tenant.slug] = (cronRuns[tenant.slug] ?? 0) + 1;
        console.log(JSON.stringify({ event: 'cron_tenant_sweep', tenant: tenant.slug, binding: tenant.dbBinding }));
      }
    } catch (err) {
      console.error(`Scheduled sweep failed for tenant ${tenant.slug}:`, err);
    }
  });
}

async function runAllSweeps(scheduledTime: number): Promise<void> {
  for (const tenant of tenantsForTick(activeTenants(), scheduledTime)) {
    await sweepTenant(tenant);
  }
}

export default {
  fetch: handle,

  // Each sweep catches its own errors, so one failing job never strands the
  // others. waitUntil keeps the invocation alive for the whole pass.
  scheduled(controller, _env, ctx) {
    ensureDevInstrumentation(env as unknown as { BENCH_ENABLED?: string });
    ctx.waitUntil(runAllSweeps(controller.scheduledTime));
  },
  // Bindings are reached through the `cloudflare:workers` env import (as every
  // other module here does), so the handler itself needs no Env generic.
} satisfies ExportedHandler<Cloudflare.Env>;
