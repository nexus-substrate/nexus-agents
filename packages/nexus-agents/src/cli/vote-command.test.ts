/**
 * Tests for vote command GitHub recording functionality.
 * (Source: Issue #227)
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import type { VotingResult } from './vote-types.js';
import type { ConsensusResult, Vote } from '../consensus/types.js';
import type { AgentVoteResult } from './voter-agents.js';

const { safeExecSandboxedMock, executeVotingMock, recordAuthenticVoteMock } = vi.hoisted(() => ({
  safeExecSandboxedMock: vi.fn(),
  executeVotingMock: vi.fn(),
  // Default impl so every describe that does not care about persistence still
  // gets a well-formed outcome back.
  recordAuthenticVoteMock: vi.fn(() => ({
    persisted: true,
    record: { id: 'vote-1', sequence: 7 },
  })),
}));
vi.mock('./sandbox-exec.js', () => ({ safeExecSandboxed: safeExecSandboxedMock }));
// #4135: stub executeVoting so voteCommand exit-code mapping can be driven by a
// fixed response-layer decision (approved / rejected / no_quorum).
vi.mock('../mcp/tools/consensus-vote.js', () => ({ executeVoting: executeVotingMock }));
vi.mock('../mcp/tools/consensus-vote-recording.js', () => ({
  recordAuthenticVote: recordAuthenticVoteMock,
}));

import {
  formatVoteComment,
  formatVoteRow,
  explainOutcome,
  recordVoteToGitHub,
  voteCommand,
} from './vote-command.js';
import { auditLineFor } from './vote-audit-line.js';
import { VOTE_TIMEOUTS } from '../config/timeouts.js';

function createMockConsensusResult(overrides: Partial<ConsensusResult> = {}): ConsensusResult {
  return {
    proposalId: 'test-proposal-id',
    proposal: {
      title: 'CLI Vote',
      description: 'Test proposal',
      algorithm: 'supermajority',
    },
    outcome: 'approved',
    votes: new Map<string, Vote>(),
    voteCounts: { approve: 4, reject: 1, abstain: 0, total: 5 },
    approvalPercentage: 80,
    quorumReached: true,
    startedAt: new Date().toISOString(),
    closedAt: new Date().toISOString(),
    durationMs: 500,
    ...overrides,
  };
}

function createMockVotingResult(overrides: Partial<VotingResult> = {}): VotingResult {
  return {
    proposal: 'Test proposal for feature X',
    threshold: 'supermajority',
    result: createMockConsensusResult(),
    votes: [
      {
        role: 'architect',
        vote: { decision: 'approve', reasoning: 'Good design', confidence: 0.9 },
        processingTimeMs: 100,
        source: 'llm',
      },
      {
        role: 'security',
        vote: { decision: 'approve', reasoning: 'Secure', confidence: 0.85 },
        processingTimeMs: 110,
        source: 'llm',
      },
      {
        role: 'devex',
        vote: { decision: 'approve', reasoning: 'Easy to use', confidence: 0.88 },
        processingTimeMs: 95,
        source: 'llm',
      },
      {
        role: 'ai_ml',
        vote: { decision: 'reject', reasoning: 'Concerns', confidence: 0.7 },
        processingTimeMs: 120,
        source: 'llm',
      },
      {
        role: 'pm',
        vote: { decision: 'approve', reasoning: 'Business value', confidence: 0.92 },
        processingTimeMs: 105,
        source: 'llm',
      },
    ],
    totalTimeMs: 530,
    simulateVotes: false,
    ...overrides,
  };
}

describe('formatVoteComment', () => {
  it('should format approved vote result as markdown', () => {
    const result = createMockVotingResult();
    const comment = formatVoteComment(result);

    expect(comment).toContain('## Consensus Vote Result');
    expect(comment).toContain('**Result:** ✅ **APPROVED**');
    expect(comment).toContain('supermajority');
    expect(comment).toContain('Test proposal for feature X');
    expect(comment).toContain('| Agent | Decision | Confidence |');
  });

  it('should format rejected vote result with correct emoji', () => {
    const result = createMockVotingResult({
      result: createMockConsensusResult({
        outcome: 'rejected',
        voteCounts: { approve: 1, reject: 4, abstain: 0, total: 5 },
        approvalPercentage: 20,
      }),
    });
    const comment = formatVoteComment(result);

    expect(comment).toContain('**Result:** ❌ **REJECTED**');
  });

  it('should include vote table with all agents', () => {
    const result = createMockVotingResult();
    const comment = formatVoteComment(result);

    expect(comment).toContain('| Software Architect | APPROVE |');
    expect(comment).toContain('| Security Engineer | APPROVE |');
    expect(comment).toContain('| Developer Experience | APPROVE |');
    expect(comment).toContain('| AI/ML Engineer | REJECT |');
    expect(comment).toContain('| Product Manager | APPROVE |');
  });

  it('should include confidence percentages', () => {
    const result = createMockVotingResult();
    const comment = formatVoteComment(result);

    expect(comment).toContain('90%');
    expect(comment).toContain('85%');
  });

  it('should include vote summary', () => {
    const result = createMockVotingResult();
    const comment = formatVoteComment(result);

    expect(comment).toContain('Approve: 4');
    expect(comment).toContain('Reject: 1');
    expect(comment).toContain('Abstain: 0');
    expect(comment).toContain('80.0% approval');
  });

  it('should truncate long proposals', () => {
    const longProposal = 'A'.repeat(300);
    const result = createMockVotingResult({ proposal: longProposal });
    const comment = formatVoteComment(result);

    expect(comment).toContain('A'.repeat(200) + '...');
    expect(comment).not.toContain('A'.repeat(201));
  });

  it('should include protocol attribution', () => {
    const result = createMockVotingResult();
    const comment = formatVoteComment(result);

    expect(comment).toContain('CLAUDE.md Consensus Voting Protocol');
  });

  it('should include date in ET timezone', () => {
    const result = createMockVotingResult();
    const comment = formatVoteComment(result);

    expect(comment).toContain('(ET)');
    // Date format should be MM/DD/YYYY
    expect(comment).toMatch(/\*\*Date:\*\* \d{2}\/\d{2}\/\d{4}/);
  });

  it('includes Options block when declaredOptions are provided (#6587)', () => {
    const result = {
      ...createMockVotingResult(),
      optionGate: {
        tally: [
          { option: 'Delete now', count: 4 },
          { option: 'Keep', count: 1 },
        ],
        leadingOption: 'Delete now',
        leadingCount: 4,
        approverCount: 5,
        selectedCount: 5,
        unattributedApprovals: 0,
        leadingShare: 4 / 5,
        threshold: 'majority' as const,
        approved: true,
      },
    };
    const comment = formatVoteComment(result, 'approved', 'skipped', [
      'Delete now',
      'Keep',
      'Deprecate first',
    ]);

    expect(comment).toContain('Options:');
    expect(comment).toContain('  Delete now: 4');
    expect(comment).toContain('  Keep: 1');
    expect(comment).toContain('  Deprecate first: 0');
    expect(comment).toContain(
      'Winner: "Delete now" (4 of 5 approvers; cleared the majority option bar)'
    );
    expect(comment).toContain(
      'Coverage: 5 of 5 approvers named a declared option (0 unattributed)'
    );
  });

  it('reads declaredOptions from result when argument omitted (#6587)', () => {
    const result = {
      ...createMockVotingResult(),
      declaredOptions: ['Alpha', 'Beta'],
      optionGate: {
        tally: [{ option: 'Alpha', count: 2 }],
        leadingOption: 'Alpha',
        leadingCount: 2,
        approverCount: 2,
        selectedCount: 2,
        unattributedApprovals: 0,
        leadingShare: 1,
        threshold: 'majority' as const,
        approved: true,
      },
    };
    const comment = formatVoteComment(result);

    expect(comment).toContain('Options:');
    expect(comment).toContain('  Alpha: 2');
    expect(comment).toContain('  Beta: 0');
  });

  it('reports when options were declared but result carries no tally (#6587)', () => {
    const result = createMockVotingResult();
    const comment = formatVoteComment(result, 'approved', 'skipped', ['Alpha', 'Beta']);

    expect(comment).toContain('Options: declared, but the result carries no option tally');
  });
});

// ============================================================================
// Issue #2441 — fail-closed UX: errors must NOT render as `[sim]`
// ============================================================================

function makeVoteRow(overrides: Partial<AgentVoteResult> = {}): AgentVoteResult {
  return {
    role: 'architect',
    vote: { decision: 'approve', reasoning: 'ok', confidence: 0.9 },
    processingTimeMs: 100,
    source: 'llm',
    ...overrides,
  };
}

// Strip ANSI escape codes so tests don't depend on the active color theme.
function stripAnsi(s: string): string {
  return s.replace(/\x1b\[[0-9;]*m/g, '');
}

describe('stripAnsi regex spelled as an escape (#6158)', () => {
  it('matches exactly what the raw-ESC spelling matched', () => {
    // The regex used to carry a raw 0x1B byte, which made grep classify this
    // file as binary. The old spelling is rebuilt here from the code point so
    // this file never carries the byte again; the two must agree on every
    // fixture, and at least one fixture must actually be rewritten.
    const ESC = String.fromCharCode(0x1b);
    expect(ESC).toHaveLength(1);
    const rawSpelling = new RegExp(`${ESC}\\[[0-9;]*m`, 'g');
    const fixtures = [
      `${ESC}[31mred${ESC}[0m`, // both codes stripped: the regex is unanchored
      `${ESC}[1;32mbold green`,
      `${ESC}[m`, // empty parameter list
      ` ${ESC}[31mnot at start`, // stripped mid-string too
      `${ESC}]0;title${ESC}\\`, // OSC, not CSI: no [ after ESC
      'plain text',
      '',
    ];
    for (const fixture of fixtures) {
      expect(stripAnsi(fixture)).toBe(fixture.replace(rawSpelling, ''));
    }
    expect(fixtures.filter((f) => stripAnsi(f) !== f)).toHaveLength(4);
  });
});

describe('formatVoteRow unverifiable seat (#6094)', () => {
  it('renders UNVERIFIABLE, not ABSTAIN, so a blind seat is never read as a considered one', () => {
    const row = stripAnsi(
      formatVoteRow(
        makeVoteRow({
          role: 'devex',
          source: 'unverifiable',
          unverifiableSignal: 'reasoning',
          vote: {
            decision: 'abstain',
            confidence: 0,
            reasoning: "repository reads failed with 'bwrap: loopback: Failed RTM_NEWADDR'",
          },
        })
      )
    );
    expect(row).toContain('UNVERIFIABLE');
    expect(row).not.toContain('ABSTAIN');
    expect(row).toContain('could not read the artifact');
  });
});

describe('formatVoteRow retried seat discloses what it recovered from (#6246)', () => {
  const PARSE_FAILURE = 'Vote parsing failed: Unexpected end of JSON input';

  it('renders the first-pass source and cause after the judgment', () => {
    const row = stripAnsi(
      formatVoteRow(
        makeVoteRow({
          role: 'catfish',
          retried: true,
          retriedFrom: { source: 'error', error: PARSE_FAILURE },
          vote: { decision: 'reject', reasoning: 'r', confidence: 0.7 },
        })
      )
    );
    expect(row).toContain('REJECT');
    expect(row).toContain(`(retried after: error: ${PARSE_FAILURE})`);
  });

  it('renders it on an unverifiable seat too, and without a cause when none was carried', () => {
    // The #6241 shape: errored first pass, retry came back unverifiable. The
    // row now joins the two, which is the join #6244 could not make.
    const row = stripAnsi(
      formatVoteRow(
        makeVoteRow({
          role: 'catfish',
          source: 'unverifiable',
          unverifiableSignal: 'reasoning',
          retried: true,
          retriedFrom: { source: 'error', error: PARSE_FAILURE },
          vote: { decision: 'abstain', reasoning: 'UNVERIFIABLE: could not read', confidence: 0 },
        })
      )
    );
    expect(row).toContain('UNVERIFIABLE');
    expect(row).toContain(`(retried after: error: ${PARSE_FAILURE})`);
    const bare = stripAnsi(
      formatVoteRow(makeVoteRow({ retried: true, retriedFrom: { source: 'unverifiable' } }))
    );
    expect(bare).toContain('(retried after: unverifiable)');
  });

  it('says when the carried cause was clipped', () => {
    const row = stripAnsi(
      formatVoteRow(
        makeVoteRow({
          retried: true,
          retriedFrom: { source: 'error', error: 'e'.repeat(40), errorTruncated: true },
        })
      )
    );
    expect(row).toContain('[truncated]');
  });

  it('a seat that was never retried carries no such text — the pair', () => {
    const row = stripAnsi(formatVoteRow(makeVoteRow()));
    expect(row).not.toContain('retried after');
  });
});

describe('formatVoteRow reasoning (#5339)', () => {
  const dissent = makeVoteRow({
    role: 'catfish',
    vote: {
      decision: 'reject',
      reasoning: 'Failing closed to high will bury teams in false blocking findings.',
      confidence: 0.85,
    },
  });

  it('omits reasoning by default, keeping the default panel scannable', () => {
    const row = stripAnsi(formatVoteRow(dissent));
    expect(row).not.toContain('Failing closed');
    expect(row).toContain('REJECT');
  });

  it('includes the reasoning when verbose', () => {
    const row = stripAnsi(formatVoteRow(dissent, { verbose: true }));
    // The grounds of a blocking dissent are the one thing a reviewer needs and
    // the CLI already held in memory — generateVoteHash hashes `vote.reasoning`
    // while nothing ever displayed it.
    expect(row).toContain('Failing closed to high will bury teams');
  });

  it('does not clip a real-length rationale', () => {
    // Measured against a live 7-voter panel: every voter exceeded 600 chars and
    // the SHORTEST rationale was 1567, so the original clip removed ~80% of the
    // median argument. A blocking dissent was cut mid-sentence and, because
    // reasoning never reaches the persisted record, was unrecoverable — which
    // cost a full review round.
    const realLength = 'x'.repeat(3400);
    const row = stripAnsi(
      formatVoteRow(
        makeVoteRow({ vote: { decision: 'reject', reasoning: realLength, confidence: 0.9 } }),
        { verbose: true }
      )
    );
    expect(row).toContain(realLength);
    expect(row).not.toContain('…');
  });

  it('discloses a runaway rationale rather than trailing off', () => {
    const runaway = 'y'.repeat(25_000);
    const row = stripAnsi(
      formatVoteRow(
        makeVoteRow({ vote: { decision: 'approve', reasoning: runaway, confidence: 0.9 } }),
        { verbose: true }
      )
    );
    // A guard that fires must say so. An ellipsis leaves a reader unable to tell
    // a finished argument from an amputated one.
    expect(row).toContain('reasoning truncated at 20000 characters');
    expect(row.length).toBeLessThan(25_000);
  });

  it('shows reasoning for approvals too, not just dissents', () => {
    const row = stripAnsi(
      formatVoteRow(
        makeVoteRow({
          vote: { decision: 'approve', reasoning: 'Sound fail-closed default.', confidence: 0.9 },
        }),
        { verbose: true }
      )
    );
    expect(row).toContain('Sound fail-closed default.');
  });

  it('does not invent reasoning for an errored voter', () => {
    const row = stripAnsi(
      formatVoteRow(makeVoteRow({ source: 'error', error: 'quota exceeded' }), { verbose: true })
    );
    expect(row).toContain('ERROR');
    expect(row).toContain('quota exceeded');
    // An errored voter produced no judgment; rendering the placeholder
    // reasoning from the vote stub would fabricate one.
    expect(row).not.toContain('ok');
  });

  it('a response-parse failure renders as ERROR with the parse cause, never as UNVERIFIABLE (#6244)', () => {
    const row = stripAnsi(
      formatVoteRow(
        makeVoteRow({
          source: 'error',
          error: 'Vote parsing failed: Vote response parsing failed: Unexpected end of JSON input',
        })
      )
    );
    expect(row).toContain(
      'ERROR — Vote parsing failed: Vote response parsing failed: Unexpected end of JSON input'
    );
    expect(row).not.toContain('UNVERIFIABLE');
    expect(row).not.toContain('could not read the artifact');
  });
});

describe('formatVoteRow (#2441)', () => {
  it('renders an LLM vote with no badge', () => {
    const row = stripAnsi(formatVoteRow(makeVoteRow({ source: 'llm' })));
    expect(row).not.toContain('[SIMULATED]');
    expect(row).not.toContain('ERROR');
    expect(row).toContain('APPROVE');
  });

  it('renders a simulated vote with the loud red [SIMULATED] badge', () => {
    const row = stripAnsi(formatVoteRow(makeVoteRow({ source: 'simulation' })));
    // Loud, capitalized — NOT the old quiet `[sim]`.
    expect(row).toContain('[SIMULATED]');
    expect(row).not.toMatch(/\[sim\]/);
  });

  it('renders an errored vote as ✗ ERROR with the parsed reason — never as [sim]', () => {
    const row = stripAnsi(formatVoteRow(makeVoteRow({ source: 'error', error: 'Not logged in' })));
    expect(row).toContain('✗');
    expect(row).toContain('ERROR');
    expect(row).toContain('Not logged in');
    // The whole point of #2441: errors must be visually distinct from simulations.
    expect(row).not.toContain('[SIMULATED]');
    expect(row).not.toMatch(/\[sim\]/);
  });

  it('truncates multi-line error reasons to the first line', () => {
    const row = stripAnsi(
      formatVoteRow(makeVoteRow({ source: 'error', error: 'auth failed\nstack trace here' }))
    );
    expect(row).toContain('auth failed');
    expect(row).not.toContain('stack trace');
  });

  it('falls back to "execution failed" when no error message is attached', () => {
    const row = stripAnsi(formatVoteRow(makeVoteRow({ source: 'error' })));
    expect(row).toContain('execution failed');
  });
});

describe('explainOutcome (#2441 + #2442)', () => {
  const baseVotes: readonly AgentVoteResult[] = [
    makeVoteRow({ role: 'architect', source: 'llm' }),
    makeVoteRow({ role: 'security', source: 'error', error: 'Not logged in' }),
    makeVoteRow({ role: 'scope_steward', source: 'error', error: 'MCP closed' }),
  ];

  function ctx(
    overrides: Partial<Parameters<typeof explainOutcome>[0]> = {}
  ): Parameters<typeof explainOutcome>[0] {
    return {
      decision: 'rejected',
      quorumReached: false,
      errored: 0,
      votes: [] as readonly AgentVoteResult[],
      approvalPercentage: 0,
      threshold: 'supermajority' as const,
      ...overrides,
    };
  }

  // #5362: a vote rejected because the option tally could not be attributed fell
  // through to the threshold arm and printed the APPROVE percentage as the
  // cause — a number that clears the bar it claimed was missed.
  it('names option attribution as the cause, not the approval percentage', () => {
    const explained = stripAnsi(
      explainOutcome(
        ctx({
          quorumReached: true,
          approvalPercentage: 83.3,
          optionGate: {
            reason:
              'Leading option "migrate to registry" took 1 of 5 approvals (20%), below the supermajority bar',
            unattributedApprovals: 4,
            approverCount: 5,
            selectedCount: 1,
          },
        })
      )
    );

    expect(explained).toContain('migrate to registry');
    expect(explained).toContain('4');
    // The approval percentage is the one number that does NOT explain this
    // outcome: 83.3% clears the 67% supermajority bar.
    expect(explained).not.toContain('83.3');
  });

  it('still cites the threshold when the rejection really was the approval bar', () => {
    const explained = stripAnsi(
      explainOutcome(ctx({ quorumReached: true, approvalPercentage: 40 }))
    );
    expect(explained).toContain('threshold not met');
    expect(explained).toContain('40.0');
  });

  it('prefers the quorum explanation over the option one', () => {
    // Ordering matters for the same reason osvCoverageNote's does (#5018): the
    // more specific cause must be checked first or it falls through.
    const explained = stripAnsi(
      explainOutcome(
        ctx({
          quorumReached: false,
          errored: 3,
          votes: [baseVotes[0]] as readonly AgentVoteResult[],
          optionGate: {
            reason: 'should not win',
            unattributedApprovals: 1,
            approverCount: 1,
            selectedCount: 0,
          },
        })
      )
    );
    expect(explained).toContain('quorum not reached');
    expect(explained).not.toContain('should not win');
  });

  it('prefers a bare quorum failure over the option one', () => {
    // The sibling above covers quorum-failed-WITH-errors, which exits at the
    // first arm. This covers the second arm — mutation testing showed nothing
    // exercised it, so moving the option check above it went unnoticed.
    const explained = stripAnsi(
      explainOutcome(
        ctx({
          quorumReached: false,
          errored: 0,
          optionGate: {
            reason: 'should not win',
            unattributedApprovals: 1,
            approverCount: 1,
            selectedCount: 0,
          },
        })
      )
    );
    expect(explained).toContain('quorum not reached');
    expect(explained).not.toContain('should not win');
  });

  it('returns empty string when the decision is approved', () => {
    expect(explainOutcome(ctx({ decision: 'approved', quorumReached: true }))).toBe('');
  });

  it('explains a quorum void, which the 2-valued outcome could not express', () => {
    // `executeVoting` stamps `decision` without mutating `result.outcome`, so a
    // void kept `outcome: 'approved'` and every arm here was gated on
    // `outcome === 'rejected'` — a voided vote got no explanation at all.
    const explained = stripAnsi(
      explainOutcome(ctx({ decision: 'no_quorum', quorumReached: true, errored: 0 }))
    );
    expect(explained).toContain('quorum void');
    expect(explained).toContain('absolute approval floor');
  });

  it('names the failed seats when a void was caused by errors', () => {
    const explained = stripAnsi(
      explainOutcome(ctx({ decision: 'no_quorum', errored: 2, votes: baseVotes }))
    );
    expect(explained).toContain('2 of');
    expect(explained).toContain('re-run');
  });

  it('explains "quorum not reached" with errored-voter count when applicable', () => {
    const explained = stripAnsi(
      explainOutcome(ctx({ quorumReached: false, errored: 2, votes: baseVotes }))
    );
    expect(explained).toContain('quorum not reached');
    expect(explained).toContain('2 of 3 voter(s) failed');
    expect(explained).toContain('1 vote(s) recorded');
  });

  it('explains "quorum not reached" without error count when no voters errored', () => {
    const explained = stripAnsi(explainOutcome(ctx({ quorumReached: false, errored: 0 })));
    expect(explained).toContain('quorum not reached');
    expect(explained).not.toContain('voter(s) failed');
  });

  it('explains threshold-not-met when quorum reached but rejected (#2442)', () => {
    // The original report: "Approval: 100% / Result: REJECTED" with no
    // explanation. After this fix, the result line names the threshold and
    // the actual approval that fell short of it.
    const explained = stripAnsi(
      explainOutcome(
        ctx({ quorumReached: true, approvalPercentage: 60, threshold: 'supermajority' })
      )
    );
    expect(explained).toContain('supermajority threshold not met');
    expect(explained).toContain('60.0%');
    // Must NOT collapse to the empty string the way the pre-#2442 code did.
    expect(explained.length).toBeGreaterThan(0);
  });

  it('formats unanimous threshold rejection cleanly', () => {
    const explained = stripAnsi(
      explainOutcome(ctx({ quorumReached: true, approvalPercentage: 80, threshold: 'unanimous' }))
    );
    expect(explained).toContain('unanimous threshold not met');
    expect(explained).toContain('80.0%');
  });
});

// #2863 (audit #2824 bullet 10): the comment body must be piped to `gh` via
// stdin, never embedded in the command string — every vote comment contains a
// markdown table (`|`) and a `(NN% approval)` parenthetical, which the sandbox
// `validateArgs` gate rejects, silently dropping the comment.
describe('recordVoteToGitHub', () => {
  beforeEach(() => {
    safeExecSandboxedMock.mockReset();
  });

  it('pipes the comment via --body-file - stdin, not an inline --body arg', () => {
    safeExecSandboxedMock.mockReturnValue('commented');

    recordVoteToGitHub(42, createMockVotingResult());

    expect(safeExecSandboxedMock).toHaveBeenCalledWith(
      'gh issue comment 42 --body-file -',
      expect.objectContaining({
        context: 'gh',
        stdin: expect.stringContaining('## Consensus Vote Result') as string,
      })
    );
  });

  it('keeps shell-unsafe characters out of the command string', () => {
    safeExecSandboxedMock.mockReturnValue('commented');

    recordVoteToGitHub(7, createMockVotingResult());

    const commandString = safeExecSandboxedMock.mock.calls[0]?.[0] as string;
    // The body (which contains `|`, `(`, `)`) lives in stdin, not the command.
    expect(commandString).not.toMatch(/[|()]/);
  });
});

describe('formatVoteComment — no_quorum labeling (#4135)', () => {
  it('labels a no_quorum decision distinctly (not APPROVED/REJECTED)', () => {
    // Engine outcome stays 'rejected' (2-valued); the decision is the void.
    const result = createMockVotingResult({
      result: createMockConsensusResult({ outcome: 'rejected' }),
    });
    const comment = formatVoteComment(result, 'no_quorum');
    expect(comment).toContain('NO QUORUM');
    expect(comment).not.toContain('**REJECTED**');
    expect(comment).not.toContain('**APPROVED**');
  });

  it('falls back to the engine outcome label when no decision is passed (back-compat)', () => {
    const result = createMockVotingResult();
    expect(formatVoteComment(result)).toContain('**APPROVED**');
  });
});

describe('voteCommand — exit-code mapping for no_quorum (#4135)', () => {
  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
  function extendedResult(decision: string) {
    return {
      proposal: 'p',
      threshold: 'simple_majority',
      result: createMockConsensusResult({ outcome: 'rejected' }),
      votes: [],
      totalTimeMs: 5,
      simulateVotes: false,
      strategy: 'simple_majority',
      decision,
    };
  }

  beforeEach(() => {
    executeVotingMock.mockReset();
    safeExecSandboxedMock.mockReset();
  });

  it('default (fail) → exit 1 on a no_quorum (back-compat)', async () => {
    executeVotingMock.mockResolvedValue(extendedResult('no_quorum'));
    const code = await voteCommand({ proposal: 'p' });
    expect(code).toBe(1);
  });

  it('--on-no-quorum=exit2 → distinct exit 2 on a no_quorum', async () => {
    executeVotingMock.mockResolvedValue(extendedResult('no_quorum'));
    const code = await voteCommand({ proposal: 'p', onNoQuorum: 'exit2' });
    expect(code).toBe(2);
  });

  it('--on-no-quorum=retry → re-runs the vote once, then falls to exit 1', async () => {
    executeVotingMock.mockResolvedValue(extendedResult('no_quorum'));
    const code = await voteCommand({ proposal: 'p', onNoQuorum: 'retry' });
    expect(code).toBe(1);
    // 1 initial run + 1 retry.
    expect(executeVotingMock).toHaveBeenCalledTimes(2);
  });

  it('an approved decision → exit 0 regardless of policy', async () => {
    executeVotingMock.mockResolvedValue(extendedResult('approved'));
    expect(await voteCommand({ proposal: 'p', onNoQuorum: 'exit2' })).toBe(0);
  });

  it('a rejected decision → exit 1 (unchanged)', async () => {
    executeVotingMock.mockResolvedValue(extendedResult('rejected'));
    expect(await voteCommand({ proposal: 'p', onNoQuorum: 'exit2' })).toBe(1);
  });
});

describe('voteCommand — the clamp message names the real bounds (#6242)', () => {
  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
  function approvedResult() {
    return {
      proposal: 'p',
      threshold: 'simple_majority',
      result: createMockConsensusResult(),
      votes: [],
      totalTimeMs: 5,
      simulateVotes: false,
      strategy: 'simple_majority',
      decision: 'approved',
    };
  }

  let stdout: string[];
  let stdoutSpy: MockInstance;
  beforeEach(() => {
    executeVotingMock.mockReset();
    safeExecSandboxedMock.mockReset();
    executeVotingMock.mockResolvedValue(approvedResult());
    stdout = [];
    stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      stdout.push(String(chunk));
      return true;
    });
  });
  afterEach(() => {
    stdoutSpy.mockRestore();
  });

  it('an over-max timeout is clamped to maxMs and the message says so, not a stale literal', async () => {
    // The message used to spell `max: 300s` while validateTimeout clamped to
    // VOTE_TIMEOUTS.maxMs (600 s), so the line contradicted itself.
    await voteCommand({ proposal: 'p', timeoutMs: VOTE_TIMEOUTS.maxMs + 100_000 });
    const line = stdout.find((l) => l.includes('Timeout adjusted'));
    expect(line).toBeDefined();
    expect(line).toContain(`max: ${String(VOTE_TIMEOUTS.maxMs / 1000)}s`);
    expect(line).toContain(`min: ${String(VOTE_TIMEOUTS.minMs / 1000)}s`);
    expect(line).toContain(`adjusted to ${String(VOTE_TIMEOUTS.maxMs / 1000)}s`);
    expect(line).not.toContain('300s');
  });

  it('an in-range timeout prints no adjustment line', async () => {
    await voteCommand({ proposal: 'p', timeoutMs: VOTE_TIMEOUTS.minMs });
    expect(stdout.some((l) => l.includes('Timeout adjusted'))).toBe(false);
  });
});

// =============================================================================
// The CLI writes its own audit record (#4924)
// =============================================================================

/** A minimal `persisted: true` outcome; only `id` and `sequence` are read. */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function persistedOutcome() {
  return {
    persisted: true,
    record: { id: 'vote-1', sequence: 7 },
    path: '/repo/.nexus-agents/governance/vote-records.jsonl',
  } as unknown as Parameters<typeof auditLineFor>[0];
}

describe('voteCommand persists to the audit chain (#4924)', () => {
  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
  function extendedResult(decision: string) {
    return {
      proposal: 'p',
      threshold: 'supermajority',
      result: createMockConsensusResult({ outcome: 'approved' }),
      votes: [],
      totalTimeMs: 5,
      simulateVotes: false,
      strategy: 'higher_order',
      decision,
    };
  }

  beforeEach(() => {
    executeVotingMock.mockReset();
    recordAuthenticVoteMock.mockReset();
    recordAuthenticVoteMock.mockReturnValue(
      persistedOutcome() as unknown as {
        persisted: boolean;
        record: { id: string; sequence: number };
      }
    );
  });

  it('records the vote', () => {
    // `persistVoteRecord` had exactly one caller — the MCP tool — so every
    // decision made at a terminal was absent from the tamper-evident chain
    // while `verify_audit_chain` reported it intact.
    executeVotingMock.mockResolvedValue(extendedResult('approved'));

    return voteCommand({ proposal: 'p' }).then(() => {
      expect(recordAuthenticVoteMock).toHaveBeenCalledTimes(1);
    });
  });

  it('records the strategy that was actually applied, not the CLI display value', async () => {
    // The CLI narrows `ExtendedVotingResult` to the base view for printing,
    // which drops `strategy`. Recording the printed `threshold` instead would
    // put `supermajority` in the chain for a `higher_order` run.
    executeVotingMock.mockResolvedValue(extendedResult('approved'));

    await voteCommand({ proposal: 'p' });

    const firstCall = recordAuthenticVoteMock.mock.calls[0] as unknown[] | undefined;
    expect(firstCall?.[0]).toMatchObject({ strategy: 'higher_order' });
  });

  it('records the options the caller declared (#6053)', async () => {
    // The entry hop `declaredOptions: options.options` at vote-command.ts had no
    // test; mutating it to `undefined` left the suite green. That is the #6049
    // defect in its CLI location. The recorder is mocked here, so the assertion
    // is on what the CLI HANDS it — the hop this file owns.
    executeVotingMock.mockResolvedValue(extendedResult('approved'));

    await voteCommand({ proposal: 'p', options: ['A', 'B'] });

    const firstCall = recordAuthenticVoteMock.mock.calls[0] as unknown[] | undefined;
    expect(firstCall?.[0]).toMatchObject({ declaredOptions: ['A', 'B'] });
  });

  it('records a rejection too', async () => {
    // A rejected vote is a decision. Recording only approvals would make the
    // chain a record of what passed rather than of what was decided.
    executeVotingMock.mockResolvedValue(extendedResult('rejected'));

    await voteCommand({ proposal: 'p' });

    expect(recordAuthenticVoteMock).toHaveBeenCalledTimes(1);
  });

  it('records the error policy the panel ran under (#6211)', async () => {
    // `executeVoting` stamps the EFFECTIVE policy on its result; the CLI's
    // narrowing to `CliVoteResult` is exactly where #5362 lost `optionGate`,
    // so the hop is asserted on what the CLI HANDS the recorder.
    executeVotingMock.mockResolvedValue({
      ...extendedResult('approved'),
      errorPolicy: 'absolute_quorum',
    });

    await voteCommand({ proposal: 'p' });

    const firstCall = recordAuthenticVoteMock.mock.calls[0] as unknown[] | undefined;
    expect(firstCall?.[0]).toMatchObject({ errorPolicy: 'absolute_quorum' });
  });

  it('does not record a dry run', async () => {
    // Simulated votes must never seed governance (#2319). The recorder skips
    // them on its own; not calling it at all keeps the CLI from printing a
    // persistence line for a vote that never happened.
    executeVotingMock.mockResolvedValue({ ...extendedResult('approved'), simulateVotes: true });

    await voteCommand({ proposal: 'p', dryRun: true });

    expect(recordAuthenticVoteMock).not.toHaveBeenCalled();
  });

  it('exits non-zero when the record did not read back (#6531)', async () => {
    // An approved vote whose record is not on disk must not exit 0: the
    // ratification flow keys on the id, and a caller that trusts the exit
    // code would otherwise carry on with nothing behind it.
    executeVotingMock.mockResolvedValue(extendedResult('approved'));
    recordAuthenticVoteMock.mockReturnValue({
      persisted: false,
      reason: 'read-back-missed',
      detail: 'record vote-9 is not in /x/vote-records.jsonl after the append',
    } as unknown as { persisted: boolean; record: { id: string; sequence: number } });

    const code = await voteCommand({ proposal: 'p' });

    expect(code).not.toBe(0);
  });

  it('still exits 0 for an approved vote whose record read back', async () => {
    executeVotingMock.mockResolvedValue(extendedResult('approved'));

    expect(await voteCommand({ proposal: 'p' })).toBe(0);
  });
});

describe('auditLineFor (#4924)', () => {
  it('names the sequence when the record was written', () => {
    expect(auditLineFor(persistedOutcome())).toContain('7');
  });

  it('names the ledger the record was written to (#6531)', () => {
    // A record written into a reaped worktree's ledger printed only its id;
    // the operator could not see where it went.
    expect(auditLineFor(persistedOutcome())).toContain(
      'written (vote-1) to /repo/.nexus-agents/governance/vote-records.jsonl'
    );
  });

  it('never says "written" when the read-back missed (#6531)', () => {
    const line = auditLineFor({
      persisted: false,
      reason: 'read-back-missed',
      detail: 'record vote-9 is not in /x/vote-records.jsonl after the append',
    });

    expect(line).not.toMatch(/\bwritten\b/);
    expect(line).toMatch(/NOT recorded/i);
    expect(line).toContain('vote-9');
  });

  it('says a write failure out loud rather than staying silent', () => {
    const line = auditLineFor({
      persisted: false,
      reason: 'write-failed',
      detail: 'data dir unwritable at /x',
    });

    expect(line).toMatch(/not recorded/i);
    expect(line).toContain('/x');
  });

  it('distinguishes a skipped simulation from a failure', () => {
    // Both are `persisted: false`. Collapsing them would report a deliberate
    // skip in the same alarming words as an unwritable data dir — the
    // `not.toMatch` is what catches that, and a weaker one on /failed/ did
    // not, since the failure line says "NOT recorded" rather than "failed".
    const line = auditLineFor({
      persisted: false,
      reason: 'all-simulated',
      detail: 'simulated',
    });

    expect(line).toMatch(/simulat/i);
    expect(line).not.toMatch(/NOT recorded/i);
  });
});

// =============================================================================
// Multi-option votes from the CLI (#4941)
// =============================================================================

describe('voteCommand forwards options to the engine (#4941)', () => {
  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
  function extendedResult() {
    return {
      proposal: 'p',
      threshold: 'simple_majority',
      result: createMockConsensusResult({ outcome: 'approved' }),
      votes: [],
      totalTimeMs: 5,
      simulateVotes: false,
      strategy: 'simple_majority',
      decision: 'approved',
    };
  }

  beforeEach(() => {
    executeVotingMock.mockReset();
    executeVotingMock.mockResolvedValue(extendedResult());
    recordAuthenticVoteMock.mockClear();
  });

  it('passes the declared alternatives through', async () => {
    // Without this the engine records `optionTally: null` and the decision
    // cannot say which of A/B/C the panel chose — verified on two real votes
    // before this flag existed.
    await voteCommand({ proposal: 'pick one', options: ['A', 'B'] });

    const input = executeVotingMock.mock.calls[0]?.[0] as { options?: string[] } | undefined;
    expect(input?.options).toEqual(['A', 'B']);
  });

  it('omits the field entirely for an ordinary vote', async () => {
    // The pair, and it matters: the engine treats a PRESENT `options` array as
    // "this is a multi-option vote" and applies the leading-option bar on top
    // of the approve/reject one. Sending an empty array would change the
    // threshold semantics of every yes/no vote.
    await voteCommand({ proposal: 'ship it' });

    const input = executeVotingMock.mock.calls[0]?.[0] as { options?: string[] } | undefined;
    expect(input).not.toHaveProperty('options');
  });
});

// =============================================================================
// A voided vote is recorded as a void, not a rejection (#4953)
// =============================================================================

describe('voteCommand records an error-policy void correctly (#4953)', () => {
  // #4925 added the CLI audit record and passed four fields, omitting
  // `errorVoided`. `outcomeToDecision` then reads it as false and returns
  // `rejected` — the CLI prints `no_quorum` and the chain disagrees.
  //
  // Every test in #4925 asserted what was passed TO the mocked recorder, so
  // the one field missing from the call was the one field no assertion
  // mentioned. These assert it explicitly.
  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
  function voidedResult() {
    return {
      proposal: 'p',
      threshold: 'unanimous',
      result: createMockConsensusResult({ outcome: 'rejected' }),
      votes: [],
      totalTimeMs: 5,
      simulateVotes: false,
      strategy: 'unanimous',
      decision: 'no_quorum',
      policyReason: 'fail_closed: 4 voters errored',
    };
  }

  beforeEach(() => {
    executeVotingMock.mockReset();
    recordAuthenticVoteMock.mockClear();
  });

  it('flags the record as voided when an error policy short-circuited', async () => {
    executeVotingMock.mockResolvedValue(voidedResult());

    await voteCommand({ proposal: 'p' });

    const call = recordAuthenticVoteMock.mock.calls[0] as unknown[] | undefined;
    expect(call?.[0]).toMatchObject({ errorVoided: true });
  });

  it('does not flag an ordinary rejection as voided', async () => {
    // The pair. Always-true would make every genuine rejection read as a void,
    // which is the same conflation in the other direction.
    executeVotingMock.mockResolvedValue({ ...voidedResult(), policyReason: undefined });

    await voteCommand({ proposal: 'p' });

    const call = recordAuthenticVoteMock.mock.calls[0] as unknown[] | undefined;
    expect(call?.[0]).toMatchObject({ errorVoided: false });
  });
});

// ============================================================================
// The recorded comment must not publish a failed seat as an abstention
// ============================================================================

describe('formatVoteComment with an errored voter', () => {
  // `createErrorVoteResult` gives a failed voter `decision: 'abstain',
  // confidence: 0` with `source: 'error'`. The formatter dropped `source`, so a
  // timed-out or auth-failed seat was published in the durable governance
  // artifact as `| Contrarian Analyst | ABSTAIN | 0% |` — indistinguishable
  // from a voter that convened and declined. Worse, under the default
  // `reduce_denominator` the tally EXCLUDES errored seats, so a 7-row table sat
  // above a 6-voter summary with nothing reconciling them.
  function withErroredCatfish(): VotingResult {
    const base = createMockVotingResult();
    return {
      ...base,
      votes: [
        ...base.votes,
        {
          role: 'catfish',
          vote: { decision: 'abstain', reasoning: 'voter failed', confidence: 0 },
          processingTimeMs: 0,
          source: 'error',
        },
      ],
    };
  }

  it('marks the failed seat instead of calling it an abstention', () => {
    const comment = formatVoteComment(withErroredCatfish());

    expect(comment).toContain('ERRORED');
    expect(comment).not.toMatch(/Contrarian Analyst \| ABSTAIN/);
  });

  it('states the errored count and the denominator the approval was measured over', () => {
    const comment = formatVoteComment(withErroredCatfish());

    expect(comment).toContain('Errored: 1');
    expect(comment).toContain('responding voter(s)');
  });

  it('leaves a clean panel unchanged', () => {
    // The pair. Without it, always printing an errored count would pass — and
    // every clean vote would carry a caveat that means nothing.
    const comment = formatVoteComment(createMockVotingResult());

    expect(comment).not.toContain('Errored:');
    expect(comment).not.toContain('ERRORED');
    expect(comment).not.toContain('responding voter(s)');
  });
});

// =============================================================================
// The quick-mode contrarian check is rendered as its own line (#6111)
// =============================================================================

describe('contrarian check line (#6111)', () => {
  // In quick mode the contrarian is a separate expert call, not a seat, so a
  // failed check leaves `Errored:` at 0 while the decision reads no_quorum.
  // The line is printed for every status, explicit `ok` included — an absent
  // line would read as health.
  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
  function extendedResult(contrarianCheck: string, decision: string) {
    return {
      proposal: 'p',
      threshold: 'simple_majority',
      result: createMockConsensusResult({ outcome: 'approved' }),
      votes: [],
      totalTimeMs: 5,
      simulateVotes: false,
      strategy: 'simple_majority',
      decision,
      contrarianCheck,
    };
  }

  let written: string[];
  let restoreStdout: () => void;

  beforeEach(() => {
    executeVotingMock.mockReset();
    safeExecSandboxedMock.mockReset();
    safeExecSandboxedMock.mockReturnValue('ok');
    written = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      written.push(String(chunk));
      return true;
    });
    restoreStdout = (): void => {
      spy.mockRestore();
    };
  });

  afterEach(() => {
    restoreStdout();
  });

  it('the summary names an errored contrarian check next to the vote counts', async () => {
    executeVotingMock.mockResolvedValue(extendedResult('errored', 'no_quorum'));

    await voteCommand({ proposal: 'p', quick: true, errorPolicy: 'absolute_quorum' });

    const out = written.join('');
    expect(out).toContain('Contrarian check: errored');
    expect(out).not.toContain('Errored:');
  });

  it('the summary prints the line explicitly when the check passed', async () => {
    executeVotingMock.mockResolvedValue(extendedResult('ok', 'approved'));

    await voteCommand({ proposal: 'p', quick: true });

    expect(written.join('')).toContain('Contrarian check: ok');
  });

  it('the GitHub comment carries the same line', async () => {
    executeVotingMock.mockResolvedValue(extendedResult('errored', 'no_quorum'));

    await voteCommand({ proposal: 'p', quick: true, issueNumber: 42 });

    const stdin = safeExecSandboxedMock.mock.calls
      .map((call) => (call[1] as { stdin?: string } | undefined)?.stdin)
      .filter((body): body is string => typeof body === 'string')
      .find((body) => body.includes('## Consensus Vote Result'));
    expect(stdin).toContain('Contrarian check: errored');
  });

  it('formatVoteComment renders skipped when told the check did not run', () => {
    const comment = formatVoteComment(createMockVotingResult(), 'approved', 'skipped');
    expect(comment).toContain('Contrarian check: skipped');
  });
});

describe('voteCommand — target project (#6110)', () => {
  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
  function extendedResult(project?: { name: string; source: 'input' | 'derived' | 'default' }) {
    return {
      proposal: 'p',
      threshold: 'simple_majority',
      result: createMockConsensusResult({ outcome: 'approved' }),
      votes: [],
      totalTimeMs: 5,
      simulateVotes: false,
      strategy: 'simple_majority',
      decision: 'approved',
      ...(project === undefined ? {} : { project }),
    };
  }

  let stdout: string[];

  beforeEach(() => {
    executeVotingMock.mockReset();
    recordAuthenticVoteMock.mockReset();
    recordAuthenticVoteMock.mockReturnValue(
      persistedOutcome() as unknown as {
        persisted: boolean;
        record: { id: string; sequence: number };
      }
    );
    stdout = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('--project reaches executeVoting as the tool input `project`', async () => {
    executeVotingMock.mockResolvedValue(extendedResult({ name: 'acme/widgets', source: 'input' }));
    await voteCommand({ proposal: 'p', project: 'acme/widgets' });
    const firstCall = executeVotingMock.mock.calls[0] as unknown[] | undefined;
    expect(firstCall?.[0]).toMatchObject({ project: 'acme/widgets' });
  });

  it('omits `project` from the input when the flag was not given — the pair', async () => {
    // An always-set literal would pass the row above; the resolver must see
    // ABSENCE so it can derive from the working directory.
    executeVotingMock.mockResolvedValue(
      extendedResult({ name: 'nexus-agents', source: 'default' })
    );
    await voteCommand({ proposal: 'p' });
    const firstCall = executeVotingMock.mock.calls[0] as unknown[] | undefined;
    expect(firstCall?.[0]).not.toHaveProperty('project');
  });

  it('prints the project and its source on one summary line', async () => {
    executeVotingMock.mockResolvedValue(
      extendedResult({ name: 'acme/widgets', source: 'derived' })
    );
    await voteCommand({ proposal: 'p' });
    expect(stdout.join('')).toContain('Project: acme/widgets (derived)');
  });

  it('renders an unstamped project as unresolved rather than omitting the line', async () => {
    executeVotingMock.mockResolvedValue(extendedResult());
    await voteCommand({ proposal: 'p' });
    expect(stdout.join('')).toContain('Project: unresolved');
  });

  it('the GitHub comment carries the same disclosure', () => {
    const comment = formatVoteComment(
      { ...createMockVotingResult(), project: { name: 'acme/widgets', source: 'input' } },
      'approved'
    );
    expect(comment).toContain('**Project: acme/widgets (input)**');
    expect(formatVoteComment(createMockVotingResult())).toContain('**Project: unresolved**');
  });
});

describe('voteCommand — panel working directory line (#6258)', () => {
  function extendedResult(workspace?: string): Record<string, unknown> {
    return {
      proposal: 'p',
      threshold: 'simple_majority',
      result: createMockConsensusResult({ outcome: 'approved' }),
      votes: [],
      totalTimeMs: 5,
      simulateVotes: false,
      strategy: 'simple_majority',
      decision: 'approved',
      ...(workspace === undefined ? {} : { workspace }),
    };
  }

  let stdout: string[];

  beforeEach(() => {
    executeVotingMock.mockReset();
    recordAuthenticVoteMock.mockReset();
    recordAuthenticVoteMock.mockReturnValue(
      persistedOutcome() as unknown as {
        persisted: boolean;
        record: { id: string; sequence: number };
      }
    );
    stdout = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('prints the directory the seats were pointed at', async () => {
    executeVotingMock.mockResolvedValue(extendedResult('/srv/stamped-panel-dir'));
    await voteCommand({ proposal: 'p' });
    expect(stdout.join('')).toContain('Workspace: /srv/stamped-panel-dir');
  });

  it('names an unstamped directory instead of omitting the line', async () => {
    executeVotingMock.mockResolvedValue(extendedResult());
    await voteCommand({ proposal: 'p' });
    expect(stdout.join('')).toContain('Workspace: none (no live seat was pointed at one)');
  });
});

describe('voteCommand — panel model diversity line (#6115)', () => {
  /** A 3-seat panel where devex fell over from codex to gemini on a capacity error. */
  function panelWithFallover(): AgentVoteResult[] {
    return [
      {
        role: 'architect',
        vote: { decision: 'approve', reasoning: 'ok', confidence: 0.9 },
        processingTimeMs: 10,
        source: 'llm',
        cli: 'cli-claude',
        model: 'claude-opus',
        assignedCli: 'claude',
      },
      {
        role: 'security',
        vote: { decision: 'approve', reasoning: 'ok', confidence: 0.9 },
        processingTimeMs: 10,
        source: 'llm',
        cli: 'cli-gemini',
        model: 'gemini-3.1-pro-preview',
        assignedCli: 'gemini',
      },
      {
        role: 'devex',
        vote: { decision: 'approve', reasoning: 'ok', confidence: 0.9 },
        processingTimeMs: 10,
        source: 'llm',
        cli: 'cli-gemini',
        model: 'gemini-3.1-pro-preview',
        assignedCli: 'codex',
        fallback: { fromCli: 'codex', reason: 'capacity' },
      },
    ];
  }

  let stdout: string[];

  beforeEach(() => {
    executeVotingMock.mockReset();
    recordAuthenticVoteMock.mockReset();
    recordAuthenticVoteMock.mockReturnValue(
      persistedOutcome() as unknown as {
        persisted: boolean;
        record: { id: string; sequence: number };
      }
    );
    stdout = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('surfaces a sole objection without publishing its reasoning', async () => {
    const votes = panelWithFallover();
    votes[0] = {
      ...votes[0]!,
      vote: { decision: 'reject', reasoning: 'private', confidence: 0.8 },
    };
    const result = createMockVotingResult({
      votes,
      result: createMockConsensusResult({
        voteCounts: { approve: 2, reject: 1, abstain: 0, total: 3 },
        approvalPercentage: 66.67,
      }),
    });
    executeVotingMock.mockResolvedValue({
      ...result,
      strategy: 'simple_majority',
      decision: 'approved',
    });
    await voteCommand({ proposal: 'p', quick: true });
    const prompt = 'Evidence review: verify the architect objection against the reviewed artifact.';
    expect(stdout.join('')).toContain(prompt);
    expect(formatVoteComment(result, 'approved')).toContain(prompt);
    expect(formatVoteComment(result, 'approved')).not.toContain('private');
    expect(formatVoteComment(result, 'no_quorum')).not.toContain(prompt);
    expect(formatVoteComment(result, 'rejected')).not.toContain(prompt);
    for (const source of ['simulation', 'error', 'unverifiable'] as const) {
      const incomplete = [votes[0], { ...votes[1]!, source }, votes[2]!];
      expect(formatVoteComment({ ...result, votes: incomplete }, 'approved')).not.toContain(prompt);
    }
  });

  it('prints one summary line naming the distinct models and each fallback', async () => {
    executeVotingMock.mockResolvedValue({
      ...createMockVotingResult({ votes: panelWithFallover() }),
      strategy: 'simple_majority',
      decision: 'approved',
    });
    await voteCommand({ proposal: 'p', quick: true });
    expect(stdout.join('')).toContain(
      'Models: 2 distinct, 2 families, 1 fallbacks (devex: codex→gemini, capacity)'
    );
  });

  it('prints explicit zeros for a clean panel', async () => {
    executeVotingMock.mockResolvedValue({
      ...createMockVotingResult({ votes: panelWithFallover().slice(0, 2) }),
      strategy: 'simple_majority',
      decision: 'approved',
    });
    await voteCommand({ proposal: 'p', quick: true });
    expect(stdout.join('')).toContain('Models: 2 distinct, 2 families, 0 fallbacks');
  });

  it('the GitHub comment carries the same line', () => {
    const comment = formatVoteComment(
      createMockVotingResult({ votes: panelWithFallover() }),
      'approved'
    );
    expect(comment).toContain(
      '**Models: 2 distinct, 2 families, 1 fallbacks (devex: codex→gemini, capacity); ' +
        'serving-model reports 0/3**'
    );
  });
});

describe('voteCommand — declared-option block (#6585)', () => {
  function extendedResult(optionGate?: Record<string, unknown>): Record<string, unknown> {
    return {
      proposal: 'p',
      threshold: 'simple_majority',
      result: createMockConsensusResult({ outcome: 'approved' }),
      votes: [],
      totalTimeMs: 5,
      simulateVotes: false,
      strategy: 'simple_majority',
      decision: 'approved',
      ...(optionGate === undefined ? {} : { optionGate }),
    };
  }

  let stdout: string[];

  beforeEach(() => {
    executeVotingMock.mockReset();
    recordAuthenticVoteMock.mockReset();
    recordAuthenticVoteMock.mockReturnValue(
      persistedOutcome() as unknown as {
        persisted: boolean;
        record: { id: string; sequence: number };
      }
    );
    stdout = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('prints each declared option with the engine tally, the winner and the coverage', async () => {
    executeVotingMock.mockResolvedValue(
      extendedResult({
        tally: [
          { option: 'Alpha', count: 3 },
          { option: 'Beta', count: 1 },
        ],
        leadingOption: 'Alpha',
        leadingCount: 3,
        approverCount: 4,
        selectedCount: 4,
        unattributedApprovals: 0,
        leadingShare: 0.75,
        threshold: 'majority',
        approved: true,
      })
    );
    await voteCommand({ proposal: 'p', options: ['Alpha', 'Beta', 'Gamma'] });
    const out = stdout.join('');
    expect(out).toContain('  Options:');
    expect(out).toContain('    Alpha: 3');
    expect(out).toContain('    Beta: 1');
    expect(out).toContain('    Gamma: 0');
    expect(out).toContain(
      '    Winner: "Alpha" (3 of 4 approvers; cleared the majority option bar)'
    );
    expect(out).toContain(
      '    Coverage: 4 of 4 approvers named a declared option (0 unattributed)'
    );
  });

  it('prints no Options block when no options were declared', async () => {
    executeVotingMock.mockResolvedValue(extendedResult());
    await voteCommand({ proposal: 'p' });
    expect(stdout.join('')).not.toContain('Options:');
    // Positive control: the summary rendered, so the absence is not vacuous.
    expect(stdout.join('')).toContain('Workspace:');
  });

  it('records Options block in GitHub comment when options were declared (#6587)', async () => {
    executeVotingMock.mockResolvedValue(
      extendedResult({
        tally: [
          { option: 'Alpha', count: 3 },
          { option: 'Beta', count: 1 },
        ],
        leadingOption: 'Alpha',
        leadingCount: 3,
        approverCount: 4,
        selectedCount: 4,
        unattributedApprovals: 0,
        leadingShare: 0.75,
        threshold: 'majority',
        approved: true,
      })
    );
    safeExecSandboxedMock.mockReturnValue('commented');

    await voteCommand({
      proposal: 'p',
      options: ['Alpha', 'Beta', 'Gamma'],
      issueNumber: 42,
    });

    const stdin = safeExecSandboxedMock.mock.calls
      .map((call) => (call[1] as { stdin?: string } | undefined)?.stdin)
      .filter((body): body is string => typeof body === 'string')
      .find((body) => body.includes('## Consensus Vote Result'));

    expect(stdin).toBeDefined();
    expect(stdin).toContain('Options:');
    expect(stdin).toContain('  Alpha: 3');
    expect(stdin).toContain('  Beta: 1');
    expect(stdin).toContain('  Gamma: 0');
    expect(stdin).toContain('Winner: "Alpha" (3 of 4 approvers; cleared the majority option bar)');
    expect(stdin).toContain('Coverage: 4 of 4 approvers named a declared option (0 unattributed)');
  });

  it('omits Options block in GitHub comment when no options declared (#6587)', async () => {
    executeVotingMock.mockResolvedValue(extendedResult());
    safeExecSandboxedMock.mockReturnValue('commented');

    await voteCommand({
      proposal: 'p',
      issueNumber: 42,
    });

    const stdin = safeExecSandboxedMock.mock.calls
      .map((call) => (call[1] as { stdin?: string } | undefined)?.stdin)
      .filter((body): body is string => typeof body === 'string')
      .find((body) => body.includes('## Consensus Vote Result'));

    expect(stdin).toBeDefined();
    expect(stdin).not.toContain('Options:');
  });
});
