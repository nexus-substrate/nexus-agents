/**
 * Thin re-export shim for `nexus-council` PR-review diff budget packer (#4140).
 * Canonical implementation lives in `packages/nexus-council/src/diff/pr-review-diff-budget.ts`.
 *
 * @module mcp/tools/pr-review-diff-budget
 */

export {
  applyPartialCoverageGate,
  hasFileBoundaries,
  looksLikeUnifiedDiff,
  packDiffForPanelAndBinding,
  packDiffForReview,
  securityFirstPack,
  SENSITIVE_PATH_PATTERNS,
  splitByFile,
  type BindingMeasurement,
  type BindingMeasurementSource,
  type DiffFile,
  type DiffPackResult,
  type DiffReviewPacking,
  type PanelBudgetSource,
  type PanelReviewPacking,
  type PrReviewBindingCoverage,
  type PrReviewCoverage,
  type ReviewBudgets,
} from 'nexus-council';
