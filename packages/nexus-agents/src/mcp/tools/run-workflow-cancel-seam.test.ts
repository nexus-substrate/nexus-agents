/**
 * Seam test: `cancel_job` stops an in-flight async `run_workflow` (#6305).
 *
 * The chain is runner arity → tool `run:` closure → `handleRunWorkflow` →
 * `WorkflowEngine.execute({ signal })` → the execution's abort controller,
 * read by the engine's phase gate and the parallel executor's per-step
 * dispatch. The runner's `signalAccepted` record follows the closure's arity
 * alone, so it stays green if a middle link drops the signal. This file drives
 * the REAL registered handler, the REAL workflow engine and step executor and
 * the REAL `cancel_job` handler, with a fake expert that counts calls, and
 * asserts that no step runs after the cancel lands — not merely that the
 * record says `cancelled`.
 *
 * @module mcp/tools/run-workflow-cancel-seam.test
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { McpServer } from '../sdk-types.js';
import type { Task, WorkflowDefinition } from '../../core/index.js';
import { ok } from '../../core/index.js';
import type { Expert } from '../../agents/index.js';
import type { IExpertFactory } from '../../workflows/step-executor.js';
import { createRealWorkflowEngine } from '../../workflows/workflow-engine-factory.js';
import { SecurityConfigSchema } from '../../config/schemas-security.js';
import { withDeadlineClock } from '../../testing/__tests__/deadline-conformance/fixtures.js';

const memory = vi.hoisted(() => ({
  recordTask: vi.fn(),
  recordLearning: vi.fn(),
  recordError: vi.fn(),
  runPromotionPipeline: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('./tool-memory.js', () => ({
  getToolMemory: () => memory,
}));

import { registerRunWorkflowTool } from './run-workflow.js';
import { registerCancelJobTool } from './cancel-job-tool.js';
import { RateLimiter } from '../middleware/index.js';
import { readJobResult } from '../jobs/job-result-store.js';
import { _resetForTests as resetJobConcurrency, getInFlight } from '../jobs/job-concurrency.js';
import { resetNexusDataDirCache } from '../../config/nexus-data-dir.js';

type ToolResponse = { content: Array<{ type: 'text'; text: string }> };
type ToolHandler = (args: unknown) => Promise<ToolResponse>;

function captureHandler(register: (server: McpServer) => void): ToolHandler {
  let handler: ToolHandler | undefined;
  register({
    registerTool(_name: string, _config: unknown, cb: ToolHandler): void {
      handler = cb;
    },
  } as unknown as McpServer);
  if (handler === undefined) throw new Error('handler not registered');
  return handler;
}

const rateLimiter = (): RateLimiter =>
  new RateLimiter({ capacity: 1000, refillRate: 1000, refillIntervalMs: 1000 });

/** Three steps chained by `dependsOn`, so each is its own phase. */
const workflow: WorkflowDefinition = {
  name: 'cancel-seam',
  version: '1.0.0',
  inputs: [],
  steps: [
    { id: 'first', agent: 'code_expert', action: 'analyze', inputs: {} },
    { id: 'second', agent: 'code_expert', action: 'review', inputs: {}, dependsOn: ['first'] },
    { id: 'third', agent: 'code_expert', action: 'report', inputs: {}, dependsOn: ['second'] },
  ],
};

const stepCalls: string[] = [];

/**
 * An expert factory whose experts record every call. The `first` step parks
 * until the test releases it: the window in which the cancel lands mid-run.
 */
function countingExperts(parkedStep = 'first'): {
  factory: IExpertFactory;
  parkedStarted: Promise<void>;
  observedAbort: Promise<unknown>;
  release: () => void;
} {
  let started: () => void = () => undefined;
  let release: () => void = () => undefined;
  let aborted: (reason: unknown) => void = () => undefined;
  const parkedStarted = new Promise<void>((r) => {
    started = r;
  });
  const observedAbort = new Promise<unknown>((r) => {
    aborted = r;
  });
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const factory: IExpertFactory = {
    createForRole: () =>
      ok({
        execute: async (task: Task, options?: { signal?: AbortSignal }) => {
          const stepId = String(task.context?.metadata?.['stepId']);
          stepCalls.push(stepId);
          if (stepId === parkedStep) {
            const signal = options?.signal;
            signal?.addEventListener(
              'abort',
              () => {
                aborted(signal.reason);
              },
              { once: true }
            );
            started();
            await gate;
          }
          return ok({
            taskId: task.id,
            output: `${stepId} done`,
            metadata: { durationMs: 1, tokensUsed: 1, toolsUsed: [], model: 'fake' },
          });
        },
      } as unknown as Expert),
  };
  return { factory, parkedStarted, observedAbort, release };
}

function registerWorkflow(
  factory: IExpertFactory,
  {
    guardMs,
    loadMs,
    template = workflow,
  }: {
    guardMs?: number;
    loadMs?: number;
    template?: WorkflowDefinition;
  } = {}
): ToolHandler {
  const engine = createRealWorkflowEngine({
    expertFactory: factory,
    maxConcurrency: 1,
    builtInTemplates: new Map([[template.name, template]]),
  });
  if (loadMs !== undefined) {
    vi.spyOn(engine, 'getTemplateByName').mockImplementation(
      () =>
        new Promise((resolve) => {
          setTimeout(() => {
            resolve(template);
          }, loadMs);
        })
    );
  }
  return captureHandler((s) => {
    registerRunWorkflowTool(s, {
      workflowEngine: engine,
      resolveExecutionEngine: () => engine,
      rateLimiter: rateLimiter(),
      ...(guardMs !== undefined && {
        security: SecurityConfigSchema.parse({
          timeout: { perToolTimeout: { run_workflow: guardMs } },
        }),
      }),
    });
  });
}

async function settle(): Promise<void> {
  for (let i = 0; i < 500 && getInFlight('run_workflow') > 0; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
  if (getInFlight('run_workflow') > 0) throw new Error('run_workflow job never settled');
}

describe('cancel_job interrupts an in-flight run_workflow (#6305)', () => {
  let tmpDir: string;
  const originalDataDir = process.env['NEXUS_DATA_DIR'];

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'nexus-rw-cancel-'));
    process.env['NEXUS_DATA_DIR'] = tmpDir;
    resetNexusDataDirCache();
    resetJobConcurrency();
    stepCalls.length = 0;
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    if (originalDataDir === undefined) delete process.env['NEXUS_DATA_DIR'];
    else process.env['NEXUS_DATA_DIR'] = originalDataDir;
    resetNexusDataDirCache();
    resetJobConcurrency();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('runs no step after the cancel lands', async () => {
    const fake = countingExperts();
    const run = registerWorkflow(fake.factory);
    const cancel = captureHandler((s) => {
      registerCancelJobTool(s, { rateLimiter: rateLimiter() });
    });

    const env = JSON.parse(
      (await run({ template: workflow.name, inputs: {}, dispatch: 'async' })).content[0]!.text
    ) as Record<string, unknown>;
    expect(env['status']).toBe('pending');
    const jobId = env['jobId'] as string;
    // The runner takes the signal; the rest of this test proves something reads it.
    expect(readJobResult(jobId)?.signalAccepted).toBe(true);

    await fake.parkedStarted;
    expect(stepCalls).toEqual(['first']);

    const cancelled = JSON.parse((await cancel({ jobId })).content[0]!.text) as Record<
      string,
      unknown
    >;
    expect(cancelled['outcome']).toBe('cancelled');

    await settle();
    await fake.observedAbort;
    fake.release();

    // Without the gate, `second` and `third` both run after `first` returns.
    expect(stepCalls).toEqual(['first']);
    expect(readJobResult(jobId)?.status).toBe('cancelled');
    expect(memory.recordLearning).not.toHaveBeenCalled();
  });

  it('runs every step when nothing cancels — the empty case', async () => {
    const fake = countingExperts();
    fake.release();
    const run = registerWorkflow(fake.factory);

    const env = JSON.parse(
      (await run({ template: workflow.name, inputs: {}, dispatch: 'async' })).content[0]!.text
    ) as Record<string, unknown>;
    const jobId = env['jobId'] as string;
    await settle();

    expect(stepCalls).toEqual(['first', 'second', 'third']);
    expect(readJobResult(jobId)?.status).toBe('complete');
  });

  it('charges template setup and the first phase to the same cutoff as a running and queued step', async () => {
    await withDeadlineClock(async (clock) => {
      const first = workflow.steps[0]!;
      const second = workflow.steps[1]!;
      const third = workflow.steps[2]!;
      const template = {
        ...workflow,
        steps: [
          first,
          { ...second, parallel: true, timeout: 2_147_483_648 },
          { ...third, dependsOn: ['first'], parallel: true },
        ],
      };
      const fake = countingExperts('second');
      const run = registerWorkflow(fake.factory, { guardMs: 1_000, loadMs: 200, template });
      const response = run({ template: template.name, inputs: {} });
      await clock.advanceBy(499);
      expect(stepCalls).toEqual(['first', 'second']);

      await clock.advanceBy(1);
      expect((await response).content[0]?.text).toContain('Workflow operation deadline exceeded');
      expect(await fake.observedAbort).toMatchObject({ name: 'TimeoutError' });
      fake.release();
      await clock.advanceBy(5_000);
      expect(stepCalls).toEqual(['first', 'second']);
      expect(memory.recordLearning).not.toHaveBeenCalled();
    });
  });

  it('returns the deadline error when setup stalls without dispatching after the read returns', async () => {
    await withDeadlineClock(async (clock) => {
      const fake = countingExperts();
      const run = registerWorkflow(fake.factory, { guardMs: 1_000, loadMs: 800 });
      const result = run({ template: workflow.name, inputs: {} });
      await clock.advanceBy(500);
      expect((await result).content[0]?.text).toContain('Workflow operation deadline exceeded');
      await clock.advanceBy(1_000);
      expect(stepCalls).toEqual([]);
      expect(memory.recordTask).not.toHaveBeenCalled();
    });
  });

  it('releases the job slot when cancellation interrupts a stalled template lookup', async () => {
    await withDeadlineClock(async (clock) => {
      const fake = countingExperts();
      const run = registerWorkflow(fake.factory, { loadMs: 800 });
      const cancel = captureHandler((server) => {
        registerCancelJobTool(server, { rateLimiter: rateLimiter() });
      });
      const response = await run({ template: workflow.name, inputs: {}, dispatch: 'async' });
      const { jobId } = JSON.parse(response.content[0]!.text) as { jobId: string };
      await clock.advanceBy(10);
      expect(getInFlight('run_workflow')).toBe(1);
      await cancel({ jobId });
      await clock.advanceBy(1);
      expect(getInFlight('run_workflow')).toBe(0);
      expect(readJobResult(jobId)?.status).toBe('cancelled');
      await clock.advanceBy(1_000);
      expect(stepCalls).toEqual([]);
      expect(memory.recordTask).not.toHaveBeenCalled();
    });
  });

  it('gives the detached job its own deadline after a short submission request', async () => {
    vi.stubEnv('NEXUS_TIMEOUT_CLASS_ASYNC_JOB_BODY_MS', '2000');
    vi.stubEnv('NEXUS_TIMEOUT_MULTIPLIER', '1');
    await withDeadlineClock(async (clock) => {
      const fake = countingExperts();
      const run = registerWorkflow(fake.factory, { guardMs: 200 });
      const response = await run({ template: workflow.name, inputs: {}, dispatch: 'async' });
      const { jobId, status } = JSON.parse(response.content[0]!.text) as {
        jobId: string;
        status: string;
      };
      expect(status).toBe('pending');
      await clock.advanceBy(999);
      expect(readJobResult(jobId)?.status).toBe('pending');
      expect(stepCalls).toEqual(['first']);
      await clock.advanceBy(1);
      expect(await fake.observedAbort).toMatchObject({ name: 'TimeoutError' });
      fake.release();
      await clock.advanceBy(10);
      expect(readJobResult(jobId)?.status).toBe('failed');
      expect(stepCalls).toEqual(['first']);
      expect(memory.recordTask).not.toHaveBeenCalled();
    });
  });
});
