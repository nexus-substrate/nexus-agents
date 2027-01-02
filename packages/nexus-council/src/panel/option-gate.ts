/**
 * Option gate for multi-option consensus votes (#4472, increment 2).
 *
 * Extracted from `nexus-agents` `mcp/tools/consensus-vote-option-gate.ts`.
 *
 * @module nexus-council/panel/option-gate
 */

import {
  evaluateOptionThreshold,
  tallyOptions,
  type OptionThreshold,
  type OptionThresholdVerdict,
} from '../consensus/option-tally.js';
import type { CouncilSeatResult } from '../types.js';

/**
 * The option verdict as `executeVoting` stores it, with the veto explanation
 * attached (#4529).
 */
export interface OptionGateVerdict extends OptionThresholdVerdict {
  /** Human-readable explanation, present only when the gate vetoed. */
  readonly reason?: string;
}

const STRATEGY_TO_OPTION_THRESHOLD: Record<string, OptionThreshold> = {
  unanimous: 'unanimous',
  supermajority: 'supermajority',
  simple_majority: 'majority',
  higher_order: 'majority',
  opinion_wise: 'majority',
};

/**
 * Map a voting strategy (or legacy threshold) onto the option bar to apply.
 */
export function optionThresholdFor(strategy: string, legacyThreshold?: string): OptionThreshold {
  if (legacyThreshold === 'unanimous') return 'unanimous';
  if (legacyThreshold === 'supermajority') return 'supermajority';
  return STRATEGY_TO_OPTION_THRESHOLD[strategy] ?? 'majority';
}

export interface OptionGateOutcome {
  readonly verdict: OptionThresholdVerdict;
  readonly vetoed: boolean;
  readonly reason?: string;
}

/**
 * Evaluate the option gate for a completed vote.
 */
export function evaluateOptionGate(
  votes: readonly CouncilSeatResult[],
  declaredOptions: readonly string[],
  threshold: OptionThreshold,
  approvedByStrategy: boolean
): OptionGateOutcome {
  const tally = tallyOptions(
    votes.map((v) => ({
      decision: v.vote.decision,
      ...(v.selectedOption !== undefined ? { selectedOption: v.selectedOption } : {}),
    })),
    declaredOptions
  );
  const verdict = evaluateOptionThreshold(tally, threshold);

  if (!approvedByStrategy || verdict.approved) {
    return { verdict, vetoed: false };
  }

  return { verdict, vetoed: true, reason: describeVeto(verdict) };
}

function describeVeto(verdict: OptionThresholdVerdict): string {
  const pct = (verdict.leadingShare * 100).toFixed(1);
  const leader =
    verdict.leadingOption !== undefined
      ? `leading option "${verdict.leadingOption}" held ${String(verdict.leadingCount)}/${String(verdict.approverCount)} approvers (${pct}%)`
      : 'no voter selected a declared option';

  const coverage =
    verdict.unattributedApprovals > 0
      ? ` ${String(verdict.unattributedApprovals)} of ${String(verdict.approverCount)} approvers recorded no usable selection, which lowers the leading share; their choice is unmeasured, not counted as dissent.`
      : '';

  return `Approvals cleared the ${verdict.threshold} bar, but the option split did not: ${leader}.${coverage}`;
}
