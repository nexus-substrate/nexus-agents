/**
 * Thin re-export shim for `nexus-council` canonical reviewed-diff hashing (#3831).
 * Canonical implementation lives in `packages/nexus-council/src/audit/reviewed-diff-hash.ts`.
 *
 * Two-budget contract (#6003, #6188, #6190): `MAX_REVIEWED_DIFF_BYTES` is the
 * BINDING cap only — the panel may read the whole diff up to the voters' context
 * windows (`mcp/tools/pr-review-panel-budget.ts`), and the record states both
 * `coverage` (what the panel read) and `bindingBounds` (how far the hash binds).
 *
 * @module audit/reviewed-diff-hash
 */

export {
  CANONICAL_GIT_DIFF_ARGS,
  canonicalGitDiffArgs,
  computeReviewedDiffHash,
  LEDGER_EXCLUDE_PATHSPEC,
  MAX_REVIEWED_DIFF_BYTES,
  reviewedDiffWasTruncated,
} from 'nexus-council';
