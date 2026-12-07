import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { raceAbort } from '../../../adapters/abort-utils.js';
import { computeReviewedDiffHash } from '../../../audit/reviewed-diff-hash.js';
import { verifyPrReviewRecordSet } from '../../../audit/pr-review-record.js';
import {
  PR_REVIEW_RECORDS_PATH_ENV,
  readPrReviewRecords,
} from '../../../audit/pr-review-record-store.js';
import { resetNexusDataDirCache } from '../../../config/nexus-data-dir.js';
import { SecurityConfigSchema } from '../../../config/schemas.js';
import {
  err,
  ModelError,
  ok,
  type CompletionRequest,
  type IModelAdapter,
} from '../../../core/index.js';
import {
  _resetForTests as resetJobConcurrency,
  getInFlight,
} from '../../../mcp/jobs/job-concurrency.js';
import { readJobResult } from '../../../mcp/jobs/job-result-store.js';
import { RateLimiter } from '../../../mcp/middleware/rate-limiter.js';
import { Client, InMemoryTransport } from '../../../mcp/sdk-facade/index.js';
import { withMcpRequestDeadline } from '../../../mcp/sdk-facade/request-deadline.js';
import { McpServer } from '../../../mcp/sdk-types.js';
import { registerCancelJobTool } from '../../../mcp/tools/cancel-job-tool.js';
import { registerGetJobResultTool } from '../../../mcp/tools/get-job-result-tool.js';
import { PR_REVIEW_ROLES, registerPrReviewTool } from '../../../mcp/tools/pr-review-tool.js';
import { deadlineTestLogger, withDeadlineClock } from './fixtures.js';

// Keep provider discovery and execution out of this protocol/conformance test.
vi.mock('../../../adapters/gateway-rediscovery.js', () => ({
  ensureGatewayDiscovered: () => Promise.resolve(),
}));
vi.mock('../../../cli-adapters/factory.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../cli-adapters/factory.js')>()),
  getAvailableClis: () => Promise.resolve([]),
}));

const REVIEW = {
  prTitle: 'Deadline conformance fixture',
  prDiff:
    'diff --git a/src/example.ts b/src/example.ts\n--- a/src/example.ts\n+++ b/src/example.ts\n@@ -1 +1 @@\n-old\n+new\n',
  prNumber: 4242,
  baseSha: '0'.repeat(40),
  project: 'fixture/deadline-conformance',
  dispatch: 'async',
  simulate: false,
  idempotencyKey: 'deadline-conformance-review',
};

const CLIENT_DEADLINE_MS = 800;
const SERVER_GUARD_MS = 30_000;

const TextResultSchema = z.object({
  content: z.tuple([z.object({ type: z.literal('text'), text: z.string() })]),
});
const PendingReviewSchema = z.object({ status: z.literal('pending'), jobId: z.string() });

function readPayload(result: unknown): unknown {
  return JSON.parse(TextResultSchema.parse(result).content[0].text) as unknown;
}

interface ParkedPanel {
  adapters: IModelAdapter[];
  launched: CompletionRequest[];
  release(): void;
}

function createParkedPanel(): ParkedPanel {
  const launched: CompletionRequest[] = [];
  const gate = Promise.withResolvers<undefined>();
  const models = ['claude-fable-5', 'gpt-5.5', 'gemini-3-pro'];
  const adapters = models.map((modelId): IModelAdapter => ({
    modelId,
    providerId: 'deadline-conformance-fixture',
    capabilities: [],
    complete: async (request) => {
      launched.push(request);
      try {
        await raceAbort(gate.promise, request.signal);
        return ok({
          content: [
            {
              type: 'text',
              text: '{"decision":"approve","confidence":0.9,"reasoning":"Test fixture."}',
            },
          ],
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          model: modelId,
          stopReason: 'end_turn',
        });
      } catch {
        return err(new ModelError('Fixture voter cancelled', { retryable: false }));
      }
    },
    stream: () => {
      throw new Error('The review fixture only permits complete()');
    },
    countTokens: () => Promise.resolve(1),
    validateConfig: () => ok(undefined),
  }));
  return {
    adapters,
    launched,
    release: () => {
      gate.resolve(undefined);
    },
  };
}

interface ReviewConnection {
  client: Client;
  server: McpServer;
  serverTransport: InMemoryTransport;
}

async function connectReview(adapters: IModelAdapter[]): Promise<ReviewConnection> {
  const server = new McpServer({ name: 'deadline-conformance-server', version: '1' });
  const client = new Client({ name: 'deadline-conformance-client', version: '1' });
  const rateLimiter = new RateLimiter({ capacity: 100, refillRate: 100 });
  const security = SecurityConfigSchema.parse({
    timeout: { perToolTimeout: { pr_review: SERVER_GUARD_MS } },
  });
  const deps = { rateLimiter, logger: deadlineTestLogger };
  registerPrReviewTool(server, { ...deps, security, gatewayAdapters: adapters });
  registerGetJobResultTool(server, deps);
  registerCancelJobTool(server, deps);

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    await client.listTools();
    return { client, server, serverTransport };
  } catch (error) {
    await Promise.allSettled([client.close(), server.close()]);
    throw error;
  }
}

type AdvanceBy = (ms: number) => Promise<void>;

async function loseInitialAcknowledgement(
  rpc: ReviewConnection,
  advanceBy: AdvanceBy
): Promise<string> {
  const send = rpc.serverTransport.send.bind(rpc.serverTransport);
  let dropped: unknown;
  const interceptor = vi
    .spyOn(rpc.serverTransport, 'send')
    .mockImplementation(async (message, options) => {
      if (dropped === undefined && 'result' in message) {
        dropped = message.result;
        return;
      }
      await send(message, options);
    });
  try {
    const response = withMcpRequestDeadline(CLIENT_DEADLINE_MS, undefined, (signal) =>
      rpc.client.callTool({ name: 'pr_review', arguments: REVIEW }, { signal, timeout: 5_000 })
    );
    const settled = vi.fn();
    void response.then(settled, settled);
    const timedOut = expect(response).rejects.toMatchObject({ name: 'TimeoutError' });
    await advanceBy(CLIENT_DEADLINE_MS - 1);
    expect(settled).not.toHaveBeenCalled();
    const { jobId } = PendingReviewSchema.parse(readPayload(dropped));
    await advanceBy(1);
    await timedOut;
    return jobId;
  } finally {
    interceptor.mockRestore();
  }
}

async function settlePanel(advanceBy: AdvanceBy): Promise<void> {
  for (let i = 0; i < 10 && getInFlight('pr_review') > 0; i++) await advanceBy(1_000);
  expect(getInFlight('pr_review')).toBe(0);
}

async function assertReplayAndAdmission(client: Client, jobId: string): Promise<void> {
  const call = (input: typeof REVIEW): ReturnType<Client['callTool']> =>
    client.callTool({ name: 'pr_review', arguments: input });
  expect(readPayload(await call(REVIEW))).toMatchObject({ status: 'replay', jobId });
  const collision = await call({ ...REVIEW, prDiff: REVIEW.prDiff.replace('+new', '+changed') });
  expect(collision).toMatchObject({ isError: true });
  expect(TextResultSchema.parse(collision).content[0].text).toContain('different inputs');

  // The existing job fills the only slot. A fresh key is busy; it cannot spend a seat.
  expect(readPayload(await call({ ...REVIEW, idempotencyKey: 'unrelated-review' }))).toMatchObject({
    status: 'busy',
  });
  expect(getInFlight('pr_review')).toBe(1);
}

async function assertTerminalReview(
  client: Client,
  jobId: string,
  status: 'cancelled' | 'complete',
  recordsPath: string,
  launched: CompletionRequest[]
): Promise<void> {
  const observed = await client.callTool({ name: 'get_job_result', arguments: { jobId } });
  expect(readPayload(observed)).toMatchObject({ found: true, record: { status } });
  expect(readJobResult(jobId)?.status).toBe(status);
  const replay = await client.callTool({ name: 'pr_review', arguments: REVIEW });
  expect(readPayload(replay)).toMatchObject({ status: 'replay', jobId });
  expect(getInFlight('pr_review')).toBe(0);

  const { records, invalidLines } = readPrReviewRecords(recordsPath);
  expect(invalidLines).toEqual([]);
  if (status === 'cancelled') {
    expect(launched.every((request) => request.signal?.aborted === true)).toBe(true);
    expect(readJobResult(jobId)?.result).toBeUndefined();
    expect(records).toEqual([]);
    return;
  }
  expect(launched).toHaveLength(PR_REVIEW_ROLES.length);
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({
    prNumber: REVIEW.prNumber,
    baseSha: REVIEW.baseSha,
    reviewedDiffHash: computeReviewedDiffHash(REVIEW.prDiff),
    verdict: 'approve',
  });
  expect(verifyPrReviewRecordSet(records).ok).toBe(true);
}

async function withDisposableJobStore(run: (recordsPath: string) => Promise<void>): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-deadline-conformance-'));
  const recordsPath = join(dataDir, 'pr-review-records.jsonl');
  vi.stubEnv('NEXUS_DATA_DIR', dataDir);
  vi.stubEnv(PR_REVIEW_RECORDS_PATH_ENV, recordsPath);
  vi.stubEnv('NEXUS_JOB_RESULT_SOURCE', 'sidecar');
  vi.stubEnv('NEXUS_JOB_MAX_CONCURRENT_PR_REVIEW', '1');
  vi.stubEnv('NEXUS_JOB_MAX_CONCURRENT_TOTAL', '1');
  vi.stubEnv('NEXUS_TIMEOUT_CLASS_ASYNC_JOB_BODY_MS', String(SERVER_GUARD_MS));
  vi.stubEnv('NEXUS_TIMEOUT_MULTIPLIER', '1');
  resetNexusDataDirCache();
  resetJobConcurrency();
  try {
    await run(recordsPath);
  } finally {
    vi.unstubAllEnvs();
    resetNexusDataDirCache();
    resetJobConcurrency();
    rmSync(dataDir, { recursive: true, force: true });
  }
}

describe('MCP deadline conformance for a lost async review acknowledgement', () => {
  it.each(['cancelled', 'complete'] as const)(
    'keeps one job and the correct durable evidence when it becomes %s',
    async (status) => {
      await withDeadlineClock(async (clock) =>
        withDisposableJobStore(async (recordsPath) => {
          const panel = createParkedPanel();
          const advanceBy: AdvanceBy = (ms) => clock.advanceBy(ms);
          const rpc = await connectReview(panel.adapters);
          try {
            const jobId = await loseInitialAcknowledgement(rpc, advanceBy);
            expect(readJobResult(jobId)?.status).toBe('pending');
            expect(panel.launched.length).toBeGreaterThan(0);
            expect(panel.launched.every((request) => request.signal?.aborted === false)).toBe(true);
            await assertReplayAndAdmission(rpc.client, jobId);

            if (status === 'cancelled') {
              const launched = panel.launched.length;
              expect(launched).toBeLessThan(PR_REVIEW_ROLES.length);
              const cancel = await rpc.client.callTool({
                name: 'cancel_job',
                arguments: { jobId },
              });
              expect(readPayload(cancel)).toMatchObject({ outcome: 'cancelled' });
              await settlePanel(advanceBy);
              await advanceBy(5_000);
              expect(panel.launched).toHaveLength(launched);
            } else {
              panel.release();
              await settlePanel(advanceBy);
            }
            await assertTerminalReview(rpc.client, jobId, status, recordsPath, panel.launched);
          } finally {
            panel.release();
            try {
              await settlePanel(advanceBy);
            } finally {
              await Promise.all([rpc.client.close(), rpc.server.close()]);
            }
          }
        })
      );
    }
  );
});
