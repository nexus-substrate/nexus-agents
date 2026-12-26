/**
 * Thin re-export shim for `nexus-council` sequence census (#3927).
 * Canonical implementation lives in `packages/nexus-council/src/audit/sequence-census.ts`.
 *
 * @module audit/sequence-census
 */

export {
  censusSequences,
  firstSequenceGap,
  forkSequences,
  type SequenceCensus,
} from 'nexus-council';
