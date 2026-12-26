/**
 * Thin re-export shim for `nexus-council` redaction record (#6264).
 * Canonical implementation lives in `packages/nexus-council/src/audit/redaction-record.ts`.
 *
 * @module audit/redaction-record
 */

export {
  buildRedactionRecord,
  computeRedactionRecordHash,
  findRedactionDefect,
  redactedRecordReports,
  redactedRolesByTarget,
  RedactionRecordSchema,
  redactVoterOpenings,
  type RedactedRecordReport,
  type RedactionFailureReason,
  type RedactionRecord,
  type RedactionRecordPayload,
  type RedactionVerificationFailure,
} from 'nexus-council';
