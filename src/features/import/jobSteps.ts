/** One batch of a background import. The runner and its budget are unchanged. */
import { env } from 'cloudflare:workers';
import { tenantStoragePrefix } from '../storage';
import { createR2Storage } from '../storage/r2';
import { tenantDb } from '../tenant/context';
import { DEFAULT_SHARD } from '../tenant/registry';
import type { JobState, StepDelta, StepOutcome } from './jobRunner';
import { CSV_ERROR, ORIGIN_ERROR, runShopifyImport, type ShopifyRunResult } from './shopifyRunner';
import { runShopifyBlogImport, type ShopifyBlogRunResult } from './shopifyBlogRunner';

export const MISSING_CSV = 'The uploaded CSV is no longer available. Start the import again.';

type BucketEnv = { BUCKET: typeof env.BUCKET };

export function deltaFromProducts(result: Extract<ShopifyRunResult, { ok: true }>): StepDelta {
  return {
    from: result.range.from,
    to: result.range.to,
    total: result.range.total,
    next: result.next,
    created: result.apply?.productsCreated ?? 0,
    updated: result.apply?.productsUpdated ?? 0,
    variants: (result.apply?.variantsCreated ?? 0) + (result.apply?.variantsUpdated ?? 0),
    imagesCopied: result.counts.imagesCopied,
    categories: result.counts.categoriesCreated,
    skipped: result.counts.imagesSkipped,
    imageIssues: result.imageIssues.map((issue) => ({ product: issue.product ?? '', url: issue.url, message: issue.message })),
    warnings: result.warnings,
  };
}

export function deltaFromPosts(result: Extract<ShopifyBlogRunResult, { ok: true }>): StepDelta {
  return {
    from: result.range.from,
    to: result.range.to,
    total: result.range.total,
    next: result.next,
    created: result.counts.postsCreated,
    updated: result.counts.postsUpdated,
    variants: 0,
    imagesCopied: result.counts.imagesCopied,
    categories: 0,
    skipped: result.counts.imagesSkipped,
    imageIssues: result.imageIssues.map((issue) => ({ product: issue.product ?? '', url: issue.url, message: issue.message })),
    warnings: result.warnings,
  };
}

function storeFor(job: JobState, bucket: BucketEnv['BUCKET']) {
  return {
    db: tenantDb({ id: job.tenantId, shard: DEFAULT_SHARD }),
    storage: createR2Storage(bucket, tenantStoragePrefix(job.tenantId)),
    fetch: (url: string, init?: { redirect?: 'follow' | 'manual' | 'error' }) => fetch(url, init),
  };
}

export async function runProductsStep(job: JobState, stepEnv: BucketEnv): Promise<StepOutcome> {
  if (!job.csvKey) return { ok: false, retryable: false, error: MISSING_CSV };
  const object = await stepEnv.BUCKET.get(job.csvKey);
  if (!object) return { ok: false, retryable: false, error: MISSING_CSV };
  const csv = await object.text();
  const result = await runShopifyImport({
    ...storeFor(job, stepEnv.BUCKET),
    origin: job.origin,
    csv,
    dryRun: false,
    start: job.cursor,
  });
  if (!result.ok) {
    const retryable = result.rowErrors.length === 0 && result.error !== ORIGIN_ERROR && result.error !== CSV_ERROR;
    return { ok: false, retryable, error: result.error };
  }
  return { ok: true, delta: deltaFromProducts(result) };
}

export async function runPostsStep(job: JobState, stepEnv: BucketEnv): Promise<StepOutcome> {
  const result = await runShopifyBlogImport({
    ...storeFor(job, stepEnv.BUCKET),
    origin: job.origin,
    blog: job.blogHandle || 'guides',
    dryRun: false,
    start: job.cursor,
  });
  if (!result.ok) return { ok: false, retryable: true, error: result.error };
  return { ok: true, delta: deltaFromPosts(result) };
}
