/**
 * Research Alignment Map
 *
 * Maps technique names from the research registry to canonical code paths
 * in the nexus-agents codebase. Used by research synthesis to determine
 * which paper techniques are implemented, partially implemented, or new.
 *
 * @module cli/research-alignment-map
 * (Source: Issue #1386 — Research Synthesis Pipeline)
 */

import { z } from 'zod';
import type { Result } from '../core/result.js';
import { TechniqueStatusSchema } from '../indexer/research-index/research-index-base-types.js';
import type { TechniqueStatus } from './research-types.js';
import type { SynthesisError } from './research-helpers-synthesize.js';
import { readTechniquesRegistry } from './research-helpers-io.js';
import { BUILT_IN_EXPERTS } from '../agents/experts/expert-config.js';

// =============================================================================
// TYPES
// =============================================================================

/** Implementation status for a mapped technique. */
export interface TechniqueMapping {
  readonly status: 'implemented' | 'partial';
  readonly path: string;
  readonly hint?: string | undefined;
}

/** A feature gate that controls an implementation. */
export interface FeatureGate {
  /** Environment variable or config key. */
  readonly envVar: string;
  /** Default value when not explicitly set. */
  readonly defaultValue: string;
  /** Brief description of what the gate controls. */
  readonly description: string;
  /** Related technique names from the alignment map (if any). */
  readonly techniques?: readonly string[];
}

// =============================================================================
// MAP
// =============================================================================

/**
 * Maps technique names to canonical code paths.
 * 'implemented' = full implementation exists matching the technique.
 * 'partial' = related code exists but doesn't fully implement the technique.
 */
export const TECHNIQUE_IMPLEMENTATION_MAP: ReadonlyMap<string, TechniqueMapping> = new Map([
  // Routing techniques
  ['linucb-routing', { status: 'implemented', path: 'cli-adapters/linucb-bandit.ts' }],
  ['topsis-routing', { status: 'implemented', path: 'cli-adapters/topsis-router.ts' }],
  [
    'cascade-routing',
    { status: 'implemented', path: 'routing/stages/confidence-cascade-stage.ts' },
  ],
  [
    'complexity-based-routing',
    { status: 'implemented', path: 'routing/stages/confidence-cascade-stage.ts' },
  ],
  [
    'moe-routing',
    {
      status: 'implemented',
      path: 'cli-adapters/composite-router.ts',
      hint: '5-stage composite routing selects among specialized CLI experts based on task features',
    },
  ],
  ['two-stage-routing', { status: 'implemented', path: 'cli-adapters/composite-router-stages.ts' }],
  [
    'capability-instruction-tuning',
    {
      status: 'partial',
      path: 'routing/stages/capability-match-stage.ts',
      hint: 'Static capability profiles, not instruction-tuned',
    },
  ],
  [
    'knn-routing',
    {
      status: 'implemented',
      path: 'routing/stages/knn-routing-stage.ts',
      hint: 'KnnRoutingStage: cosine similarity over keyword vectors, K-nearest experience patterns, weighted by success rate',
    },
  ],
  ['pilot-budget-routing', { status: 'implemented', path: 'cli-adapters/budget-router.ts' }],
  [
    'tolerance-routing',
    {
      status: 'implemented',
      path: 'cli-adapters/composite-router-helpers.ts',
      hint: 'TOPSIS_TOLERANCE_BAND_PERCENT (5%) identifies quality-equivalent candidates after TOPSIS ranking',
    },
  ],
  [
    'sater-routing',
    {
      status: 'implemented',
      path: 'routing/stages/quality-constraint-stage.ts',
      hint: 'QualityConstraintStage filters models by min quality (0.7), max cost, max latency before selection',
    },
  ],
  [
    'preference-trained-routing',
    { status: 'implemented', path: 'cli-adapters/preference-router.ts' },
  ],
  [
    'strmac-state-routing',
    {
      status: 'implemented',
      path: 'context/routing-memory.ts',
      hint: 'RoutingMemory maintains state across calls (profile, experience, action cache) feeding LinUCB + weather bonus stages',
    },
  ],
  [
    'cross-attention-routing',
    {
      status: 'implemented',
      path: 'routing/stages/capability-match-stage.ts',
      hint: 'AttentionMatrix maps task features to capability weights (configurable cross-attention)',
    },
  ],

  // Consensus techniques
  ['consensus-protocol', { status: 'implemented', path: 'consensus/engine.ts' }],
  ['majority-voting', { status: 'implemented', path: 'consensus/engine.ts' }],
  ['higher-order-voting', { status: 'implemented', path: 'consensus/higher-order-strategy.ts' }],
  [
    'anti-conformity-weighting',
    { status: 'implemented', path: 'consensus/higher-order-strategy.ts' },
  ],
  [
    'agreement-based-cascading',
    {
      status: 'implemented',
      path: 'consensus/engine.ts',
      hint: 'canCascadeEarly() closes proposals when outcome is mathematically determined',
    },
  ],
  [
    'incremental-quorum',
    {
      status: 'implemented',
      path: 'consensus/incremental-quorum.ts',
      hint: 'Ambiguity detection + voter expansion via VoterExpansionCallback (#1408)',
    },
  ],
  [
    'aegean-consensus',
    { status: 'partial', path: 'consensus/engine.ts', hint: 'Byzantine tolerance not implemented' },
  ],
  [
    'cp-wbft-consensus',
    {
      status: 'partial',
      path: 'consensus/engine.ts',
      hint: 'No weighted Byzantine fault tolerance',
    },
  ],

  // Memory techniques
  ['adaptive-memory', { status: 'implemented', path: 'memory/adaptive/' }],
  ['mirix-six-type-memory', { status: 'implemented', path: 'memory/typed/' }],
  [
    'mem0-memory-architecture',
    { status: 'partial', path: 'memory/', hint: 'Multi-backend memory but not mem0 pattern' },
  ],
  [
    'graph-based-memory',
    {
      status: 'partial',
      path: 'memory/belief/',
      hint: 'Belief triples are graph-like but not full graph DB',
    },
  ],
  ['experience-memory', { status: 'implemented', path: 'memory/session/' }],
  ['hindsight-belief-memory', { status: 'implemented', path: 'memory/belief/' }],
  [
    'profile-memory',
    {
      status: 'implemented',
      path: 'context/routing-memory.ts',
      hint: 'RoutingMemory stores model preferences per task type and feeds recommendations into composite router via PERSISTENCE_AWARE_FLAGS',
    },
  ],
  [
    'action-memory',
    {
      status: 'implemented',
      path: 'orchestration/outcomes/',
      hint: 'OutcomeStore records actions+results+context with query-by-category/CLI/time and cross-session persistence',
    },
  ],
  ['reflection-memory', { status: 'implemented', path: 'mcp/tools/orchestrate-reflection.ts' }],
  [
    'history-encoding',
    {
      status: 'partial',
      path: 'context/token-counter.ts',
      hint: 'Token counting exists but no learned history encoding',
    },
  ],

  // Orchestration techniques
  ['aflow-mcts-workflows', { status: 'implemented', path: 'workflows/aflow/mcts-tree.ts' }],
  [
    'dynamic-agent-selection',
    { status: 'implemented', path: 'orchestration/aorchestra/agent-planner.ts' },
  ],
  ['dynamic-subagent-creation', { status: 'implemented', path: 'mcp/tools/create-expert.ts' }],
  ['role-based-protocols', { status: 'implemented', path: 'agents/expert-roles.ts' }],
  [
    'rule-based-coordination',
    { status: 'implemented', path: 'orchestration/aorchestra/worker-dispatcher.ts' },
  ],
  [
    'temporal-graph-orchestration',
    {
      status: 'partial',
      path: 'orchestration/graph/',
      hint: 'Graph workflows exist but not temporal-aware',
    },
  ],
  [
    'model-based-coordination',
    {
      status: 'partial',
      path: 'orchestration/aorchestra/',
      hint: 'Worker dispatch but not model-based coordination theory',
    },
  ],
  [
    'trinity-roles',
    {
      status: 'partial',
      path: 'agents/experts/expert-config.ts',
      hint: `${String(Object.keys(BUILT_IN_EXPERTS).length)} expert roles, not trinity pattern`,
    },
  ],
  [
    'sew-self-evolving-workflows',
    {
      status: 'partial',
      path: 'workflows/aflow/',
      hint: 'AFlow framework but no self-evolution loop',
    },
  ],
  [
    'scaling-coordination-predictor',
    {
      status: 'partial',
      path: 'orchestration/aorchestra/agent-planner.ts',
      hint: 'Wave sizing but no scaling prediction',
    },
  ],

  // Learning techniques
  [
    'self-refine-loop',
    {
      status: 'implemented',
      path: 'mcp/tools/orchestrate-dispatch.ts',
    },
  ],
  [
    'recursive-improvement',
    {
      status: 'implemented',
      path: 'mcp/tools/orchestrate-dispatch.ts',
    },
  ],
  [
    'rl-orchestrator',
    {
      status: 'implemented',
      path: 'cli-adapters/linucb-bandit.ts',
      hint: 'LinUCB contextual bandit actively selects models via explore-exploit in routing pipeline',
    },
  ],
  ['reflexion-verbal-rl', { status: 'implemented', path: 'mcp/tools/orchestrate-reflection.ts' }],

  // Source-derived techniques (Wave 6 — from open-source project analysis)
  ['failure-lesson-injection', { status: 'implemented', path: 'orchestration/failure-lessons.ts' }],
  [
    'skill-relevance-matching',
    {
      status: 'implemented',
      path: 'agents/experts/skill-matcher.ts',
      hint: 'Matches task keywords to agent skill descriptions for optimal routing',
    },
  ],
  [
    'context-rot-prevention',
    {
      status: 'implemented',
      path: 'agents/context-pruner.ts',
      hint: 'Token-efficient context pruning prevents quality degradation in long sessions',
    },
  ],
  [
    'wave-based-parallel-execution',
    {
      status: 'implemented',
      path: 'orchestration/aorchestra/worker-dispatcher.ts',
      hint: 'AOrchestra worker dispatch with cross-wave context sharing',
    },
  ],
  [
    'write-time-deduplication',
    {
      status: 'implemented',
      path: 'mcp/tools/memory-write.ts',
      hint: 'Semantic dedup at write time prevents memory bloat',
    },
  ],
]);

// =============================================================================
// FEATURE GATE INVENTORY
// =============================================================================

/** Inventory of feature gates linked to research-aligned techniques. */
export const FEATURE_GATE_INVENTORY: readonly FeatureGate[] = [
  {
    envVar: 'NEXUS_V2_MODE',
    defaultValue: 'full',
    description: 'V2 pipeline mode (off/partial/full)',
    techniques: ['two-stage-routing', 'cascade-routing'],
  },
  {
    envVar: 'NEXUS_AORCHESTRA',
    defaultValue: 'true',
    description: 'AOrchestra dynamic agent planning',
    techniques: ['dynamic-agent-selection', 'model-based-coordination'],
  },
  {
    envVar: 'NEXUS_AORCHESTRA_DISPATCH',
    defaultValue: 'true',
    description: 'AOrchestra worker dispatch',
    techniques: ['rule-based-coordination', 'self-refine-loop'],
  },
  {
    envVar: 'NEXUS_PERSIST_LEARNING',
    defaultValue: 'true',
    description: 'Cross-session routing persistence',
    techniques: ['linucb-routing', 'preference-trained-routing', 'experience-memory'],
  },
  {
    envVar: 'NEXUS_REFLECTIVE_MEMORY',
    defaultValue: 'shadow',
    description: 'Reflective memory retrieval (shadow=default, true=full, false=off)',
    techniques: ['reflection-memory', 'adaptive-memory', 'reflexion-verbal-rl'],
  },
  {
    envVar: 'NEXUS_BILLING_MODE',
    defaultValue: 'plan',
    description: 'Cost mode (plan=strongest, api=cost-aware)',
    techniques: ['pilot-budget-routing', 'topsis-routing'],
  },
  {
    envVar: 'NEXUS_WORKER_MAX_CALLS',
    defaultValue: '6',
    description: 'Max model calls per orchestrate',
    techniques: ['self-refine-loop', 'recursive-improvement'],
  },
  { envVar: 'NEXUS_AUTH_ENABLED', defaultValue: 'true', description: 'Server authentication' },
  { envVar: 'NEXUS_EVENTBUS_ENABLED', defaultValue: 'true', description: 'EventBus A2A bridge' },
  {
    envVar: 'NEXUS_V2_POLICY_MODE',
    defaultValue: 'block',
    description: 'Policy enforcement (off/warn/block)',
  },
  { envVar: 'NEXUS_LOG_LEVEL', defaultValue: 'info', description: 'Logging verbosity' },
  {
    envVar: 'NEXUS_DISABLE_SESSIONS',
    defaultValue: 'false',
    description: 'Disable session tracking',
  },
  {
    envVar: 'NEXUS_DISABLE_METRICS',
    defaultValue: 'false',
    description: 'Disable metrics tracking',
  },
  {
    envVar: 'NEXUS_ALLOW_MOCK_ORCHESTRATION',
    defaultValue: 'false',
    description: 'Allow mock orchestration (test/CI)',
  },
  {
    envVar: 'NEXUS_MAX_CONCURRENT_EXPERTS',
    defaultValue: '6',
    description: 'Expert pool semaphore capacity',
  },
  {
    envVar: 'NEXUS_VOTE_TIMEOUT_MS',
    defaultValue: '60000',
    description: 'Consensus vote timeout override',
  },
  {
    envVar: 'NEXUS_EXPERT_TIMEOUT_MS',
    defaultValue: '120000',
    description: 'Expert handler timeout override',
  },
  {
    envVar: 'NEXUS_WORKER_TIMEOUT_MS',
    defaultValue: '60000',
    description: 'Worker subprocess timeout override',
  },
];

export async function readStatuses(): Promise<Result<TechniqueStatuses, SynthesisError>> {
  const techniques = await readTechniquesRegistry();
  if (!techniques.ok) {
    return {
      ok: false,
      error: { code: 'LOAD_ERROR', message: 'Failed to load technique registry' },
    };
  }
  const status = z
    .record(z.string(), z.object({ status: TechniqueStatusSchema }))
    .safeParse(techniques.value.techniques);
  if (!status.success) {
    return {
      ok: false,
      error: { code: 'LOAD_ERROR', message: 'Invalid technique status in registry' },
    };
  }
  return { ok: true, value: status.data };
}

export type TechniqueStatuses = Readonly<Record<string, { readonly status: TechniqueStatus }>>;
