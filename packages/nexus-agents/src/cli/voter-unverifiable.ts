/**
 * Thin re-export shim for `nexus-council` unverifiable seat classification (#6094).
 * Canonical implementation lives in `packages/nexus-council/src/panel/voter-unverifiable.ts`.
 *
 * @module cli/voter-unverifiable
 */

export {
  classifyUnverifiable,
  isAbsentSeat,
  markUnverifiable,
  UNVERIFIABLE_REASONING_RE,
  UNVERIFIABLE_STDERR_RE,
  type UnverifiableEvidence,
  type UnverifiableReasoningRule,
} from 'nexus-council';
