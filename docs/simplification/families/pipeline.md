---
title: 'Family: Run a Multi-Stage Pipeline'
description: Intent records, feature matrix and a proposed outcome for the three pipeline executors and the V1 to V2 migration
diataxis: reference
audience: project
tier: 3
keywords: [simplification, consolidation, pipeline, v2, migration, intent]
related_files: [../CONSOLIDATION.md, ../INVENTORY.md, ../PLAN.md]
---

# Family: Run a Multi-Stage Pipeline

The first family traced under [CONSOLIDATION.md](../CONSOLIDATION.md). Read
from source, git history, and GitHub issue bodies and comments on 2026-12-31.
Nothing was run.

Paths are under `packages/nexus-agents/src`. Issue states are as the GitHub
API returned them, and dates are UTC.

## Summary

The repository has three pipeline executors from three pieces of work. None
was abandoned by accident. Each closed with a recorded decision to defer or to
limit its scope, and the deferred part was not picked up again.

| When       | Work                                                        | Issue      | What it aimed at                                                   | Where it is now                                                                                                                      |
| ---------- | ----------------------------------------------------------- | ---------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| 2026-02-08 | V2 "Pipeline OS": `PipelineRunner`, plugins, policy, events | #907, #919 | The execution path for every MCP tool, migrated one tool at a time | An instrumentation run started by `delegate_to_model` and `orchestrate`, with placeholder stages. The older code produces the answer |
| 2026-04-08 | Dev pipeline: `runDevPipeline`                              | #1684      | An end-to-end loop from research to ship, with quality gates       | Live behind `run_dev_pipeline`. Its own loop, with retries and a scratch workspace                                                   |
| 2026-04-10 | Unification: graph templates, `runGraphPipeline`            | #1733      | Shared stage primitives across pipelines. Not one executor         | Live behind `run_pipeline`. One pass, no retries. The dev pipeline kept its loop, by design                                          |

## Intent records

### V2 Pipeline OS

- **What was it for?** Epic #907, "V2 Rearchitecture — Pipeline OS with
  Plugins", and `docs/v2/10-migration-plan-v1-to-v2.md`. The plan has six
  phases and five principles, among them "Nothing is deleted until the
  replacement is proven", "One tool at a time" and "Tests prove equivalence".
  Phase 6 migrates tools in this order: `delegate_to_model`, `execute_expert`,
  `run_graph_workflow`, `orchestrate`, `execute_spec`, `consensus_vote`. Each
  gets a flag that picks the V1 or the V2 handler.
- **Did it get there?** In part. The runner, plan compiler, plugin registry,
  policy engine, event bus and artifact store exist under `pipeline/`, with
  flatter names than the plan gave them. The cutover did not happen:
  - `mcp/tools/delegate-to-model.ts:173` starts `executeDelegatePipeline` and
    does not wait for it; the result is logged. The function then continues
    with the older routing code, which builds the response.
  - `mcp/tools/orchestrate.ts:919` does the same with
    `executeOrchestratePipeline`. The header of `pipeline/v2-orchestrate.ts`
    calls the file an "instrumentation adapter" that "runs fire-and-forget
    alongside V1 orchestration".
  - No caller reads the result. No stage routes, calls a model or changes a
    tool's answer, in any policy mode.
  - Both tools compile the same one-stage `route` plan. All three core plugins
    are no-ops: `pipeline/core-plugins.ts:31` creates each "with a no-op
    execute handler", and line 100 labels one "SKELETON: no-op placeholder for
    execute stages (does not execute)".
  - In the default mode, a static reading says the orchestrate run stops at
    its policy check before the runner is built, so by default the runner
    executes for `delegate_to_model` only. This was not run.
- **Where did it stop, and why?** At the step from "V2 runs beside V1" to "V2
  replaces V1", by a recorded deferral. Issue #914, "Phase 6 — MCP Tool
  Migration (V1→V2 cutover)", was opened and closed on 2026-02-08. Its closing
  comment says sub-task 6-1 was delivered and that "sub-tasks 6-2/6-3 (opt-in
  flag, dual-path wiring) deferred — V2 primitives are complete and available
  for incremental adoption". No tracking issue is named for the deferred part.
  Issue #924 describes its own result as "fire-and-forget V2 instrumentation".
  Issue #925, "Phase F — PolicyEngine to BLOCK mode, retire V1 paths", was
  closed on 2026-02-09 with a comment that the phase was complete and the
  defaults flipped. It says nothing about the `@deprecated` tags or the V1
  retirement its body lists. The acceptance boxes in #914 and #925 are
  unchecked, including "V2 path produces equivalent results to V1".
- **What happened after?** `pipeline/v2-config.ts` defaults the mode to `full`
  and, since #7362 in October, says "The V2 pipeline is the default standard
  execution engine". For these two tools, what that default turns on is the
  instrumentation run. The same config also gates real worker dispatch in
  `orchestrate`, which is separate from the runner. No `@deprecated` tag is in
  `mcp/tools/orchestrate.ts` or `mcp/tools/delegate-to-model.ts`.
- **What does it do that nothing else does?** A plan compiled from a typed
  contract; a plugin registry; a decision store; evidence verification and
  worker readiness checks; a `retryFailed` option that has no production
  caller.
- **Who uses it now?** `new PipelineRunner()` appears in
  `pipeline/v2-delegate.ts` and `pipeline/v2-orchestrate.ts` and nowhere else
  outside tests. `AGENTS.md` names `PipelineRunner` the canonical entry for
  "Run a pipeline".

### Dev pipeline

- **What was it for?** Epic #1684, "Quality-Gated Development Pipeline —
  researcher→plan→vote→code→scan→QA→iterate". Its motivation: the capabilities
  existed one by one, with no end-to-end pipeline that chains them with quality
  gates. `pipeline/dev-pipeline.ts` was added on 2026-04-08.
- **Did it get there?** Yes, as its own loop. See the 0.2 sections of
  [INVENTORY.md](../INVENTORY.md) for the stage trace.
- **Where did it stop, and why?** It did not stop. It was built beside the V2
  runner, not on it. Issue #1733 noted that a day later: "V1 dev-pipeline
  bypasses V2 infrastructure (PipelineRunner, GraphBuilder, PolicyEngine,
  ArtifactStore)".
- **What happened after?** It gained a policy check before execution, an
  optional quality gate and a scratch workspace with a sandbox wrapper.
- **What does it do that nothing else does?** Re-plan on a rejected vote,
  re-vote without quorum, re-implement on a failed review; the quality gate;
  checkpoint and resume; a harness mode that stops after decomposition.
- **Who uses it now?** The `run_dev_pipeline` tool and the `dev-pipeline`
  strategy of `run`.

### Graph templates

- **What was it for?** Epic #1733, "Incremental Pipeline Unification via
  Shared Stage Primitives". Its problem statement: `dev-pipeline.ts` and
  `research-pipeline.ts` duplicated orchestration logic. The scope was bounded
  on purpose. A first proposal, a "Universal Pipeline", was rejected 0 to 6.
  The approved version passed 4 to 2 and limits its second phase to "interface
  conformance only, no internal logic rewrites".
- **Did it get there?** Yes, for the scope it set. Commit `3a0fa12534` added
  `pipeline-graph.ts`, `templates.ts`, `adaptive-orchestrator.ts` and
  `graph-pipeline-runner.ts` on 2026-04-10. The stages are shared: the graph
  wrappers reuse the stage functions the dev pipeline uses. The closing comment
  says all four phases were implemented and a vote approved closure.
- **Where did it stop, and why?** It finished its approved scope. Moving the
  dev pipeline's control flow onto the graph was outside that scope, and a
  comment at `pipeline/dev-pipeline.ts:666` says the dev pipeline "does not run
  through the graph PipelineRunner".
- **What happened after?** `run_pipeline` became the home of the templates.
  `research-pipeline.ts` was later removed. A `research` template existed and
  was retired in #3488; research tasks now use the general or dev template.
  The templates declare no custom edges, so a rejected vote ends the run.
- **What does it do that nothing else does?** Template selection by task
  classification; a stage list as data that runs real stages.
- **Who uses it now?** The `run_pipeline` tool and the `pipeline` and
  `research` strategies of `run`. It builds on `GraphBuilder` and
  `executeGraph` directly, not on `PipelineRunner`.

## Feature matrix

| Behavior                                | V2 runner                                          | Dev pipeline          | Graph templates       |
| --------------------------------------- | -------------------------------------------------- | --------------------- | --------------------- |
| Produces the tool's result              | no                                                 | yes                   | yes                   |
| Runs real stages                        | no, placeholders                                   | yes                   | yes                   |
| Runs on the graph executor              | yes                                                | no                    | yes                   |
| Stage list as data                      | yes, a plan                                        | no                    | yes, a template       |
| Retries: re-plan, re-vote, re-implement | no                                                 | yes                   | no                    |
| Checkpoint and resume; harness mode     | no                                                 | yes                   | no                    |
| Policy check at stage entry             | supported; no production plan declares a gate      | yes, warns by default | yes, warns by default |
| Policy check before execution           | in the orchestrate wrapper only, blocks by default | yes                   | no                    |
| Quality gate                            | no                                                 | optional              | no                    |
| Acceptance binding                      | no                                                 | yes                   | yes                   |
| Plugin registry                         | yes                                                | no                    | no                    |
| Named canonical in `AGENTS.md`          | yes                                                | no                    | no                    |

## Outcomes the evidence supports

The evidence does not force one outcome. Two fit it, and one does not.

**Finish on the graph path (proposed).** Make the graph executor behind
`run_pipeline` the one executing path and move the dev pipeline's unique rows
onto it, each with a test that fails when the behavior is missing: the
retries, checkpoint and resume, the check before execution and the quality
gate. Then decide what the V2
runner contributes: its policy, event and decision pieces are candidates to
attach to the graph path, and its placeholder stages and instrumentation runs
are candidates to retire once nothing reads their output. The owner has said
the retries can be built on the graph.

This reopens a question the project answered in April. The "Universal
Pipeline" was rejected 0 to 6, and #1733 left the dev loop alone on purpose.
Whether that rejection still binds is the owner's call.

On 2026-12-31 the owner asked whether the functionality of `run_dev_pipeline`
and `run_pipeline` can be combined. He said the point of the graph work was an
entry point that decides what needs doing and then does it, that the
orchestrator was created for that, and that he is open to ideas. That is a
question, not a choice between the outcomes here, and not a Gate C sign-off.

**Keep two.** The dev pipeline and the graph templates answer different
questions: a quality-gated development loop, and a single pass over a stage
list chosen by task type. Under this outcome each is documented as such, the
canonical-paths row is split, and only the V2 instrumentation is reconsidered.

**V2 runner as the survivor.** The weakest fit. It is named canonical, but it
runs no real stage today.

Under either of the first two, the canonical-paths row for "Run a pipeline" in
`AGENTS.md` needs correcting. That is a governor-path change: a `supermajority`
panel under `absolute_quorum`, a ledger record and owner ratification. It is
never auto-merged.

This is an architecture decision for Gate C, and the work is Phase 3.

## What finishing on the graph path takes

Added on 2027-01-01 from a second reading of the graph executor and the stage
wrappers. Nothing was run. It narrows the proposed outcome; it does not start
it.

**The engine can loop.** The graph builder has conditional edges
(`orchestration/graph/graph-builder.ts`, `addConditionalEdge`). Its cycle check
covers fixed edges only, and the executor keeps no set of visited nodes, so a
conditional edge may route back to an earlier node and that node runs again.
No existing test loops this way. The executor stops with an error at a step
limit (`maxSteps` in `orchestration/graph/graph-executor.ts`). The limit counts
node runs, and `run_pipeline` sets it to 20
(`pipeline/graph-pipeline-runner.ts`), which a dev run with its retries would
reach. A pipeline template may declare `edges`, fixed or conditional, and
`pipeline/pipeline-graph.ts` routes a conditional edge by a key in the run's
state. No built-in template in `pipeline/templates.ts` declares any, so each
compiles to a straight line.

**Why the templates stop where the dev pipeline retries.** The stage wrappers
report a rejection as a failed stage. The vote wrapper returns success only
when the plan is approved, and the QA wrapper only when every review passes
(`pipeline/stage-wrappers.ts`). A failed stage throws `StageFailureError` in
`pipeline/pipeline-graph.ts`, its output is kept as error evidence and not as
state, and routers run only after a node that succeeded. So there is nothing
for an edge to route on. This was chosen: the panel on #4362 voted 7 to 0 for
one failure channel through the executor, not a second one in graph state.

**What would have to change, in order.**

1. A rejected vote, a vote without quorum and a failed review become verdicts
   written to state, not stage failures. This reverses part of #4362 for
   these stages, so it needs its own decision. It needs more than a changed
   return value:
   - The vote wrapper must first tell a voter error and a vote without quorum
     from a rejection. Today all three read as rejected on the graph path,
     while the dev pipeline lets a voter error stop the run.
   - A stage writes one state key today. Routing needs a second, holding the
     name of the next node, and the feedback has to be written where the plan
     and implement stages read it. Today nothing writes the key the plan
     wrapper reads for vote feedback, and the implement wrapper does not read
     review feedback.
   - Only an approved vote or a passing review advances.
2. The dev template declares its edges: back to plan on a rejected vote, back
   to the vote on no quorum, back to implement on a failed review.
   - Each loop needs its own cap, kept as a counter in state that routes to a
     failing end. The graph's own per-edge limit does not do this: when it is
     reached the edge is skipped and the run ends as a success.
   - The step limit for the template has to be raised above 20 and stays the
     outer bound.
   - Retrying a failed review is not like for like. The dev pipeline retries
     each task on its own and drops a task whose implementation throws. The
     graph stages handle all tasks in one node.
3. Checkpoint and resume, harness mode, the quality gate, the policy check
   before execution and the rest of the dev pipeline's run setup move over,
   each with its tests.
4. `runDevPipeline` runs the template behind a switch and is compared with
   the current loop before the loop is retired.

**Parity is already testable.** The dev pipeline takes its stages as an
argument, and its behavior is pinned by tests that pass in fake stages: 80
tests and 5 tables in `pipeline/dev-pipeline.test.ts`, and more in six sibling
files. They cover plan revision on a rejected vote, the separate retry on no
quorum, the caps, review iteration, the task-status results, dry run, harness
mode, the quality gate modes, the policy gate, cancellation and checkpoint
resume. Because they call `runDevPipeline`, the switch in step 4 lets the same
suite run against the graph-backed path.

All steps wait on Gate C and are Phase 3. Step 1 also needs a `supermajority`
panel, because it changes what a failed stage means for the three templates
that have a vote or a review: dev, greenfield and general.

## What is missing for the decision

- Whether the April rejection of a single pipeline still stands.
- Parity at runtime between `run_pipeline` and `run_dev_pipeline` on the same
  task. Nothing here was run.
- Who reads the events, metrics and decision records the V2 instrumentation
  writes.
- The step executor behind `run_workflow`, which the method page lists in this
  family.

## Not checked

- Workspace handling. It was not compared on this page.
- The other four tools on the Phase 6 list. No V2 path was found for them by a
  search of `mcp/tools` by name.
- `docs/archive/design-v2`, and the ADRs under `docs/v2/adrs`.
- The body of `pipeline/plugin-registry.ts`, and the internals of
  `execute_spec` and `run_graph_workflow`.
- The default policy behavior of the orchestrate instrumentation, which is
  derived from reading and was not run.
