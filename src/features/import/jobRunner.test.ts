import { describe, expect, it } from 'vitest';
import {
  advanceJob,
  jobProgress,
  mergeDelta,
  newJob,
  resumeJob,
  type JobDeps,
  type JobState,
  type StepDelta,
  type StepOutcome,
} from './jobRunner';

function delta(partial: Partial<StepDelta> & Pick<StepDelta, 'from' | 'to' | 'total' | 'next'>): StepDelta {
  return {
    created: 0,
    updated: 0,
    variants: 0,
    imagesCopied: 0,
    categories: 0,
    skipped: 0,
    imageIssues: [],
    warnings: [],
    ...partial,
  };
}

function harness(steps: Array<StepOutcome | 'throw'>): { deps: JobDeps; stored: () => JobState } {
  let job = newJob({ kind: 'products', tenantId: 'gfg', origin: 'https://gfg.myshopify.com', blogHandle: null, csvKey: 'import-jobs/abc.csv' }, 'abc', 1_000);
  let clock = 1_000;
  let i = 0;
  const deps: JobDeps = {
    load: async () => ({ ...job, totals: { ...job.totals }, imageIssues: job.imageIssues.map((item) => ({ ...item })), warnings: [...job.warnings] }),
    save: async (next, expected) => {
      if (job.steps !== expected) return false;
      job = next;
      return true;
    },
    runStep: async () => {
      const step = steps[i++] ?? { ok: false, retryable: false, error: 'missing step' };
      if (step === 'throw') throw new Error('socket hang up');
      return step;
    },
    now: () => (clock += 1_000),
  };
  return { deps, stored: () => job };
}

describe('import job runner', () => {
  it('runs a 12-product import to done and sums the totals', async () => {
    const steps: StepOutcome[] = [0, 4, 8, 12, 16, 20].map((from) => ({
      ok: true,
      delta: delta({ from, to: from + 4, total: 24, next: from + 4 === 24 ? null : from + 4, created: from < 12 ? 4 : 0, updated: 0, variants: 2, imagesCopied: 1 }),
    }));
    const { deps, stored } = harness(steps);
    let again = true;
    let seenRunning = false;
    while (again) {
      const result = await advanceJob('abc', deps);
      if (result.job?.status === 'running') seenRunning = true;
      again = result.again;
    }
    expect(seenRunning).toBe(true);
    expect(stored().status).toBe('done');
    expect(stored().cursor).toBe(24);
    expect(stored().totals.created).toBe(12);
    expect(stored().totals.variants).toBe(12);
    expect(stored().totals.imagesCopied).toBe(6);
    expect(stored().finishedAt).not.toBeNull();
  });

  it('retries a transient failure twice, then counts the success once', async () => {
    const { deps, stored } = harness([
      { ok: false, retryable: true, error: 'D1 busy' },
      { ok: false, retryable: true, error: 'D1 busy' },
      { ok: true, delta: delta({ from: 0, to: 4, total: 24, next: 4, created: 4 }) },
      { ok: true, delta: delta({ from: 4, to: 24, total: 24, next: null, created: 8 }) },
    ]);
    const first = await advanceJob('abc', deps);
    expect(first.again).toBe(true);
    expect(first.delaySeconds).toBe(10);
    expect(first.job?.attempts).toBe(1);
    expect(first.job?.totals.created).toBe(0);
    const second = await advanceJob('abc', deps);
    expect(second.job?.attempts).toBe(2);
    await advanceJob('abc', deps);
    await advanceJob('abc', deps);
    expect(stored().status).toBe('done');
    expect(stored().totals.created).toBe(12);
  });

  it('stops on the third failure and keeps the cursor', async () => {
    const { deps, stored } = harness([
      { ok: false, retryable: true, error: 'network' },
      { ok: false, retryable: true, error: 'network' },
      { ok: false, retryable: true, error: 'network' },
    ]);
    await advanceJob('abc', deps);
    await advanceJob('abc', deps);
    const third = await advanceJob('abc', deps);
    expect(third.again).toBe(false);
    expect(stored().status).toBe('error');
    expect(stored().error).toBe('network');
    expect(stored().cursor).toBe(0);
    expect(stored().totals.created).toBe(0);
  });

  it('resumes an error from the same cursor and does not count twice', async () => {
    const { deps, stored } = harness([
      { ok: true, delta: delta({ from: 0, to: 4, total: 24, next: 4, created: 4 }) },
      { ok: false, retryable: false, error: 'bad host' },
      { ok: true, delta: delta({ from: 4, to: 24, total: 24, next: null, created: 0, updated: 8 }) },
    ]);
    await advanceJob('abc', deps);
    await advanceJob('abc', deps);
    expect(stored().status).toBe('error');
    expect(stored().cursor).toBe(4);
    const resumed = resumeJob(stored());
    expect(resumed.status).toBe('queued');
    expect(resumed.cursor).toBe(4);
    expect(resumed.attempts).toBe(0);
    expect(resumeJob(newJob({ kind: 'products', tenantId: 'gfg', origin: 'https://gfg.myshopify.com', blogHandle: null, csvKey: null }, 'x', 1)).status).toBe('queued');
    stored().status = resumed.status;
    stored().attempts = 0;
    stored().error = null;
    await advanceJob('abc', deps);
    expect(stored().status).toBe('done');
    expect(stored().totals.created).toBe(4);
    expect(stored().totals.updated).toBe(8);
  });

  it('retries a thrown step, then stores the safe message', async () => {
    const { deps, stored } = harness(['throw', 'throw', 'throw']);
    const first = await advanceJob('abc', deps);
    expect(first.again).toBe(true);
    expect(first.job?.error).toBeNull();
    await advanceJob('abc', deps);
    const third = await advanceJob('abc', deps);
    expect(third.again).toBe(false);
    expect(stored().status).toBe('error');
    expect(stored().error).toBe('The step failed unexpectedly.');
  });

  it('aggregates, dedupes and caps image issues without changing a healthy status', async () => {
    const issues = Array.from({ length: 301 }, (_, n) => ({ product: 'Hat', url: `https://cdn.shopify.com/${n}.jpg`, message: '404' }));
    issues.push({ product: 'Hat', url: 'https://cdn.shopify.com/0.jpg', message: '404' });
    const { deps, stored } = harness([
      { ok: true, delta: delta({ from: 0, to: 4, total: 8, next: 4, imageIssues: issues.slice(0, 200), warnings: ['Same', 'Same', 'Other'] }) },
      { ok: true, delta: delta({ from: 4, to: 8, total: 8, next: null, imageIssues: issues.slice(200) }) },
    ]);
    const mid = await advanceJob('abc', deps);
    expect(mid.job?.status).toBe('running');
    await advanceJob('abc', deps);
    expect(stored().status).toBe('done');
    expect(stored().imageIssues).toHaveLength(300);
    expect(stored().imageIssueCount).toBe(302);
    expect(stored().warnings).toEqual(['Same', 'Other']);
  });

  it('ignores a duplicate message on a done job and a stale save', async () => {
    const { deps, stored } = harness([{ ok: true, delta: delta({ from: 0, to: 4, total: 4, next: null, created: 4 }) }]);
    await advanceJob('abc', deps);
    const again = await advanceJob('abc', deps);
    expect(again.again).toBe(false);
    expect(stored().totals.created).toBe(4);
    const stale = harness([{ ok: true, delta: delta({ from: 0, to: 4, total: 4, next: null, created: 9 }) }]);
    stale.deps.save = async () => false;
    const missed = await advanceJob('abc', stale.deps);
    expect(missed.again).toBe(false);
    expect(missed.job?.totals.created).toBe(0);
    expect(stale.stored().totals.created).toBe(0);
  });

  it('allows one non-advancing step and errors on the third', async () => {
    const stuck = (): StepOutcome => ({ ok: true, delta: delta({ from: 4, to: 4, total: 24, next: 4, categories: 1 }) });
    const { deps, stored } = harness([stuck(), stuck(), stuck()]);
    stored().cursor = 4;
    const once = await advanceJob('abc', deps);
    expect(once.again).toBe(true);
    expect(once.job?.status).toBe('running');
    expect(once.job?.totals.categories).toBe(1);
    await advanceJob('abc', deps);
    const third = await advanceJob('abc', deps);
    expect(third.again).toBe(false);
    expect(stored().status).toBe('error');
    expect(stored().error).toBe('The import stopped making progress. Press Retry.');
    expect(stored().cursor).toBe(4);
  });

  it('reports progress for both kinds', () => {
    const base = newJob({ kind: 'products', tenantId: 'gfg', origin: 'https://gfg.myshopify.com', blogHandle: null, csvKey: null }, 'abc', 1);
    const at = (cursor: number, status: JobState['status'] = 'running'): JobState => ({ ...base, cursor, total: 24, status, rangeFrom: cursor - 1, rangeTo: cursor });
    expect(jobProgress(at(0, 'queued')).percent).toBe(0);
    expect(jobProgress(at(6))).toMatchObject({ percent: 25, productsDone: 6, productsTotal: 12, phase: 'Step 1 of 2: importing products' });
    expect(jobProgress(at(12)).phase).toBe('Step 2 of 2: linking categories');
    expect(jobProgress(at(12)).percent).toBe(50);
    expect(jobProgress(at(23)).percent).toBe(95);
    expect(jobProgress({ ...at(24), status: 'done' }).percent).toBe(100);
    const posts = { ...base, kind: 'posts' as const, cursor: 3, total: 9, status: 'running' as const, rangeFrom: 2, rangeTo: 4 };
    expect(jobProgress(posts)).toMatchObject({ text: 'Importing posts 3-4 of 9', phase: 'Importing posts', productsDone: 3, productsTotal: 9 });
    const merged = emptyJobTotals();
    void merged;
  });
});

function emptyJobTotals() {
  const job = newJob({ kind: 'products', tenantId: 'gfg', origin: 'https://gfg.myshopify.com', blogHandle: null, csvKey: null }, 'abc', 1);
  mergeDelta(job.totals, delta({ from: 0, to: 1, total: 2, next: 1, created: 1, warnings: ['a'] }), job);
  expect(job.totals.created).toBe(1);
  expect(job.warnings).toEqual(['a']);
  return job.totals;
}
