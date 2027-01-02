/**
 * Thin re-export shim for `nexus-council` multi-option gate (#4472).
 * Canonical implementation lives in `packages/nexus-council/src/panel/option-gate.ts`.
 *
 * @module mcp/tools/consensus-vote-option-gate
 */

export {
  evaluateOptionGate,
  optionThresholdFor,
  type OptionGateOutcome,
  type OptionGateVerdict,
} from 'nexus-council';
