import { vi } from 'vitest';
import type { ILogger } from '../../../core/index.js';

const WALL_EPOCH_MS = Date.UTC(2026, 0, 1);

export interface DeadlineTestClock {
  /** UTC wall clock for request cutoffs and audit timestamps. */
  now(): number;
  /** Monotonic time for elapsed budgets. */
  monotonicNow(): number;
  advanceBy(ms: number): Promise<void>;
  shiftWallBy(ms: number): void;
}

/** Each scenario owns its timers. Do not run these scenarios concurrently in one worker. */
export async function withDeadlineClock<T>(
  run: (clock: DeadlineTestClock) => Promise<T>
): Promise<T> {
  vi.useFakeTimers({
    toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
  });
  vi.setSystemTime(WALL_EPOCH_MS);
  try {
    return await run({
      now: () => Date.now(),
      monotonicNow: () => performance.now(),
      advanceBy: async (ms) => {
        await vi.advanceTimersByTimeAsync(ms);
      },
      shiftWallBy: (ms) => vi.setSystemTime(Date.now() + ms),
    });
  } finally {
    vi.useRealTimers();
  }
}

const seed = Number(process.env['DEADLINE_CONFORMANCE_SEED'] ?? '20261207');
if (!Number.isInteger(seed) || seed < -2_147_483_648 || seed > 2_147_483_647) {
  throw new RangeError('DEADLINE_CONFORMANCE_SEED must be a signed 32-bit integer');
}
const path = process.env['DEADLINE_CONFORMANCE_PATH'];

export const deadlinePropertyOptions = { seed, numRuns: 32, ...(path !== undefined && { path }) };

export const deadlineTestLogger: ILogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => deadlineTestLogger,
  setLevel: () => undefined,
};
