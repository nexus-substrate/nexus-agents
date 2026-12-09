/* eslint-disable max-lines -- cohesive super-step + HITL pipeline; splitting hides control flow */
/**
 * nexus-agents/orchestration - Graph Workflow Executor
 *
 * Executes compiled graph workflows using super-step (BSP) model:
 * 1. Find all nodes with satisfied dependencies (in-degree 0)
 * 2. Execute them in parallel
 * 3. Merge state updates using reducers
 * 4. Repeat until END is reached or max steps exhausted
 *
 * @module orchestration/graph/graph-executor
 * (Source: Issue #831 — Graph-based workflow orchestration)
 */

import type { Result } from '../../core/index.js';
import { getErrorMessage, ok, err, createLogger, getTimeProvider } from '../../core/index.js';
import { isTimeoutAbortReason, raceAbort } from '../../adapters/abort-utils.js';

import type {
  CompiledGraph,
  Command,
  GraphState,
  GraphNode,
  GraphEdge,
  NodeResult,
  NodeReturn,
  NodeContext,
  Interrupt,
  GraphExecutionResult,
  GraphExecuteOptions,
  StateFieldSchema,
} from './graph-types.js';
import { END, isInterrupt, isCommand, ResumeValuesSchema } from './graph-types.js';
import { createCheckpoint } from './checkpoint-store.js';
import type { ICheckpointStore } from './checkpoint-types.js';
import {
  emitNodeStarted,
  emitNodeResults,
  emitStateUpdated,
  emitStepCompleted,
  emitExecutionComplete,
  emitContextUnavailable,
} from './graph-events.js';
import type { PreconditionOutcome } from './graph-hooks.js';
import { runPreconditions, runVerification } from './graph-hooks.js';
import {
  graphExecutionStopped,
  graphTimeoutError,
  isGraphTimeoutAbort,
  scheduleDeadlineTimer,
} from './graph-hook-deadline.js';
import { categorizeOutcomeError } from '../outcomes/outcome-types.js';
import { coarsenFailureCategory, defaultRetryable } from '../../mcp/error-envelope.js';
import type { ErrorCategory } from '../../mcp/error-envelope.js';

const logger = createLogger({ component: 'GraphExecutor' });

function createExecutionScope(
  options: GraphExecuteOptions | undefined,
  startTime: number
): { readonly options: GraphExecuteOptions | undefined; dispose(): void } {
  const timeout = options?.timeout ?? DEFAULT_TIMEOUT_MS;
  const deadlineAt = startTime + timeout;
  const deadlineController = new AbortController();
  const cancelTimeoutTimer =
    Number.isFinite(timeout) && timeout >= 0
      ? scheduleDeadlineTimer(timeout, () => {
          deadlineController.abort(
            graphTimeoutError(`Graph execution timed out after ${String(timeout)}ms`)
          );
        })
      : undefined;
  const signal =
    options?.signal === undefined
      ? deadlineController.signal
      : AbortSignal.any([options.signal, deadlineController.signal]);
  return {
    options: { ...options, signal, deadlineAt },
    dispose: () => {
      cancelTimeoutTimer?.();
    },
  };
}

/**
 * Structural guard for a `PolicyBlockedError` thrown by a policy gate node
 * (#3177). Name-based rather than `instanceof` to avoid a layering cycle:
 * `pipeline/*` (where the error class lives) already imports from
 * `orchestration/graph`, so importing the class back here would be circular.
 */
function isPolicyBlockedError(error: unknown): boolean {
  return error instanceof Error && error.name === 'PolicyBlockedError';
}

/** Read stage failure evidence structurally to avoid importing pipeline errors. */
function stageFailureDetails(error: unknown): Pick<NodeResult, 'errorDetail'> {
  if (!(error instanceof Error) || error.name !== 'StageFailureError') return {};
  if (!('errorDetail' in error)) return {};
  const detail = error.errorDetail;
  if (detail === null || typeof detail !== 'object' || Array.isArray(detail)) return {};
  return { errorDetail: detail as Readonly<Record<string, unknown>> };
}

/** Build the retryability fields for a failed NodeResult (#3534). */
function failureClassification(category: ErrorCategory): {
  errorCategory: ErrorCategory;
  isRetryable: boolean;
} {
  return { errorCategory: category, isRetryable: defaultRetryable(category) };
}

// Canonical source: config/timeouts.ts (Issue #1046)
import { GRAPH_TIMEOUTS } from '../../config/timeouts.js';

const DEFAULT_MAX_STEPS = GRAPH_TIMEOUTS.maxSteps;
const DEFAULT_TIMEOUT_MS = GRAPH_TIMEOUTS.defaultMs;

/**
 * Well-known key under which {@link executeGraph} stashes the unified
 * memory context (Phase 3 of #2792). Node implementations may read
 * `state[GRAPH_UNIFIED_CONTEXT_KEY]` to access beliefs, similar memories,
 * recent learnings, observed patterns, and outcomes for the task type
 * inferred from the graph's initial inputs.
 */
export const GRAPH_UNIFIED_CONTEXT_KEY = '__unifiedContext';

/** Optional `{ executionId }` fragment, omitted when no correlation id. */
function execIdFields(executionId?: string): { executionId?: string } {
  return executionId !== undefined ? { executionId } : {};
}

async function populateUnifiedContextOnState(
  state: GraphState,
  options?: GraphExecuteOptions
): Promise<void> {
  const taskCandidate = state['task'];
  if (typeof taskCandidate !== 'string' || taskCandidate === '') return;

  const { getContextForTask, inferTaskCategory } =
    await import('../../context/context-retriever.js');
  if (graphExecutionStopped(options)) return;
  // Capture the inferred category up front so the failure path can report it.
  const category = inferTaskCategory(taskCandidate);
  const executionId = options?.executionId;
  const execFields = execIdFields(executionId);

  try {
    const ctx = await getContextForTask({ task: taskCandidate, category, logger, ...execFields });
    if (graphExecutionStopped(options)) return;
    state[GRAPH_UNIFIED_CONTEXT_KEY] = ctx;
    logger.debug('Graph start: unified memory context stashed', {
      category,
      ...execFields,
      beliefs: ctx.beliefs.length,
      similarMemories: ctx.similarMemories.length,
      experiencePatterns: ctx.experiencePatterns.length,
      outcomesTotal: ctx.outcomes?.totalTasks ?? 0,
    });
  } catch (error: unknown) {
    if (graphExecutionStopped(options)) return;
    // Best-effort contract preserved: the graph still runs with empty context.
    // But the failure is now observable (#3180) — a warn log plus an
    // aggregatable `context_unavailable` event through the EventBus/onEvent
    // path — instead of a swallowed debug line. `getErrorMessage` yields a
    // sanitized message string only (no stack/paths/secrets).
    const message = getErrorMessage(error);
    logger.warn('Graph start: context retrieval failed; continuing with empty context', {
      category,
      ...execFields,
      error: message,
    });
    emitContextUnavailable({ category, error: message, ...execFields }, options);
  }
}

/** Mutable execution context threaded through the super-step loop. */
interface ExecutionContext {
  state: GraphState;
  allResults: NodeResult[];
  stepsExecuted: number;
  runnableIds: string[];
  /** Per-edge traversal counts for maxTraversals enforcement. */
  edgeTraversals: Map<string, number>;
  /** Resume values keyed by interrupt id, surfaced to nodes via NodeContext (#1895). */
  resumeValues: Readonly<Record<string, unknown>>;
  /** Set when a node in the current super-step returned an Interrupt (#1895). */
  pendingInterrupt:
    | {
        readonly nodeId: string;
        readonly interrupt: Interrupt;
        readonly additional: readonly { readonly nodeId: string; readonly interrupt: Interrupt }[];
      }
    | undefined;
}

/**
 * Executes a compiled graph workflow.
 *
 * Uses a super-step model: each step finds all runnable nodes,
 * executes them in parallel, merges state, then resolves edges
 * to find the next set of runnable nodes.
 */
export async function executeGraph(
  graph: CompiledGraph,
  initialInputs: Readonly<GraphState>,
  options?: GraphExecuteOptions
): Promise<Result<GraphExecutionResult, Error>> {
  if (Number.isNaN(options?.timeout)) {
    return err(new Error('Graph timeout must not be NaN'));
  }
  const startTime = getTimeProvider().now();
  const execution = createExecutionScope(options, startTime);
  try {
    return await executeGraphInScope(graph, initialInputs, execution.options, startTime);
  } finally {
    execution.dispose();
  }
}

async function executeGraphInScope(
  graph: CompiledGraph,
  initialInputs: Readonly<GraphState>,
  options: GraphExecuteOptions | undefined,
  startTime: number
): Promise<Result<GraphExecutionResult, Error>> {
  const { timeout, signal } = resolveLoopLimits(options);
  const beforeSetup = checkInterrupt(startTime, timeout, signal);
  if (beforeSetup !== undefined) return err(beforeSetup);
  const initialState = initializeState(graph, initialInputs);
  // Best-effort context enrichment remains inside the shared execution budget.
  try {
    await raceAbort(populateUnifiedContextOnState(initialState, options), signal);
  } catch (error: unknown) {
    const interrupted = checkInterrupt(startTime, timeout, signal);
    if (interrupted !== undefined) return err(interrupted);
    throw error;
  }
  const afterSetup = checkInterrupt(startTime, timeout, signal);
  if (afterSetup !== undefined) return err(afterSetup);
  const ctx: ExecutionContext = {
    state: initialState,
    allResults: [],
    stepsExecuted: 0,
    runnableIds: resolveEntryNodes(graph, initialState),
    edgeTraversals: new Map(),
    resumeValues: options?.resumeValues ?? {},
    pendingInterrupt: undefined,
  };
  tryResumeFromCheckpoint(ctx, options);
  const loopResult = await runSuperStepLoop(graph, ctx, startTime, options);
  if (loopResult !== undefined) return loopResult;
  const finalInterrupt = checkInterrupt(startTime, timeout, signal);
  if (finalInterrupt !== undefined) return err(finalInterrupt);
  return completeGraphExecution(ctx, options, startTime);
}

function completeGraphExecution(
  ctx: ExecutionContext,
  options: GraphExecuteOptions | undefined,
  startTime: number
): Result<GraphExecutionResult, Error> {
  const totalDurationMs = getTimeProvider().now() - startTime;
  logger.info('Graph execution complete', {
    stepsExecuted: ctx.stepsExecuted,
    durationMs: totalDurationMs,
  });
  // Determine the halt state before emitting; `halted` lives on the returned
  // result and would otherwise be invisible to event-only consumers.
  const wasHalted = ctx.pendingInterrupt !== undefined;
  // The terminal event is observable synchronously. Commit the halt first.
  const halted = wasHalted ? saveInterruptCheckpoint(ctx, options) : undefined;
  emitExecutionComplete(
    ctx.stepsExecuted,
    ctx.allResults.length,
    totalDurationMs,
    options,
    wasHalted
  );
  return ok({
    finalState: ctx.state,
    nodeResults: ctx.allResults,
    totalDurationMs,
    stepsExecuted: ctx.stepsExecuted,
    ...(halted !== undefined ? { halted } : {}),
  });
}

/**
 * Resume a paused graph execution from a HITL interrupt checkpoint (#1895).
 *
 * Loads the named checkpoint, validates that it carries interrupt metadata,
 * Zod-parses `resumeValues` at the API boundary (#2425), checks idempotency
 * (#2425), and re-runs the graph starting from the interrupted node. The
 * supplied `resumeValues` map (keyed by interrupt id) is delivered to that
 * node's NodeContext on the run that follows the resume call.
 *
 * Errors:
 *   - checkpointStore not configured
 *   - checkpoint not found
 *   - checkpoint has no interrupt metadata
 *   - resumeValues fails Zod validation (#2425)
 *   - resumeValues missing the interrupt id this checkpoint is waiting for
 *   - checkpoint already consumed (#2425)
 */
/**
 * Validate the resume request — checkpoint loadable + valid resumeValues +
 * matches the interrupt id + not already consumed. Returns either the
 * validated context or an error.
 */
function validateResumeRequest(
  store: ICheckpointStore,
  checkpointId: string,
  resumeValues: unknown
): Result<
  {
    checkpoint: NonNullable<ReturnType<ICheckpointStore['load']>>;
    values: Record<string, unknown>;
  },
  Error
> {
  const checkpoint = store.load(checkpointId);
  if (checkpoint === undefined) {
    return err(new Error(`Checkpoint not found: ${checkpointId}`));
  }
  const interruptCtx = checkpoint.interrupt;
  if (interruptCtx === undefined) {
    return err(
      new Error(`Checkpoint ${checkpointId} has no interrupt metadata; not a paused execution.`)
    );
  }
  if (interruptCtx.consumedAt !== undefined) {
    return err(
      new Error(
        `Checkpoint ${checkpointId} already resumed at ${interruptCtx.consumedAt}; double-resume rejected.`
      )
    );
  }
  const parsed = ResumeValuesSchema.safeParse(resumeValues);
  if (!parsed.success) {
    return err(new Error(`resumeValues failed validation: ${parsed.error.message}`));
  }
  if (!Object.prototype.hasOwnProperty.call(parsed.data, interruptCtx.interruptId)) {
    return err(
      new Error(
        `resumeValues missing interrupt id '${interruptCtx.interruptId}' (paused at node '${interruptCtx.nodeId}')`
      )
    );
  }
  return ok({ checkpoint, values: parsed.data });
}

export async function resumeFromCheckpoint(
  graph: CompiledGraph,
  checkpointId: string,
  resumeValues: unknown,
  options: GraphExecuteOptions
): Promise<Result<GraphExecutionResult, Error>> {
  const store: ICheckpointStore | undefined = options.checkpointStore;
  if (store === undefined) {
    return err(new Error('resumeFromCheckpoint requires options.checkpointStore'));
  }
  const validated = validateResumeRequest(store, checkpointId, resumeValues);
  if (!validated.ok) return validated;
  const { checkpoint, values } = validated.value;
  const existing = checkpoint.interrupt;
  if (existing === undefined) {
    return err(new Error('unreachable: validateResumeRequest already checked .interrupt'));
  }
  // Mark consumed before re-running so a concurrent second call sees it.
  store.save({
    ...checkpoint,
    interrupt: { ...existing, consumedAt: new Date().toISOString() },
  });
  return executeGraph(
    graph,
    {},
    {
      ...options,
      executionId: checkpoint.executionId,
      resumeValues: values,
    }
  );
}

/**
 * Save an interrupt-flavored checkpoint when execution paused on an Interrupt
 * return. Returns the `halted` summary for inclusion in GraphExecutionResult,
 * or undefined when no checkpoint store was configured (interrupts still halt
 * the loop, but resumption is unavailable without persistence). (#1895)
 */
function buildInterruptCheckpoint(
  ctx: ExecutionContext,
  execId: string,
  pending: NonNullable<ExecutionContext['pendingInterrupt']>
): ReturnType<typeof createCheckpoint> {
  const { nodeId, interrupt, additional } = pending;
  const additionalInterrupts =
    additional.length > 0
      ? additional.map((a) => ({
          nodeId: a.nodeId,
          interruptId: a.interrupt.id,
          value: a.interrupt.value,
        }))
      : undefined;
  return createCheckpoint({
    executionId: execId,
    stepNumber: ctx.stepsExecuted,
    state: ctx.state,
    pendingNodeIds: [nodeId],
    completedResults: ctx.allResults,
    interrupt: {
      nodeId,
      interruptId: interrupt.id,
      value: interrupt.value,
      createdAt: new Date().toISOString(),
      ...(additionalInterrupts !== undefined ? { additionalInterrupts } : {}),
    },
  });
}

function saveInterruptCheckpoint(
  ctx: ExecutionContext,
  options?: GraphExecuteOptions
): GraphExecutionResult['halted'] | undefined {
  const store = options?.checkpointStore;
  const execId = options?.executionId;
  if (store === undefined || execId === undefined || ctx.pendingInterrupt === undefined) {
    return undefined;
  }
  const { nodeId, interrupt } = ctx.pendingInterrupt;
  const checkpoint = buildInterruptCheckpoint(ctx, execId, ctx.pendingInterrupt);
  try {
    store.save(checkpoint);
  } catch (e: unknown) {
    const error = e instanceof Error ? e : new Error(String(e));
    logger.warn('Interrupt checkpoint save failed; resume unavailable', {
      executionId: execId,
      nodeId,
      errorMessage: error.message,
    });
    return undefined;
  }
  logger.info('Graph paused on interrupt — checkpoint saved', {
    executionId: execId,
    nodeId,
    interruptId: interrupt.id,
    checkpointId: checkpoint.id,
  });
  return {
    checkpointId: checkpoint.id,
    nodeId,
    interruptId: interrupt.id,
    value: interrupt.value,
  };
}

/** Checks if the loop should be interrupted early (timeout or abort). */
function checkInterrupt(
  startTime: number,
  timeout: number,
  signal?: AbortSignal
): Error | undefined {
  if (
    signal?.aborted === true &&
    !isGraphTimeoutAbort(signal) &&
    !isTimeoutAbortReason(signal.reason)
  )
    return new Error('Graph execution aborted', { cause: signal.reason });
  if (signal?.aborted === true || isTimedOut(startTime, timeout))
    return graphTimeoutError(`Graph execution timed out after ${String(timeout)}ms`);
  return undefined;
}

/** Runs the super-step loop until no more runnable nodes or the node limit is reached. */
async function runSuperStepLoop(
  graph: CompiledGraph,
  ctx: ExecutionContext,
  startTime: number,
  options?: GraphExecuteOptions
): Promise<Result<GraphExecutionResult, Error> | undefined> {
  const { maxSteps, timeout, signal } = resolveLoopLimits(options);

  while (ctx.runnableIds.length > 0 && ctx.stepsExecuted < maxSteps) {
    const aborted = checkInterrupt(startTime, timeout, signal);
    if (aborted !== undefined) return err(aborted);
    if (ctx.runnableIds.length > maxSteps - ctx.stepsExecuted) break;

    await executeSuperStep(graph, ctx, options);
    const completedPastBudget = checkInterrupt(startTime, timeout, signal);
    if (completedPastBudget !== undefined) {
      return err(completedPastBudget);
    }
    if (ctx.pendingInterrupt !== undefined) return undefined;
  }

  return maxStepsExhausted(ctx);
}

/** Resolves loop defaults outside the branch-constrained execution loop. */
function resolveLoopLimits(options?: GraphExecuteOptions): {
  maxSteps: number;
  timeout: number;
  signal: AbortSignal | undefined;
} {
  return {
    maxSteps: options?.maxSteps ?? DEFAULT_MAX_STEPS,
    timeout: options?.timeout ?? DEFAULT_TIMEOUT_MS,
    signal: options?.signal,
  };
}

/** Returns an explicit failure when the node-execution budget leaves work pending. */
function maxStepsExhausted(ctx: ExecutionContext): Result<GraphExecutionResult, Error> | undefined {
  if (ctx.runnableIds.length === 0) return undefined;
  const pendingIds = ctx.runnableIds.join(', ');
  return err(
    new Error(
      `maxSteps exhausted with ${String(ctx.runnableIds.length)} runnable node(s) pending: ${pendingIds}`
    )
  );
}

/** Executes a single super-step: run nodes, merge state, resolve next. */
async function executeSuperStep(
  graph: CompiledGraph,
  ctx: ExecutionContext,
  options?: GraphExecuteOptions
): Promise<void> {
  emitNodeStarted(ctx, options);
  const nodeCtx: NodeContext = { resumeValues: ctx.resumeValues };
  const results = await executeNodes(graph, ctx.runnableIds, ctx.state, nodeCtx, options);
  if (graphExecutionStopped(options)) return;
  ctx.allResults.push(...results);
  ctx.stepsExecuted += results.length;
  ctx.state = mergeNodeResults(graph, ctx.state, results);

  // Resume values are single-shot — clear after the super-step that consumed them. (#1895)
  ctx.resumeValues = {};

  // Halt on any Interrupt return. The first becomes the primary; any others
  // in the same super-step are surfaced as `additionalInterrupts` on the
  // checkpoint so operators don't silently lose human-input requests (#2425).
  const interrupted = results.filter(
    (r) => r.status === 'interrupted' && r.interrupt !== undefined
  );
  const primary = interrupted[0];
  if (primary?.interrupt !== undefined) {
    const additional = interrupted.slice(1);
    ctx.pendingInterrupt = {
      nodeId: primary.nodeId,
      interrupt: primary.interrupt,
      additional: additional.map((r) => ({
        nodeId: r.nodeId,
        interrupt: r.interrupt as Interrupt,
      })),
    };
    if (additional.length > 0) {
      logger.warn('Multiple interrupts in one super-step — only primary is honored', {
        primaryNodeId: primary.nodeId,
        primaryInterruptId: primary.interrupt.id,
        additionalCount: additional.length,
        additionalNodeIds: additional.map((r) => r.nodeId),
      });
    }
    ctx.runnableIds = [];
    fireSuperStepCallbacks(results, ctx, options);
    return;
  }

  // Honor Command.goto: if a node returned a Command with a goto target,
  // override the normal edge-resolved next-runnable set. (#2425)
  const overrides = collectGotoOverrides(graph, results);
  if (overrides !== undefined) {
    ctx.runnableIds = overrides;
    fireSuperStepCallbacks(results, ctx, options);
    return;
  }

  const completedIds = results.filter((r) => r.status === 'success').map((r) => r.nodeId);
  ctx.runnableIds = resolveNextNodes(graph, completedIds, ctx.state, ctx);
  fireSuperStepCallbacks(results, ctx, options);
}

/**
 * Walk the per-node returns and collect Command.goto targets. Returns the
 * de-duplicated list of node IDs to redirect to, or undefined when no goto
 * was issued (normal edge resolution path).
 *
 * Logs and skips invalid targets (unknown nodes); does not abort the run.
 */
function collectGotoOverrides(
  graph: CompiledGraph,
  results: readonly NodeResult[]
): string[] | undefined {
  const targets: string[] = [];
  for (const r of results) {
    const goto = r.gotoTarget;
    if (goto === undefined) continue;
    if (graph.nodes.has(goto)) {
      targets.push(goto);
    } else {
      logger.warn('Command.goto target unknown — ignoring redirect', {
        nodeId: r.nodeId,
        target: goto,
      });
    }
  }
  if (targets.length === 0) return undefined;
  // De-duplicate while preserving first-seen order.
  return [...new Set(targets)];
}

/** Fire onNodeComplete + emit lifecycle events + save checkpoint. */
function fireSuperStepCallbacks(
  results: readonly NodeResult[],
  ctx: ExecutionContext,
  options?: GraphExecuteOptions
): void {
  for (const result of results) {
    if (graphExecutionStopped(options)) return;
    try {
      options?.onNodeComplete?.(result);
    } catch (error: unknown) {
      // Observer errors must never abort the super-step loop.
      logger.warn('onNodeComplete callback threw — continuing execution', {
        nodeId: result.nodeId,
        error: getErrorMessage(error),
      });
    }
  }

  if (graphExecutionStopped(options)) return;
  emitNodeResults(ctx, results, options);
  if (graphExecutionStopped(options)) return;
  emitStateUpdated(ctx, results, options);
  if (graphExecutionStopped(options)) return;
  emitStepCompleted(ctx, results.length, options);
  if (!graphExecutionStopped(options)) saveCheckpointIfConfigured(ctx, options);
}

/** Attempts to resume execution from a checkpoint (Issue #837). */
function tryResumeFromCheckpoint(ctx: ExecutionContext, options?: GraphExecuteOptions): void {
  const store = options?.checkpointStore;
  const execId = options?.executionId;
  if (store === undefined || execId === undefined) return;

  const latest = store.latest(execId);
  if (latest === undefined) return;

  ctx.state = { ...latest.state };
  ctx.allResults = [...latest.completedResults];
  ctx.stepsExecuted = latest.stepNumber;
  ctx.runnableIds = [...latest.pendingNodeIds];

  logger.info('Resumed from checkpoint', {
    executionId: execId,
    stepNumber: latest.stepNumber,
    checkpointId: latest.id,
  });
}

/** Saves a checkpoint after a super-step if configured. */
function saveCheckpointIfConfigured(ctx: ExecutionContext, options?: GraphExecuteOptions): void {
  const store = options?.checkpointStore;
  const execId = options?.executionId;
  if (store === undefined || execId === undefined) return;

  const checkpoint = createCheckpoint({
    executionId: execId,
    stepNumber: ctx.stepsExecuted,
    state: ctx.state,
    pendingNodeIds: ctx.runnableIds,
    completedResults: ctx.allResults,
  });
  try {
    store.save(checkpoint);
  } catch (err: unknown) {
    // Checkpoint persistence failure should not abort the in-flight
    // super-step — the state is still consistent, resume just won't be
    // possible from this point. Log loudly so operators can investigate.
    const error = err instanceof Error ? err : new Error(String(err));
    logger.warn('Checkpoint save failed; execution continues without resumable state', {
      executionId: execId,
      stepNumber: ctx.stepsExecuted,
      errorMessage: error.message,
    });
  }
}

/** Initializes graph state from schema defaults + provided inputs. */
function initializeState(graph: CompiledGraph, inputs: Readonly<GraphState>): GraphState {
  const state: GraphState = {};

  // Apply schema defaults
  for (const [field, schema] of Object.entries(graph.stateSchema)) {
    state[field] = schema.defaultValue;
  }

  // Apply inputs (overwrite defaults)
  for (const [key, value] of Object.entries(inputs)) {
    state[key] = value;
  }

  return state;
}

/** Merges node results into state using configured reducers. */
function mergeNodeResults(
  graph: CompiledGraph,
  currentState: GraphState,
  results: readonly NodeResult[]
): GraphState {
  let state = { ...currentState };

  for (const result of results) {
    if (result.status !== 'success') continue;
    state = applyStateUpdates(graph, state, result.stateUpdates);
  }

  return state;
}

/**
 * Warn-once cache for undeclared state fields. Keyed by `${executionId}:${field}`
 * so a single executor instance does not spam the log for the same field, but
 * different graphs/runs are each reported on their first occurrence.
 */
const undeclaredFieldWarned = new Set<string>();

/** Applies a single node's state updates using reducers. */
function applyStateUpdates(
  graph: CompiledGraph,
  state: GraphState,
  updates: Partial<GraphState>
): GraphState {
  const newState = { ...state };

  for (const [field, value] of Object.entries(updates)) {
    const schema: StateFieldSchema | undefined = graph.stateSchema[field];

    if (schema === undefined) {
      // No reducer defined — the graph-builder header invariant ("all state
      // fields have reducers") is violated. Behaviour is kept as silent
      // overwrite for back-compat, but the violation is logged once per
      // field so operators can find and fix it.
      const key = `${String(Object.keys(graph.stateSchema).length)}:${field}`;
      if (!undeclaredFieldWarned.has(key)) {
        undeclaredFieldWarned.add(key);
        logger.warn('Node wrote to undeclared state field; defaulting to overwrite reducer', {
          field,
          knownFields: Object.keys(graph.stateSchema),
        });
      }
      newState[field] = value;
      continue;
    }

    switch (schema.reducer.type) {
      case 'overwrite':
        newState[field] = value;
        break;
      case 'append': {
        const existing = Array.isArray(newState[field]) ? (newState[field] as unknown[]) : [];
        const incoming = Array.isArray(value) ? (value as unknown[]) : [value];
        newState[field] = [...existing, ...incoming];
        break;
      }
      case 'custom':
        try {
          newState[field] = schema.reducer.merge(newState[field], value);
        } catch (error: unknown) {
          const msg = getErrorMessage(error);
          logger.warn('Custom reducer failed, falling back to overwrite', { field, error: msg });
          newState[field] = value;
        }
        break;
    }
  }

  return newState;
}

/** Executes a set of nodes in parallel. */
async function executeNodes(
  graph: CompiledGraph,
  nodeIds: readonly string[],
  state: Readonly<GraphState>,
  nodeCtx: NodeContext,
  options?: GraphExecuteOptions
): Promise<NodeResult[]> {
  const promises = nodeIds.map((id) => executeSingleNode(graph, id, state, nodeCtx, options));
  return Promise.all(promises);
}

/** Returns a skipped NodeResult for a failed precondition. */
function preconditionFailedResult(
  nodeId: string,
  results: readonly PreconditionOutcome[],
  startTime: number
): NodeResult {
  const failed = results.find((r) => !r.passed);
  const timedOut = results.some((result) => result.timedOut === true || result.aborted === true);
  return {
    nodeId,
    stateUpdates: {},
    durationMs: getTimeProvider().now() - startTime,
    status: timedOut ? 'failed' : 'skipped',
    error: `Precondition '${failed?.name ?? 'unknown'}' failed: ${failed?.error ?? 'unknown'}`,
  };
}

/**
 * Reduce a raw NodeReturn into the (stateUpdates, interrupt?, gotoTarget?)
 * triple the executor cares about. Centralizes Interrupt/Command unwrapping
 * (#1895, #2425).
 */
function extractNodeOutput(returned: NodeReturn): {
  stateUpdates: Partial<GraphState>;
  interrupt?: Interrupt;
  gotoTarget?: string;
} {
  if (isInterrupt(returned)) {
    return { stateUpdates: {}, interrupt: returned };
  }
  if (isCommand(returned)) {
    const cmd: Command = returned;
    return {
      stateUpdates: cmd.update ?? {},
      ...(cmd.goto !== undefined ? { gotoTarget: cmd.goto } : {}),
    };
  }
  return { stateUpdates: returned };
}

interface ExecVerifyArgs {
  readonly node: GraphNode;
  readonly nodeId: string;
  readonly state: Readonly<GraphState>;
  readonly startTime: number;
  readonly nodeCtx: NodeContext;
  readonly options?: GraphExecuteOptions | undefined;
}

/** Executes node handler with verification, returning the NodeResult. */
async function executeWithVerification(args: ExecVerifyArgs): Promise<NodeResult> {
  const { node, nodeId, state, startTime, nodeCtx, options } = args;
  const returned = await runNodeHandler(node, state, nodeCtx, options);
  const handlerDuration = getTimeProvider().now() - startTime;
  const { stateUpdates, interrupt, gotoTarget } = extractNodeOutput(returned);

  if (interrupt !== undefined) {
    return {
      nodeId,
      stateUpdates: {},
      durationMs: handlerDuration,
      status: 'interrupted',
      interrupt,
    };
  }

  const mergedState = { ...state, ...stateUpdates };
  const verifyResult = await runVerification(node, mergedState, 0, options);
  if (!verifyResult.passed) {
    logger.warn('Post-step verification failed', { nodeId, error: verifyResult.error });
    return {
      nodeId,
      stateUpdates: {},
      durationMs: getTimeProvider().now() - startTime,
      status: 'failed',
      error: `Verification failed: ${verifyResult.error ?? 'unknown'}`,
      // Deadline/cancellation failures are transient execution failures, not domain checks.
      ...failureClassification(
        verifyResult.timedOut === true || verifyResult.aborted === true ? 'transient' : 'business'
      ),
    };
  }

  return {
    nodeId,
    stateUpdates,
    durationMs: handlerDuration,
    status: 'success',
    ...(gotoTarget !== undefined ? { gotoTarget } : {}),
  };
}

async function runNodeHandler(
  node: GraphNode,
  state: Readonly<GraphState>,
  nodeCtx: NodeContext,
  options?: GraphExecuteOptions
): Promise<NodeReturn> {
  const timeout = resolveNodeTimeout(node, options);
  if (Number.isNaN(timeout)) throw new Error('Node timeout must not be NaN');
  if (timeout <= 0) throw new Error('Graph execution timed out before node handler');

  const controller = new AbortController();
  const signal =
    options?.signal === undefined
      ? controller.signal
      : AbortSignal.any([options.signal, controller.signal]);
  throwIfAborted(signal);
  const cancelTimer = Number.isFinite(timeout)
    ? scheduleDeadlineTimer(timeout, () => {
        controller.abort(new Error(`Node timed out after ${String(timeout)}ms`));
      })
    : undefined;
  try {
    throwIfAborted(signal);
    const context = {
      ...nodeCtx,
      signal,
      ...(options?.deadlineAt === undefined ? {} : { deadlineAt: options.deadlineAt }),
    };
    const run = Promise.resolve().then(() => {
      throwIfAborted(signal);
      return node.handler(state, context);
    });
    return await raceAbort(run, signal);
  } catch (error: unknown) {
    throwIfAborted(signal);
    throw error;
  } finally {
    cancelTimer?.();
  }
}

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  throw signal.reason instanceof Error
    ? signal.reason
    : new Error('Graph execution aborted before node handler');
}

function resolveNodeTimeout(node: GraphNode, options?: GraphExecuteOptions): number {
  const configured = node.timeout ?? options?.timeout ?? DEFAULT_TIMEOUT_MS;
  const remaining =
    options?.deadlineAt === undefined ? configured : options.deadlineAt - getTimeProvider().now();
  return Math.min(configured, remaining);
}

/**
 * Builds a `failed` NodeResult from a thrown error. A policy gate denial
 * (#3177) is a terminal `permission` failure flagged `policyBlocked` so the
 * runner halts even under continueOnFailure; all other errors are classified
 * via the routing taxonomy so selective-retry can gate on retryability (#3534).
 */
function failedNodeResult(nodeId: string, error: unknown, startTime: number): NodeResult {
  const message = getErrorMessage(error);
  logger.warn('Node execution failed', { nodeId, error: message });
  if (isPolicyBlockedError(error)) {
    return {
      nodeId,
      stateUpdates: {},
      durationMs: getTimeProvider().now() - startTime,
      status: 'failed',
      error: message,
      policyBlocked: true,
      ...failureClassification('permission'),
    };
  }
  const category = coarsenFailureCategory(categorizeOutcomeError(error));
  return {
    nodeId,
    stateUpdates: {},
    durationMs: getTimeProvider().now() - startTime,
    status: 'failed',
    error: message,
    ...failureClassification(category),
    ...stageFailureDetails(error),
  };
}

/** Executes a single node with preconditions, timeout, verification, and error handling. */
async function executeSingleNode(
  graph: CompiledGraph,
  nodeId: string,
  state: Readonly<GraphState>,
  nodeCtx: NodeContext,
  options?: GraphExecuteOptions
): Promise<NodeResult> {
  // Selective-retry (#3534): replay a prior successful result instead of
  // re-executing, so a retry re-runs only the failed/new nodes. Only `success`
  // is replayed — failed/skipped/interrupted prior results fall through to a
  // fresh run.
  const prior = options?.priorResults?.get(nodeId);
  if (prior?.status === 'success') {
    logger.debug('Replaying prior successful node result', { nodeId });
    return prior;
  }

  const node: GraphNode | undefined = graph.nodes.get(nodeId);
  if (node === undefined) {
    return {
      nodeId,
      stateUpdates: {},
      durationMs: 0,
      status: 'failed',
      error: `Node '${nodeId}' not found`,
      // Missing node is a graph-construction bug, not a transient failure.
      ...failureClassification('internal'),
    };
  }

  const startTime = getTimeProvider().now();
  const preResult = await runPreconditions(node, state, 0, options);
  if (!preResult.passed) {
    return preconditionFailedResult(nodeId, preResult.results, startTime);
  }

  try {
    return await executeWithVerification({ node, nodeId, state, startTime, nodeCtx, options });
  } catch (error: unknown) {
    return failedNodeResult(nodeId, error, startTime);
  }
}

/** Resolves entry nodes from START edges. */
function resolveEntryNodes(graph: CompiledGraph, state: Readonly<GraphState>): string[] {
  const nodeIds: string[] = [];

  for (const edge of graph.entryEdges) {
    if (edge.type === 'fixed') {
      if (edge.to !== END) nodeIds.push(edge.to);
    } else {
      const target = safeRouterCall(edge.router, state);
      if (target !== END) nodeIds.push(target);
    }
  }

  return filterValidNodes(graph, dedupe(nodeIds));
}

/** Resolves next runnable nodes based on completed nodes and edges. */
function resolveNextNodes(
  graph: CompiledGraph,
  completedIds: readonly string[],
  state: Readonly<GraphState>,
  ctx: ExecutionContext
): string[] {
  const nodeIds: string[] = [];

  for (const completedId of completedIds) {
    for (const edge of graph.edges) {
      if (edge.from !== completedId) continue;

      // Check maxTraversals limit
      if (edge.maxTraversals !== undefined) {
        const edgeKey = edgeId(edge);
        const count = ctx.edgeTraversals.get(edgeKey) ?? 0;
        if (count >= edge.maxTraversals) {
          logger.warn('Edge traversal limit reached', {
            edge: edgeKey,
            maxTraversals: edge.maxTraversals,
          });
          continue;
        }
        ctx.edgeTraversals.set(edgeKey, count + 1);
      }

      if (edge.type === 'fixed') {
        if (edge.to !== END) nodeIds.push(edge.to);
      } else {
        const target = safeRouterCall(edge.router, state);
        if (target !== END) nodeIds.push(target);
      }
    }
  }

  return filterValidNodes(graph, dedupe(nodeIds));
}

/** Generates a stable identifier for an edge. */
function edgeId(edge: GraphEdge): string {
  if (edge.type === 'fixed') return `${edge.from}→${edge.to}`;
  return `${edge.from}→[conditional]`;
}

/** Safely calls a router function, returning END on error. */
function safeRouterCall(
  router: (state: Readonly<GraphState>) => string,
  state: Readonly<GraphState>
): string {
  try {
    return router(state);
  } catch (error: unknown) {
    logger.warn('Conditional router threw', {
      error: getErrorMessage(error),
    });
    return END;
  }
}

/** Filters node IDs to only include nodes present in the graph. */
function filterValidNodes(graph: CompiledGraph, ids: string[]): string[] {
  return ids.filter((id) => {
    const valid = graph.nodes.has(id);
    if (!valid) logger.warn('Unknown node from router', { nodeId: id });
    return valid;
  });
}

function isTimedOut(startTime: number, timeout: number): boolean {
  return getTimeProvider().now() - startTime >= timeout;
}

function dedupe(ids: string[]): string[] {
  return [...new Set(ids)];
}
