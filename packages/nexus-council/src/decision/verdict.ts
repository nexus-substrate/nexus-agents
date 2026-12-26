/**
 * nexus-council/decision - Verdict computation
 *
 * The pure functions that turn a tally into a decision, extracted verbatim
 * from `nexus-agents` `consensus/decision/verdict.ts` (#6000 step 1).
 *
 * @module nexus-council/decision/verdict
 */

import { isAbsentSeat } from '../panel/voter-unverifiable.js';
import type {
  CouncilVoteInput,
  CouncilVotingResult,
  CouncilProposalStatus,
  VoteDecisionStatus,
  VotingStrategy,
} from '../types.js';

// ============================================================================
// Engine-level verdict
// ============================================================================

/**
 * Evaluates an approval ratio against a threshold — the shared math behind
 * the simple-majority and supermajority strategies.
 *
 * `inclusive` selects the comparison: `>=` for supermajority (an exact 2/3
 * passes), strict `>` for simple-majority (a tie at the threshold is not
 * enough). Callers apply their own zero-denominator guard before calling this.
 */
export function evaluateThreshold(
  approveCount: number,
  votingTotal: number,
  threshold: number,
  inclusive: boolean
): { approved: boolean; approvalPercentage: number } {
  const ratio = approveCount / votingTotal;
  return {
    approved: inclusive ? ratio >= threshold : ratio > threshold,
    approvalPercentage: ratio * 100,
  };
}

/**
 * Determine final status based on quorum and approval.
 */
export function determineFinalStatus(
  quorumReached: boolean,
  approved: boolean
): CouncilProposalStatus {
  if (!quorumReached || !approved) return 'rejected';
  return 'approved';
}

// ============================================================================
// Response-level decision
// ============================================================================

/** Maps CouncilProposalStatus to VoteDecisionStatus. */
export function mapOutcomeToDecision(outcome: string): VoteDecisionStatus {
  switch (outcome) {
    case 'approved':
      return 'approved';
    case 'rejected':
      return 'rejected';
    case 'timeout':
      return 'timeout';
    default:
      return 'pending';
  }
}

function absoluteQuorumFraction(strategy: VotingStrategy): number {
  switch (strategy) {
    case 'supermajority':
      return 2 / 3;
    case 'unanimous':
      return 1;
    default:
      return 0.5;
  }
}

function minimumRespondents(panelSize: number): number {
  if (panelSize <= 0) return 0;
  return Math.min(panelSize, Math.max(Math.ceil((panelSize * 2) / 3), 3));
}

/** A vote decision plus the (optional) actionable reason a panel degraded. */
export interface VoteDecisionOutcome {
  readonly decision: VoteDecisionStatus;
  /** Set when the verdict degraded to `no_quorum` under absolute_quorum. */
  readonly degradeReason?: string;
}

function absoluteQuorumDegradeReason(
  result: CouncilVotingResult,
  errorCount: number
): string | undefined {
  const contrarianVote = result.votes.find((v) => v.role === 'catfish');
  const contrarianOk = contrarianVote !== undefined && !isAbsentSeat(contrarianVote);
  const contrarianDegraded = result.contrarianRequested === true && !contrarianOk;
  const unverifiableRoles = result.votes
    .filter((v) => v.source === 'unverifiable')
    .map((v) => v.role);
  if (errorCount === 0 && unverifiableRoles.length === 0 && !contrarianDegraded) return undefined;

  const erroredRoles = result.votes.filter((v) => v.source === 'error').map((v) => v.role);
  const missingContrarian = contrarianDegraded && contrarianVote === undefined;
  const named = missingContrarian ? [...erroredRoles, 'catfish'] : erroredRoles;
  return `no_quorum: re-run — ${absentSeatClauses(named, unverifiableRoles).join('; ')} (absolute_quorum)`;
}

function absentSeatClauses(
  erroredNames: readonly string[],
  unverifiable: readonly string[]
): string[] {
  const clauses: string[] = [];
  if (erroredNames.length > 0 || unverifiable.length === 0) {
    const list = erroredNames.length > 0 ? erroredNames.join(', ') : 'contrarian';
    clauses.push(`voter(s) [${list}] errored`);
  }
  if (unverifiable.length > 0) {
    clauses.push(
      `voter(s) [${unverifiable.join(', ')}] unverifiable — could not read the artifact`
    );
  }
  return clauses;
}

function absoluteQuorumVoidReason(
  result: CouncilVotingResult,
  errorCount: number,
  panel: number
): string | undefined {
  const missing = panel - result.votes.length;
  const seatReason = absoluteQuorumDegradeReason(result, errorCount);
  if (missing <= 0) return seatReason;
  const missingClause = `${String(missing)} of ${String(panel)} requested voter(s) missing`;
  const seatClauses = seatReason
    ?.replace(/^no_quorum: re-run — /, '')
    .replace(/ \(absolute_quorum\)$/, '');
  const reasons = seatClauses === undefined ? missingClause : `${missingClause}; ${seatClauses}`;
  return `no_quorum: re-run — ${reasons} (absolute_quorum)`;
}

function computeAbsoluteQuorumDecision(
  result: CouncilVotingResult,
  errorCount: number,
  allErrors: boolean
): VoteDecisionOutcome {
  const panel = Math.max(result.panelSize ?? result.votes.length, result.votes.length);
  const degradeReason = absoluteQuorumVoidReason(result, errorCount, panel);
  if (degradeReason !== undefined) return { decision: 'no_quorum', degradeReason };

  const needed = Math.ceil(absoluteQuorumFraction(result.strategy) * panel);
  const approveCount = result.votes.filter(
    (v) => v.source !== 'error' && v.vote.decision === 'approve'
  ).length;

  if (result.result.outcome === 'approved' && approveCount >= needed) {
    return { decision: 'approved' };
  }
  if (result.result.outcome === 'rejected' && !allErrors) {
    return { decision: 'rejected' };
  }
  return {
    decision: 'no_quorum',
    degradeReason: `no_quorum: absolute quorum not met (${String(approveCount)}/${String(needed)} approvals over ${String(panel)}-voter panel, absolute_quorum)`,
  };
}

function respondentFloorOutcome(result: CouncilVotingResult): VoteDecisionOutcome | undefined {
  if (result.result.outcome !== 'approved') return undefined;
  const panel = result.panelSize ?? result.votes.length;
  const floor = minimumRespondents(panel);
  const respondents = result.votes.filter(
    (v) => v.source !== 'error' && (v.vote.decision === 'approve' || v.vote.decision === 'reject')
  ).length;
  if (respondents >= floor) return undefined;
  return {
    decision: 'no_quorum',
    degradeReason: `no_quorum: ${String(respondents)} of ${String(panel)} voters decided; ${String(floor)} required before a ratio is applied (#5780)`,
  };
}

/**
 * Resolve the user-facing decision for a tallied vote.
 */
export function resolveVoteDecision(
  input: CouncilVoteInput,
  result: CouncilVotingResult,
  errorCount: number
): VoteDecisionOutcome {
  const allErrors = errorCount === result.votes.length && errorCount > 0;
  if (result.policyReason !== undefined || (!result.result.quorumReached && allErrors)) {
    return { decision: 'no_quorum' };
  }
  if (input.errorPolicy === 'absolute_quorum') {
    const quorumOutcome = computeAbsoluteQuorumDecision(result, errorCount, allErrors);
    if (quorumOutcome.decision !== 'approved') return quorumOutcome;
    return respondentFloorOutcome(result) ?? quorumOutcome;
  }
  return (
    respondentFloorOutcome(result) ?? { decision: mapOutcomeToDecision(result.result.outcome) }
  );
}
