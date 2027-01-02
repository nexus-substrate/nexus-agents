/**
 * Thin re-export shim for `nexus-council` PR-review audit record (#3831).
 * Canonical implementation lives in `packages/nexus-council/src/audit/pr-review-record.ts`.
 *
 * @module audit/pr-review-record
 */

export {
  computePrReviewRecordHash,
  PrReviewBindingBoundsSchema,
  PrReviewBudgetSourceSchema,
  PrReviewDiffProvenanceSchema,
  PrReviewDiffSourceSchema,
  PrReviewPanelCoverageSchema,
  PrReviewRecordSchema,
  PrReviewSanitizationSchema,
  PrReviewVerdictSchema,
  PrReviewVoteCountsSchema,
  verifyPrReviewRecordSet,
  type PrReviewBindingBounds,
  type PrReviewDiffProvenance,
  type PrReviewDiffSource,
  type PrReviewPanelCoverage,
  type PrReviewRecord,
  type PrReviewRecordVerification,
  type PrReviewSanitization,
  type PrReviewVerdict,
  type PrReviewVoteCounts,
} from 'nexus-council';
