import { handle } from '@astrojs/cloudflare/handler';
import { env } from 'cloudflare:workers';
import { sweepStaleNotifications } from './features/email/outbox';
import { getEmailProvider } from './features/email';
import { createEmailOutboxJob, drainEmailQueue } from './features/email/queue';
import { releaseExpiredReservations } from './features/orders/reservations';
import { platformDb, runWithTenant, tenantDb } from './features/tenant/context';
import { storeBaseUrl } from './features/tenant/storeUrl';
import { activeTenants, cronRuns, ensureDevInstrumentation, type TenantEntry } from './features/tenant/registry';
import { getFlags } from './config/flags';
import { dispatch, validateJobs, type CronJob } from './features/cron/dispatcher';
import { runDomainRefresh } from './features/domains/refresh';
import { advanceImportJob, sweepImportJobs } from './features/import/jobs';
import { runUsageRollup } from './features/usage/rollup';
import { SWEEP_EVERY_MINUTES, tenantsForTick } from './features/tenant/rotation';
import type { TenantDb } from './features/tenant/tenantDb';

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
async function runScheduledSweeps(db: TenantDb, tenant: TenantEntry): Promise<void> {
  const label = tenant.slug;
  // Inventory first: it needs no configuration and it is the one that silently
  // costs sales, since held stock reads as sold out to every shopper.
  try {
    await releaseExpiredReservations(db, CRON_RESERVATIONS_PER_TENANT);
  } catch (err) {
    console.error(`Scheduled reservation sweep failed (${label}):`, err);
  }

  // Notification retry needs an origin to build order links with, and a cron has no request to take one from.
  // The store's base URL comes from the tenant registry (its own hostname, or /s/<slug> on the platform host), so
  // it is never guessed.
  try {
    await sweepStaleNotifications(db, storeBaseUrl(tenant));
  } catch (err) {
    console.error(`Scheduled notification sweep failed (${label}):`, err);
  }
}

/**
 * The cron loops over the tenants, one isolated sweep per store, so one failing database never strands the others.
 *
 * Budget: the Free plan allows 50 D1 queries per invocation and 10 ms CPU, and a quiet store's sweep costs about 6
 * queries (reservation select, guest-access sweep, notification select, marker write in dev, plus any rows). So one
 * run sweeps at most 3 stores (tenantsForTick), rotating through the registry by sweep slot. With 2 to 3 stores
 * every run covers everyone; with 9 stores each is swept every third run (12 minutes at a 4-minute job interval).
 * Requests also release expired holds on their own, so a longer rotation only delays retries.
 */
const CRON_RESERVATIONS_PER_TENANT = 5;

async function sweepTenant(tenant: TenantEntry): Promise<void> {
  await runWithTenant(tenant, async () => {
    try {
      await runScheduledSweeps(tenantDb(), tenant);
      // Dev-only evidence for tools/isolation-check.mjs: a marker row in THIS tenant's own settings table.
      // Skipped in production (it would cost one D1 write per store per tick).
      if ((env as unknown as { BENCH_ENABLED?: string }).BENCH_ENABLED === '1') {
        await tenantDb()
          .prepare(
            "INSERT INTO settings (tenant_id, key, value) VALUES (:tenant, 'cron_last_run', ?1) " +
              "ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')",
          )
          .bind(new Date().toISOString())
          .run();
        cronRuns[tenant.slug] = (cronRuns[tenant.slug] ?? 0) + 1;
        console.log(JSON.stringify({ event: 'cron_tenant_sweep', tenant: tenant.slug, binding: tenant.shard }));
      }
    } catch (err) {
      console.error(`Scheduled sweep failed for tenant ${tenant.slug}:`, err);
    }
  });
}

async function runAllSweeps(scheduledTime: number): Promise<void> {
  for (const tenant of tenantsForTick(await activeTenants(platformDb()), scheduledTime)) {
    await sweepTenant(tenant);
  }
}

/**
 * Email that went over the platform account's daily cap waits in each store's outbox (features/email/queue.ts). This
 * sends it once there is room again: a few stores per tick, in the same rotation as the sweeps, a few messages each.
 * A store with its own provider (or none) has nothing queued and costs one indexed read.
 */
const emailOutboxJob = createEmailOutboxJob<TenantEntry>({
  tenants: async (scheduledTime) => tenantsForTick(await activeTenants(platformDb()), scheduledTime),
  drain: (tenant) =>
    runWithTenant(tenant, async () => {
      const db = tenantDb();
      // 'throw': over the cap the drain must stop, not put the message back in the queue it came from.
      const provider = await getEmailProvider(undefined, { overflow: 'throw' });
      if (!provider) return { sent: 0, failed: 0, capped: false };
      return drainEmailQueue(db, provider);
    }),
});

/**
 * Every periodic job. There is ONE cron trigger (wrangler.jsonc, every 2 minutes) and ONE scheduled() handler below;
 * the dispatcher (features/cron/dispatcher.ts) runs each job on its own interval. To add a job, add it here: it
 * needs no new cron trigger. Intervals must be a multiple of the 2-minute tick.
 */
const JOBS: CronJob[] = [
  // Does nothing, on purpose: proves the trigger -> scheduled() -> dispatcher wiring end to end (the dispatcher logs a
  // cron_tick line naming every job it ran). Later jobs (hold expiry, outbox delivery, budgets) register beside it.
  { name: 'heartbeat', everyMinutes: 10, run: async () => {} },
  // The per-store sweeps that used to be the whole cron: expired inventory holds and stale order notifications.
  { name: 'tenant-sweeps', everyMinutes: SWEEP_EVERY_MINUTES, run: runAllSweeps },
  // The outbox sender: queued email, every tick.
  emailOutboxJob,
  // Usage rollup every 6 minutes: the 2-minute tick cannot schedule 5.
  {
    name: 'domain-refresh',
    everyMinutes: 6,
    run: async () => {
      await runDomainRefresh({
        env,
        fetch: (input, init) => fetch(input, init),
        db: platformDb(),
        now: () => new Date(),
      });
    },
  },
  {
    name: 'import-jobs',
    everyMinutes: 6,
    run: () => sweepImportJobs(),
  },
  {
    name: 'usage-rollup',
    everyMinutes: 6,
    run: async () => {
      await runUsageRollup({
        enabled: () => getFlags().usageMetering,
        creds: () => ({ accountId: env.CF_ACCOUNT_ID, apiToken: env.CF_ANALYTICS_TOKEN }),
        fetch: (input, init) => fetch(input, init),
        db: platformDb(),
        tenants: () => activeTenants(platformDb()),
        now: () => new Date(),
      });
    },
  },
];
validateJobs(JOBS);

export default {
  fetch: handle,

  // The dispatcher isolates jobs from each other (one that throws is logged and the rest still run).
  // waitUntil keeps the invocation alive for the whole pass. The handler itself must return a
  // Promise: a sync undefined return is rejected by workerd as "expected 'Promise'" (Error 1101)
  // before fetch runs.
  async scheduled(controller, _env, ctx) {
    ensureDevInstrumentation(env as unknown as { BENCH_ENABLED?: string });
    ctx.waitUntil(dispatch(JOBS, controller.scheduledTime));
  },

  // One queue message is one import batch. The next batch is a new message, so each invocation
  // gets a fresh Workers Free subrequest budget. A missing binding never reaches this handler.
  async queue(batch, _env, _ctx) {
    for (const message of batch.messages) {
      try {
        const jobId = (message.body as { jobId?: string }).jobId;
        if (!jobId) {
          message.ack();
          continue;
        }
        const result = await advanceImportJob(jobId);
        if (result.again && env.IMPORT_QUEUE) {
          await env.IMPORT_QUEUE.send({ jobId }, result.delaySeconds > 0 ? { delaySeconds: result.delaySeconds } : undefined);
        }
        message.ack();
      } catch (err) {
        console.error(err instanceof Error ? err.message : 'import queue');
        message.retry({ delaySeconds: 10 });
      }
    }
  },
  // Bindings are reached through the `cloudflare:workers` env import (as every
  // other module here does), so the handler itself needs no Env generic.
} satisfies ExportedHandler<Cloudflare.Env>;
