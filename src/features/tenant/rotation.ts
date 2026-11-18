/**
 * How often the 'tenant-sweeps' cron job runs (the registry in src/worker.ts). The cron trigger itself ticks every
 * 2 minutes (features/cron/dispatcher.ts); this job runs on every second tick. Four minutes is inside the five the
 * sweep used to run on, so the reservation-hold guarantee it was sized for still holds.
 */
export const SWEEP_EVERY_MINUTES = 4;

/** The period between two runs of the sweep job, in ms. One rotation slot per run. */
export const CRON_PERIOD_MS = SWEEP_EVERY_MINUTES * 60 * 1000;

/**
 * Which stores a cron tick sweeps. The Free plan allows 50 D1 queries per invocation, so one tick sweeps at most
 * `perTick` stores and rotates through the registry by schedule slot. Everyone is covered every tick when there are
 * `perTick` stores or fewer. Pure, so the rotation can be unit-tested.
 */
export function tenantsForTick<T>(all: readonly T[], scheduledTime: number, perTick = 3): T[] {
  if (all.length <= perTick) return [...all];
  const slot = Math.floor(scheduledTime / CRON_PERIOD_MS);
  const start = (slot * perTick) % all.length;
  return Array.from({ length: perTick }, (_, i) => all[(start + i) % all.length]);
}
