/** Pure import-job state machine. No database, queue or network imports. */

export type JobStatus = 'queued' | 'running' | 'done' | 'error';
export type JobKind = 'products' | 'posts';

export interface JobTotals {
  created: number;
  updated: number;
  variants: number;
  imagesCopied: number;
  categories: number;
  skipped: number;
}

export interface JobImageIssue {
  product: string;
  url: string;
  message: string;
}

export interface JobState {
  id: string;
  kind: JobKind;
  tenantId: string;
  origin: string;
  blogHandle: string | null;
  status: JobStatus;
  cursor: number;
  total: number;
  steps: number;
  attempts: number;
  noProgress: number;
  totals: JobTotals;
  imageIssues: JobImageIssue[];
  imageIssueCount: number;
  warnings: string[];
  error: string | null;
  csvKey: string | null;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
  /** Last batch range, kept so the progress line can say "3-4 of 24". */
  rangeFrom: number;
  rangeTo: number;
}

export interface StepDelta {
  from: number;
  to: number;
  total: number;
  next: number | null;
  created: number;
  updated: number;
  variants: number;
  imagesCopied: number;
  categories: number;
  skipped: number;
  imageIssues: JobImageIssue[];
  warnings: string[];
}

export type StepOutcome = { ok: true; delta: StepDelta } | { ok: false; error: string; retryable: boolean };

export interface JobDeps {
  load(id: string): Promise<JobState | null>;
  save(job: JobState, expectedSteps: number): Promise<boolean>;
  runStep(job: JobState): Promise<StepOutcome>;
  now(): number;
}

export interface JobInput {
  kind: JobKind;
  tenantId: string;
  origin: string;
  blogHandle: string | null;
  csvKey: string | null;
}

export const UNEXPECTED_STEP = 'The step failed unexpectedly.';
export const NO_PROGRESS = 'The import stopped making progress. Press Retry.';

export function emptyTotals(): JobTotals {
  return { created: 0, updated: 0, variants: 0, imagesCopied: 0, categories: 0, skipped: 0 };
}

export function newJob(input: JobInput, id: string, now: number): JobState {
  return {
    id,
    kind: input.kind,
    tenantId: input.tenantId,
    origin: input.origin,
    blogHandle: input.blogHandle,
    status: 'queued',
    cursor: 0,
    total: 0,
    steps: 0,
    attempts: 0,
    noProgress: 0,
    totals: emptyTotals(),
    imageIssues: [],
    imageIssueCount: 0,
    warnings: [],
    error: null,
    csvKey: input.csvKey,
    createdAt: now,
    updatedAt: now,
    finishedAt: null,
    rangeFrom: 0,
    rangeTo: 0,
  };
}

function copyJob(job: JobState): JobState {
  return {
    ...job,
    totals: { ...job.totals },
    imageIssues: job.imageIssues.map((item) => ({ ...item })),
    warnings: [...job.warnings],
  };
}

export function mergeDelta(totals: JobTotals, delta: StepDelta, job: Pick<JobState, 'imageIssues' | 'imageIssueCount' | 'warnings'>): void {
  totals.created += delta.created;
  totals.updated += delta.updated;
  totals.variants += delta.variants;
  totals.imagesCopied += delta.imagesCopied;
  totals.categories += delta.categories;
  totals.skipped += delta.skipped;
  const seen = new Set(job.imageIssues.map((item) => `${item.url}\u0000${item.product}`));
  for (const issue of delta.imageIssues) {
    job.imageIssueCount += 1;
    const key = `${issue.url}\u0000${issue.product}`;
    if (seen.has(key) || job.imageIssues.length >= 300) continue;
    seen.add(key);
    job.imageIssues.push({ product: issue.product, url: issue.url, message: issue.message });
  }
  for (const warning of delta.warnings) {
    if (job.warnings.includes(warning) || job.warnings.length >= 20) continue;
    job.warnings.push(warning);
  }
}

export function jobProgress(job: JobState): {
  percent: number;
  text: string;
  phase: string;
  productsDone: number;
  productsTotal: number;
} {
  const half = Math.floor(job.total / 2);
  const productsTotal = job.kind === 'posts' ? job.total : half;
  const productsDone = job.kind === 'posts' ? Math.min(job.cursor, job.total) : Math.min(job.cursor, half);
  const percent = job.status === 'done' ? 100 : job.total === 0 ? 0 : Math.floor((job.cursor * 100) / job.total);
  const span = job.rangeTo > job.rangeFrom ? `${job.rangeFrom + 1}-${job.rangeTo}` : String(job.cursor);
  const text = job.kind === 'posts' ? `Importing posts ${span} of ${job.total}` : `Importing ${span} of ${job.total}`;
  const phase = job.kind === 'posts' ? 'Importing posts' : job.cursor < half ? 'Step 1 of 2: importing products' : 'Step 2 of 2: linking categories';
  return { percent, text, phase, productsDone, productsTotal };
}

export interface AdvanceResult {
  job: JobState | null;
  again: boolean;
  delaySeconds: number;
}

export async function advanceJob(id: string, deps: JobDeps): Promise<AdvanceResult> {
  const loaded = await deps.load(id);
  if (!loaded || loaded.status === 'done' || loaded.status === 'error') return { job: loaded, again: false, delaySeconds: 0 };
  const original = copyJob(loaded);
  const expected = loaded.steps;
  const job = copyJob(loaded);
  if (job.status === 'queued') job.status = 'running';

  let outcome: StepOutcome;
  try {
    outcome = await deps.runStep(job);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    outcome = { ok: false, retryable: true, error: UNEXPECTED_STEP };
  }

  let again = false;
  let delaySeconds = 0;
  if (outcome.ok) {
    const delta = outcome.delta;
    job.total = delta.total;
    job.rangeFrom = delta.from;
    job.rangeTo = delta.to;
    if (delta.next === null) {
      mergeDelta(job.totals, delta, job);
      job.status = 'done';
      job.finishedAt = deps.now();
      job.attempts = 0;
      job.noProgress = 0;
      job.steps += 1;
      job.cursor = delta.to;
    } else if (delta.next <= job.cursor) {
      job.noProgress += 1;
      if (job.noProgress >= 3) {
        job.status = 'error';
        job.error = NO_PROGRESS;
      } else {
        mergeDelta(job.totals, delta, job);
        job.cursor = delta.next;
        job.steps += 1;
        job.attempts = 0;
        again = true;
      }
    } else {
      mergeDelta(job.totals, delta, job);
      job.cursor = delta.next;
      job.steps += 1;
      job.attempts = 0;
      job.noProgress = 0;
      again = true;
    }
  } else {
    job.attempts += 1;
    if (outcome.retryable && job.attempts < 3) {
      job.status = 'running';
      again = true;
      delaySeconds = 10;
    } else {
      job.status = 'error';
      job.error = outcome.error;
    }
  }
  job.updatedAt = deps.now();
  const saved = await deps.save(job, expected);
  if (!saved) return { job: original, again: false, delaySeconds: 0 };
  return { job, again, delaySeconds };
}

/** Only an error job goes back to queued. The cursor, totals and image issues stay. */
export function resumeJob(job: JobState): JobState {
  if (job.status !== 'error') return job;
  return { ...copyJob(job), status: 'queued', attempts: 0, noProgress: 0, error: null };
}
