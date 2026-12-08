import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import {
  DEADLINE_MESSAGE,
  launchVotesWithOverallDeadline,
} from '../../../cli/voter-agents-deadline.js';
import type { AgentVoteResult, VoterRole } from '../../../cli/vote-types.js';
import type { IModelAdapter } from '../../../core/index.js';
import { deadlinePropertyOptions, deadlineTestLogger, withDeadlineClock } from './fixtures.js';

const adapter: IModelAdapter = {
  providerId: 'deadline-test-lane',
  modelId: 'deadline-test-model',
  capabilities: [],
  complete: vi.fn<IModelAdapter['complete']>(),
  stream: vi.fn<IModelAdapter['stream']>(),
  countTokens: vi.fn<IModelAdapter['countTokens']>(),
  validateConfig: vi.fn<IModelAdapter['validateConfig']>(),
};

function completedVote(role: VoterRole): AgentVoteResult {
  return {
    role,
    vote: { decision: 'approve', confidence: 0.9, reasoning: 'Test fixture' },
    processingTimeMs: 0,
    source: 'llm',
    cli: adapter.providerId,
  };
}

function runSeat(
  role: VoterRole,
  signal: AbortSignal | undefined,
  releaseMs: number,
  onAbort: (reason: unknown) => void
): Promise<AgentVoteResult> {
  if (signal === undefined) throw new Error('The voter must receive an abort signal');
  const seatSignal = signal;
  return new Promise((resolve) => {
    const timer = role === 'architect' ? setTimeout(finish, releaseMs) : undefined;

    function finish(): void {
      seatSignal.removeEventListener('abort', abort);
      resolve(completedVote(role));
    }

    function abort(): void {
      clearTimeout(timer);
      onAbort(seatSignal.reason);
      // A driver can report a success while aborting. It must lose the deadline race.
      finish();
    }

    seatSignal.addEventListener('abort', abort, { once: true });
  });
}

interface QueuePanel {
  readonly result: Promise<readonly AgentVoteResult[]>;
  readonly starts: Array<{ role: VoterRole; at: number }>;
  readonly aborts: Array<{ role: VoterRole; at: number; reason: unknown }>;
  readonly deadlineAtMs: number;
}

function launchSameLanePanel(budgetMs: number, releaseMs: number, now: () => number): QueuePanel {
  const deadlineAtMs = now() + budgetMs;
  const starts: QueuePanel['starts'] = [];
  const aborts: QueuePanel['aborts'] = [];
  const result = launchVotesWithOverallDeadline({
    roles: ['architect', 'security'],
    proposal: 'Deadline conformance fixture',
    roleAdapters: new Map(),
    fallbackAdapter: adapter,
    logger: deadlineTestLogger,
    voteOptions: { timeoutMs: 1_000, maxRetries: 0, allowSimulation: false },
    interDelay: 0,
    overallDeadlineMs: budgetMs,
    deadlineAtMs,
    voteFn: (role, _proposal, _adapter, _logger, options) => {
      starts.push({ role, at: now() });
      return runSeat(role, options.signal, releaseMs, (reason) => {
        aborts.push({ role, at: now(), reason });
      });
    },
  });
  return { result, starts, aborts, deadlineAtMs };
}

describe('deadline conformance for same-CLI voter queues', () => {
  it.each([
    { boundary: 'before', relative: -1 },
    { boundary: 'at', relative: 0 },
    { boundary: 'after', relative: 1 },
  ])(
    'charges queue time when the active seat would finish $boundary the cutoff',
    async ({ relative }) => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 2, max: 40 }),
          fc.integer({ min: 1, max: 18 }),
          (budgetMs, offsetMs) =>
            withDeadlineClock(async (clock) => {
              const releaseMs = Math.max(1, budgetMs + relative * offsetMs);
              const startedAt = clock.now();
              const panel = launchSameLanePanel(budgetMs, releaseMs, () => clock.now());
              await clock.advanceBy(Math.max(budgetMs, releaseMs) + 1);
              const votes = await panel.result;

              const admitted = releaseMs < budgetMs;
              expect(panel.starts).toEqual([
                { role: 'architect', at: startedAt },
                ...(admitted ? [{ role: 'security', at: startedAt + releaseMs }] : []),
              ]);
              expect(panel.aborts).toEqual([
                {
                  role: admitted ? 'security' : 'architect',
                  at: panel.deadlineAtMs,
                  reason: expect.objectContaining({ name: 'TimeoutError' }),
                },
              ]);
              expect(votes[0]?.source).toBe(admitted ? 'llm' : 'error');
              expect(votes[1]).toMatchObject({
                role: 'security',
                source: 'error',
                error: DEADLINE_MESSAGE,
              });
              if (admitted) {
                expect(votes[1]?.timing?.attempts[0]).toMatchObject({
                  queuedMs: releaseMs,
                  ranMs: budgetMs - releaseMs,
                });
              }
            })
        ),
        deadlinePropertyOptions
      );
    }
  );
});
