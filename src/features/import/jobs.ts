/** Import job rows, the queue producer, and the watchdog. */
import { env } from 'cloudflare:workers';
import { platformDb } from '../tenant/context';
import {
  advanceJob,
  jobProgress,
  newJob,
  resumeJob,
  type AdvanceResult,
  type JobDeps,
  type JobKind,
  type JobState,
  type JobTotals,
} from './jobRunner';
import { runPostsStep, runProductsStep } from './jobSteps';

export const WATCHDOG_ERROR = 'Stopped: no progress for 10 minutes. Press Retry.';
const TEN_MINUTES = 10 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const THREE_DAYS = 3 * DAY;

interface JobRow {
  id: string;
  kind: JobKind;
  tenant_id: string;
  origin: string;
  blog_handle: string | null;
  status: JobState['status'];
  cursor: number;
  total: number;
  steps: number;
  attempts: number;
  no_progress: number;
  totals_json: string;
  image_issues_json: string;
  image_issue_count: number;
  warnings_json: string;
  error: string | null;
  csv_key: string | null;
  created_at: number;
  updated_at: number;
  finished_at: number | null;
}

function randomId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function asTotals(raw: string): { totals: JobTotals; rangeFrom: number; rangeTo: number } {
  const parsed = JSON.parse(raw || '{}') as Partial<JobTotals> & { rangeFrom?: number; rangeTo?: number };
  return {
    totals: {
      created: parsed.created ?? 0,
      updated: parsed.updated ?? 0,
      variants: parsed.variants ?? 0,
      imagesCopied: parsed.imagesCopied ?? 0,
      categories: parsed.categories ?? 0,
      skipped: parsed.skipped ?? 0,
    },
    rangeFrom: parsed.rangeFrom ?? 0,
    rangeTo: parsed.rangeTo ?? 0,
  };
}

function toJob(row: JobRow): JobState {
  const packed = asTotals(row.totals_json);
  return {
    id: row.id,
    kind: row.kind,
    tenantId: row.tenant_id,
    origin: row.origin,
    blogHandle: row.blog_handle,
    status: row.status,
    cursor: row.cursor,
    total: row.total,
    steps: row.steps,
    attempts: row.attempts,
    noProgress: row.no_progress,
    totals: packed.totals,
    imageIssues: JSON.parse(row.image_issues_json || '[]'),
    imageIssueCount: row.image_issue_count,
    warnings: JSON.parse(row.warnings_json || '[]'),
    error: row.error,
    csvKey: row.csv_key,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at,
    rangeFrom: packed.rangeFrom,
    rangeTo: packed.rangeTo,
  };
}

const COLUMNS = `id, kind, tenant_id, origin, blog_handle, status, cursor, total, steps, attempts, no_progress,
  totals_json, image_issues_json, image_issue_count, warnings_json, error, csv_key, created_at, updated_at, finished_at`;

export function jobStatusBody(job: JobState) {
  const progress = jobProgress(job);
  return {
    id: job.id,
    kind: job.kind,
    slug: job.tenantId,
    status: job.status,
    percent: progress.percent,
    text: progress.text,
    phase: progress.phase,
    productsDone: progress.productsDone,
    productsTotal: progress.productsTotal,
    totals: job.totals,
    imageIssueCount: job.imageIssueCount,
    imageIssues: job.imageIssues.slice(0, 100),
    warnings: job.warnings,
    error: job.error,
    finishedAt: job.finishedAt,
  };
}

export async function loadJob(id: string): Promise<JobState | null> {
  const row = await platformDb().prepare(`SELECT ${COLUMNS} FROM import_jobs WHERE id = ?1`).bind(id).first<JobRow>();
  return row ? toJob(row) : null;
}

async function insertJob(job: JobState): Promise<void> {
  await platformDb()
    .prepare(
      `INSERT INTO import_jobs (${COLUMNS})
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20)`,
    )
    .bind(
      job.id,
      job.kind,
      job.tenantId,
      job.origin,
      job.blogHandle,
      job.status,
      job.cursor,
      job.total,
      job.steps,
      job.attempts,
      job.noProgress,
      JSON.stringify({ ...job.totals, rangeFrom: job.rangeFrom, rangeTo: job.rangeTo }),
      JSON.stringify(job.imageIssues),
      job.imageIssueCount,
      JSON.stringify(job.warnings),
      job.error,
      job.csvKey,
      job.createdAt,
      job.updatedAt,
      job.finishedAt,
    )
    .run();
}

export async function saveJob(job: JobState, expectedSteps: number): Promise<boolean> {
  const result = await platformDb()
    .prepare(
      `UPDATE import_jobs SET status = ?1, cursor = ?2, total = ?3, steps = ?4, attempts = ?5, no_progress = ?6,
        totals_json = ?7, image_issues_json = ?8, image_issue_count = ?9, warnings_json = ?10, error = ?11,
        updated_at = ?12, finished_at = ?13 WHERE id = ?14 AND steps = ?15`,
    )
    .bind(
      job.status,
      job.cursor,
      job.total,
      job.steps,
      job.attempts,
      job.noProgress,
      JSON.stringify({ ...job.totals, rangeFrom: job.rangeFrom, rangeTo: job.rangeTo }),
      JSON.stringify(job.imageIssues),
      job.imageIssueCount,
      JSON.stringify(job.warnings),
      job.error,
      job.updatedAt,
      job.finishedAt,
      job.id,
      expectedSteps,
    )
    .run();
  return Number(result.meta?.changes ?? 0) > 0;
}

async function deleteJob(id: string): Promise<void> {
  await platformDb().prepare('DELETE FROM import_jobs WHERE id = ?1').bind(id).run();
}

export async function deleteCsv(job: Pick<JobState, 'csvKey'>): Promise<void> {
  if (job.csvKey) await env.BUCKET.delete(job.csvKey);
}

function importDeps(): JobDeps {
  return {
    load: loadJob,
    save: saveJob,
    runStep: (job) => (job.kind === 'posts' ? runPostsStep(job, env) : runProductsStep(job, env)),
    now: () => Date.now(),
  };
}

export async function advanceImportJob(id: string): Promise<AdvanceResult> {
  const result = await advanceJob(id, importDeps());
  if (result.job?.status === 'done') await deleteCsv(result.job);
  return result;
}

async function activeJob(tenantId: string, kind: JobKind): Promise<JobState | null> {
  const row = await platformDb()
    .prepare(`SELECT ${COLUMNS} FROM import_jobs WHERE tenant_id = ?1 AND kind = ?2 AND status IN ('queued', 'running') ORDER BY created_at DESC LIMIT 1`)
    .bind(tenantId, kind)
    .first<JobRow>();
  return row ? toJob(row) : null;
}

export async function startImportJob(input: {
  kind: JobKind;
  tenantId: string;
  origin: string;
  blogHandle: string | null;
  csv: string;
}): Promise<{ job: JobState; alreadyRunning: boolean } | { queueUnavailable: true }> {
  const running = await activeJob(input.tenantId, input.kind);
  if (running) return { job: running, alreadyRunning: true };
  const id = randomId();
  const csvKey = input.kind === 'products' ? `import-jobs/${id}.csv` : null;
  const job = newJob({ kind: input.kind, tenantId: input.tenantId, origin: input.origin, blogHandle: input.blogHandle, csvKey }, id, Date.now());
  if (csvKey) await env.BUCKET.put(csvKey, input.csv);
  await insertJob(job);
  try {
    if (!env.IMPORT_QUEUE) throw new Error('queue missing');
    await env.IMPORT_QUEUE.send({ jobId: id });
    return { job, alreadyRunning: false };
  } catch (err) {
    console.error(err instanceof Error ? err.message : 'queue send');
    await deleteJob(id);
    if (csvKey) await env.BUCKET.delete(csvKey);
    return { queueUnavailable: true };
  }
}

export async function retryImportJob(id: string): Promise<{ job: JobState } | { error: string }> {
  const job = await loadJob(id);
  if (!job) return { error: 'That import could not be found.' };
  if (job.status !== 'error') return { job };
  const next = resumeJob(job);
  next.updatedAt = Date.now();
  const saved = await saveJob(next, job.steps);
  if (!saved) return { error: 'That import changed while retrying. Reload the page.' };
  try {
    if (!env.IMPORT_QUEUE) throw new Error('queue missing');
    await env.IMPORT_QUEUE.send({ jobId: id });
  } catch (err) {
    console.error(err instanceof Error ? err.message : 'queue send');
    return { error: 'The import queue is not available. Reload the page and use Import again.' };
  }
  return { job: next };
}

export async function latestJobFor(kind: JobKind, now = Date.now()): Promise<JobState | null> {
  const row = await platformDb()
    .prepare(
      `SELECT ${COLUMNS} FROM import_jobs
       WHERE kind = ?1 AND created_at > ?2
         AND (status IN ('queued', 'running', 'error') OR (status = 'done' AND finished_at > ?3))
       ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(kind, now - DAY, now - TEN_MINUTES)
    .first<JobRow>();
  return row ? toJob(row) : null;
}

export async function sweepImportJobs(now = Date.now()): Promise<void> {
  const db = platformDb();
  await db
    .prepare(`UPDATE import_jobs SET status = 'error', error = ?1, updated_at = ?2 WHERE status IN ('queued', 'running') AND updated_at < ?3`)
    .bind(WATCHDOG_ERROR, now, now - TEN_MINUTES)
    .run();
  const { results } = await db
    .prepare(`SELECT id, csv_key FROM import_jobs WHERE status IN ('error', 'done') AND updated_at < ?1 LIMIT 3`)
    .bind(now - THREE_DAYS)
    .all<{ id: string; csv_key: string | null }>();
  const rows = results ?? [];
  if (rows.length === 0) return;
  for (const row of rows) {
    if (row.csv_key) await env.BUCKET.delete(row.csv_key);
  }
  const marks = rows.map((_, index) => `?${index + 1}`).join(', ');
  await db.prepare(`DELETE FROM import_jobs WHERE id IN (${marks})`).bind(...rows.map((row) => row.id)).run();
}
