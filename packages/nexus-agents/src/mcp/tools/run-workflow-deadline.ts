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

function workflowTimeout(): ToolResponse {
  return toolStructuredError({ errorCategory: 'transient', message: DEADLINE_MESSAGE });
}

export function workflowInterruption(
  deadlineAtMs: number,
  signal?: AbortSignal
): ToolResponse | undefined {
  if (signal?.aborted === true) {
    return isTimeoutAbortReason(signal.reason)
      ? workflowTimeout()
      : errorResponse('Workflow cancelled');
  }
  return Date.now() >= deadlineAtMs ? workflowTimeout() : undefined;
}

/** Bound loading and execution together at the request or detached job cutoff. */
export async function runWithinWorkflowDeadline(
  operation: (scope: WorkflowRunScope) => Promise<ToolResponse>,
  deadlineAtMs: number,
  parent?: AbortSignal,
  onPhaseComplete?: () => void
): Promise<ToolResponse> {
  const controller = new AbortController();
  const signal =
    parent === undefined ? controller.signal : AbortSignal.any([parent, controller.signal]);
  const scope = { deadlineAtMs, signal, ...(onPhaseComplete !== undefined && { onPhaseComplete }) };
  const remainingMs = deadlineAtMs - Date.now();
  const interruption = workflowInterruption(deadlineAtMs, signal);
  if (interruption !== undefined) return interruption;
  const run = Promise.resolve().then(
    () => workflowInterruption(deadlineAtMs, signal) ?? operation(scope)
  );
  try {
    return await raceAgainstDeadline(raceAbort(run, signal), remainingMs, () => {
      controller.abort(new DOMException(DEADLINE_MESSAGE, 'TimeoutError'));
      return workflowTimeout();
    });
  } catch (error) {
    const stopped = workflowInterruption(deadlineAtMs, signal);
    if (stopped !== undefined) return stopped;
    throw error;
  }
}
