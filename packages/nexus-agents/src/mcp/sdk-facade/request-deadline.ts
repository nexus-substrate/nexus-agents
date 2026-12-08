import { raceAbort } from '../../adapters/abort-utils.js';

/** An independent total deadline. SDK progress can reset only its own idle timer. */
export async function withMcpRequestDeadline<T>(
  durationMs: number,
  caller: AbortSignal | undefined,
  request: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  if (!Number.isFinite(durationMs) || durationMs <= 0 || durationMs > 2_147_483_647) {
    throw new RangeError('Invalid MCP request duration');
  }
  const controller = new AbortController();
  const signal =
    caller === undefined ? controller.signal : AbortSignal.any([caller, controller.signal]);
  signal.throwIfAborted();
  const timeout = setTimeout(() => {
    controller.abort(new DOMException('MCP request deadline exceeded', 'TimeoutError'));
  }, durationMs);
  try {
    const result = await raceAbort(request(signal), signal);
    signal.throwIfAborted();
    return result;
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
