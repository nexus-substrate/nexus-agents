import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { isCallerCancelled } from '../../../adapters/abort-utils.js';
import { executeCliRetryLoop } from '../../../cli-adapters/cli-retry-loop.js';
import type { CliError } from '../../../cli-adapters/types.js';
import { err } from '../../../core/index.js';
import { deadlinePropertyOptions, deadlineTestLogger, withDeadlineClock } from './fixtures.js';

const retryConfig = {
  allowRetry: true,
  baseDelayMs: 10,
  maxDelayMs: 100,
  cli: 'claude',
  logger: deadlineTestLogger,
} as const;

function rateLimit(retryAfterMs: number): CliError {
  return {
    code: 'RATE_LIMITED',
    message: 'Fixture rate limit',
    cli: 'claude',
    retryable: true,
    retryAfterMs,
  };
}

describe('deadline conformance: retry admission', () => {
  it('charges each attempt and backoff against one monotonic budget through wall-clock jumps', async () => {
    const scenarios = fc.record({
      budgetMs: fc.integer({ min: 1, max: 500 }),
      attemptMs: fc.integer({ min: 1, max: 50 }),
      retryAfterMs: fc.integer({ min: 1, max: 100 }),
      maxRetries: fc.integer({ min: 0, max: 4 }),
      wallShiftMs: fc.integer({ min: -20_000, max: 20_000 }),
    });
    await fc.assert(
      fc.asyncProperty(scenarios, async (scenario) => {
        await withDeadlineClock(async (clock) => {
          const { budgetMs, attemptMs, retryAfterMs, maxRetries, wallShiftMs } = scenario;
          const start = clock.monotonicNow();
          const error = rateLimit(retryAfterMs);
          const starts: number[] = [];
          const result = executeCliRetryLoop(
            async () => {
              starts.push(clock.monotonicNow() - start);
              clock.shiftWallBy(wallShiftMs);
              await new Promise<void>((resolve) => setTimeout(resolve, attemptMs));
              return err(error);
            },
            {
              ...retryConfig,
              maxRetries,
              remainingMs: () => start + budgetMs - clock.monotonicNow(),
            }
          );

          const cycleMs = attemptMs + retryAfterMs;
          await clock.advanceBy((maxRetries + 1) * cycleMs);
          expect(starts).toEqual(
            Array.from({ length: maxRetries + 1 }, (_, index) => index * cycleMs).filter(
              (offset) => offset < budgetMs
            )
          );
          const failure = await result;
          expect(failure.ok).toBe(false);
          if (!failure.ok) expect(failure.error).toBe(error);
        });
      }),
      deadlinePropertyOptions
    );
  });

  it('cancels admitted backoff before it can start another attempt', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 2, max: 100 }), async (retryAfterMs) => {
        await withDeadlineClock(async (clock) => {
          const controller = new AbortController();
          const execute = vi.fn(() => Promise.resolve(err(rateLimit(retryAfterMs))));
          const result = executeCliRetryLoop(execute, {
            ...retryConfig,
            signal: controller.signal,
            maxRetries: 2,
            remainingMs: () => 500 - clock.monotonicNow(),
          });
          const cancellationMs = Math.floor(retryAfterMs / 2);
          setTimeout(() => {
            controller.abort();
          }, cancellationMs);
          let settledAt: number | undefined;
          void result.then(() => {
            settledAt = clock.monotonicNow();
          });

          await clock.advanceBy(cancellationMs);
          const failure = await result;
          expect(failure.ok).toBe(false);
          if (!failure.ok) expect(isCallerCancelled(failure.error)).toBe(true);
          expect(settledAt).toBe(cancellationMs);
          expect(vi.getTimerCount()).toBe(0);
          await clock.advanceBy(retryAfterMs * 3);
          expect(execute).toHaveBeenCalledTimes(1);
        });
      }),
      deadlinePropertyOptions
    );
  });
});
