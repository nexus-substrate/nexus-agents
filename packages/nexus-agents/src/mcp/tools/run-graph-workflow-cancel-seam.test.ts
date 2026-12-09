/**
 * Seam test: `cancel_job`'s signal reaches `executeGraph` from an async
 * `run_graph_workflow` dispatch (#5393).
 *
 * The executor's own super-step gate is covered in `graph-executor.test.ts`
 * ("respects abort signal") and the runner's `signalAccepted` record follows
 * its arity — both stay green if the tool drops the signal between them.
 * Asserted on what the executor receives from both dispatch paths.
 *
 * @module mcp/tools/run-graph-workflow-cancel-seam.test
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const executeGraphMock = vi.fn<(...args: unknown[]) => Promise<unknown>>();
vi.mock('../../orchestration/graph/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../orchestration/graph/index.js')>()),
  executeGraph: (...args: unknown[]) => executeGraphMock(...args),
}));

import { registerRunGraphWorkflowTool, type RunGraphWorkflowDeps } from './run-graph-workflow.js';
import { registerCancelJobTool } from './cancel-job-tool.js';
import { RateLimiter } from '../middleware/index.js';
import { readJobResult } from '../jobs/job-result-store.js';
import { _resetForTests as resetJobConcurrency } from '../jobs/job-concurrency.js';
import { resetNexusDataDirCache } from '../../config/nexus-data-dir.js';
import { withDeadlineClock } from '../../testing/__tests__/deadline-conformance/fixtures.js';
import { CLI_SUBPROCESS_TIMEOUTS, getSafeInnerTimeoutMs } from '../../config/timeouts.js';
import { SecurityConfigSchema } from '../../config/schemas-security.js';
import type { GraphEvent } from '../../orchestration/graph/index.js';
import type { IAuditLogger } from '../../audit/audit-types.js';
import type { McpServer } from '../sdk-types.js';
import * as templates from './run-graph-workflow-templates.js';
import { recordGraphWorkflowResult } from './run-graph-workflow-outcome.js';

vi.mock('./run-graph-workflow-outcome.js', () => ({ recordGraphWorkflowResult: vi.fn() }));

type ToolResponse = { content: Array<{ type: 'text'; text: string }>; isError?: boolean };
type ToolHandler = (args: unknown, extra?: { signal: AbortSignal }) => Promise<ToolResponse>;

const rateLimiter = (): RateLimiter =>
  new RateLimiter({ capacity: 1000, refillRate: 1000, refillIntervalMs: 1000 });

const securityWithTimeout = (guardMs: number): RunGraphWorkflowDeps['security'] =>
  SecurityConfigSchema.parse({ timeout: { perToolTimeout: { run_graph_workflow: guardMs } } });

function captureRegistration(register: (server: McpServer) => void): ToolHandler {
  let handler: ToolHandler | undefined;
  register({
    registerTool(_name: string, _config: unknown, cb: ToolHandler): void {
      handler = cb;
    },
  } as unknown as McpServer);
  if (handler === undefined) throw new Error('handler not registered');
  return handler;
}

function captureHandler(deps?: Partial<RunGraphWorkflowDeps>): ToolHandler {
  return captureRegistration((server) => {
    registerRunGraphWorkflowTool(server, { rateLimiter: rateLimiter(), ...deps });
  });
}

function executorOptions(): Record<string, unknown> {
  const call = executeGraphMock.mock.calls[0];
  if (call === undefined) throw new Error('executeGraph was not called');
  return call[2] as Record<string, unknown>;
}

describe('run_graph_workflow hands cancel_job’s signal to the executor (#5393)', () => {
  let tmpDir: string;
  const originalDataDir = process.env['NEXUS_DATA_DIR'];

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'nexus-gw-cancel-'));
    process.env['NEXUS_DATA_DIR'] = tmpDir;
    resetNexusDataDirCache();
    resetJobConcurrency();
    executeGraphMock.mockReset();
    vi.mocked(recordGraphWorkflowResult).mockClear();
    executeGraphMock.mockResolvedValue({
      ok: true,
      value: { finalState: {}, stepsExecuted: 1, nodeResults: [] },
    });
  });

  afterEach(async () => {
    await new Promise((r) => setImmediate(r));
    if (originalDataDir === undefined) delete process.env['NEXUS_DATA_DIR'];
    else process.env['NEXUS_DATA_DIR'] = originalDataDir;
    resetNexusDataDirCache();
    resetJobConcurrency();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('cancels the detached executor and preserves the durable cancelled record', async () => {
    const late = Promise.withResolvers<unknown>();
    executeGraphMock.mockReturnValue(late.promise);

    const response = await captureHandler()({
      workflow: 'echo',
      inputs: { input: 'hi' },
      dispatch: 'async',
    });
    const jobId = (JSON.parse(response.content[0]!.text) as { jobId: string }).jobId;
    expect(readJobResult(jobId)?.signalAccepted).toBe(true);

    await new Promise((r) => setImmediate(r));
    const signal = executorOptions()['signal'];
    expect(signal).toBeInstanceOf(AbortSignal);
    const cancel = captureRegistration((server) => {
      registerCancelJobTool(server, { rateLimiter: rateLimiter() });
    });
    await cancel({ jobId });
    expect(signal).toHaveProperty('aborted', true);
    late.resolve({ ok: true, value: { finalState: {}, stepsExecuted: 1, nodeResults: [] } });
    await new Promise((r) => setImmediate(r));
    expect(readJobResult(jobId)?.status).toBe('cancelled');
    expect(recordGraphWorkflowResult).not.toHaveBeenCalled();
  });

  it('sync dispatch clamps the executor to the configured request cutoff', async () => {
    await withDeadlineClock(async (clock) => {
      const guardMs = 1000;
      const expectedMs = getSafeInnerTimeoutMs(guardMs, guardMs);
      const late = Promise.withResolvers<unknown>();
      executeGraphMock.mockReturnValue(late.promise);
      const info = vi.fn();
      const log = vi.fn().mockResolvedValue(undefined);
      const handler = captureHandler({
        security: securityWithTimeout(guardMs),
        notifier: { info, debug: vi.fn(), warn: vi.fn() },
        auditLogger: { log } as unknown as IAuditLogger,
      });

      const response = handler({ workflow: 'echo', enableAuditTrail: true });
      await clock.advanceBy(0);
      const options = executorOptions();
      expect(options['signal']).toBeInstanceOf(AbortSignal);
      expect(options['timeout']).toBe(expectedMs);
      const onEvent = options['onEvent'] as (event: GraphEvent) => void;
      const event = { nodeId: 'first', stepNumber: 0, timestamp: clock.now() };
      onEvent({ type: 'node_started', ...event });
      await clock.advanceBy(expectedMs);
      const result = await response;
      expect(result.isError).toBe(true);
      expect(JSON.parse(result.content[0]!.text)).toMatchObject({
        status: 'failed',
        events: [{ type: 'node_started', nodeId: 'first' }],
      });
      expect(options['signal']).toHaveProperty('aborted', true);
      onEvent({ type: 'node_completed', ...event, durationMs: expectedMs, resultKeys: [] });
      late.resolve({ ok: true, value: { finalState: {}, stepsExecuted: 1, nodeResults: [] } });
      await clock.advanceBy(0);
      expect(log).toHaveBeenCalledTimes(1);
      expect(info).toHaveBeenCalledWith('run_graph_workflow', {
        event: 'graph_workflow_failed',
        workflow: 'echo',
        reason: 'timeout',
      });
      expect(info).not.toHaveBeenCalledWith(
        'run_graph_workflow',
        expect.objectContaining({ event: 'graph_workflow_complete' })
      );
      expect(recordGraphWorkflowResult).not.toHaveBeenCalled();
    });
  });

  it('does not launch the executor if graph resolution consumes the request budget', async () => {
    await withDeadlineClock(async (clock) => {
      const registry = templates.getGraphRegistry();
      vi.spyOn(templates, 'getGraphRegistry').mockImplementation(() => {
        clock.shiftWallBy(500);
        return registry;
      });
      const handler = captureHandler({
        security: securityWithTimeout(1000),
      });
      const response = await handler({ workflow: 'echo' });
      expect(response.isError).toBe(true);
      expect(response.content[0]?.text).toContain('Graph workflow operation deadline exceeded');
      expect(executeGraphMock).not.toHaveBeenCalled();
    });
  });

  it.each([
    { jobGuardMs: 2_000, expectedMs: 1000 },
    { jobGuardMs: 300_000, expectedMs: CLI_SUBPROCESS_TIMEOUTS.graphWorkflowMs },
  ])('uses the earlier of graph cap and detached $jobGuardMs ms job guard', async (scenario) => {
    vi.stubEnv('NEXUS_TIMEOUT_MULTIPLIER', '1');
    vi.stubEnv('NEXUS_TIMEOUT_CLASS_ASYNC_JOB_BODY_MS', String(scenario.jobGuardMs));
    await withDeadlineClock(async (clock) => {
      const late = Promise.withResolvers<unknown>();
      executeGraphMock.mockReturnValue(late.promise);
      const caller = new AbortController();
      const handler = captureHandler({
        security: securityWithTimeout(200),
      });
      const response = await handler(
        { workflow: 'echo', dispatch: 'async' },
        { signal: caller.signal }
      );
      const { jobId } = JSON.parse(response.content[0]!.text) as { jobId: string };
      caller.abort();
      await clock.advanceBy(scenario.expectedMs - 1);
      const options = executorOptions();
      expect(options['timeout']).toBe(scenario.expectedMs);
      expect(options['signal']).toHaveProperty('aborted', false);
      expect(readJobResult(jobId)?.status).toBe('pending');

      await clock.advanceBy(1);
      expect(options['signal']).toHaveProperty('aborted', true);
      expect(readJobResult(jobId)).toMatchObject({
        status: 'failed',
        error: expect.stringContaining('Graph workflow operation deadline exceeded'),
      });
      late.resolve({ ok: true, value: { finalState: {}, stepsExecuted: 1, nodeResults: [] } });
      await clock.advanceBy(0);
      expect(recordGraphWorkflowResult).not.toHaveBeenCalled();
    });
  });
});
