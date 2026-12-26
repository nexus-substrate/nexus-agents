/**
 * Error-policy handling for consensus_vote (#2630).
 *
 * Extracted from `nexus-agents` `mcp/tools/consensus-vote-error-policy.ts`.
 *
 * @module nexus-council/panel/error-policy
 */

import { ERROR_FLOOR_FRACTION } from '../decision/thresholds.js';
import type { CouncilSeatResult, ErrorPolicy } from '../types.js';

export interface ErrorPolicyDecision<T extends CouncilSeatResult = CouncilSeatResult> {
  /** True when the vote should short-circuit to failed without reaching the engine. */
  readonly shortCircuit: boolean;
  /** Human-readable reason when shortCircuit is true. */
  readonly reason?: string;
  /**
   * Votes to feed to the engine. Empty when shortCircuit is true.
   * Otherwise: errors filtered out (`reduce_denominator`) or converted
   * to abstain (`count_as_abstain`).
   */
  readonly engineVotes: readonly (
    T | (Omit<T, 'vote'> & { vote: Omit<T['vote'], 'decision'> & { decision: 'abstain' } })
  )[];
}

function isHardFloorTripped(errorCount: number, totalCount: number): boolean {
  if (totalCount === 0) return false;
  return errorCount / totalCount > ERROR_FLOOR_FRACTION;
}

/**
 * Apply the configured error policy to the raw voter list.
 */
export function applyErrorPolicy<T extends CouncilSeatResult>(
  votes: readonly T[],
  policy: ErrorPolicy
): ErrorPolicyDecision<T> {
  const errorVotes = votes.filter((v) => v.source === 'error');
  const errorCount = errorVotes.length;
  const totalCount = votes.length;

  if (isHardFloorTripped(errorCount, totalCount)) {
    return {
      shortCircuit: true,
      reason: `Errors exceeded ${String(Math.round(ERROR_FLOOR_FRACTION * 100))}% of voters (${String(errorCount)}/${String(totalCount)})`,
      engineVotes: [],
    };
  }

  if (policy === 'fail_closed' && errorCount > 0) {
    return {
      shortCircuit: true,
      reason: `fail_closed: ${String(errorCount)} voter(s) errored`,
      engineVotes: [],
    };
  }

  if (policy === 'count_as_abstain' || policy === 'absolute_quorum') {
    return {
      shortCircuit: false,
      engineVotes: votes.map((v) =>
        v.source === 'error' ? { ...v, vote: { ...v.vote, decision: 'abstain' as const } } : v
      ),
    };
  }

  return {
    shortCircuit: false,
    engineVotes: votes.filter((v) => v.source !== 'error'),
  };
}
