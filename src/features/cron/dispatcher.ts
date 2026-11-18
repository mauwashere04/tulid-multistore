/**
 * The one cron dispatcher. The Worker has a single cron trigger (wrangler.jsonc, every TICK_MINUTES minutes) and a
 * single scheduled() handler. Everything periodic is a job in a small registry, each with its own interval, and this
 * file decides which jobs a given tick runs. Adding a job is adding an entry to the registry in src/worker.ts; it
 * never needs a new cron trigger.
 *
 * Pure (no Workers imports) so it can be unit-tested.
 *
 * Scheduling is stateless: tick number = floor(scheduledTime / TICK), and a job with `everyMinutes: N` runs on every
 * (N / TICK)-th tick, so N must be a whole multiple of TICK_MINUTES. Using the scheduled time (not the clock when the
 * handler happens to start) keeps every isolate in agreement about which tick it is, with no shared state.
 *
 * Jobs run one after another and are isolated from each other: one that throws is logged and the rest still run.
 */
export const TICK_MINUTES = 2;
const TICK_MS = TICK_MINUTES * 60_000;

export interface CronJob {
  /** Unique, lowercase, e.g. 'tenant-sweeps'. Appears in the logs. */
  name: string;
  /** How often the job runs: a whole multiple of TICK_MINUTES. */
  everyMinutes: number;
  /** `scheduledTime` is the tick's scheduled time in ms since the epoch. */
  run(scheduledTime: number): Promise<void>;
}

export interface JobOutcome {
  name: string;
  ok: boolean;
  ms: number;
  error?: string;
}

/** Throws on a registry that cannot be scheduled: bad or duplicate names, or an interval that is not a multiple of the tick. */
export function validateJobs(jobs: readonly CronJob[]): void {
  const seen = new Set<string>();
  for (const job of jobs) {
    if (!/^[a-z][a-z0-9-]*$/.test(job.name)) throw new Error(`Cron job name "${job.name}" must be lowercase letters, digits and dashes.`);
    if (seen.has(job.name)) throw new Error(`Cron job "${job.name}" is registered twice.`);
    seen.add(job.name);
    if (!Number.isInteger(job.everyMinutes) || job.everyMinutes < TICK_MINUTES || job.everyMinutes % TICK_MINUTES !== 0) {
      throw new Error(`Cron job "${job.name}": everyMinutes must be a multiple of ${TICK_MINUTES} (got ${job.everyMinutes}).`);
    }
  }
}

/** The jobs that run on the tick scheduled at `scheduledTime`. */
export function dueJobs(jobs: readonly CronJob[], scheduledTime: number): CronJob[] {
  const tick = Math.floor(scheduledTime / TICK_MS);
  return jobs.filter((job) => tick % (job.everyMinutes / TICK_MINUTES) === 0);
}

/** Run every job due on this tick. Never throws: each failure is logged and returned in the outcomes. */
export async function dispatch(jobs: readonly CronJob[], scheduledTime: number): Promise<JobOutcome[]> {
  const due = dueJobs(jobs, scheduledTime);
  const outcomes: JobOutcome[] = [];
  for (const job of due) {
    const started = Date.now();
    try {
      await job.run(scheduledTime);
      outcomes.push({ name: job.name, ok: true, ms: Date.now() - started });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      console.error(JSON.stringify({ event: 'cron_job_failed', job: job.name, error }));
      outcomes.push({ name: job.name, ok: false, ms: Date.now() - started, error });
    }
  }
  console.log(JSON.stringify({ event: 'cron_tick', scheduledTime, ran: outcomes.map((o) => `${o.name}:${o.ok ? 'ok' : 'failed'}`) }));
  return outcomes;
}
