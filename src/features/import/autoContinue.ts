/** Client-side batch loop used when the import queue binding is absent. */
import { emptyTotals, mergeDelta, type JobImageIssue, type JobTotals, type StepDelta } from './jobRunner';

export type BatchReply = { ok: true; delta: StepDelta } | { ok: false; error: string };

export interface LoopState {
  status: 'running' | 'paused' | 'done' | 'error';
  cursor: number | null;
  totals: JobTotals;
  imageIssues: JobImageIssue[];
  imageIssueCount: number;
  warnings: string[];
  error: string;
  percent: number;
  text: string;
}

export async function runLoop(options: {
  send: (cursor: number | null) => Promise<BatchReply>;
  onUpdate: (state: LoopState) => void;
  shouldPause: () => boolean;
  start?: number | null;
}): Promise<LoopState> {
  let cursor = options.start ?? null;
  let same = 0;
  let totalUnits = 0;
  let text = '';
  const totals = emptyTotals();
  const bag = { imageIssues: [] as JobImageIssue[], imageIssueCount: 0, warnings: [] as string[] };
  const publish = (status: LoopState['status'], error = ''): LoopState => {
    const state: LoopState = {
      status,
      cursor,
      totals: { ...totals },
      imageIssues: bag.imageIssues.map((item) => ({ ...item })),
      imageIssueCount: bag.imageIssueCount,
      warnings: [...bag.warnings],
      error,
      percent: status === 'done' ? 100 : totalUnits === 0 ? 0 : Math.floor(((cursor ?? 0) * 100) / totalUnits),
      text,
    };
    options.onUpdate(state);
    return state;
  };

  for (;;) {
    const reply = await options.send(cursor);
    if (!reply.ok) return publish('error', reply.error);
    const previous = cursor;
    mergeDelta(totals, reply.delta, bag);
    totalUnits = reply.delta.total;
    cursor = reply.delta.next;
    const span = reply.delta.to > reply.delta.from ? `${reply.delta.from + 1}-${reply.delta.to}` : String(cursor ?? 0);
    text = `Importing ${span} of ${totalUnits}`;
    if (reply.delta.next === null) return publish('done');
    if (reply.delta.next === previous) {
      same += 1;
      if (same >= 3) return publish('error', 'The import stopped making progress. Press Retry.');
    } else {
      same = 0;
    }
    publish('running');
    if (options.shouldPause()) return publish('paused');
  }
}
