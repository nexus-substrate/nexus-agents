/**
 * Panel cancellation at the seat level (#6729).
 *
 * #5393 threaded `cancel_job`'s signal as far as the vote launcher, which
 * stopped LAUNCHING seats but let every seat already inside its adapter call
 * run to completion — minutes of quota after the cancel, with the job holding
 * its async concurrency slot until the slowest seat settled. These helpers
 * carry the same signal into each seat's adapter call.
 *
 * @module cli/voter-cancel
 */
import { createLogger } from '../core/logger.js';
import { warmModelMetadata } from '../adapters/model-metadata.js';
import { UNRESOLVED_MODEL_ID } from '../config/model-equivalence.js';
import type { IModelAdapter } from '../core/types/model.js';
import { raceAbort } from '../adapters/abort-utils.js';
import { delay } from '../utils/async-utils.js';

/** The error a seat records when the panel was cancelled before or during its attempts. */
const SEAT_CANCELLED_MESSAGE = 'cancelled while this voter was in flight';

/**
 * Read through a function (#5393): a narrowed `signal?.aborted` check is
 * unsound across an `await`, where the whole point is that it can flip.
 */
export function isCancelled(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/**
 * The signal a seat's adapter call runs under: its own deadline and, when the
 * panel has one, its upstream abort (caller cancel or overall cutoff).
 * `AbortSignal.any` keeps the reason of whichever source fired — a
 * `TimeoutError` for either deadline, the caller's reason for a cancel — so
 * the adapter's classifier (#6709,
 * `isTimeoutAbortReason`) records a cancel as a cancel and a deadline as a
 * timeout.
 */
export function seatSignal(timeoutMs: number, cancel: AbortSignal | undefined): AbortSignal {
  const deadline = AbortSignal.timeout(timeoutMs);
  return cancel === undefined ? deadline : AbortSignal.any([deadline, cancel]);
}

/**
 * Await an adapter call unless the upstream signal aborts first. The signal is
 * also handed to the adapter, which stops its subprocess or request; this
 * covers an adapter that ignores it, so a cancelled seat is never awaited to
 * completion. Absent signal ⇒ a plain await.
 */
export function unlessCancelled<T>(call: Promise<T>, cancel: AbortSignal | undefined): Promise<T> {
  return raceAbort(call, cancel);
}

/** Stop retry backoff promptly when the upstream panel deadline/cancel fires. */
export async function waitForVoteRetry(
  delayMs: number,
  signal: AbortSignal | undefined
): Promise<boolean> {
  try {
    await unlessCancelled(delay(delayMs), signal);
    return !isCancelled(signal);
  } catch (error: unknown) {
    if (isCancelled(signal)) return false;
    throw error;
  }
}

/** The failed-attempt result for a cancelled seat, keeping the last real error when there was one. */
export function cancelledSeat(lastError: string): { ok: false; error: string } {
  const error =
    lastError !== '' ? `${SEAT_CANCELLED_MESSAGE}: ${lastError}` : SEAT_CANCELLED_MESSAGE;
  return { ok: false, error };
}

/** True for an error that {@link cancelledSeat} produced, with or without a carried last error. */
export function isCancelledSeatError(error: string | undefined): boolean {
  return error?.startsWith(SEAT_CANCELLED_MESSAGE) === true;
}

export async function resolveSeatTimeout(
  adapter: IModelAdapter,
  timeoutMs: number,
  cancel: AbortSignal | undefined,
  role: string
): Promise<{ ok: true; remainingMs: number } | { ok: false; error: string }> {
  if (isCancelled(cancel)) return cancelledSeat('');
  // The proxy selects its model lazily. Resolve it before packing the first
  // prompt, charging detection against the same seat timeout.
  let remainingMs = timeoutMs;
  if (adapter.modelId === UNRESOLVED_MODEL_ID) {
    const start = performance.now();
    const signal = seatSignal(timeoutMs, cancel);
    try {
      await warmModelMetadata([adapter], signal);
    } catch {
      if (!signal.aborted)
        createLogger({ component: 'voter-execution' }).warn(
          'Model detection unavailable before vote packing',
          { role }
        );
    }
    if (isCancelled(cancel)) return cancelledSeat('');
    remainingMs -= Math.ceil(performance.now() - start);
    if (signal.aborted || remainingMs <= 0)
      return { ok: false, error: 'Vote timeout during model detection' };
  }
  return { ok: true, remainingMs };
}
