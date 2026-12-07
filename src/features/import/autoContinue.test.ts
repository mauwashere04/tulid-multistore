import { describe, expect, it } from 'vitest';
import { runLoop, type BatchReply } from './autoContinue';
import type { StepDelta } from './jobRunner';

function step(from: number, to: number, total: number, extra: Partial<StepDelta> = {}): BatchReply {
  return {
    ok: true,
    delta: {
      from,
      to,
      total,
      next: to >= total ? null : to,
      created: extra.created ?? 1,
      updated: 0,
      variants: extra.variants ?? 0,
      imagesCopied: extra.imagesCopied ?? 0,
      categories: 0,
      skipped: 0,
      imageIssues: extra.imageIssues ?? [],
      warnings: [],
    },
  };
}

describe('import auto-continue', () => {
  it('finishes after N batches', async () => {
    const sent: Array<number | null> = [];
    const result = await runLoop({
      send: async (cursor) => {
        sent.push(cursor);
        const from = cursor ?? 0;
        return step(from, from + 4, 12);
      },
      onUpdate: () => {},
      shouldPause: () => false,
    });
    expect(sent).toEqual([null, 4, 8]);
    expect(result.status).toBe('done');
    expect(result.totals.created).toBe(3);
  });

  it('pauses after the current batch and resumes', async () => {
    let pause = true;
    const first = await runLoop({
      send: async () => step(0, 4, 12),
      onUpdate: () => {},
      shouldPause: () => pause,
    });
    expect(first.status).toBe('paused');
    expect(first.cursor).toBe(4);
    pause = false;
    const sent: Array<number | null> = [];
    const second = await runLoop({
      start: first.cursor,
      send: async (cursor) => {
        sent.push(cursor);
        const from = cursor ?? 0;
        return step(from, from + 4, 12);
      },
      onUpdate: () => {},
      shouldPause: () => false,
    });
    expect(sent[0]).toBe(4);
    expect(second.status).toBe('done');
  });

  it('stops on an error and a retry resends the same cursor', async () => {
    const result = await runLoop({
      start: 4,
      send: async () => ({ ok: false, error: 'network' }),
      onUpdate: () => {},
      shouldPause: () => false,
    });
    expect(result.status).toBe('error');
    expect(result.cursor).toBe(4);
    const sent: Array<number | null> = [];
    await runLoop({
      start: result.cursor,
      send: async (cursor) => {
        sent.push(cursor);
        return step(4, 12, 12);
      },
      onUpdate: () => {},
      shouldPause: () => false,
    });
    expect(sent[0]).toBe(4);
  });

  it('stops when the cursor does not move three times', async () => {
    const result = await runLoop({
      start: 4,
      send: async () => step(4, 4, 12),
      onUpdate: () => {},
      shouldPause: () => false,
    });
    expect(result.status).toBe('error');
    expect(result.error).toBe('The import stopped making progress. Press Retry.');
  });

  it('adds totals and image issues across batches', async () => {
    const result = await runLoop({
      send: async (cursor) => {
        const from = cursor ?? 0;
        return step(from, from + 6, 12, {
          created: 2,
          imagesCopied: 3,
          imageIssues: [{ product: 'Hat', url: `https://cdn.shopify.com/${from}.jpg`, message: '404' }],
        });
      },
      onUpdate: () => {},
      shouldPause: () => false,
    });
    expect(result.totals.created).toBe(4);
    expect(result.totals.imagesCopied).toBe(6);
    expect(result.imageIssueCount).toBe(2);
    expect(result.imageIssues).toHaveLength(2);
  });
});
