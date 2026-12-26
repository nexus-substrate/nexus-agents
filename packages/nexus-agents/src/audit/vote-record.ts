/**
 * Thin re-export shim for `nexus-council` authentic vote record (#3897/#3927).
 * Canonical implementation lives in `packages/nexus-council/src/audit/vote-record.ts`.
 *
 * @module audit/vote-record
 */

export {
  clipForRecord,
  computeVoteRecordHash,
  hashProposal,
  MAX_VOTER_CONDITION_CHARS,
  MAX_VOTER_CONDITIONS,
  MAX_VOTER_REASONING_CHARS,
  projectPrBinding,
  projectRetriedFrom,
  projectSeatFallback,
  verifyVoteRecordSet,
  VOTE_RECORD_SIGNATURE_NAMESPACE,
  VoteRecordCountsSchema,
  VoteRecordDecisionSchema,
  VoteRecordOptionCountSchema,
  VoteRecordOptionCoverageSchema,
  VoteRecordPrBindingSchema,
  VoteRecordSchema,
  VoteRecordSignatureSchema,
  VoterSummarySchema,
  type VoteRecord,
  type VoteRecordCounts,
  type VoteRecordDecision,
  type VoteRecordOptionCount,
  type VoteRecordOptionCoverage,
  type VoteRecordPanelCoverage,
  type VoteRecordPrBinding,
  type VoteRecordSignature,
  type VoteRecordVerification,
  type VoterSummary,
} from 'nexus-council';
