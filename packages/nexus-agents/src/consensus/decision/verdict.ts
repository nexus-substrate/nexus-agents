/**
 * Thin re-export shim for `nexus-council` governed verdict computation (#6000).
 * Canonical implementation lives in `packages/nexus-council/src/decision/verdict.ts`.
 *
 * @module consensus/decision/verdict
 */

export {
  determineFinalStatus,
  evaluateThreshold,
  mapOutcomeToDecision,
  resolveVoteDecision,
  type VoteDecisionOutcome,
} from 'nexus-council';
