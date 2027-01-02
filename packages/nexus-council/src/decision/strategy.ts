/**
 * nexus-council/decision - Strategy resolution
 *
 * Which bar a `consensus_vote` call is measured against, and which error
 * policy it runs under when the caller named none. Extracted verbatim from
 * `nexus-agents` `consensus/decision/strategy.ts` (#6000 step 1).
 *
 * @module nexus-council/decision/strategy
 */

import type { CouncilAlgorithm, CouncilVoteInput, ErrorPolicy, VotingStrategy } from '../types.js';

// --- Strategy Resolution ---
export function resolveStrategy(input: CouncilVoteInput): VotingStrategy {
  if (input.strategy !== undefined) return input.strategy;
  if (input.threshold !== undefined) {
    switch (input.threshold) {
      case 'majority':
        return 'simple_majority';
      case 'supermajority':
        return 'supermajority';
      case 'unanimous':
        return 'unanimous';
    }
  }
  return 'simple_majority';
}

export function strategyToAlgorithm(strategy: VotingStrategy): CouncilAlgorithm {
  if (strategy === 'higher_order') return 'higher_order';
  if (strategy === 'opinion_wise') return 'opinion_wise';
  return strategy;
}

/**
 * Default error policy per voting strategy.
 *
 * Only `unanimous` defaults to `fail_closed`: a missing/errored voter genuinely
 * breaks the unanimity guarantee, so the vote must void. Every other strategy
 * defaults to `reduce_denominator`. The >50% `ERROR_FLOOR_FRACTION` hard floor
 * still voids any vote where most voters errored.
 */
export function getDefaultErrorPolicy(strategy: VotingStrategy): ErrorPolicy {
  if (strategy === 'unanimous') {
    return 'fail_closed';
  }
  return 'reduce_denominator';
}
