/**
 * Thin re-export shim for `nexus-council` governed strategy resolution (#6000).
 * Canonical implementation lives in `packages/nexus-council/src/decision/strategy.ts`.
 *
 * @module consensus/decision/strategy
 */

export { getDefaultErrorPolicy, resolveStrategy, strategyToAlgorithm } from 'nexus-council';
