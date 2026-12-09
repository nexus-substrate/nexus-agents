import { AsyncLocalStorage } from 'node:async_hooks';
import { getSafeInnerTimeoutMs } from '../../config/timeouts.js';

/** The local request's work cutoff, captured before the middleware chain runs. */
export const requestDeadlineStorage = new AsyncLocalStorage<number>();

export function readRequestDeadline(guardMs: number): number {
  return requestDeadlineStorage.getStore() ?? Date.now() + getSafeInnerTimeoutMs(guardMs, guardMs);
}
