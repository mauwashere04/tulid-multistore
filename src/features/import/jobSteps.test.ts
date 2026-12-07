import { describe, expect, it } from 'vitest';
import { MISSING_CSV, runProductsStep } from './jobSteps';
import { newJob } from './jobRunner';

describe('import job steps', () => {
  it('reports a missing CSV as a final error', async () => {
    const job = newJob(
      { kind: 'products', tenantId: 'gfg', origin: 'https://gfg.myshopify.com', blogHandle: null, csvKey: 'import-jobs/abc.csv' },
      'abc',
      1,
    );
    const bucket = { get: async () => null };
    const outcome = await runProductsStep(job, { BUCKET: bucket as never });
    expect(outcome).toEqual({ ok: false, retryable: false, error: MISSING_CSV });
  });
});
