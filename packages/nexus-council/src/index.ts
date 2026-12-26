/**
 * `nexus-council` — Standalone Governance, Quorum Verdict, Diff-Binding, and
 * Tamper-Evident Audit Kernel extracted from `nexus-agents`.
 *
 * Runtime dependencies: `zod` only (plus Node built-in `node:crypto`).
 *
 * @module nexus-council
 */

export * from './types.js';

// Governed decision computation
export * from './decision/quorum.js';
export * from './decision/thresholds.js';
export * from './decision/strategy.js';
export * from './decision/verdict.js';

// Multi-option tally
export * from './consensus/option-tally.js';

// Panel role definitions, seat integrity & policy gates
export * from './panel/voter-roles.js';
export * from './panel/voter-unverifiable.js';
export * from './panel/error-policy.js';
export * from './panel/option-gate.js';

// Security-first diff packing & partial coverage gate
export * from './diff/pr-review-diff-budget.js';

// Tamper-evident audit records & cryptographic diff-binding
export * from './audit/sequence-census.js';
export * from './audit/voter-keys-constraint.js';
export * from './audit/record-signature-schema.js';
export * from './audit/reasoning-commitment.js';
export * from './audit/redaction-record.js';
export * from './audit/vote-record.js';
export * from './audit/reviewed-diff-hash.js';
export * from './audit/pr-review-record.js';
