/**
 * Thin re-export shim for `nexus-council` governed quorum computation (#6180).
 * Canonical implementation lives in `packages/nexus-council/src/decision/quorum.ts`.
 *
 * @module consensus/decision/quorum
 */

export { DEFAULT_MIN_VOTERS_FOR_QUORUM, isQuorumReached } from 'nexus-council';
