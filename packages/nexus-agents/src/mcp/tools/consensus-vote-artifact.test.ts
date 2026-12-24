/** Artifact input travels through the registered tool into seats and the ledger. */
import { mkdtempOutsideRepo } from '../../testing/non-repo-temp-dir.js';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentVoteResult, VoterRole } from '../../cli/vote-types.js';
import { VOTE_RECORDS_PATH_ENV } from '../../audit/vote-record-store.js';
import { parseVoteRecordsText } from '../../audit/vote-record-store.js';
import { parseToolErrorEnvelope } from '../error-envelope.js';
import type { ToolResult } from './tool-result.js';

const collectMock =
  vi.fn<(opts: { roles: readonly VoterRole[]; proposal: string }) => Promise<unknown>>();
vi.mock('../../cli/voter-agents.js', () => ({
  collectRealVotes: (opts: { roles: readonly VoterRole[]; proposal: string }): Promise<unknown> =>
    collectMock(opts),
}));
vi.mock('../middleware/tool-wrapper.js', () => ({
  wrapToolWithTimeout: (_name: string, fn: unknown) => fn,
  toSdkCallbackWithTimeoutCheck: (fn: unknown) => fn,
  getToolTimeout: () => 900_000,
}));
vi.mock('../middleware/secure-handler.js', () => ({
  createSecureHandler: (fn: unknown) => fn,
}));
vi.mock('../../cli-adapters/factory.js', () => ({
  createAllAdapters: () => new Map(),
  getAvailableClis: () => Promise.resolve([]),
  isCliAvailable: () => Promise.resolve(false),
  createCliAdapter: () => {
    throw new Error('Unexpected real adapter construction');
  },
}));

import { CONSENSUS_VOTE_TOOL_SCHEMA, registerConsensusVoteTool } from './consensus-vote.js';
import { ConsensusVoteInputSchema } from './consensus-vote-types.js';
import { resetNexusDataDirCache } from '../../config/nexus-data-dir.js';
import { _resetForTests as resetJobConcurrency } from '../jobs/job-concurrency.js';

const CTX = {
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  requestContext: {},
};

function captureHandler(): (args: unknown, ctx: unknown) => Promise<ToolResult> {
  let handler: ((args: unknown, ctx: unknown) => Promise<ToolResult>) | undefined;
  registerConsensusVoteTool(
    {
      registerTool: (_name: string, _schema: unknown, callback: unknown) => {
        handler = callback as typeof handler;
      },
    } as never,
    { rateLimiter: { tryConsume: () => ({ allowed: true, remaining: 99 }) } as never }
  );
  if (handler === undefined) throw new Error('handler not registered');
  return handler;
}

describe('consensus_vote artifactPath (#7092)', () => {
  let root: string;
  let outside: string;
  let ledger: string;

  beforeEach(() => {
    root = mkdtempSync(join(process.cwd(), '.vote-artifact-test-'));
    outside = mkdtempOutsideRepo('nexus-vote-artifact-outside-');
    ledger = join(root, 'vote-records.jsonl');
    vi.stubEnv('NEXUS_DATA_DIR', root);
    vi.stubEnv(VOTE_RECORDS_PATH_ENV, ledger);
    resetNexusDataDirCache();
    resetJobConcurrency();
    collectMock.mockReset();
    collectMock.mockResolvedValue([
      {
        role: 'architect',
        vote: { decision: 'approve', confidence: 0.9, reasoning: 'ok' },
        source: 'llm',
        cli: 'claude',
        processingTimeMs: 1,
      } satisfies Partial<AgentVoteResult>,
    ]);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    resetNexusDataDirCache();
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it('advertises the optional path and rejects an empty path', () => {
    expect(CONSENSUS_VOTE_TOOL_SCHEMA).toHaveProperty('artifactPath');
    expect(
      ConsensusVoteInputSchema.parse({ proposal: 'p', artifactPath: 'resolution.diff' })
    ).toHaveProperty('artifactPath', 'resolution.diff');
    expect(ConsensusVoteInputSchema.safeParse({ proposal: 'p', artifactPath: '' }).success).toBe(
      false
    );
    expect(ConsensusVoteInputSchema.safeParse({ proposal: 'p' }).success).toBe(true);
  });

  it('discloses that inlining an artifact does not restrict file access', () => {
    expect(CONSENSUS_VOTE_TOOL_SCHEMA.artifactPath.description).toContain('permitted files');
    expect(CONSENSUS_VOTE_TOOL_SCHEMA.workspace.description).toContain('file access');
  });

  it('returns the same approval conditions as the recorded voter', async () => {
    const conditions = ['Check empty inputs', 'Preserve ties'];
    collectMock.mockResolvedValueOnce([
      {
        role: 'architect',
        vote: { decision: 'approve', confidence: 0.9, reasoning: 'Scoped change', conditions },
        source: 'llm',
        cli: 'claude',
        processingTimeMs: 1,
      } satisfies Partial<AgentVoteResult>,
    ]);
    const result = await captureHandler()({ proposal: 'Review this choice', quickMode: true }, CTX);
    const { records } = parseVoteRecordsText(readFileSync(ledger, 'utf-8'));
    expect(records[0]?.voters[0]?.conditions).toEqual(conditions);
    expect(result.structuredContent).toHaveProperty('votes.0.conditions', conditions);
  });

  it.each(['sync', 'async'])(
    'inlines >4000 bytes into seats and proposalHash for %s',
    async (dispatch) => {
      const content = `${'résolution\n'.repeat(500)}+ reviewed change`;
      const artifactPath = join(root, 'resolution.diff');
      writeFileSync(artifactPath, content);
      const digest = createHash('sha256').update(content).digest('hex');
      const proposal = `Ratify merge\n\nArtifact: resolution.diff sha256:${digest} ${String(Buffer.byteLength(content))} bytes\n===== BEGIN ARTIFACT =====\n${content}\n===== END ARTIFACT =====`;
      const result = await captureHandler()(
        {
          proposal: 'Ratify merge',
          artifactPath: relative(process.cwd(), artifactPath),
          quickMode: true,
          dispatch,
        },
        CTX
      );
      expect(result.isError).not.toBe(true);
      await vi.waitFor(() => {
        expect(collectMock).toHaveBeenCalledWith(expect.objectContaining({ proposal }));
        const { records } = parseVoteRecordsText(readFileSync(ledger, 'utf-8'));
        expect(records).toHaveLength(1);
        expect(records[0]?.proposalHash).toBe(createHash('sha256').update(proposal).digest('hex'));
      });
    }
  );

  it('leaves a proposal without an artifact unchanged', async () => {
    await captureHandler()({ proposal: 'Ordinary vote', quickMode: true }, CTX);
    expect(collectMock).toHaveBeenCalledWith(
      expect.objectContaining({ proposal: 'Ordinary vote' })
    );
  });

  it('allows an internal symlink while keeping the supplied basename in the header', async () => {
    const artifactPath = join(root, 'alias.diff');
    const realPath = join(root, 'resolution.diff');
    writeFileSync(realPath, 'reviewed change');
    symlinkSync(realPath, artifactPath);
    const result = await captureHandler()({ proposal: 'p', artifactPath, quickMode: true }, CTX);
    expect(result.isError).not.toBe(true);
    expect(collectMock).toHaveBeenCalledWith(
      expect.objectContaining({
        proposal: expect.stringContaining('Artifact: alias.diff sha256:'),
      })
    );
  });

  it.each(['sync', 'async'])(
    'denies traversal, absolute escapes and symlink escapes for %s',
    async (dispatch) => {
      const outsidePath = join(outside, 'private.txt');
      writeFileSync(outsidePath, 'not authorized');
      const link = join(root, 'external-link');
      symlinkSync(outside, link);
      for (const artifactPath of [
        outsidePath,
        relative(process.cwd(), outsidePath),
        join(link, 'private.txt'),
      ]) {
        const result = await captureHandler()(
          { proposal: 'p', artifactPath, quickMode: true, dispatch },
          CTX
        );
        expect(result.isError).toBe(true);
        expect(parseToolErrorEnvelope(result._meta)?.errorCategory).toBe('permission');
        expect(result.content).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              text: expect.stringContaining('artifactPath must be within the repository root'),
            }),
          ])
        );
      }
      expect(collectMock).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['missing', undefined, /not found|ENOENT|no such file/i],
    ['empty', '', /empty/i],
    ['binary', 'text\0binary', /NUL|binary/i],
    ['over-cap', 'x'.repeat(262_145), /262145.*262144/],
  ] as const)('rejects %s artifacts before any seats run', async (_name, content, error) => {
    const artifactPath = join(root, 'invalid.diff');
    if (content !== undefined) writeFileSync(artifactPath, content);
    for (const dispatch of ['sync', 'async']) {
      const result = await captureHandler()(
        { proposal: 'p', artifactPath, quickMode: true, dispatch },
        CTX
      );
      expect(result.isError).toBe(true);
      expect(parseToolErrorEnvelope(result._meta)?.errorCategory).toBe('validation');
      expect(result.content).toEqual(
        expect.arrayContaining([expect.objectContaining({ text: expect.stringMatching(error) })])
      );
    }
    expect(collectMock).not.toHaveBeenCalled();
  });

  it('fails closed when voters have undeclared readiness or source unverifiable at the tool seam', async () => {
    const content = 'reviewed diff content';
    const artifactPath = join(root, 'patch.diff');
    writeFileSync(artifactPath, content);

    // 3 voters: seat 1 has undeclared readiness, seat 2 falsely declared 'ready' in JSON but transport marked unverifiable
    collectMock.mockResolvedValueOnce([
      {
        role: 'architect',
        vote: { decision: 'approve', confidence: 0.9, reasoning: 'looks good' },
        source: 'llm',
        cli: 'claude',
        processingTimeMs: 1,
      } satisfies Partial<AgentVoteResult>,
      {
        role: 'security',
        vote: {
          decision: 'abstain',
          confidence: 0,
          reasoning: 'UNVERIFIABLE: could not read the artifact',
          artifactReadiness: 'ready', // Pretended ready in JSON
          boundArtifactDigest:
            'sha256:0000000000000000000000000000000000000000000000000000000000000000',
        },
        source: 'unverifiable',
        cli: 'claude',
        processingTimeMs: 1,
      } satisfies Partial<AgentVoteResult>,
      {
        role: 'devex',
        vote: { decision: 'approve', confidence: 0.9, reasoning: 'looks good' },
        source: 'llm',
        cli: 'claude',
        processingTimeMs: 1,
      } satisfies Partial<AgentVoteResult>,
    ]);

    const result = await captureHandler()(
      {
        proposal: 'Review patch',
        artifactPath: relative(process.cwd(), artifactPath),
        quickMode: true,
      },
      CTX
    );

    expect(result.isError).not.toBe(true);
    const parsed = JSON.parse(result.content[0]?.text ?? '{}') as {
      decision: string;
      policyReason?: string;
    };
    expect(parsed.decision).toBe('no_quorum');
    expect(parsed.policyReason).toContain('inspected the required artifact');
  });

  it('approves when voters truthfully declare readiness matching the bound artifact digest at the tool seam', async () => {
    const content = 'reviewed diff content';
    const artifactPath = join(root, 'my patch file.diff');
    writeFileSync(artifactPath, content);
    const hexDigest = createHash('sha256').update(content).digest('hex');
    const digest = `sha256:${hexDigest}`;

    collectMock.mockResolvedValueOnce([
      {
        role: 'architect',
        vote: {
          decision: 'approve',
          confidence: 0.9,
          reasoning: 'verified patch',
          artifactReadiness: 'ready',
          boundArtifactDigest: digest,
        },
        source: 'llm',
        cli: 'claude',
        processingTimeMs: 1,
      } satisfies Partial<AgentVoteResult>,
      {
        role: 'security',
        vote: {
          decision: 'approve',
          confidence: 0.9,
          reasoning: 'verified patch',
          artifactReadiness: 'ready',
          boundArtifactDigest: hexDigest, // bare hex normalized to sha256:<hex>
        },
        source: 'llm',
        cli: 'claude',
        processingTimeMs: 1,
      } satisfies Partial<AgentVoteResult>,
      {
        role: 'devex',
        vote: {
          decision: 'approve',
          confidence: 0.9,
          reasoning: 'verified patch',
          artifactReadiness: 'ready',
          boundArtifactDigest: digest,
        },
        source: 'llm',
        cli: 'claude',
        processingTimeMs: 1,
      } satisfies Partial<AgentVoteResult>,
    ]);

    const result = await captureHandler()(
      {
        proposal: 'Review patch',
        artifactPath: relative(process.cwd(), artifactPath),
        quickMode: true,
      },
      CTX
    );

    expect(result.isError).not.toBe(true);
    const parsed = JSON.parse(result.content[0]?.text ?? '{}') as { decision: string };
    expect(parsed.decision).toBe('approved');
  });

  it('enforces 3-seat artifact floor when 1 seat errors under reduce_denominator in quickMode', async () => {
    const content = 'reviewed diff content for 3-seat errored test';
    const artifactPath = join(root, 'patch3.diff');
    writeFileSync(artifactPath, content);
    const hexDigest = createHash('sha256').update(content).digest('hex');
    const digest = `sha256:${hexDigest}`;

    collectMock.mockResolvedValueOnce([
      {
        role: 'architect',
        vote: {
          decision: 'approve',
          confidence: 0.9,
          reasoning: 'verified patch',
          artifactReadiness: 'ready',
          boundArtifactDigest: digest,
        },
        source: 'llm',
        cli: 'claude',
        processingTimeMs: 1,
      } satisfies Partial<AgentVoteResult>,
      {
        role: 'security',
        vote: {
          decision: 'approve',
          confidence: 0.9,
          reasoning: 'verified patch',
          artifactReadiness: 'ready',
          boundArtifactDigest: digest,
        },
        source: 'llm',
        cli: 'claude',
        processingTimeMs: 1,
      } satisfies Partial<AgentVoteResult>,
      {
        role: 'devex',
        vote: {
          decision: 'reject',
          confidence: 0,
          reasoning: 'seat crashed',
        },
        source: 'error',
        cli: 'claude',
        processingTimeMs: 1,
      } satisfies Partial<AgentVoteResult>,
    ]);

    const result = await captureHandler()(
      {
        proposal: 'Review patch',
        artifactPath: relative(process.cwd(), artifactPath),
        quickMode: true,
      },
      CTX
    );

    expect(result.isError).not.toBe(true);
    const parsed = JSON.parse(result.content[0]?.text ?? '{}') as {
      decision: string;
      policyReason?: string;
    };
    expect(parsed.decision).toBe('no_quorum');
    expect(parsed.policyReason).toContain('2/3 required');
  });

  it('enforces 5-seat artifact floor when 3 seats error in a 7-seat panel under reduce_denominator', async () => {
    const content = 'reviewed diff content for 7-seat 3-error test';
    const artifactPath = join(root, 'patch7_3err.diff');
    writeFileSync(artifactPath, content);
    const hexDigest = createHash('sha256').update(content).digest('hex');
    const digest = `sha256:${hexDigest}`;

    const roles: VoterRole[] = [
      'architect',
      'security',
      'devex',
      'ai_ml',
      'pm',
      'catfish',
      'scope_steward',
    ];

    collectMock.mockResolvedValueOnce(
      roles.map((role, idx) => {
        if (idx < 4) {
          return {
            role,
            vote: {
              decision: 'approve',
              confidence: 0.9,
              reasoning: 'verified patch',
              artifactReadiness: 'ready',
              boundArtifactDigest: digest,
            },
            source: 'llm',
            cli: 'claude',
            processingTimeMs: 1,
          } satisfies Partial<AgentVoteResult>;
        }
        return {
          role,
          vote: {
            decision: 'reject',
            confidence: 0,
            reasoning: 'seat crashed',
          },
          source: 'error',
          cli: 'claude',
          processingTimeMs: 1,
        } satisfies Partial<AgentVoteResult>;
      })
    );

    const result = await captureHandler()(
      {
        proposal: 'Review patch 7-seat',
        artifactPath: relative(process.cwd(), artifactPath),
        quickMode: false,
      },
      CTX
    );

    expect(result.isError).not.toBe(true);
    const parsed = JSON.parse(result.content[0]?.text ?? '{}') as {
      decision: string;
      policyReason?: string;
    };
    expect(parsed.decision).toBe('no_quorum');
    expect(parsed.policyReason).toContain('4/5 required');
  });

  it('approves 7-seat panel when 2 seats error and 5 seats inspect artifact under reduce_denominator', async () => {
    const content = 'reviewed diff content for 7-seat 2-error test';
    const artifactPath = join(root, 'patch7_2err.diff');
    writeFileSync(artifactPath, content);
    const hexDigest = createHash('sha256').update(content).digest('hex');
    const digest = `sha256:${hexDigest}`;

    const roles: VoterRole[] = [
      'architect',
      'security',
      'devex',
      'ai_ml',
      'pm',
      'catfish',
      'scope_steward',
    ];

    collectMock.mockResolvedValueOnce(
      roles.map((role, idx) => {
        if (idx < 5) {
          return {
            role,
            vote: {
              decision: 'approve',
              confidence: 0.9,
              reasoning: 'verified patch',
              artifactReadiness: 'ready',
              boundArtifactDigest: digest,
            },
            source: 'llm',
            cli: 'claude',
            processingTimeMs: 1,
          } satisfies Partial<AgentVoteResult>;
        }
        return {
          role,
          vote: {
            decision: 'reject',
            confidence: 0,
            reasoning: 'seat crashed',
          },
          source: 'error',
          cli: 'claude',
          processingTimeMs: 1,
        } satisfies Partial<AgentVoteResult>;
      })
    );

    const result = await captureHandler()(
      {
        proposal: 'Review patch 7-seat pass',
        artifactPath: relative(process.cwd(), artifactPath),
        quickMode: false,
      },
      CTX
    );

    expect(result.isError).not.toBe(true);
    const parsed = JSON.parse(result.content[0]?.text ?? '{}') as { decision: string };
    expect(parsed.decision).toBe('approved');
  });
});
