---
title: Ablation Preparation
description: What exists for the Phase 1 ablation, what each arm still needs, and how to size its cost before a budget is set
diataxis: reference
audience: project
tier: 3
keywords: [simplification, ablation, harness, swe-bench, pipeline, budget]
related_files: [PLAN.md, STATE.md, INVENTORY.md]
---

# Ablation Preparation

This page prepares Phase 1 item 1.1 of [PLAN.md](./PLAN.md). The plan says to
check first what the existing stage-skip and pipeline-eval code already covers.
Everything here was read from source. Nothing was run and no model was called.

Paths are under `packages/nexus-agents/src` unless they name another
repository. The two benchmark repositories were read from public clones made
on 2026-12-31.

## What exists

| Thing                                           | What it is                                                                                                  | Use for the ablation                                                                         |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `pipeline/pipeline-eval*.test.ts` (three files) | Unit tests of classification, the stage registry, vote cascade logic and template routing                   | None directly. They call no model and score no task                                          |
| A stage-skip option                             | Not found. A search for skip-stage and ablation option names in source that is not a test found none        | Not needed; see the next row                                                                 |
| `runDevPipeline(task, stages, options)`         | The legacy dev pipeline takes its stages as an argument                                                     | A harness can pass its own stages                                                            |
| `createAgentStages(config)`                     | Builds the real stages                                                                                      | A harness can build the real set and replace one member with a stub                          |
| `maxVoteIterations`, `maxQaIterations`          | Options on `runDevPipeline`; both default to 3 (`pipeline/dev-pipeline.ts:433`)                             | Caps the retry loops per arm                                                                 |
| `PIPELINE_TEMPLATES`                            | Four built-in stage lists for `run_pipeline`; no register function is exported from `pipeline/templates.ts` | A custom stage list on the graph path needs a runner built by the harness, not a tool option |
| `BenchmarkAdapter`, `runBenchmark`              | The benchmark contract the `nexus-eval-*` repositories implement                                            | The harness implements it                                                                    |

`runDevPipeline`, `createAgentStages`, `DevPipelineStages`, `BenchmarkAdapter`
and `runBenchmark` are all in `api-surface.txt`. So stage skipping on the
legacy path needs no change to this repository: it is a stub passed by the
caller.

## What the existing benchmark repository does

`nexus-eval-swebench` 0.2.2 is a 147-line adapter. Its own header says it runs
no agent loop, clones no workspace and runs no Docker evaluation. It counts an
instance as passed when the model returned a patch that is not empty
(`src/adapter.ts:98`). Its peer dependency is `nexus-agents >=2.33.1`, and its
lock file resolves 2.178.1 (see the downstream section of
[INVENTORY.md](./INVENTORY.md)).

That matches the plan's description. It cannot measure resolution as it stands.

## What has to be built, and where

The harness belongs in a `nexus-eval-*` repository under the harness-extraction
rule, not in this tree. In order:

1. Move the repository to the current `nexus-agents` major. The stage
   injection API above is read from 15.5.0; whether 2.178.1 has it was not
   checked.
2. Per instance: check out the target repository at its base commit, and run
   `runDevPipeline` with the workspace bound there.
3. Collect the resulting diff as the prediction and write the predictions file.
4. Run the upstream SWE-bench Docker evaluation on that file and read the
   resolved instance ids. This is the score; a patch that is not empty is not.
5. Record, per instance and arm: resolved or not, model calls made, tokens
   reported by the adapters, and which stages ran.

The legacy path binds a scratch checkout through `withWorkspace`
(`pipeline/dev-pipeline-workspace.ts`). What that needs on the host, and
whether it works inside the evaluation containers, was not checked.

## What each arm needs

The arms are the ones in plan item 1.3.

| Arm                      | How to build it                                                              | Missing today                                                                                   |
| ------------------------ | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Full pipeline            | Real stages from `createAgentStages`                                         | The harness steps above                                                                         |
| Minus research           | Replace `research` with a stub that returns an empty context                 | The stub; confirm the plan stage accepts an empty context                                       |
| Minus plan vote          | Replace `vote` with a stub that approves                                     | The stub. Record that the consensus-to-execute policy check then sees a stub approval           |
| Minus PM decompose       | Replace `decompose` with a stub that returns one task holding the whole plan | The stub                                                                                        |
| Minus QA review          | Replace `qaReview` with a stub that passes                                   | The stub                                                                                        |
| Single-shot worker       | One model call, no pipeline                                                  | Exists in the current adapter's invoker; needs the same workspace and scoring as the other arms |
| Worker plus one verifier | One worker call, one review call, one retry at most                          | New, small: two calls and a loop bound                                                          |

Plan item 1.4 stays as written: the security scan is measured separately and is
never skipped in an arm that is reported as a shipping configuration. The scan
stage is a local check and makes no model call
(`pipeline/agent-executor-stages.ts:455`).

## How to size the cost

No dollar figure is given here. The owner sets the ceiling, and a figure
invented without a run would not be a measurement. The cost can be sized in
units that a first small run will fill in.

Model calls in one pass of the full pipeline, read from the stage builders:

| Stage         | Calls per pass                                    | Source                                           |
| ------------- | ------------------------------------------------- | ------------------------------------------------ |
| Research      | Research tool calls; model calls not counted here | `agent-executor-stages.ts:107`                   |
| Plan          | 1                                                 | `:188`                                           |
| Vote          | One per voter on the panel                        | `agent-executor.ts:115`, through the voting path |
| Decompose     | 1                                                 | `:229`                                           |
| Implement     | 1 per task                                        | `:267`                                           |
| QA review     | Not counted here                                  | `agent-executor.ts`                              |
| Security scan | 0                                                 | `:455`                                           |

With a panel of `V` voters and a plan that decomposes into `T` tasks, one pass
is at least `2 + V + T` model calls, before research and QA review. The retry
loops multiply parts of that: up to 3 plan and vote rounds, and up to 3
implement and review rounds, at the defaults.

So for `N` instances the full arm is bounded below by `N × (2 + V + T)` calls
and above by roughly three times that plus research and review. The single-shot
arm is `N` calls. The other arms fall between.

A way to turn this into dollars without guessing:

1. Run the full arm and the single-shot arm on 3 instances. Record the calls
   and tokens actually used.
2. Multiply by the planned `N` and by the number of arms.
3. Set the ceiling from that, with the plan's rule to stop at 80%.

Step 1 spends money, so it also waits for a ceiling. A small one is enough for
it.

## Task set

The plan asks for a fixed task set and seeds (item 1.2). A proposal, for the
owner to change:

- One fixed list of instance ids from SWE-bench Verified, committed in the
  harness repository, the same for every arm.
- Start with a pilot of 3 instances for sizing, then a set of about 30.
- 30 is enough to see a large difference between arms and not a small one. The
  write-up in item 1.5 has to state the sample size and the uncertainty either
  way.

## Not checked

- Whether the stage injection API exists in the 2.x line the benchmark
  repositories resolve today.
- How many model calls the research and QA review stages make.
- The default panel size on the dev pipeline's vote stage.
- What the scratch checkout needs on the host, and whether the pipeline runs
  inside the SWE-bench containers or beside them.
- Whether a custom stage list can be passed to the graph runner by a caller.
  The graph path is not needed for the arms above.

## Decisions for the owner

1. The dollar ceiling for Phase 1, or a small ceiling for the 3-instance
   sizing run first.
2. Who builds the harness. It lives in another repository.
3. The task set: SWE-bench Verified, and the pilot and full sizes above.
4. Which panel size the vote arm uses.
