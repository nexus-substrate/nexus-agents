/**
 * Thin re-export shim for `nexus-council` governed voter role configuration (#6000).
 * Canonical implementation lives in `packages/nexus-council/src/panel/voter-roles.ts`.
 *
 * @module cli/voter-roles
 */

export { getVoterRoles, VOTER_ROLES, type VoterRole } from 'nexus-council';
