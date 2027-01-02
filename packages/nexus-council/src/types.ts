/**
 * Minimal structural types for the standalone `nexus-council` governance kernel.
 *
 * Designed so richer host types (such as `nexus-agents`'s `AgentVoteResult`,
 * `ConsensusVoteInput`, `ExtendedVotingResult`, and `PrReviewAggregate`) are
 * structurally assignable without runtime adapters or monolith dependencies.
 *
 * @module nexus-council/types
 */

export type CouncilAlgorithm =
  'simple_majority' | 'supermajority' | 'unanimous' | 'opinion_wise' | 'higher_order';

export type VoteDecision = 'approve' | 'reject' | 'abstain';

export type CouncilProposalStatus =
  'pending' | 'voting' | 'approved' | 'rejected' | 'timeout' | 'closed';

export type VotingStrategy =
  'simple_majority' | 'supermajority' | 'unanimous' | 'higher_order' | 'opinion_wise';

export type ErrorPolicy =
  'reduce_denominator' | 'count_as_abstain' | 'fail_closed' | 'absolute_quorum';

export type VoteThreshold = 'majority' | 'supermajority' | 'unanimous';

export type VoteDecisionStatus = 'approved' | 'rejected' | 'pending' | 'timeout' | 'no_quorum';

export type UnverifiableSignal = 'stderr' | 'reasoning' | 'artifact_starved';

export type VoteSeatSource = 'llm' | 'simulation' | 'error' | 'unverifiable';

/** Minimal vote payload read by council policy & verdict functions. */
export interface CouncilVotePayload {
  readonly decision: VoteDecision;
  readonly confidence: number;
  readonly reasoning: string;
  readonly conditions?: readonly string[] | undefined;
  readonly boundArtifactDigest?: string | undefined;
  readonly artifactReadiness?: 'ready' | 'artifact_starved' | 'unverifiable' | undefined;
}

/** Minimal per-seat vote result read by error policy, option gate, and verdict functions. */
export interface CouncilSeatResult {
  readonly role: string;
  readonly vote: CouncilVotePayload;
  readonly source: VoteSeatSource;
  readonly selectedOption?: string | undefined;
  readonly unverifiableSignal?: UnverifiableSignal | undefined;
}

/** Minimal input shape read by strategy resolution and verdict resolution. */
export interface CouncilVoteInput {
  readonly strategy?: VotingStrategy | undefined;
  readonly threshold?: VoteThreshold | undefined;
  readonly errorPolicy?: ErrorPolicy | undefined;
}

/** Minimal voting result shape read by {@link resolveVoteDecision}. */
export interface CouncilVotingResult {
  readonly votes: readonly CouncilSeatResult[];
  readonly strategy: VotingStrategy;
  readonly panelSize?: number | undefined;
  readonly contrarianRequested?: boolean | undefined;
  readonly policyReason?: string | undefined;
  readonly result: {
    readonly outcome: string;
    readonly quorumReached: boolean;
  };
}

/** Aggregate decision produced by PR-review evaluation and gated by partial-coverage checks. */
export interface PrReviewAggregate {
  readonly decision: 'approve' | 'request_changes' | 'abstain';
  readonly verified: boolean;
  readonly reason?: string;
}
