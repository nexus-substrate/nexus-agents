/**
 * Thin re-export shim for `nexus-council` record signature schema (#3927).
 * Canonical implementation lives in `packages/nexus-council/src/audit/record-signature-schema.ts`.
 *
 * @module audit/record-signature-schema
 */

export {
  VOTE_RECORD_SIGNATURE_NAMESPACE,
  VoteRecordSignatureSchema,
  type VoteRecordSignature,
} from 'nexus-council';
