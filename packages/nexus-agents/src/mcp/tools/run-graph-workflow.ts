/**
 * nexus-agents/mcp - Run Graph Workflow Tool
 *
 * MCP tool for executing graph-based workflows with checkpointing,
 * event streaming, and audit trail integration.
 *
 * @module mcp/tools/run-graph-workflow
 * (Source: Issue #840 — Expose graph workflows via MCP tool)
 */

import { z } from 'zod';
import { asyncDispatchInput, asyncDispatchInputDefaultSync } from './async-dispatch-input.js';
import { randomUUID } from 'node:crypto';
import type { McpServer } from '../sdk-types.js';
import type { ILogger } from '../../core/index.js';
import { createLogger, formatZodError, getTimeProvider } from '../../core/index.js';
import {
  toolStructuredError,
  toolSuccess,
  type ToolResult,
  type BaseMcpToolDeps,
} from './tool-result.js';
import { executeGraph } from '../../orchestration/graph/index.js';
import type { CompiledGraph, GraphEvent, GraphState } from '../../orchestration/graph/index.js';
import { createCheckpointStore } from '../../orchestration/graph/index.js';
import type { ICheckpointStore } from '../../orchestration/graph/checkpoint-types.js';
import { getGraphRegistry, getGraphWorkflowList } from './run-graph-workflow-templates.js';
import { createGraphAuditBridge } from '../../security/audit-trail.js';
import { createDurableAuditTrail } from '../../security/audit-bridge.js';
import type { IAuditLogger } from '../../audit/audit-types.js';
import { wrapToolWithTimeout, toSdkCallback, getToolTimeout } from '../middleware/tool-wrapper.js';
import { readRequestDeadline } from '../middleware/request-deadline.js';
import { CLI_SUBPROCESS_TIMEOUTS } from '../../config/timeouts.js';
import { createSecureHandler, type HandlerContext } from '../middleware/secure-handler.js';
import type { IMcpNotifier } from '../mcp-notifier.js';
import { abortSignalStorage, createMcpNotifier } from '../mcp-notifier.js';
import { getToolAnnotations } from '../tool-annotations.js';
// #3732 / epic #2631: async-mode dispatch via the shared `runAsJob` helper.
import { runAsJob } from '../jobs/run-as-job.js';
import { recordGraphWorkflowResult } from './run-graph-workflow-outcome.js';
import { formatDetail } from './run-graph-workflow-events.js';
import {
  runWithinWorkflowDeadline,
  workflowInterruption,
  type WorkflowRunScope,
} from './run-workflow-deadline.js';

// ============================================================================
// Types & Schema
// ============================================================================

export const RunGraphWorkflowInputSchema = z.object({
  workflow: z.string().min(1).max(100).describe('Name of the predefined graph workflow to execute'),
  inputs: z
    .record(z.string(), z.unknown())
    .optional()
    .default({})
    .describe('Input values for the workflow'),
  enableCheckpointing: z
    .boolean()
    .optional()
    .default(true)
    .describe('Enable checkpoint saving between steps'),
  enableAuditTrail: z
    .boolean()
    .optional()
    .default(false)
    .describe('Enable audit trail event logging'),
  /**
   * Dispatch mode (#3732). `sync` (default) runs the graph workflow inline and
   * returns the result — but a workflow of up to ~100 expert nodes can exceed
   * the MCP request timeout. `async` returns a `{ status: 'pending', jobId }`
   * envelope immediately and runs in the background; poll
   * `get_job_result({ jobId })` for the result. Ignored for the `list` sentinel.
   */
  ...asyncDispatchInputDefaultSync('Ignored for the `list` sentinel.'),
});

export type RunGraphWorkflowInput = z.infer<typeof RunGraphWorkflowInputSchema>;

export interface RunGraphWorkflowDeps extends BaseMcpToolDeps {
  /** MCP notifier for client-visible logging (Issue #974) */
  readonly notifier?: IMcpNotifier | undefined;
  /**
   * Durable audit logger (#5219). Without it, `enableAuditTrail` produced a
   * trail that was never persisted: `graph_execution` records sat in an
   * in-memory array capped at 10,000, evicted oldest-first, and gone on exit —
   * never reaching the hash chain `verify_audit_chain` reads.
   *
   * Threaded the same way `execute_expert` and `orchestrate` receive theirs.
   */
  readonly auditLogger?: IAuditLogger | undefined;
}

export interface RunGraphWorkflowResponse {
  readonly workflow: string;
  readonly status: 'completed' | 'failed';
  readonly finalState: Readonly<GraphState>;
  readonly stepsExecuted: number;
  readonly nodesExecuted: number;
  readonly durationMs: number;
  readonly events: readonly GraphEventSummary[];
  readonly checkpointCount: number;
  readonly error?: string | undefined;
}

interface GraphEventSummary {
  readonly type: string;
  readonly nodeId?: string | undefined;
  readonly detail?: string | undefined;
}

// ============================================================================
// Handler
// ============================================================================

/** Resolves a compiled graph from the registry by workflow name. */
function resolveGraph(
  workflow: string,
  startTime: number
): { ok: true; graph: CompiledGraph } | { ok: false; error: RunGraphWorkflowResponse } {
  const registry = getGraphRegistry();
  const factory = registry.get(workflow);

  if (factory === undefined) {
    const available = [...registry.keys()].join(', ');
    return {
      ok: false,
      error: createErrorResponse({
        workflow,
        startTime,
        error: `Unknown workflow '${workflow}'. Available: ${available}`,
      }),
    };
  }

  const graph = factory();
  if (graph === undefined) {
    return {
      ok: false,
      error: createErrorResponse({
        workflow,
        startTime,
        error: `Failed to compile workflow '${workflow}'`,
      }),
    };
  }

  return { ok: true, graph };
}

/** Creates the event listener that collects summaries and optionally bridges to audit trail. */
function createEventCollector(
  events: GraphEventSummary[],
  enableAuditTrail: boolean,
  logger: ILogger,
  auditLogger?: IAuditLogger
): (event: GraphEvent) => void {
  // `createDurableAuditTrail` returns undefined without a logger, deliberately:
  // a caller cannot silently receive a non-durable trail (#5219). This site
  // previously called bare `createAuditTrail()` and bypassed that guard.
  const trail = enableAuditTrail ? createDurableAuditTrail(auditLogger) : undefined;
  if (enableAuditTrail && trail === undefined) {
    // Warn rather than fail: the run itself is unaffected, but the caller asked
    // for an audit trail and is not getting one, which must not be silent.
    logger.warn(
      'enableAuditTrail requested but no durable audit logger is configured; ' +
        'graph_execution events will NOT be recorded (#5219)'
    );
  }
  const auditBridge = trail !== undefined ? createGraphAuditBridge(trail) : undefined;
  return (event: GraphEvent): void => {
    events.push(toEventSummary(event));
    auditBridge?.(event);
  };
}

/**
 * #4351: was hardcoded 'completed'. The executor returns ok() even when
 * nodes failed — its err() paths cover checkpoint/validation/timeout only —
 * so a graph whose nodes all failed reported success to the caller.
 * 'interrupted' is intentionally NOT treated as a failure here: the executor
 * signals that separately via `halted`, and conflating the two would change
 * interrupt semantics this change has not studied.
 */
function nodeStatusOf(nodeResults: readonly { status: string }[]): 'failed' | 'completed' {
  return nodeResults.some((n) => n.status === 'failed') ? 'failed' : 'completed';
}

interface GraphWorkflowControls {
  readonly deadlineAtMs: number;
  readonly signal?: AbortSignal | undefined;
  readonly onProgress?: (() => void) | undefined;
}

interface GraphWorkflowRun {
  readonly startTime: number;
  readonly events: GraphEventSummary[];
  readonly checkpointStore: ICheckpointStore | undefined;
  readonly onEvent: (event: GraphEvent) => void;
}

async function handleRunGraphWorkflow(
  input: RunGraphWorkflowInput,
  logger: ILogger,
  run: GraphWorkflowRun,
  scope: WorkflowRunScope
): Promise<RunGraphWorkflowResponse | undefined> {
  const { startTime, events, checkpointStore } = run;
  const resolved = resolveGraph(input.workflow, startTime);
  if (!resolved.ok) return resolved.error;
  const executionId = `graph-${input.workflow}-${String(Date.now())}`;

  logger.info('Executing graph workflow', {
    workflow: input.workflow,
    executionId,
    checkpointing: input.enableCheckpointing,
    auditTrail: input.enableAuditTrail,
  });

  const remainingMs = scope.deadlineAtMs - Date.now();
  if (remainingMs <= 0 || scope.signal.aborted) return undefined;
  const result = await executeGraph(resolved.graph, input.inputs, {
    ...(checkpointStore !== undefined ? { checkpointStore } : {}),
    executionId,
    onEvent: (event) => {
      if (!scope.signal.aborted && Date.now() < scope.deadlineAtMs) run.onEvent(event);
    },
    timeout: remainingMs,
    signal: scope.signal,
  });

  const durationMs = getTimeProvider().now() - startTime;
  const checkpointCount = checkpointStore?.size() ?? 0;
  if (!result.ok) {
    return createErrorResponse({
      workflow: input.workflow,
      startTime,
      error: result.error.message,
      events,
      checkpointCount,
    });
  }

  return {
    workflow: input.workflow,
    status: nodeStatusOf(result.value.nodeResults),
    finalState: result.value.finalState,
    stepsExecuted: result.value.stepsExecuted,
    nodesExecuted: result.value.nodeResults.length,
    durationMs,
    events,
    checkpointCount,
  };
}

// ============================================================================
// Registration
// ============================================================================

const GRAPH_WORKFLOW_DESCRIPTION =
  "Run a DAG-shaped workflow with per-node checkpoints, event streaming, and an audit trail. Checkpoints drive the executor in-process recovery (crash-resume + selective node retry) and inspection — the MCP call is fire-and-forget with NO caller resume input, and the checkpoint store is in-memory (not durable across process restarts). For straight linear templates, use `run_workflow` instead. The security-audit, test-generation and documentation templates run local heuristic keyword checks and call no model. Their steps are labelled `[heuristic]` (#6676). Supports dispatch: 'async' — returns a jobId immediately; poll get_job_result.";

const GRAPH_WORKFLOW_SCHEMA = {
  workflow: z
    .string()
    .min(1)
    .max(100)
    .describe(
      'Workflow name: echo, pipeline, code-review, security-scan. Use "list" for available workflows.'
    ),
  inputs: z.record(z.string(), z.unknown()).optional().describe('Input values for the workflow'),
  enableCheckpointing: z.boolean().optional().describe('Enable checkpoint saving'),
  enableAuditTrail: z.boolean().optional().describe('Enable audit trail logging'),
  // #4968: the same fragment the internal schema composes — the advertised
  // shape is what the SDK parses, so the wrong-key trap must be here too.
  ...asyncDispatchInput('Ignored for the `list` sentinel.'),
};

/** Both dispatch paths race the graph cap and their inherited operation cutoff. */
async function executeGraphWorkflowBody(
  input: RunGraphWorkflowInput,
  logger: ILogger,
  notifier: IMcpNotifier,
  auditLogger: IAuditLogger | undefined,
  controls: GraphWorkflowControls
): Promise<ToolResult> {
  const deadlineAtMs = Math.min(
    controls.deadlineAtMs,
    Date.now() + CLI_SUBPROCESS_TIMEOUTS.graphWorkflowMs
  );
  const startTime = getTimeProvider().now();
  const events: GraphEventSummary[] = [];
  const collect = createEventCollector(events, input.enableAuditTrail, logger, auditLogger);
  const run: GraphWorkflowRun = {
    startTime,
    events,
    checkpointStore: input.enableCheckpointing ? createCheckpointStore() : undefined,
    onEvent: (event) => {
      controls.onProgress?.();
      collect(event);
    },
  };
  let interruption: 'timeout' | 'cancelled' | undefined;
  const interrupted = (kind: 'timeout' | 'cancelled'): ToolResult => {
    interruption = kind;
    return graphInterruptionResponse(input.workflow, run, kind);
  };
  const response = await runWithinWorkflowDeadline(
    async (scope) => {
      const result = await handleRunGraphWorkflow(input, logger, run, scope);
      const stopped = workflowInterruption(deadlineAtMs, scope.signal, interrupted);
      if (stopped !== undefined) return stopped;
      if (result === undefined) return interrupted('timeout');
      return publishGraphWorkflowResult(result, notifier);
    },
    deadlineAtMs,
    controls.signal,
    undefined,
    interrupted
  );
  if (interruption !== undefined) {
    notifier.info('run_graph_workflow', {
      event: 'graph_workflow_failed',
      workflow: input.workflow,
      reason: interruption,
    });
  }
  return response;
}

function graphInterruptionResponse(
  workflow: string,
  run: GraphWorkflowRun,
  kind: 'timeout' | 'cancelled'
): ToolResult {
  const timeout = kind === 'timeout';
  const result = createErrorResponse({
    workflow,
    startTime: run.startTime,
    error: timeout ? 'Graph workflow operation deadline exceeded' : 'Graph workflow cancelled',
    events: run.events,
    checkpointCount: run.checkpointStore?.size() ?? 0,
  });
  return toolStructuredError({
    errorCategory: timeout ? 'transient' : 'internal',
    // A graph may have already executed side effects and submission has no replay key.
    isRetryable: false,
    message: JSON.stringify(result, null, 2),
  });
}

function publishGraphWorkflowResult(
  result: RunGraphWorkflowResponse,
  notifier: IMcpNotifier
): ToolResult {
  const succeeded = result.status === 'completed';
  notifier.info('run_graph_workflow', {
    event: succeeded ? 'graph_workflow_complete' : 'graph_workflow_failed',
    workflow: result.workflow,
    nodeCount: result.nodesExecuted,
    durationMs: result.durationMs,
  });

  // Record to memory and outcome store (Issue #1174)
  recordGraphWorkflowResult(result);

  const text = JSON.stringify(result, null, 2);
  return succeeded
    ? toolSuccess(text)
    : toolStructuredError({ errorCategory: 'internal', message: text });
}

/** Creates the handler for run_graph_workflow tool. */
function createGraphWorkflowHandler(
  logger: ILogger,
  notifier: IMcpNotifier,
  auditLogger: IAuditLogger | undefined,
  guardMs: number
): (args: unknown, ctx: HandlerContext) => Promise<ToolResult> {
  return async (args: unknown, _ctx: HandlerContext): Promise<ToolResult> => {
    const parsed = RunGraphWorkflowInputSchema.safeParse(args);
    if (!parsed.success) {
      return toolStructuredError({
        errorCategory: 'validation',
        message: `Validation error: ${formatZodError(parsed.error)}`,
      });
    }
    const input = parsed.data;
    if (input.workflow === 'list') {
      return toolSuccess(JSON.stringify(getGraphWorkflowList(), null, 2));
    }
    const code = input.inputs['code'];
    if (input.workflow === 'security-scan' && (typeof code !== 'string' || code.trim() === ''))
      return toolStructuredError({ errorCategory: 'validation', message: 'Missing inputs.code' });
    const deadlineAtMs = readRequestDeadline(guardMs);
    const signal = abortSignalStorage.getStore();
    const stopped = workflowInterruption(deadlineAtMs, signal);
    if (stopped !== undefined) return stopped;
    notifier.info('run_graph_workflow', {
      event: 'graph_workflow_start',
      workflow: input.workflow,
    });

    // #3732: async dispatch — a workflow of up to ~100 expert nodes can exceed
    // the MCP request timeout. run_graph_workflow has no sessionId, so a fresh
    // `gw-<uuid>` jobId is always minted (no idempotency surface). Returns
    // `{ status: 'pending', jobId }` immediately.
    if (input.dispatch === 'async') {
      return runAsJob<RunGraphWorkflowInput, ToolResult>({
        toolName: 'run_graph_workflow',
        input,
        freshJobId: () => `gw-${randomUUID()}`,
        // #5393: arity 5 — job signal, heartbeat, and detached cutoff.
        run: (_jobId, _input, jobSignal, progress, jobDeadlineAtMs) =>
          executeGraphWorkflowBody(input, logger, notifier, auditLogger, {
            signal: jobSignal,
            onProgress: progress,
            deadlineAtMs: jobDeadlineAtMs,
          }),
        logger,
      });
    }

    return executeGraphWorkflowBody(input, logger, notifier, auditLogger, { deadlineAtMs, signal });
  };
}

/** Registers the run_graph_workflow tool with an MCP server. @category MCP */
export function registerRunGraphWorkflowTool(server: McpServer, deps: RunGraphWorkflowDeps): void {
  const logger = deps.logger ?? createLogger({ tool: 'run_graph_workflow' });
  const notifier = deps.notifier ?? createMcpNotifier(server);
  const timeoutMs = getToolTimeout('run_graph_workflow', deps.security);
  const handler = createGraphWorkflowHandler(logger, notifier, deps.auditLogger, timeoutMs);

  const secureHandler = createSecureHandler(handler, {
    toolName: 'run_graph_workflow',
    rateLimiter: deps.rateLimiter,
    logger,
  });

  const wrapped = wrapToolWithTimeout('run_graph_workflow', secureHandler, {
    timeoutMs,
    logger,
    abortOnTimeout: true,
  });

  server.registerTool(
    'run_graph_workflow',
    {
      description: GRAPH_WORKFLOW_DESCRIPTION,
      inputSchema: GRAPH_WORKFLOW_SCHEMA,
      annotations: getToolAnnotations('run_graph_workflow'),
    },
    toSdkCallback(wrapped)
  );
  logger.info('Registered run_graph_workflow tool');
}

// ============================================================================
// Helpers
// ============================================================================

function toEventSummary(event: GraphEvent): GraphEventSummary {
  const hasNodeId = 'nodeId' in event;
  if (hasNodeId) {
    return { type: event.type, nodeId: event.nodeId, detail: formatDetail(event) };
  }
  return { type: event.type, detail: formatDetail(event) };
}

interface ErrorResponseOpts {
  readonly workflow: string;
  readonly startTime: number;
  readonly error: string;
  readonly events?: readonly GraphEventSummary[];
  readonly checkpointCount?: number;
}

function createErrorResponse(opts: ErrorResponseOpts): RunGraphWorkflowResponse {
  return {
    workflow: opts.workflow,
    status: 'failed',
    finalState: {},
    stepsExecuted: 0,
    nodesExecuted: 0,
    durationMs: getTimeProvider().now() - opts.startTime,
    events: opts.events ?? [],
    checkpointCount: opts.checkpointCount ?? 0,
    error: opts.error,
  };
}
