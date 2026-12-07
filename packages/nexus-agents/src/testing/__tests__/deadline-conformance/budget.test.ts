import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { resolvePanelDeadline } from '../../../cli/voter-agents-deadline.js';
import { getSafeInnerTimeoutMs } from '../../../config/timeouts.js';
import { readRequestDeadline } from '../../../mcp/middleware/request-deadline.js';
import { TimeoutGuard } from '../../../mcp/middleware/timeout-guard.js';
import { wrapToolWithTimeout } from '../../../mcp/middleware/tool-wrapper.js';
import { toolSuccess } from '../../../mcp/tools/tool-result.js';
import { deadlinePropertyOptions, deadlineTestLogger, withDeadlineClock } from './fixtures.js';

const timeoutMs = fc.oneof(
  fc.constantFrom(1, 2, 9_999, 10_000, 30_000, 150_000, 900_000, 3_600_000),
  fc.integer({ min: 1, max: 3_600_000 })
);

describe('deadline conformance: budget selection', () => {
  it('reserves response time without expanding the proposal or the hard guard', () => {
    fc.assert(
      fc.property(timeoutMs, timeoutMs, timeoutMs, (proposal, guard, increase) => {
        const allocated = getSafeInnerTimeoutMs(proposal, guard);
        expect(allocated).toBeGreaterThanOrEqual(0);
        expect(allocated).toBeLessThanOrEqual(proposal);
        expect(allocated).toBeLessThan(guard);
        expect(getSafeInnerTimeoutMs(0, guard)).toBe(0);
        expect(getSafeInnerTimeoutMs(proposal + increase, guard)).toBeGreaterThanOrEqual(allocated);
        expect(getSafeInnerTimeoutMs(proposal, guard + increase)).toBeGreaterThanOrEqual(allocated);
      }),
      deadlinePropertyOptions
    );
  });

  it('keeps an exhausted inner budget distinct from an invalid outer timer', async () => {
    const guard = new TimeoutGuard({ enableLogging: false });
    const work = vi.fn(() => Promise.resolve('work'));
    for (const invalid of [0, -1, Number.NaN, -Infinity, Infinity]) {
      expect(() => getSafeInnerTimeoutMs(1, invalid)).toThrow(RangeError);
      expect(await guard.execute(work, { timeoutMs: invalid })).toMatchObject({
        ok: false,
        error: { code: 'INVALID_TIMEOUT' },
      });
    }
    expect(getSafeInnerTimeoutMs(0, 30_000)).toBe(0);
    expect(work).not.toHaveBeenCalled();
  });

  it('charges preparation to the correct parent even when the other lifetime is shorter', async () => {
    const scenarios = fc.record({
      requestMs: fc.integer({ min: 1, max: 800 }),
      jobMs: fc.integer({ min: 1, max: 1_600 }),
      preparationMs: fc.integer({ min: 0, max: 1_800 }),
      runsAs: fc.constantFrom('request' as const, 'async-job' as const),
    });
    await fc.assert(
      fc.asyncProperty(scenarios, async ({ requestMs, jobMs, preparationMs, runsAs }) => {
        await withDeadlineClock(async (clock) => {
          const start = clock.now();
          await clock.advanceBy(preparationMs);
          const result = resolvePanelDeadline(
            {
              timeoutMs: 5_000,
              maxRetries: 1,
              roleCount: 3,
              interDelayMs: 15,
              runsAs,
              requestDeadlineAtMs: start + requestMs,
              jobDeadlineAtMs: start + jobMs,
            },
            deadlineTestLogger
          );
          const parentMs = runsAs === 'request' ? requestMs : jobMs;
          expect(result.deadlineAtMs).toBe(start + parentMs);
          expect(result.overallDeadlineMs).toBe(Math.max(0, parentMs - preparationMs));
        });
      }),
      deadlinePropertyOptions
    );
  });
});

describe('deadline conformance: request composition', () => {
  it('narrows a nested registration cutoff after elapsed setup', async () => {
    const guards = fc.tuple(
      fc.integer({ min: 2, max: 120 }),
      fc.integer({ min: 2, max: 240 }),
      fc.integer({ min: 0, max: 240 })
    );
    await fc.assert(
      fc.asyncProperty(guards, async ([parentGuard, childGuard, setupSample]) => {
        await withDeadlineClock(async (clock) => {
          const start = clock.now();
          const setupMs = setupSample % parentGuard;
          let childCutoff: number | undefined;
          const child = wrapToolWithTimeout(
            'deadline_conformance_child',
            () => {
              childCutoff = readRequestDeadline(childGuard);
              return Promise.resolve(toolSuccess('fixture complete'));
            },
            { timeoutMs: childGuard, abortOnTimeout: true, logger: deadlineTestLogger }
          );
          const parent = wrapToolWithTimeout(
            'deadline_conformance_parent',
            async () => {
              if (setupMs > 0) await new Promise<void>((resolve) => setTimeout(resolve, setupMs));
              return child({});
            },
            { timeoutMs: parentGuard, abortOnTimeout: true, logger: deadlineTestLogger }
          );
          const result = parent({});
          await clock.advanceBy(setupMs);
          await expect(result).resolves.toEqual({
            content: [{ type: 'text', text: 'fixture complete' }],
          });
          expect(childCutoff).toBe(
            start +
              Math.min(
                getSafeInnerTimeoutMs(parentGuard, parentGuard),
                setupMs + getSafeInnerTimeoutMs(childGuard, childGuard)
              )
          );
          expect(vi.getTimerCount()).toBe(0);
        });
      }),
      deadlinePropertyOptions
    );
  });
});
