/**
 * Standalone kernel unit tests for `nexus-council` covering decision math,
 * panel role/integrity/error/option gates, and tamper-evident vote records.
 */

import { describe, expect, it } from 'vitest';

import {
  applyErrorPolicy,
  buildReasoningCommitment,
  buildRedactionRecord,
  censusSequences,
  classifyUnverifiable,
  computeVoteRecordHash,
  DEFAULT_MIN_VOTERS_FOR_QUORUM,
  determineFinalStatus,
  evaluateOptionGate,
  evaluateThreshold,
  firstSequenceGap,
  forkSequences,
  getDefaultErrorPolicy,
  getVoterRoles,
  hashProposal,
  isAbsentSeat,
  isQuorumReached,
  markUnverifiable,
  redactVoterOpenings,
  resolveStrategy,
  resolveVoteDecision,
  SUPERMAJORITY_THRESHOLD,
  verifyVoteRecordSet,
  VOTING_THRESHOLDS,
  type CouncilSeatResult,
  type VoteRecord,
} from './index.js';

function makeSeat(
  role: string,
  decision: 'approve' | 'reject' | 'abstain',
  source: CouncilSeatResult['source'] = 'llm',
  selectedOption?: string
): CouncilSeatResult {
  return {
    role,
    source,
    ...(selectedOption !== undefined ? { selectedOption } : {}),
    vote: { decision, confidence: 0.9, reasoning: `vote:${role}:${decision}` },
  };
}

describe('nexus-council standalone decision kernel', () => {
  it('evaluates quorum, threshold boundaries, and strategy defaults', () => {
    expect(isQuorumReached(1, DEFAULT_MIN_VOTERS_FOR_QUORUM)).toBe(false);
    expect(isQuorumReached(2, DEFAULT_MIN_VOTERS_FOR_QUORUM)).toBe(true);
    expect(evaluateThreshold(2, 3, SUPERMAJORITY_THRESHOLD, true).approved).toBe(true);
    expect(evaluateThreshold(2, 4, VOTING_THRESHOLDS.simple_majority, false).approved).toBe(false);
    expect(determineFinalStatus(false, true)).toBe('rejected');
    expect(determineFinalStatus(true, true)).toBe('approved');
    expect(resolveStrategy({ threshold: 'supermajority' })).toBe('supermajority');
    expect(getDefaultErrorPolicy('unanimous')).toBe('fail_closed');
    expect(getDefaultErrorPolicy('supermajority')).toBe('reduce_denominator');
  });

  it('enforces absolute_quorum contrarian presence and error-policy hard floor', () => {
    const roles = getVoterRoles(false);
    expect(roles).toContain('catfish');
    const seats = roles.map((r) => makeSeat(r, 'approve', r === 'catfish' ? 'error' : 'llm'));

    const policyRes = applyErrorPolicy(seats, 'absolute_quorum');
    expect(policyRes.shortCircuit).toBe(false);
    expect(policyRes.engineVotes.find((v) => v.role === 'catfish')?.vote.decision).toBe('abstain');

    const verdict = resolveVoteDecision(
      { strategy: 'supermajority', errorPolicy: 'absolute_quorum' },
      {
        votes: seats,
        strategy: 'supermajority' as const,
        panelSize: roles.length,
        contrarianRequested: true,
        result: { outcome: 'approved', quorumReached: true },
      },
      1
    );
    expect(verdict.decision).toBe('no_quorum');

    const majorityErrored = roles.map((r, i) => makeSeat(r, 'approve', i < 4 ? 'error' : 'llm'));
    expect(applyErrorPolicy(majorityErrored, 'reduce_denominator').shortCircuit).toBe(true);
  });

  it('classifies unverifiable seats and vetoes multi-option splits', () => {
    expect(
      classifyUnverifiable({ cliStderr: 'bwrap: loopback: Failed RTM_NEWADDR', reasoning: 'ok' })
    ).toBe('stderr');
    expect(classifyUnverifiable({ reasoning: 'UNVERIFIABLE: no repo access' })).toBe('reasoning');
    expect(classifyUnverifiable({ reasoning: 'Checked src/app.ts:42 cleanly' })).toBeUndefined();

    const marked = markUnverifiable(makeSeat('architect', 'approve', 'llm', 'A'), 'stderr');
    expect(isAbsentSeat(marked)).toBe(true);
    expect(marked.vote.decision).toBe('abstain');
    expect(marked.selectedOption).toBeUndefined();

    const splitVotes = [
      makeSeat('architect', 'approve', 'llm', 'A'),
      makeSeat('security', 'approve', 'llm', 'A'),
      makeSeat('devex', 'approve', 'llm', 'B'),
      makeSeat('pm', 'approve', 'llm', 'B'),
    ];
    const gate = evaluateOptionGate(splitVotes, ['A', 'B'], 'supermajority', true);
    expect(gate.vetoed).toBe(true);
  });

  it('builds and verifies tamper-evident vote records with salted reasoning redaction', () => {
    const commit = buildReasoningCommitment({ text: 'secret detail' }, '1.15', ['cond-1']);
    const basePayload = {
      id: 'vote-test-1',
      version: '1.15' as const,
      sequence: 0,
      recordedAt: '2026-12-22T20:00:00.000Z',
      proposal: 'Adopt council kernel',
      proposalHash: hashProposal('Adopt council kernel'),
      strategy: 'supermajority' as const,
      decision: 'approved' as const,
      approvalPercentage: 100,
      voteCounts: { approve: 1, reject: 0, abstain: 0, error: 0, total: 1 },
      voters: [
        {
          role: 'architect',
          decision: 'approve' as const,
          confidence: 0.9,
          source: 'llm' as const,
          conditions: ['cond-1'],
          ...commit,
        },
      ],
    };
    const record: VoteRecord = { ...basePayload, hash: computeVoteRecordHash(basePayload) };
    expect(verifyVoteRecordSet([record]).ok).toBe(true);

    // Redact opening while preserving the original vote-record hash
    const redactedRecord: VoteRecord = {
      ...record,
      voters: redactVoterOpenings(record.voters, new Set(['architect']), '1.15'),
    };
    const redaction = buildRedactionRecord({
      id: 'redact-1',
      sequence: 1,
      targetId: record.id,
      targetVoterRoles: ['architect'],
      at: '2026-12-22T20:01:00.000Z',
      by: 'owner',
      reason: 'PII cleanup',
    });
    const verified = verifyVoteRecordSet([redactedRecord], [redaction]);
    expect(verified.ok).toBe(true);

    const census = censusSequences([{ sequence: 0 }, { sequence: 1 }, { sequence: 1 }]);
    expect(firstSequenceGap(census)).toBeNull();
    expect(forkSequences(census)).toEqual([1]);
  });
});

it('does not promise the original decision or option after rewriting a literal seat', () => {
  const seat = {
    role: 'architect',
    source: 'llm',
    selectedOption: 'A',
    vote: { decision: 'approve', confidence: 1, reasoning: 'ok' },
  } as const;
  const absent = markUnverifiable(seat, 'stderr');
  expect(absent.vote.decision).toBe('abstain');
  // @ts-expect-error A rewritten seat never retains the chosen option.
  const option: 'A' = absent.selectedOption;
  expect(option).toBeUndefined();
  const error = { ...seat, source: 'error' } as const;
  const rewritten = applyErrorPolicy([error, seat], 'count_as_abstain').engineVotes[0]!;
  // @ts-expect-error The policy can change approval to abstention.
  const decision: 'approve' = rewritten.vote.decision;
  expect(decision).toBe('abstain');
});
