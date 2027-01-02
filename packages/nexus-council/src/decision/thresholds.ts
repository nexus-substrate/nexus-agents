/**
 * nexus-council/decision - Voting thresholds
 *
 * The numeric bars a tally is measured against. Extracted from
 * `nexus-agents` `consensus/decision/thresholds.ts` (#6000 step 1).
 *
 * @module nexus-council/decision/thresholds
 */

import type { CouncilAlgorithm } from '../types.js';

/**
 * The exact 2/3 supermajority agreement threshold — the governance constant for
 * "supermajority" / Byzantine (2-of-3) quorum. SINGLE SOURCE (#3571): every
 * consensus site that needs a supermajority references this constant. It must
 * not be rounded: `0.67` rejected an exact 2-of-3 quorum (#5543).
 */
export const SUPERMAJORITY_THRESHOLD = 2 / 3;

/**
 * Voting thresholds for each algorithm.
 */
export const VOTING_THRESHOLDS: Record<CouncilAlgorithm, number> = {
  simple_majority: 0.5,
  supermajority: SUPERMAJORITY_THRESHOLD,
  unanimous: 1.0,
  opinion_wise: 0.5, // Uses correlation-aware Bayesian aggregation (Issue #333)
  higher_order: 0.5, // Alias for opinion_wise (Issue #514)
};

/**
 * Fraction of total voters that, if errored, forces the vote to fail
 * regardless of `errorPolicy`. (#2630 — safety floor.)
 */
export const ERROR_FLOOR_FRACTION = 0.5;
