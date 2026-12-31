---
title: Simplification Inventory
description: Phase 0 baseline for the simplification plan — size, execution engines, candidate dead code, doc drift and a first-run trial, with what was and was not measured
diataxis: reference
audience: project
tier: 3
keywords: [simplification, inventory, baseline, engines, knip, first-run]
related_files: [PLAN.md, STATE.md]
---

# Simplification Inventory

First pass of Phase 0 of [PLAN.md](./PLAN.md), measured at `91d51dc`
(`nexus-agents` 15.5.0) on 2026-12-30. It was produced from a cloud checkout
with no model credentials, so it covers static measurements only.

## Coverage

| Item | Status      | Note                                                          |
| ---- | ----------- | ------------------------------------------------------------- |
| 0.1  | done        | Baseline metrics below.                                       |
| 0.2  | first pass  | From import edges only. No runtime tracing.                   |
| 0.3  | leads only  | `knip` counts. No item was traced to prove it is unreachable. |
| 0.4  | not started | Needs the OutcomeStore and traces on the owner's machine.     |
| 0.5  | partial     | Four top-level documents checked, not the whole tree.         |
| 0.6  | partial     | No clean container, no credentials, Node 22 instead of 24.    |
| 0.7  | not started | Epic and child issues not filed.                              |

## 0.1 Baseline metrics

Non-test TypeScript under each package's `src`, excluding `*.test.ts` and
`*.d.ts`.

| Package         | Source lines | Source files | Test files | Test lines |
| --------------- | ------------ | ------------ | ---------- | ---------- |
| `nexus-agents`  | 398,025      | 1,725        | 1,683      | 545,994    |
| `nexus-council` | 4,242        | 20           | 2          | 325        |
| `nexus-memory`  | 1,760        | 10           | 6          | 1,544      |

Largest modules in `nexus-agents`, by source lines: `mcp` 69,681; `agents`
56,065; `cli` 54,026; `cli-adapters` 29,709; `pipeline` 19,259;
`orchestration` 16,565; `context` 15,862; `workflows` 12,222.

| Measure                                       | Value        |
| --------------------------------------------- | ------------ |
| MCP tools (README and `CLAUDE.md`)            | 47           |
| Routable strategies (`strategy-manifests`)    | 8            |
| Workflow templates (`workflows/templates`)    | 11           |
| Expert definitions (`agents/`)                | 12           |
| Skills (`skills/index.yaml`, per `CLAUDE.md`) | 34           |
| `api-surface.txt` lines                       | 10,924       |
| Source files with a `max-lines` override      | 28           |
| CI wall time, last five green runs on `main`  | 10 to 16 min |
| Published npm versions                        | 1,032        |
| Published major versions                      | 13 (2 to 15) |
| Unpacked size of 15.5.0                       | 83 MB        |

Not measured: test wall time, test count by case, coverage.

## 0.2 Execution engines

An earlier outside read of this repository counted six separate engines. The
import graph says that is too many. Three of the six already run on the graph
executor.

| Strategy tool        | Code                        | Runs on                              |
| -------------------- | --------------------------- | ------------------------------------ |
| `run_graph_workflow` | `orchestration/graph`       | graph executor                       |
| `run_pipeline`       | `pipeline/pipeline-runner`  | graph executor, via `pipeline-graph` |
| `execute_spec`       | `orchestration/spec-*`      | graph executor                       |
| `run_workflow`       | `workflows/` (12,222 lines) | its own step executor                |
| `run_dev_pipeline`   | `pipeline/dev-pipeline`     | its own stage orchestrator           |
| `orchestrate`        | `orchestration/aorchestra`  | its own wave dispatcher              |

So the consolidation question is narrower than the plan assumed: three
execution loops sit outside the graph executor, and `run_dev_pipeline` is the
one the rest of the system leans on most. It is imported by seven MCP tool
files; `pipeline-runner` by one.

Other observations, all from import edges:

- `pipeline/graph-pipeline-runner` has one importer besides the barrel,
  `pipeline/adaptive-orchestrator`.
- `orchestration/qa-loop` is used only by `dev-pipeline`, though its header
  describes it as reusable across three callers.
- `agents/coordination` (scaling predictor, capability estimator) has no
  importer outside its own directory and the `agents` barrels.

Not done: listing downstream consumers in the `nexus-eval-*` and toolkit
repositories.

## 0.3 Candidate dead code

`pnpm exec knip` with the repository configuration reports:

| Kind           | Count |
| -------------- | ----- |
| Unused files   | 8     |
| Unused exports | 2,227 |
| Unused types   | 1,720 |
| Duplicates     | 7     |

The eight files are the ones `check-orphans` already allowlists. Unused exports
and types by module: `agents` 1,009; `mcp` 383; `config` 328; `context` 317;
`workflows` 235; `cli-adapters` 210; `cli` 195; `orchestration` 185.

These are leads, not findings. An export `knip` calls unused may be public API,
may be used inside its own file, or may be reached dynamically. None was traced.
The `agents` total is the place to start, and `agents/coordination` above is a
concrete first case.

A text search for phrases such as "not on the live path" and "never invoked"
finds nine lines across `ARCHITECTURE.md`, `README.md`, `CLAUDE.md` and
`docs/architecture/`. They were counted, not reviewed.

## 0.5 Doc drift

| Document                    | States                                      | Actual                |
| --------------------------- | ------------------------------------------- | --------------------- |
| `ARCHITECTURE.md`           | Version 2.137.0, updated 2026-06-21         | 15.5.0                |
| `ARCHITECTURE.md`           | Roadmap rows for v2.0.1, v2.3.0, v3.0.0     | Thirteen majors later |
| `docs/ALIGNMENT_ROADMAP.md` | Current version v2.92.3, updated 2026-05-31 | 15.5.0                |
| `docs/README.md`            | Last updated 2026-06-17                     | Index edited since    |

`ARCHITECTURE.md` describes the module tree as a single consolidated package.
There are three packages.

## 0.6 First-run trial

Run on Node 22.24.0 with npm 10.9.9, no credentials, not a clean container.

- `npm install -g nexus-agents` completed in about 12 seconds and installed
  **8.134.0**, published 2026-10-05, not 15.5.0. Version 15.5.0 declares
  `node >=24`; 8.134.0 declares `node >=22.5.0`. npm chose the newest version
  the engine allowed and printed no warning in the output captured.
- `nexus-agents doctor` on that install reported the Node version as passing.
- `nexus-agents --version` printed a JSON log line before the version string.

A newcomer on Node 22 therefore gets a release seven majors old without being
told. This needs repeating in a clean container on Node 24 with one credential
before any conclusion about the current first-run path.

## Questions for Gate A

1. Is `run_dev_pipeline` the engine to keep, or the one to port onto the graph
   executor? The import graph suggests it is the centre of gravity.
2. Thirteen major versions in about six months is hard for outside users to
   follow. Should stability of the public surface be a stated goal?
3. Which of the 47 tools does the owner use weekly? Item 0.4 answers this from
   data.
