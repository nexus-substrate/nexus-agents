/**
 * Thin re-export shim for `nexus-council` consensus vote error policy (#2630).
 * Canonical implementation lives in `packages/nexus-council/src/panel/error-policy.ts`.
 *
 * @module mcp/tools/consensus-vote-error-policy
 */

import type { ErrorPolicyDecision as CouncilErrorPolicyDecision } from 'nexus-council';
import type { AgentVoteResult } from '../../cli/vote-types.js';

export { applyErrorPolicy } from 'nexus-council';

export type ErrorPolicyDecision = CouncilErrorPolicyDecision<AgentVoteResult>;
