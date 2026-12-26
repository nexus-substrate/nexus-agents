/**
 * Thin re-export shim for `nexus-council` multi-option tally evaluation (#4472).
 * Canonical implementation lives in `packages/nexus-council/src/consensus/option-tally.ts`.
 *
 * @module consensus/option-tally
 */

export {
  evaluateOptionThreshold,
  matchDeclaredOption,
  tallyOptions,
  type OptionTallyEntry,
  type OptionTallyResult,
  type OptionThreshold,
  type OptionThresholdVerdict,
  type TallyableVote,
} from 'nexus-council';
