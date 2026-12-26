/**
 * Thin re-export shim for `nexus-council` reasoning commitment (#6263).
 * Canonical implementation lives in `packages/nexus-council/src/audit/reasoning-commitment.ts`.
 *
 * @module audit/reasoning-commitment
 */

export {
  buildReasoningCommitment,
  computeReasoningDigest,
  findReasoningCommitmentDefect,
  HEX_256_PATTERN,
  isReasoningDigestTier,
  isUnhashedReasoningField,
  mintReasoningNonce,
  reasoningCommitmentShapeDefect,
  reasoningCommitmentText,
  type ReasoningCommitmentFields,
  type ReasoningCommitmentShapeDefect,
} from 'nexus-council';
