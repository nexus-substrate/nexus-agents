import { MCP_TIMEOUTS } from '../../config/timeouts.js';
import type { ErrorCategory } from '../error-envelope.js';
import { toolStructuredError, type ToolResult } from '../tools/tool-result.js';
import type { MiddlewareContext } from './middleware-chain.js';
import type { TimeoutError } from './timeout-guard.js';

const GUARD_ERROR_CATEGORIES = {
  OPERATION_TIMEOUT: 'transient',
  OPERATION_CANCELLED: 'business',
  INVALID_TIMEOUT: 'validation',
  GUARD_ERROR: 'internal',
} as const satisfies Record<TimeoutError['code'], ErrorCategory>;

export function timeoutFailure(
  error: TimeoutError,
  toolName: string,
  ctx: MiddlewareContext
): ToolResult {
  ctx.logger.debug('Timeout guard rejected operation', {
    code: error.code,
    timeoutMs: error.timeoutMs,
  });
  const timedOut = error.code === 'OPERATION_TIMEOUT';
  const hint = timedOut ? MCP_TIMEOUTS.perToolTimeoutHint[toolName] : undefined;
  const message = error.code === 'GUARD_ERROR' ? 'Guarded operation failed' : error.message;
  return toolStructuredError({
    errorCategory: GUARD_ERROR_CATEGORIES[error.code],
    isRetryable: timedOut,
    message: `${hint === undefined ? message : `${message} ${hint}`} (request: ${ctx.requestContext.requestId})`,
    detail: { code: error.code, timeoutMs: error.timeoutMs },
  });
}
