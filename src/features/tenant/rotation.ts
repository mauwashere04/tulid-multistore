/** Cron period in ms (wrangler.jsonc triggers.crons is every 5 minutes). */
export const CRON_PERIOD_MS = 5 * 60 * 1000;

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
