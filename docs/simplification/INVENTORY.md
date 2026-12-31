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

| Item | Status      | Note                                                                                                                                                                                                                                        |
| ---- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0.1  | done        | Baseline metrics below. Test count: 38,003 tests in 1,665 files (CI log, 2026-12-31).                                                                                                                                                       |
| 0.2  | mostly done | Import edges; the `orchestrate`, `run`, dev pipeline and graph pipeline paths read; downstream consumers in the organization. One difference between the pipeline paths was reported to the owner privately. Nothing was traced at runtime. |
| 0.3  | mostly done | `knip` counts, one lead traced, six more directories found by import resolution, and a sample of 20 unused exports classified. The unused exported types are not sampled.                                                                   |
| 0.4  | partial     | Eight days of records from four of twelve local stores. No strategy-run data.                                                                                                                                                               |
| 0.5  | mostly done | Pattern pass over the docs tree for versions, counts, stamps and four removed features; a review found misses. The four security documents are read in full against the code. Other prose is not covered.                                   |
| 0.6  | partial     | Two trials without credentials, on Node 22 and on Node 24. Not a container; no trial with a credential, so nothing past server start was exercised.                                                                                         |
| 0.7  | drafted     | Epic and child issue text is in [TRACKING_DRAFT.md](./TRACKING_DRAFT.md). Nothing is filed; filing waits for the owner.                                                                                                                     |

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
`orchestration` 16,565; `context` 15,862; `testing` 15,652; `config` 14,310;
`adapters` 13,060; `workflows` 12,222.

| Measure                                             | Value                                   |
| --------------------------------------------------- | --------------------------------------- |
| MCP tools (README and `CLAUDE.md`)                  | 47                                      |
| Routable strategies (`strategy-manifests`)          | 8                                       |
| Workflow templates (`workflows/templates`)          | 11                                      |
| Expert definitions (`agents/`)                      | 12                                      |
| Skills (`skills/index.yaml`, per `CLAUDE.md`)       | 34                                      |
| `api-surface.txt` lines                             | 10,924                                  |
| Source files with a file-level `max-lines` override | 28                                      |
| CI wall time, last five green runs on `main`        | 10 to 16 min                            |
| Published npm versions                              | 1,032                                   |
| Major versions published to npm                     | 13 (2 to 15; no 13.x release is on npm) |
| Unpacked size of 15.5.0                             | 83 MB                                   |

Not measured here: coverage. Test count and wall time are in
[CI_SPEEDUP.md](./CI_SPEEDUP.md).

## 0.2 Execution engines

An earlier outside read of this repository counted six separate engines. The
import graph says that is too many. Three of the six already run on the graph
executor.

| Tool                 | Code                                                               | Runs on                                                                  |
| -------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| `run_graph_workflow` | `orchestration/graph`                                              | graph executor                                                           |
| `run_pipeline`       | `pipeline/adaptive-orchestrator`, `pipeline/graph-pipeline-runner` | graph executor, via `pipeline-graph`                                     |
| `execute_spec`       | `orchestration/spec-*`                                             | graph executor                                                           |
| `run_workflow`       | `workflows/` (12,222 lines)                                        | its own step executor                                                    |
| `run_dev_pipeline`   | `pipeline/dev-pipeline`                                            | its own stage orchestrator                                               |
| `orchestrate`        | `orchestration/aorchestra`                                         | its own wave dispatcher, plus a flag-gated path through `PipelineRunner` |

So the consolidation question is narrower than the plan assumed: three
execution loops sit outside the graph executor.

Import counts do not show which engine matters most. Seven MCP tool files
import from `dev-pipeline`, but six of them import only types; one,
`dev-pipeline-tool.ts`, calls `runDevPipeline`. `PipelineRunner` is
instantiated only in `pipeline/v2-delegate.ts` and `pipeline/v2-orchestrate.ts`.
`run_workflow` is not the entry point of any of the eight strategy manifests.
Which engine carries the real load is a question for the usage data in 0.4.

Other observations, all from import edges:

- `pipeline/graph-pipeline-runner` has one importer besides the barrel,
  `pipeline/adaptive-orchestrator`, which is the `run_pipeline` path.
- `orchestration/qa-loop` is used only by `dev-pipeline`, though its header
  describes it as reusable across three callers.
- `agents/coordination` (scaling predictor, capability estimator) has no
  importer outside its own directory and the `agents` barrels.

Not done: listing downstream consumers in the `nexus-eval-*` and toolkit
repositories.

### In `orchestrate`, the routed pattern does not choose the executor

Traced on 2026-12-31 at `ba19b02`, by reading the code. Nothing was run.

The workflow router's type has six patterns: `sequential`, `wave`, `graph`,
`consensus`, `aflow` and `puppeteer` (`orchestration/workflow-router-types.ts:18`).
The `orchestrate` tool calls the router with the task description only
(`mcp/tools/orchestrate.ts:477`). From that call:

- **Four patterns are reachable:** `sequential`, `wave`, `graph` and
  `consensus`. `aflow` needs an `isNovel` signal
  (`orchestration/workflow-router.ts:299`) that only the `run` tool sets
  (`mcp/tools/run-tool.ts:211`). `puppeteer` is returned only when a caller
  forces it (`workflow-router.ts:245`), and no non-test source does.
- **All four reach one executor.** `mapPatternToOrchestratorType`
  (`mcp/tools/orchestrate-types.ts:204`) sends `puppeteer` to the puppeteer
  executor and everything else to the generic orchestrator. The call that runs
  the task passes `{ type: 'task', task }` and an empty context
  (`orchestrate.ts:724`, `:773`), so the pattern does not reach the executor.
  It reaches logs, the tool's output and an outcome record.
- **A simple task runs nothing.** When the analysis says `simple`, the tool
  returns a canned analysis without calling an executor (`orchestrate.ts:606`).
- **The outcome record is not used.** The router's own header says `route()`
  never reads recorded outcomes (`workflow-router.ts:55`), and `orchestrate`
  builds a new router on each call, so the per-pattern record is discarded.

So in this tool the pattern is a label on the output. That is a
simplification lead: four names, one path.

Not checked: the dev pipeline and the generic orchestrator's internals.

### `run` executes four of the eight strategies

Traced on 2026-12-31 at `9604a40` by reading the code, plus a probe that
called the strategy selector directly. `run` itself was not executed.

`run` selects one of eight strategies and, with `execute: true`, dispatches it.
Executors are wired for four (`mcp/tools/run-tool-executors.ts:78`), and only
those four declare an execute envelope
(`orchestration/strategy-manifest-registry.ts:96`, `:124`, `:184`, `:228`):

| Strategy         | With `execute: true`           |
| ---------------- | ------------------------------ |
| `dev-pipeline`   | Runs                           |
| `pipeline`       | Runs                           |
| `research`       | Runs                           |
| `consensus`      | Runs                           |
| `orchestrate`    | Refused before anything starts |
| `graph-workflow` | Refused before anything starts |
| `spec`           | Refused before anything starts |
| `single-shot`    | Refused before anything starts |

`run` asks the selector for an execute envelope (`mcp/tools/run-tool.ts:216`),
so the other four are refused inside the selector with
`ExecuteEnvelopeRefusalError` (`orchestration/meta-orchestrator.ts:368`). The
probe reproduced the refusal for `graph-workflow`. No selection or outcome
record names the refused strategy; the security review found only a generic
tool-invocation audit event and, on the async path, the stored job failure.

This refusal is the ADR-0017 execute-envelope precondition, a deliberate
fail-closed authority control. Wiring an executor or declaring an envelope is
an authority change that needs review, not a cleanup. Without `execute`, `run` returns the decision and the name of the
tool to call.

The executors file gives the reasons at lines 24 to 37. The tool's own
description (`run-tool.ts:555`) and `README.md:361` name the four that run.
`CLAUDE.md:202`, `AGENTS.md:184` and `docs/ENTRYPOINTS.md:522` do not; the
first two say `run` selects a strategy "and, with `execute: true`, runs it".

### The reasoning on a `run` result names a pattern that did not choose what ran

The selector builds its reasoning from the strategy and from the workflow
router's reasoning for the pattern (`orchestration/meta-orchestrator-routing.ts:41`).
Strategy rules rank pipeline type above pattern: `research` has priority 90
(`strategy-manifest-registry.ts:237`) and the pattern rule for `wave`, `aflow`
and `puppeteer` has 50 (`:166`). So a goal classified as research runs the
research pipeline whatever the pattern is, and the pattern's reasoning is
still attached.

The probe showed this for a research goal: strategy `research`, pattern
`graph`, reasoning "pipeline template "research" → research (manifest
research; No specific rule matched — using Graph DAG as the most general
pattern)". The response carries that reasoning with `executed: true`
(`run-tool.ts:423`).

The QA review reported a stronger case from its own probe: with the `isNovel`
hint and a research goal of complex difficulty, the result was strategy
`research`, pattern `aflow`, with the reasoning "Novel complex task — AFlow
MCTS explores solution space". Three attempts here did not reproduce it; they
returned pattern `graph`. `aflow` needs complex or expert difficulty, no
urgency, and no earlier rule matching (`orchestration/workflow-router.ts:99`,
`:299`). If the reviewer's case stands, a `run` result can say AFlow explored
the solution space when the research pipeline ran. The AFlow module has no
importer outside its re-export file, so AFlow itself runs from no entry point.

What is established: the pattern reasoning on a `run` result does not
describe what executed, in at least the research case. The security review
found the reasoning stored in one durable place, the async job result, and
not in the selection record, the outcome store or the hash-chained audit log.

Not checked: `run` end to end; a caller that imports AFlow from the package
root, where it is re-exported; the CLI's own commands.

### The dev pipeline runs its own loop, beside a graph version of the same stages

Traced on 2026-12-31 at `aaf1379`, by reading the code. Nothing was run.

`run_dev_pipeline` is a sequence of calls in `pipeline/dev-pipeline.ts`
(`runDevPipelineInner`, line 634). It does not use the graph executor. A
comment in the file says so: "The legacy dev-pipeline does not run through
the graph PipelineRunner, so the #3177 graph gates never fire here" (lines
665 to 666).

| Stage        | What runs                                                                              |
| ------------ | -------------------------------------------------------------------------------------- |
| Research     | Discovery and gap analysis from the research tools, plus memory context; no model call |
| Plan         | One expert call, role `architecture`                                                   |
| Vote         | The consensus engine, through its own adapters; default strategy `higher_order`        |
| Decompose    | One expert call, role `pm`                                                             |
| Implement    | An expert call, role `code`, per task; four tasks in parallel                          |
| QA review    | An expert call, role `qa`, in a per-task loop with implementation                      |
| Quality gate | Type checking, lint and tests; optional, off by default                                |
| Security     | A local scan and a dependency check; no model call                                     |

The stages are built by `createAgentStages` (`pipeline/agent-executor.ts:156`,
`:190`). The file's header also names a SHIP stage; no code corresponds to it.

- **`run_pipeline` runs the same stage list on the graph executor.** Its
  `dev`, `general` and `greenfield` templates are research, plan, vote,
  decompose, implement, qa, security (`pipeline/templates.ts:20`, `:74`), and
  the tool builds them from the same `createAgentStages`
  (`mcp/tools/pipeline-tool.ts:299`). So the seven stages exist once and are
  sequenced twice: by this loop, and by the graph runner.
- **Three loops.** A rejected vote returns to the plan, up to three times. A
  vote without quorum is retried on the same plan, up to twice per round. A
  failed QA review returns to implementation, up to three times per task. The
  two caps of three are options, 1 to 5 through the tool (`dev-pipeline.ts:433`).
- **Two early exits.** A dry run stops after the vote (`:653`). Harness mode
  stops after decomposition and returns the tasks for the caller to implement
  (`:681`).
- **Policy checks.** Each stage entry runs a stage policy check
  (`agent-executor.ts:76`), and a further check sits between the vote and
  decomposition. Both run in warn mode by default: violations are recorded
  and nothing is stopped unless `NEXUS_POLICY_GATE_MODE=block`. The graph
  gates do not apply.
- **The local quality gate is off by default** at the library and at the tool
  (`dev-pipeline.ts:691`). When asked for, it is refused for untrusted content
  without an isolated workspace; the security scan is then skipped too and
  the run ends blocked after implementation.
- **The security stage fails closed.** With no scanner installed, or with
  incomplete coverage, the scan reports a skip, and only a pass counts as
  passed (`pipeline/security-gate.ts:101`).
- **Implementation edits files in a scratch checkout.** The implement stage
  may edit files and may not run commands, fetch, or call MCP tools.

This bears on the first Gate A question, and changes it. It is an observation
for that gate, not a finding that the legacy loop is redundant, and nothing
here authorizes removing either path. The loop carries its own policy check,
the quality-gate refusal and the scratch workspace; whether `run_pipeline`
has equivalents is untraced.

The choice is not
whether to port seven stages onto the graph executor, because a graph version
of the same stage list already ships as `run_pipeline`. The open question is
what the legacy loop does that the graph version does not. The three loops
above are the likely answer, and whether `run_pipeline` has equivalents was
not traced.

Not checked: whether `run_pipeline` loops on a rejected vote or a failed
review, what the expert calls send, the vote engine's internals, and how
checkpoints and resume change the flow.

### What the legacy loop does that the graph version does not

Compared on 2026-12-31 at `8de610b`, by reading the code. Nothing was run.

| Behavior                    | Legacy `run_dev_pipeline`                        | `run_pipeline` graph templates                          |
| --------------------------- | ------------------------------------------------ | ------------------------------------------------------- |
| Stage order                 | Fixed in code                                    | Linear edges from the template's stage list             |
| Rejected vote               | Returns to the plan, up to three times           | The vote stage fails and the run stops                  |
| Vote without quorum         | Retried on the same plan, up to twice            | Reported as a rejection with no feedback; the run stops |
| Failed QA review            | Returns to implementation, up to three times     | The stage fails, so the security stage does not run     |
| Optional local quality gate | Present, off by default                          | No such stage                                           |
| Policy checks               | Stage entry, plus one between vote and decompose | Stage entry only                                        |

- **The graph can express loops and the shipped templates do not use them.**
  A template may declare custom edges "for feedback loops"
  (`pipeline/pipeline-graph.ts:77`); with none, the stages are wired in a line
  (`:228`). No template in `pipeline/templates.ts` declares edges, and
  templates come only from that file.
- **A failed stage stops the graph run.** The stage wrapper throws when a
  stage reports failure (`pipeline-graph.ts:193`), and a rejected vote is
  reported as failure (`pipeline/stage-wrappers.ts:154`). Nothing retries it:
  not the consensus gate, the vote stage, the executor or the adaptive
  orchestrator.
- **Re-planning on the graph is half wired.** The plan stage reads vote
  feedback from state (`stage-wrappers.ts:104`) and nothing writes it. A
  comment beside the vote stage still says iterate-on-rejection is unchanged.
- **Implementation and review each run once.** The graph stages call
  `implement` for every task, then `qaReview` for every task
  (`stage-wrappers.ts:191`, `:217`). The per-task retry loop is called only
  from the legacy pipeline.
- **The graph runner's policy gates do not apply to `run_pipeline`.** Those
  gates live in `PipelineRunner`, which `run_pipeline` does not use. It
  compiles the template with `compilePipelineGraph`, which has no policy code.
- **`runIterativeConsensus` has no caller in this repository.** It is
  exported (`pipeline/index.ts:274`) and its own comment says the dev pipeline
  does not call it.

So the two are not duplicates. The legacy loop retries: it re-plans, re-votes
and re-implements. The graph version takes one pass and stops on the first
failed stage.

Moving the retries onto the graph is more than adding edges. A failed node
gets no successors and its output is not merged into state, so the stages
would have to report a rejection as a routable result, and something would
have to write the feedback the plan stage already reads. The first Gate A
question is whether to do that work or keep the legacy loop for the retries.

A difference in workspace handling between the two paths was reported to the
owner privately and is not described here.

Not checked: what the adaptive orchestrator adds around the graph run, and
any behavior at runtime.

### Downstream consumers inside the organization

Checked on 2026-12-31. Seventeen public repositories in the `nexus-substrate`
organization were cloned at their default branch and searched for a dependency
on `nexus-agents`, `nexus-council` or `nexus-memory`, for imports from them,
and for calls to the CLI. Nothing in them was run.

| Finding                            | Value                                             |
| ---------------------------------- | ------------------------------------------------- |
| Repositories that import a package | 7, all `nexus-eval-*`                             |
| Package imported                   | `nexus-agents` only, always from the package root |
| Distinct names imported            | 14                                                |
| Exported symbols here              | 2,538, from the header of `api-surface.txt`       |
| Their development dependency       | `^2.33.1`, `^2.72.1` or `^2.79.0`                 |
| Their peer dependency              | `>=` the same versions                            |
| Version in all seven lock files    | 2.178.1                                           |
| Version here                       | 15.5.0                                            |
| Repositories that call the CLI     | None                                              |

The fourteen names are `runBenchmark`, `createOpenAIAdapter`,
`createAgenticAdapter`, `ok`, `err`, and the types `IModelAdapter`, `Result`,
`ContentBlock`, `BenchmarkAdapter`, `BenchmarkRunContext`,
`BenchmarkRunSummary`, `AgentRunResult`, `AgenticToolCall` and
`AgenticToolResult`. All fourteen are still exported.

The seven are `nexus-eval-template`, `nexus-eval-swebench`,
`nexus-eval-swebench-pro`, `nexus-eval-aider-polyglot`, `nexus-eval-atbench`,
`nexus-eval-livecodebench` and `nexus-eval-tau-bench`. A caret range on major
version 2 does not admit later majors, and every lock file resolves 2.178.1,
so these repositories build against a release thirteen majors behind. Their
peer range admits 15, and nothing in them tests it.

Nothing found tests the current release against these consumers. The weekly
Ecosystem Smoke workflow installs each target from the target's own lock
file, so for these repositories it would exercise 2.178.1. Fixes shipped
since major version 2, security fixes included, are not exercised there. In
`nexus-eval-swebench` the dependency-update configuration ignores major
updates, so it will not propose the move.

Ten repositories import nothing: `codebase-intel`, `issue-sentinel`,
`memory-bench`, `model-showdown`, `research-to-action`, `routing-oracle`,
`spec-factory`, `workflow-runner`, `nexus-toolkit` and `repo-health-report`.
Three files across the clones mention the CLI in a comment or a README; none
calls it.

Within the organization, known code depends on fourteen exported names. That
is evidence about how wide the public surface needs to be. It does not make
the rest removable: removing exported API is an owner decision, and consumers
outside this search are invisible to it. This plan does not write to those
repositories.

Not checked: two private repositories, four other public ones
(`secure-language-stacks`, `siteprobe`, `deterministic-agent-runtime`,
`.github`), dependents on npm outside the organization, the owner's other
organizations, anyone using the MCP server, who imports nothing, and which
repositories carry the topic Ecosystem Smoke selects by.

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

### First traced lead: `agents/coordination`

Traced on 2026-12-31 at `03eabc6`. The module is the scaling and coordination
predictor described in `docs/design/scaling-coordination-predictor.md`.

| Measure                                            | Value |
| -------------------------------------------------- | ----- |
| Source lines (six files)                           | 1,763 |
| Test lines (four files)                            | 1,159 |
| Export declarations in its five non-index files    | 50    |
| Files importing the module, other than its barrels | 0     |
| Its declarations in `api-surface.txt`              | 0     |

The only importers are `agents/coordination-exports.ts` and, through it,
`agents/index.ts`. No other file under `packages/nexus-agents/src` imports
from the module or from that barrel by any of its names. Three of its export
names (`ModelCapability`, `ModelCapabilitySchema`, `calculateConfidence`) are
also declared separately elsewhere, in `core/types`, `config`, `cli-adapters`,
`agents/ictm` and `context`. None of those imports these. The `ModelCapability`
that appears in `api-surface.txt` is the `core/types` one.

So the predictor has no consumer other than its own tests. It is still loaded
at runtime, because `agents/index.ts` re-exports it. It is a candidate for
Phase 5 item 5.1 (wire it or delete it), to be decided at Gate C; no code
changes before then.

Not checked: use by the `nexus-eval-*` or toolkit repositories. If it is
deleted, five documents that describe it need updating, among them
`docs/design/scaling-coordination-predictor.md` and two pages under `docs/v2`.

A case-insensitive search for `not on the live`, `never invoked`,
`not yet wired`, `unwired` and the hourglass marker finds nine lines across
`ARCHITECTURE.md`, `CLAUDE.md` and three files in `docs/architecture/`. They
were counted, not reviewed.

### More leads: directories with no importer outside a re-export file

Found on 2026-12-31 at `ba19b02` by resolving every relative import in
`packages/nexus-agents/src`, type-only and dynamic imports included. A
directory is listed when no non-test file outside it imports from it, other
than an `index.ts`, a `*-exports.ts` file or a file under `exports/`.

| Directory                 | Source lines | Test lines | Value exports in `api-surface.txt` |
| ------------------------- | ------------ | ---------- | ---------------------------------- |
| `workflows/aflow`         | 2,758        | 5,244      | 0 of 61                            |
| `agents/reasoning`        | 2,108        | 2,698      | 27 of 53                           |
| `workflows/self-evolving` | 1,641        | 2,914      | 0 of 33                            |
| `security/safety-bench`   | 1,408        | 2,037      | 31 of 31                           |
| `agents/agentic`          | 951          | 668        | 3 of 3                             |
| `agents/output-schemas`   | 167          | 192        | 0 of 7                             |

`agents/coordination`, traced above, has the same shape. `agents/output-schemas`
has no importer at all, re-export files included.

These are candidates for the wire-or-delete decision in item 5.1, not
deletions. The directories with entries in `api-surface.txt` are public API,
so removing them is an owner decision whatever Gate C says.
`security/safety-bench` is a benchmark inside the package; the operating rules
place benchmark harnesses in separate repositories. Moving or removing it is
an owner decision, because it is exported.

Seven more directories have one or two importers outside themselves and more
than 800 source lines: `agents/skills` (5,891 lines), `agents/orchestration`
(5,795), `mcp/safety` (2,731), `cli/hooks` (2,208), `agents/self-improving`
(2,046), `security/sandbox` (1,671) and `agents/resilience` (992). They are
wired, so they are not dead code and not candidates for item 5.1. They are
listed only because each has few entry points. `security/sandbox` (command
allowlist and environment sanitizer) and `mcp/safety` (hazard analysis at
tool registration) are security controls; few importers is their expected
shape.

Not checked: use by the other two packages, by scripts outside `src`, or by
anything that loads a module from a computed path.

### A sample of 20 unused exports

`knip` lists its 2,227 unused exports in file-path order. Every 111th line was
taken, starting at the 56th, which gives 20 names, all from
`packages/nexus-agents/src`. Each was searched for by whole word in that
package's source and tests, the other two packages, `scripts` and `website`.
Nothing was run beyond `knip`.

| What the search found                                                                           | Count | Names                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Live: another production file imports it directly, or it is an alias of a constant that is used | 11    | `SYSTEMD_BARE_METAL_MODULE`, `buildAgentStepOutput`, `TESTING_SKILLS`, `handleMemoryEvalCommand`, `modelSupportsAll`, `computeMajorityDirection`, `DEFAULT_EXTRACTION_CONFIG`, `sanitizeWorkerOutput`, `detectBackend`, `DEFAULT_EVALUATION_WEIGHTS`, `ISSUE_CATEGORY_DISPLAY_NAMES` |
| Live in its own file; no other production file uses it                                          | 3     | `argmax`, `RATE_LIMIT_RETRY_DELAY_MS`, `SuggestResearchTasksInputSchema`                                                                                                                                                                                                             |
| Referenced only by a test                                                                       | 3     | `AgentMessageRouter`, `RouterConfigSchema`, `safeJsonParseRecord`                                                                                                                                                                                                                    |
| No use at runtime                                                                               | 3     | `CHARS_PER_TOKEN` (in `agents/context-manager-types.ts`), `UnsafeControlActionSchema`, `ScoreDistributionSchema`                                                                                                                                                                     |

Notes on single names:

- `ISSUE_CATEGORY_DISPLAY_NAMES` is only an alias made in `dogfooding/index.ts`.
  The constant behind it is used.
- `SuggestResearchTasksInputSchema` is also loaded by name from
  `scripts/generate-tool-reference.ts`, which a word search finds and an
  import search does not.
- `ScoreDistributionSchema` is used once, to derive a type that nothing
  consumes.
- `CHARS_PER_TOKEN` appears in eight files, but five of them define their own
  constant of the same name. The flagged export has no user.
- `AgentMessageRouter` and its factory `createAgentMessageRouter` have no
  caller outside their own 367-line file and its test.

What the sample shows:

- 18 of the 20 are reported at a re-export line and 2 at a definition. 15 of
  the re-export lines are in an `index.ts` or `*-exports.ts` file.
- For 14 of the 20 the code is live and only the re-export is unused.
- Six of the 20 have no production use: three are reached only by tests and
  three by nothing at runtime.
- None of the 20 names appears in `api-surface.txt`, the generated list of
  2,538 public symbols. The generator walks `src/index.ts`, and the package has
  one entry point, so removing these re-exports would not change the published
  API. That was checked for these 20 names only.

A sample of 20 from 2,227 does not give a reliable percentage for the whole
list. The list also holds entries from `eslint-rules` and `scripts`, which the
sample did not hit. The 1,720 unused exported types were not sampled.

## 0.4 Usage evidence

Read on 2026-12-31 from the owner's machine: the `learning`, `voting`,
`mcp-telemetry` and `token-ledger` stores under `~/.nexus-agents`. The records
run from 2026-12-22 to 2026-12-30, about a week, not the ninety days the plan
asked for. The timeout store covers two of those days. Earlier records were not present. Only aggregate counts are published
here.

Not read: `sessions`, `audit`, `checkpoints`, `memory`, `research`,
`governance`, `models-dev` and `auth`. Strategy runs may be recorded in those,
so the absence of a strategy below is not proof it was unused.

### What the stores show

| Record                           | Count | Breakdown                                |
| -------------------------------- | ----- | ---------------------------------------- |
| Outcome records                  | 371   | 347 consensus, 20 manual, 4 delegate     |
| Gate decisions with cost records | 244   | 177 `consensus_vote`, 67 `pr_review`     |
| Vote proposals                   | 159   | 148 approved, 11 rejected                |
| Timeout-mismatch events          | 19    | 17 `consensus_vote`, 2 `orchestrate`     |
| Token-ledger entries             | 2     | both `context-retriever`                 |
| Distilled routing rules          | 0     | `rules.json` reports 0 eligible outcomes |

- **Consensus voting is nearly all of the recorded activity.** 347 of 371
  outcome records are voter-seat rows from consensus votes. The 20 manual
  records carry the `synthetic:warm-up` marker written by `cli/warm-up.ts`; they
  are seeded priors, not use. Leaving them out, 347 of 351 records (99%) come
  from votes.
- **`orchestrate` ran once.** The four delegate records carry orchestrator and
  worker labels that only the `orchestrate` tool writes, and fall within three
  minutes on 2026-12-27. There is no evidence of `delegate_to_model` use.
- **The learning loop had nothing eligible to learn from.** The distiller
  accepts only outcomes routed by the composite router, and none of the 371
  records has a `routedBy` field. `rules.json`, saved on 2026-12-25, holds no
  rules.
- **None of the strategy engines left a record.** `run_graph_workflow` and
  `execute_spec` write outcome rows with their own model labels, and pipeline
  votes write a `dev_pipeline_vote` gate to the cost records. None of those
  appear, which is real evidence those three paths did not run in this window.
  Whether `run_pipeline` and `run_workflow` write to these stores was not
  checked.

### What the votes look like

| Measure                             | Value                              |
| ----------------------------------- | ---------------------------------- |
| Quick panel (3 voters)              | 123 of 159 proposals               |
| Full panel (7 voters; 2 ran with 6) | 36 of 159 proposals                |
| Unanimous                           | 91 of 159 (57%)                    |
| Approved with at least one dissent  | 57 of 159 (36%)                    |
| Rejected                            | 11 of 159 (7%)                     |
| Individual votes                    | 512 approve, 102 reject, 5 abstain |

A unanimous approval is the single most common result, 83 quick-panel
proposals among them. Whether the dissenting votes on the 57 approved-with-dissent
proposals changed what was built is not recorded here and was not examined.
The cost records hold 177 `consensus_vote` decisions against 159 proposals
here; the gap of 18 was not explained.

### Configured and observed voter models differ

Each vote records the model the seat was configured for and the model observed
answering.

| Configured           | Observed             | Votes |
| -------------------- | -------------------- | ----- |
| `gemini-4-neon-high` | `claude-fable-5`     | 110   |
| `gemini-4-neon-high` | `gemini-4-neon-high` | 2     |
| `gemini-3.8-flash`   | `gpt-6.1-sol`        | 14    |
| `gemini-3.8-flash`   | `claude-fable-5`     | 13    |
| all other seats      | same as configured   | 480   |

137 of 139 Gemini-configured votes were answered by another vendor's model.
As a result 139 proposals were decided by two vendors, 18 by one, and 2 by
three. Why the Gemini seats fell back was not investigated. The effect is that
the panel was less diverse than its configuration says, and the record does
state it.

### What the gates cost in tokens

All 244 decisions ran in `plan` billing mode, so recorded cost is zero and the
dollar cost is unmeasured. Token counts were recorded.

| Gate             | Decisions | Voters each | Tokens, uncached | With retries | Cache tokens |
| ---------------- | --------- | ----------- | ---------------- | ------------ | ------------ |
| `consensus_vote` | 177       | 3 or 7      | 28.9 million     | 40.8 million | 63.3 million |
| `pr_review`      | 67        | 5           | 19.8 million     | 21.8 million | 53.2 million |

"Tokens, uncached" is the recorded per-decision total, a mean of 164 thousand
per vote and 295 thousand per review. "With retries" is the recorded
attempt-usage total; its exact meaning was not confirmed in source.

### What this does and does not answer

It answers part of Gate A question 3: in this window, about one week, the
tools with recorded use were `consensus_vote`, `pr_review` and one run of
`orchestrate`. It does not answer question 1. No engine has recorded use here,
so usage data from these stores cannot choose between them.

## 0.5 Doc drift

Checked on `main` at `b1c3aa3`: `README.md`, `ARCHITECTURE.md` and everything
under `docs/` except `docs/archive`, `docs/research`, the generated
`docs/api` and this directory. The search covered version strings, tool and
skill counts, "last updated" stamps, and the names of four removed features:
ClawGuard, `createEventBusBridge`, `NEXUS_WORKERS_*` and `NEXUS_AUTH_METHOD`.
Every line below was read in place. Prose that is wrong without containing one
of those patterns is not covered, and a review of this list found five version
or count lines the first pass had missed, so more may remain.

Current values: package 15.5, 47 MCP tools, 34 skills, 38,003 tests in 1,665
files.

### Wrong statements

| Location                                                  | States                                                           | Actual                                            |
| --------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------- |
| `ARCHITECTURE.md:3`                                       | Version 2.137.0                                                  | 15.5                                              |
| `ARCHITECTURE.md:90-96`                                   | Roadmap with "Current v2.0.1" and a standalone CLI still to come | Thirteen majors later; the CLI ships              |
| `ARCHITECTURE.md:151`, `:185`                             | `security` contains ClawGuard                                    | Retired; no such file in `src/security`           |
| `ARCHITECTURE.md:127`                                     | One consolidated package                                         | Three packages                                    |
| `docs/ALIGNMENT_ROADMAP.md:16`                            | Current version v2.92.3                                          | 15.5                                              |
| `docs/ALIGNMENT_ROADMAP.md:83`                            | Version v2.33.2; 24,200 tests in 924 files                       | 15.5; 38,003 tests in 1,665 files                 |
| `docs/getting-started/PLUGIN_INSTALL.md:3`                | 33 skills                                                        | 34                                                |
| `docs/v2/01-as-is-architecture.md:133`, `:151`            | 21 tools, 13 skills, titled "as-is"                              | 47 and 34; indexed as Approved, not as historical |
| `docs/v2/04-v2-architecture-pipeline-os.md:23`            | "20+ tools", indexed as Approved                                 | 47                                                |
| `docs/architecture/system-map.md:19`                      | An MCP tool count of 29                                          | 47                                                |
| `docs/ALIGNMENT_ROADMAP.md:87`                            | An MCP tool count of 30                                          | 47                                                |
| `docs/distribution/LISTING_SUBMISSIONS.md:23`             | 30 tools                                                         | 47                                                |
| `docs/getting-started/YOUR_FIRST_RUN.md:38`, `TOUR.md:34` | Sample output shows `nexus-agents v11.1.3`                       | 15.5                                              |

The `Docs Content Drift` gate checks stated tool counts, and it failed this
page for quoting two of the stale ones. It does not catch them at their
source: the stale lines are worded or laid out differently from the phrase it
searches for.

`docs/ALIGNMENT_ROADMAP.md` gives two different versions for the same package.
Its lines 83 and 87 sit under a heading dated 2026-04-18, so they are a dated
snapshot inside a document that also claims a current version.

`docs/architecture/ORCHESTRATOR_WORKFLOW_ENGINE.md:8` says "Version 2.1.0".
Sibling documents carry 1.0.0 and 1.1.0 in the same position, so this is
probably a document version and is not listed as drift.

### Security documents

These came from the security review of this list. They matter more than a
stale version number, because they describe protections.

| Location                                                     | States                                                                    | Actual                                                                                                    |
| ------------------------------------------------------------ | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `ARCHITECTURE.md:151`, `:185`                                | ClawGuard is a current security component                                 | Retired                                                                                                   |
| `docs/architecture/UNTRUSTED_INPUT_HARDENING.md:452`, `:465` | `src/security/action-validator.ts` and `mutation-gate.ts` are shipped     | Neither file exists in `src/security`                                                                     |
| `docs/architecture/UNTRUSTED_INPUT_HARDENING.md:468`         | Phase 2 "fails closed"; mutations without approval are blocked            | The same page's table at line 371 gives `NEXUS_FIREWALL_POLICY` a default of `off`                        |
| `docs/architecture/SECURITY.md:176`                          | "For real isolation, set `NEXUS_SANDBOX`" and run inside a Docker sandbox | The sandbox isolates; the variable restricts nothing. The sentence can be read the other way              |
| `docs/architecture/SECURITY.md:186`                          | An approval class for docker, kubectl, aws and gcloud                     | No approval class anywhere in the sandbox module, tests included; `kubectl` appears nowhere in the source |

### Security documents read in full

Four documents were read end to end and each checkable statement was compared
with the source: `SECURITY.md` (106 lines), `docs/architecture/SECURITY.md`
(557), `docs/architecture/UNTRUSTED_INPUT_HARDENING.md` (520) and
`docs/SECRETS_SETUP.md` (176). Paths below are under
`packages/nexus-agents/src` unless they start with `docs/` or `.github/`.
Searches covered source files that are not tests. Nothing was run.

Two of the documents are in two halves. In `docs/architecture/SECURITY.md` the
part on authentication, middleware, policy and audit (lines 34 to 158) cites
its own searches and matched the code where checked. From "Sandbox Execution"
(line 162) down, it is older illustrative material. In
`UNTRUSTED_INPUT_HARDENING.md` the section "Where the checks run on the live
paths" (lines 351 to 372) matched the code; the rest is the original design.

| Location                                                     | States                                                                            | Actual                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SECURITY.md:7`                                              | Supported versions: 2.x                                                           | The published package is at 15.5.0                                                                                                                                                                                                                              |
| `docs/architecture/SECURITY.md:164`                          | All agent-executed code runs through the sandbox system                           | The sandbox module is a command allowlist. Its callers go through `cli/sandbox-exec.ts`: CLI helper commands and the indexer's freshness check, for `gh`, `git` and `pnpm` calls. Line 176 of the same document says the project does not build a sandbox       |
| `docs/architecture/SECURITY.md:188`                          | Resource limits: memory, CPU, processes, read-only disk, no network               | The executor applies wall time and output size (`security/sandbox/sandbox-executor.ts:239`); a comment at line 242 says memory and CPU limits are not supported. The memory, CPU-time and process limits are not read outside their type and policy definitions |
| `docs/architecture/SECURITY.md:206`                          | `BLOCKED_PREFIXES` and `sanitizeEnv`                                              | Neither name exists. The list is `DENIED_ENV_PREFIXES` in `security/sandbox/env-sanitizer.ts:66`, and it is longer than the one shown                                                                                                                           |
| `docs/architecture/SECURITY.md:235`                          | A `SecretsVault` class, also layer 2 of the overview                              | No class of that name. Redaction is in `security/output-sanitizer.ts` and in `sanitize` in `core/logger.ts:144`                                                                                                                                                 |
| `docs/architecture/SECURITY.md:323`                          | `TimeoutGuard` for all async operations                                           | Outside its own file and a barrel, one file uses the class: `mcp/middleware/middleware-chain.ts`. Other timeout guards exist and were not traced                                                                                                                |
| `docs/architecture/SECURITY.md:339`                          | `new TokenBucket`                                                                 | No production class of that name (a test fixture has one); the limiter is `RateLimiter` in `mcp/middleware/rate-limiter.ts:66`                                                                                                                                  |
| `docs/architecture/SECURITY.md:354`                          | Limits by category: read 120, write 60, execute 30, external 60 requests a minute | The categories in code are orchestrate 10, delegate 20, workflow 5 and expert 30 (`config/schemas-security.ts:127`), with a default of 60                                                                                                                       |
| `docs/architecture/SECURITY.md:414`                          | Config keys `sandbox.fallbackMode` and `sandbox.resourceLimits`                   | The schema has `mode`, `fallbackToPolicy`, `dockerImage` and `networkEnabled` (`config/schemas-security.ts:60`)                                                                                                                                                 |
| `docs/architecture/SECURITY.md:533`                          | 113 security tests, run with `pnpm test src/security/sandbox-pentest.test.ts`     | No file of that name, and no test file whose name or text contains "pentest". Several listed topics (container escape, network isolation) belong to the executors deleted in #2551                                                                              |
| `docs/architecture/UNTRUSTED_INPUT_HARDENING.md:14`          | Related file `src/security/sanitizer.ts`                                          | The file is `security/input-sanitizer.ts`                                                                                                                                                                                                                       |
| `docs/architecture/UNTRUSTED_INPUT_HARDENING.md:92`          | A "gated" outcome that queues an action for a human                               | No approval queue found; `security/policy-gate.ts` returns `allowed` and `requiresApproval`                                                                                                                                                                     |
| `docs/architecture/UNTRUSTED_INPUT_HARDENING.md:149`, `:222` | Five source types and eight action types                                          | Six and nine: the schema adds `issueBody` and `HandoffMessage` (`security/action-schema.ts:74`, `:200`)                                                                                                                                                         |
| `docs/architecture/UNTRUSTED_INPUT_HARDENING.md:477`         | A test corpus at `src/security/safety-bench/github-injection/`                    | No such directory. `security/red-team-pipeline.test.ts` holds 53 cases                                                                                                                                                                                          |
| `docs/SECRETS_SETUP.md:115`, `:122`                          | Workflows `claude-review.yml` and `nexus-review.yml`                              | Neither is among the 29 files in `.github/workflows`. The verification steps at line 126 depend on the first                                                                                                                                                    |
| `docs/SECRETS_SETUP.md:49`                                   | Two secrets: Anthropic (required) and OpenAI                                      | The workflows also read `GOOGLE_AI_API_KEY`, `OPENROUTER_API_KEY` and `CODECOV_TOKEN`                                                                                                                                                                           |

One further observation was reported to the owner privately and is not
described here.

Matched where checked: all 18 paths in the source-files table of
`docs/architecture/SECURITY.md`; the `SAFETY_CATEGORIES` import from the
package root; and the npm trusted-publishing section of `docs/SECRETS_SETUP.md`
against `release.yml`.

"No user-provided RegExp" was checked in part: 15 files hold 28 `new RegExp(` sites, one of them in a
comment. Not every site was traced. `cli/hooks/handlers/pre-tool.ts:176` compiles
patterns from the operator's own hook configuration, and `core/safe-regex.ts`
is a guarded compiler.

Not checked: the count of 113 security tests; whether the Claude GitHub Apps named in `docs/SECRETS_SETUP.md`
are installed; the rate limiting, path and input validation statements in
`SECURITY.md` beyond the rows above; and whether text from sources other than
the two GitHub paths passes through the sanitizer.

### Stamps that disagree inside one document

| Document                                            | Header     | Footer     |
| --------------------------------------------------- | ---------- | ---------- |
| `docs/architecture/ORCHESTRATOR_WORKFLOW_ENGINE.md` | 2026-04-19 | 2026-02-01 |
| `docs/guides/DEBUGGING_OBSERVABILITY.md`            | 2026-04-19 | 2026-01-12 |

### Stamps more than six months old

A stale stamp does not show the content is wrong. It marks a document nobody
has re-dated, which is where to look first.

| Document                                         | Stamp      |
| ------------------------------------------------ | ---------- |
| `docs/TROUBLESHOOTING.md`                        | 2026-01-15 |
| `docs/architecture/CONTEXT_LOAD_BALANCING.md`    | 2026-01-18 |
| `docs/architecture/SWE_BENCH_HARNESS.md`         | 2026-01-18 |
| `docs/SECRETS_SETUP.md`                          | 2026-02-03 |
| `docs/architecture/UNTRUSTED_INPUT_HARDENING.md` | 2026-02-07 |
| `docs/architecture/system-map.md`                | 2026-02-25 |
| `docs/architecture/ICTM_PATTERN.md`              | 2026-04-19 |
| `docs/ALIGNMENT_ROADMAP.md`                      | 2026-05-31 |
| `docs/ENTRYPOINTS.md`                            | 2026-06-02 |
| `docs/README.md`                                 | 2026-06-17 |
| `ARCHITECTURE.md`                                | 2026-06-21 |

`SWE_BENCH_HARNESS.md` describes a harness that the operating rules say now
lives in a separate repository. Its content was not checked against that.

### Checked and not drift

- ClawGuard in `docs/adr/0017-authority-ladder.md` and
  `docs/governance/loop-promotion-criteria.md`: both record the retirement.
- `createEventBusBridge` in `docs/architecture/EVENT_BUS_BOUNDARIES.md`: records
  the removal.
- `NEXUS_WORKERS_*` and `NEXUS_AUTH_METHOD` in
  `docs/getting-started/CONFIGURATION.md`: listed as removed.
- "Version: 2.1.292 (supported)" in the installation and first-run guides: a
  sample of another tool's version in `doctor` output. The same sample is in
  `docs/reference/cli-and-key-requirements.md`.

This list records drift. Correcting the documents is Phase 5 and Phase 6 work.

## 0.6 First-run trial

### First trial: Node 22

Run on Node 22.24.0 with npm 10.9.9, no credentials, not a clean container.

- `npm install -g nexus-agents` completed in about 12 seconds and installed
  **8.134.0**, published 2026-10-05, not 15.5.0. Version 15.5.0 declares
  `node >=24`; 8.134.0 declares `node >=22.5.0`. npm chose the newest version
  the engine allowed and printed no warning in the output captured.
- `nexus-agents doctor` on that install reported the Node version as passing.
- `nexus-agents --version` printed a JSON log line before the version string.

A newcomer on Node 22 therefore gets a release seven majors old without being
told.

### Second trial: Node 24, no credentials

Run on 2026-12-31 with Node 24.24.0 and npm 10.9.9, against the package
published on npm. The install prefix, home directory and npm cache were new
and empty, and the commands ran with only `HOME` and `PATH` set. No API key
was set and no agent CLI was on the path. It was not a container.

| Step                          | Result                                                             |
| ----------------------------- | ------------------------------------------------------------------ |
| `npm install -g nexus-agents` | Exit 0 in 13 seconds; installed 15.5.0; 318 MB under the prefix    |
| `nexus-agents --version`      | Exit 0 in about a second; `nexus-agents v15.5.0` on stdout         |
| `nexus-agents --help`         | Exit 0; 63 lines                                                   |
| `nexus-agents doctor`         | Exit 1; 122 lines                                                  |
| `nexus-agents --mode=server`  | Answered `initialize` and `tools/list` over stdio; listed 47 tools |

What a newcomer sees:

- **The install is right on Node 24.** It selects the current release, where
  the Node 22 trial got 8.134.0.
- **`--version` writes one JSON log line to stderr.** The note above says the
  line came before the version string; that describes a terminal, where the
  two streams interleave. Stdout carries only the version.
- **`doctor` exits with an error on an install whose server starts and lists
  its tools.** It
  reports no API keys, no configuration file, none of the four agent CLIs,
  "Models available: 0 of 30" with all thirty listed, and "MCP Server mode:
  Ready". It suggests `nexus-agents config init`.
- **The server starts and stays quiet on stdout.** Stdout carried only the
  two JSON-RPC replies. Stderr carried 130 log lines at start and 9 at
  shutdown.
- **Audit logging is off until a configuration file exists.** The server
  warned "Audit logging is disabled — no tamper-evident event chain is being
  written". A configuration with no `audit` block is audit-off
  (`config/schemas-security.ts:166`), and `config init` writes the block with
  auditing on. So a user who starts the server straight after installing has
  no audit chain, and one who follows `doctor`'s suggestion gets it.
  `config init` was not run in this trial.
- **The bundled model data is about six months old.** `doctor` printed "Model
  registry: 181 days old" with a pass mark. The staleness warning is
  suppressed on a fresh install on purpose (`cli/doctor.ts:697`).
- **By the end of the trial `~/.nexus-agents` existed** with nine
  subdirectories, a memory database, and an auth token file the server wrote
  with owner-only permissions.
- **The other security defaults in the same start-up log:** the policy
  firewall is in warn mode, so denials are logged and not applied; the default
  execution mode is read-write; token auth and a rate limit are on. With
  auditing off, that is the whole first-run posture.

Not tried: `config init`, any tool call, anything that needs a model, a real
MCP client, or another operating system. A trial with one credential is still
needed before any conclusion about the path to a first useful result.

## Questions for Gate A

1. `run_pipeline` already runs the dev pipeline's stage list on the graph
   executor, in one pass. The legacy `run_dev_pipeline` adds retries: re-plan,
   re-vote and re-implement. Should the retries be built on the graph, which
   needs more than new edges, or should the legacy loop stay for them? No
   engine recorded a run in the window read in 0.4, so usage does not settle
   it.
2. Thirteen major versions in about six months is hard for outside users to
   follow. Should stability of the public surface be a stated goal?
3. Which of the 47 tools does the owner use weekly? Item 0.4 found recorded use
   of three in one week; the owner's own account is still needed.

### Owner's answers

Given by the owner in chat on 2026-12-31.

1. Build the retries on the graph.
2. Yes: stability of the public surface is a goal.
3. Open. The owner said this may need more review and discussion. He does not
   call tools one by one; he typically instructs his main agent to use
   research, planning, voting and iteration, and any other feature as needed.
   Which tools that agent then calls is not recorded here.

The owner then approved Gate A in chat the same day.
