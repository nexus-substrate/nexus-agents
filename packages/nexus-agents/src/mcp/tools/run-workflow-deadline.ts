import { isTimeoutAbortReason, raceAbort } from '../../adapters/abort-utils.js';
import { raceAgainstDeadline } from '../../core/race/race-against-deadline.js';
import type { IWorkflowEngine } from '../../core/index.js';
import { errorResponse, type ToolResponse } from './run-workflow-helpers.js';
import { toolStructuredError } from './tool-result.js';

export interface WorkflowRunScope {
  readonly deadlineAtMs: number;
  readonly signal: AbortSignal;
  readonly onPhaseComplete?: () => void;
}

export type EngineRunOptions = NonNullable<Parameters<IWorkflowEngine['execute']>[2]>;

export function workflowEngineOptions(
  scope: WorkflowRunScope,
  phaseTimeoutMs: number | undefined,
  budget: EngineRunOptions['budget']
): EngineRunOptions {
  return {
    ...scope,
    ...(phaseTimeoutMs !== undefined && { phaseTimeoutMs }),
    ...(budget !== undefined && { budget }),
  };
}

const DEADLINE_MESSAGE = 'Workflow operation deadline exceeded';

type FormatInterruption = (kind: 'timeout' | 'cancelled') => ToolResponse;

const defaultInterruption: FormatInterruption = (kind) => {
  return kind === 'timeout'
    ? toolStructuredError({ errorCategory: 'transient', message: DEADLINE_MESSAGE })
    : errorResponse('Workflow cancelled');
};

function interruptionKind(
  deadlineAtMs: number,
  signal?: AbortSignal
): 'timeout' | 'cancelled' | undefined {
  if (signal?.aborted === true) {
    return isTimeoutAbortReason(signal.reason) ? 'timeout' : 'cancelled';
  }
  return Date.now() >= deadlineAtMs ? 'timeout' : undefined;
}

export function workflowInterruption(
  deadlineAtMs: number,
  signal?: AbortSignal,
  format: FormatInterruption = defaultInterruption
): ToolResponse | undefined {
  const kind = interruptionKind(deadlineAtMs, signal);
  return kind === undefined ? undefined : format(kind);
}

/** Bound loading and execution together at the request or detached job cutoff. */
export async function runWithinWorkflowDeadline(
  operation: (scope: WorkflowRunScope) => Promise<ToolResponse>,
  deadlineAtMs: number,
  parent?: AbortSignal,
  onPhaseComplete?: () => void,
  formatInterruption: FormatInterruption = defaultInterruption
): Promise<ToolResponse> {
  const controller = new AbortController();
  const signal =
    parent === undefined ? controller.signal : AbortSignal.any([parent, controller.signal]);
  const scope = { deadlineAtMs, signal, ...(onPhaseComplete !== undefined && { onPhaseComplete }) };
  const remainingMs = deadlineAtMs - Date.now();
  const interrupted = (): ToolResponse | undefined =>
    workflowInterruption(deadlineAtMs, signal, formatInterruption);
  const interruption = interrupted();
  if (interruption !== undefined) return interruption;
  const run = Promise.resolve().then(() => interrupted() ?? operation(scope));
  try {
    return await raceAgainstDeadline(raceAbort(run, signal), remainingMs, () => {
      controller.abort(new DOMException(DEADLINE_MESSAGE, 'TimeoutError'));
      return formatInterruption('timeout');
    });
  } catch (error) {
    const stopped = interrupted();
    if (stopped !== undefined) return stopped;
    throw error;
  }
}
