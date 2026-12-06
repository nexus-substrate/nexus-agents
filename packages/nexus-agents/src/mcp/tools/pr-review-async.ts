import { randomUUID } from 'node:crypto';
import type { ILogger } from '../../core/index.js';
import { runAsJob } from '../jobs/run-as-job.js';
import { attachPartialsOnCancel } from './consensus-vote-cancelled.js';
import type { PrReviewInput } from './pr-review-tool.js';
import type { ReviewSanitizationInput } from './pr-review-record-producer.js';
import type { ToolResult } from './tool-result.js';

interface ReviewJobOptions {
  readonly jobId: string;
  readonly signal: AbortSignal;
  readonly onVoteCollected: () => void;
  readonly jobDeadlineAtMs: number;
}

export function dispatchPrReview(
  input: PrReviewInput,
  logger: ILogger,
  sanitization: ReviewSanitizationInput,
  run: (options: ReviewJobOptions) => Promise<ToolResult>
): ToolResult {
  return runAsJob({
    toolName: 'pr_review',
    input: { ...input, sanitization },
    idempotencyKey: input.idempotencyKey,
    freshJobId: () => `pr-${randomUUID()}`,
    // #5393: arity 5 — signal, per-seat heartbeat, and job deadline.
    run: (jobId, _input, signal, onVoteCollected, jobDeadlineAtMs) =>
      attachPartialsOnCancel(
        jobId,
        'pr_review',
        run({ jobId, signal, onVoteCollected, jobDeadlineAtMs })
      ),
    logger,
  });
}
