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

| Thing                                                                     | What it is                                                                                                                         | Use for the ablation                                                |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `pipeline/pipeline-eval*.test.ts` (three files)                           | Unit tests of classification, the stage registry, vote cascade logic and template routing                                          | None directly. They call no model and score no task                 |
| A stage-skip option                                                       | Not found. A search for skip-stage and ablation option names in source that is not a test found none                               | Not needed; see the next row                                        |
| `runDevPipeline(task, stages, options)`                                   | The legacy dev pipeline takes its stages as an argument                                                                            | A harness can pass its own stages                                   |
| `createAgentStages(config)`                                               | Builds the real stages                                                                                                             | A harness can build the real set and replace one member with a stub |
| `maxVoteIterations`, `maxQaIterations`                                    | Options on `runDevPipeline`; both default to 3 (`pipeline/dev-pipeline.ts:433`)                                                    | Caps the retry loops per arm                                        |
| `PIPELINE_TEMPLATES`, `runGraphPipeline(task, template, stages, options)` | Four built-in stage lists for `run_pipeline`, with no register function; the graph runner takes a template and stages as arguments | A caller can pass its own stage list on the graph path too          |
| `BenchmarkAdapter`, `runBenchmark`                                        | The benchmark contract the `nexus-eval-*` repositories implement                                                                   | The harness implements it                                           |

`runDevPipeline`, `createAgentStages`, `DevPipelineStages`, `BenchmarkAdapter`,
`runBenchmark` and `runGraphPipeline` are all in `api-surface.txt`. So stage
skipping needs no new option in this repository: the caller passes the stages.
It is not as simple as replacing one member, though. See "What each arm needs".

## What the existing benchmark repository does

`nexus-eval-swebench` 0.2.2 is a 147-line adapter. Its own header says it runs
no agent loop, clones no workspace and runs no Docker evaluation. It counts an
instance as passed when the model returned a patch that is not empty
(`src/adapter.ts:98`). Its peer dependency is `nexus-agents >=2.33.1`, and its
lock file resolves 2.178.1 (see the downstream section of
[INVENTORY.md](./INVENTORY.md)).

That matches the plan's description. It cannot measure resolution as it stands.
This describes the repository as read on 2026-12-31; the section on what is
built says what has changed since.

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
(`pipeline/dev-pipeline-workspace.ts`). What that needs on the host was not
checked.

## What is built, as of 2027-01-01

Six parts of the harness are merged in `nexus-eval-swebench` (its pull requests
59, 64 and 65). Each was read by a QA review and a security review before it
merged; the reviews were by review agents, not a `consensus_vote`. Their unit
tests use stand-ins for the pipeline and the models; some run real git and
real child processes on fixtures. No part has been run on a real instance and
no model has been called.

| Part            | What it does                                                                                                                |
| --------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Package         | Moved to `nexus-agents` 15.5.1 (peer range `^15.5.0`) and Node 24. Step 1 above is done                                     |
| Arms            | Builds the stage set for the full arm, and for the minus research, minus vote and minus QA arms with that one stage stubbed |
| Record          | Turns one pipeline result into a prediction and a record of what ran                                                        |
| Runner          | Runs one instance through one arm. The task text is the problem statement only                                              |
| Checkout        | Clones a repository at its base commit into its own directory                                                               |
| Process per run | Starts one child process per instance in that checkout, with its own home, data and temp directories                        |
| Batch           | Runs instances through arms one at a time and keeps results on disk; a batch larger than the pilot needs a named yes        |

Four things the work found change what this page said.

- **Every arm is a copy of the real stage set, the full arm included.** The
  pipeline recognizes its built-in set by identity and binds acceptance
  requirements only to that. With the full arm as the built-in set and the
  others as copies, the arms would have differed by more than one stage. The
  agent proposed that the pilot arms carry no binding, with an arm for the
  shipping configuration added later, and the owner accepted that on
  2027-01-01. That is not approval to start a run.
- **The stage target does not move the whole pipeline.** Setting the target
  directory binds the implement, review, quality gate and security scan stages
  to the checkout. The research, plan, decompose and vote stages, and the
  memory the pipeline reads, follow the working and data directories of the
  process. So
  each instance runs in a process of its own. Step 2 above is done that way.
- **The record does not carry model calls or tokens.** The pipeline result has
  neither, so the record marks both as unmeasured. Step 5 above needs another
  source for them before any cost can be reported.
- **The process runner will not start without a stated isolation**: a
  container, a dedicated user, or login exposure accepted by name. The
  statement is written into every record. The harness records it and cannot
  verify it. The runner and the child script underneath have no such gate, so a
  run must go through the process runner. See the next section.

Not built when this section was written: a loader for a newer task set, a
command-line entry, the step that runs the SWE-bench evaluation, and the
single-shot, worker plus verifier and minus decompose arms. The first two were
built later the same day; see "Ready for a pilot" below.

## Running on untrusted input

SWE-bench issue text and repository contents are untrusted input. Under the
Rule of Two in `.rules/untrusted-input.md`, the harness must not combine them
with write access to any real repository and with secrets. For the harness:

- Each instance runs in a disposable container or virtual machine whose only
  writable tree is the scratch checkout, with no host mounts, no GitHub token
  and no push credentials.
- The only secret present is a model credential scoped to this experiment,
  with a spend cap. Outbound network is limited to the model endpoints.
  Under the run limit in [STATE.md](./STATE.md) the runs use subscription
  CLIs, so this line needs rework before the pilot: a subscription login is
  not a capped credential.
- The pipeline runs beside the SWE-bench evaluation containers, never inside
  them, and hands over only the predictions file. Evaluation runs with no
  credentials.

What the harness now does toward this, and what it leaves to the operator:

- The child process gets an empty home directory unless the operator names
  one. It inherits the environment names the operator lists, or a short
  default list, plus the settings the harness makes. A fixed pattern of names
  that carry push access or change how programs load is refused; the pattern
  is not a complete list of such names.
- The subscription logins of the coding CLIs live in the operator's home
  directory. A run therefore needs a home that holds those logins and nothing
  else, inside a container or under a dedicated user. The owner chose a container on 2027-01-01 and accepted, for now, that
  the logins are readable inside it; later that day he chose a separate
  virtual machine instead. See "Ready for a pilot" below.
- An instance whose repository carries agent settings files at its top level
  is refused and recorded, because the coding CLIs run with the checkout as
  their working directory. Instruction files such as `AGENTS.md` are recorded
  and not refused. The list is a convenience check and was not tested against
  the CLIs; the container or the dedicated user is the isolation.
- A program that leaves the child's process group on purpose is not stopped by
  the harness. Only a container stops that.

## What each arm needs

The arms are the ones in plan item 1.3. Two facts from the source shape them.

First, `runDevPipeline` runs the implement and review stages on the set that
`stages.withWorkspace(...)` returns (`pipeline/dev-pipeline.ts:688`), and the
built-in `withWorkspace` rebuilds every stage from its own dependencies
(`pipeline/agent-executor.ts:163`). A stub put in place of `implement`,
`qaReview` or `securityScan` is therefore replaced by the real stage unless the
harness also wraps `withWorkspace` to put the stub back. Stubs for `research`,
`vote` and `decompose` run before that rebinding and survive.

Second, a modified stage set is not recognized as the built-in one, so the
acceptance binding is not applied and acceptance is reported as unmeasured.
Every arm will carry that, the full arm included: see the section on what is
built.

| Arm                      | How to build it                                                                           | Missing today                                                                                                                                                                                                                                                              |
| ------------------------ | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Full pipeline            | Real stages from `createAgentStages`                                                      | The evaluation step                                                                                                                                                                                                                                                        |
| Minus research           | Replace `research` with a stub that returns an empty context                              | Built. A review read that the plan stage accepts an empty context; not run                                                                                                                                                                                                 |
| Minus plan vote          | Replace `vote` with a stub that approves                                                  | Built. The record marks the plan status as stubbed, not approved                                                                                                                                                                                                           |
| Minus PM decompose       | Replace `decompose`                                                                       | A design decision, not just a stub. The real implement stage throws when a task has no declared write targets and dispatches nothing when the targets are `none` (`pipeline/agent-executor-stages.ts:256`, `:301`). A stub cannot name the files to change without a model |
| Minus QA review          | Replace `qaReview` with a stub that passes, and wrap `withWorkspace` so the stub survives | Built                                                                                                                                                                                                                                                                      |
| Single-shot worker       | One model call, no pipeline                                                               | The current adapter makes one call; it needs the same workspace and scoring as the other arms                                                                                                                                                                              |
| Worker plus one verifier | One worker call, one review call, one retry at most                                       | New, small: two calls and a loop bound                                                                                                                                                                                                                                     |

The minus-vote and minus-QA arms are measurement arms only. Their stubs live in
the harness repository, are never shipped or reported as a shipping
configuration, and each record marks the stage as stubbed, not as approved or
passed.

Plan item 1.4 stays as written: the security scan is measured separately and is
never skipped in an arm that is reported as a shipping configuration. The scan
stage makes no model call (`pipeline/agent-executor-stages.ts:455`).

## How to size the cost

Since this page was written the owner has approved a run limit in place of a dollar
ceiling: subscription CLIs only, and a pilot of 3 tasks on 2 arms first. It is
in the Budget table of [STATE.md](./STATE.md). Where this section says
"ceiling", read that limit.

No dollar figure is given here. The owner sets the ceiling, and a figure
invented without a run would not be a measurement. The cost can be sized in
units that a first small run will fill in.

Dispatches in one pass of the full pipeline, read from the stage builders. A
dispatch is one routed call to an expert or voter. For the implement stage it
is an agent session with write access, whose length is unknown, not one model
request.

| Stage         | Dispatches per pass                                             | Source                                  |
| ------------- | --------------------------------------------------------------- | --------------------------------------- |
| Research      | No expert dispatch; the research tools it calls were not traced | `pipeline/agent-executor-stages.ts:107` |
| Plan          | 1                                                               | `:188`                                  |
| Vote          | One per voter: 7 by default, 3 in quick mode                    | `pipeline/agent-executor-vote.ts:126`   |
| Decompose     | 1                                                               | `:229`                                  |
| Implement     | 1 per task that declares write targets                          | `:267`                                  |
| QA review     | 1 per task                                                      | `pipeline/agent-executor-qa.ts:68`      |
| Security scan | 0                                                               | `:455`                                  |

With a panel of `V` voters and `T` tasks that all declare write targets, one
pass is `2 + V + 2T` dispatches. Retries add to that and are not bounded by
three times the pass:

- up to 3 plan and vote rounds, and up to 3 implement and review rounds, at
  the defaults;
- up to 2 more panel runs in a round when a vote has no quorum;
- up to 3 attempts for an expert call that is rate limited;
- any contrarian escalation under the default voting strategy, which was not
  counted.

The single-shot arm is one call per instance. These counts size the shape of
the cost. They do not give a total, because the length of an implement session
is not known until one is run.

A way to turn this into dollars without guessing:

1. Run the full arm and the single-shot arm on 3 instances. Record the calls
   and tokens actually used. As of 2027-01-01 the single-shot arm is not built
   and the harness records neither calls nor tokens, so this step cannot be
   done yet.
2. Multiply by the planned `N` and by the number of arms.
3. Set the ceiling from that, with the plan's rule to stop at 80%.

Step 1 is the pilot the run limit allows: 3 tasks on 2 arms, on subscription
CLIs. It no longer waits for a ceiling.

## Task set

The plan asks for a fixed task set and seeds (item 1.2). A proposal, for the
owner to change:

- One fixed list of instance ids, committed in the harness repository, the
  same for every arm. The first proposal was SWE-bench Verified. On
  2027-01-01 the owner chose newer tasks, so that research cannot simply find
  the published fix, and said the agent would need to research and select the
  models. The selection is in the next section.
- Start with a pilot of 3 instances for sizing, then a set of about 30, if the
  rule in the next section leaves that many.
- 30 is enough to see a large difference between arms and not a small one. The
  write-up in item 1.5 has to state the sample size and the uncertainty either
  way.

## Selected task source and models

The owner was asked on 2027-01-01 which newer task set and which models to
use, and answered that the agent would need to research and select the
models. The agent took that as covering the task set too, which is the
agent's reading. The selection below was made from web search results on
that day. No dataset page
was opened in full and nothing was downloaded, so each fact marked unverified
has to be checked when the loader is written.

**Task source: the SWE-rebench leaderboard set** (`nebius/SWE-rebench-leaderboard`
on Hugging Face, from the SWE-rebench project at swe-rebench.com).

- Its maintainers' repository describes monthly splits (it names `2026_01` and
  `2026_02`) and pre-built Docker images. The tasks appear to be Python.
  Unverified: the newest split available, the exact fields, which date its
  creation field holds, and the license. The dataset page itself was not read.
- Its maintainers evaluate it with a fork of the SWE-bench evaluation that
  takes a predictions file, which is the file the harness writes. A review
  read this in the fork's own instructions. Step 4 above says the upstream
  evaluation; for this set it is the fork.
- SWE-bench-Live was the other candidate. A copy of its dataset card from
  November 2026 showed tasks created from January 2024 to August 2025 and no
  dated split. All of that is older than the models to be measured, so the
  rule below could leave nothing.

**Rule for which tasks count: a task counts only if it was created after the
release date of every model the run uses.** A model whose weights were fixed
by its release date cannot have been trained on a task created later. This
assumes the model was not updated in place under the same name, and that the
set's creation date is not later than the public issue or fix; which date the
field holds is unverified. Release dates are public. Anthropic's support page
lists training cutoffs between June and October 2026 for its newest models;
which of them Claude Code routes to is not recorded. No cutoff was found for
the models behind Codex or Antigravity. With cutoffs as late as October 2026,
the rule may leave few tasks or none in the newest split; that is not known
until the loader reads it. The loader is to refuse a task that fails the rule.
This removes what the model could have memorized. It does not remove what the
research stage, or a coding CLI during the implement stage, could find on the
web during a run, for a task whose fix is already public; that stays a difference between arms with and without
research, to be stated in the write-up.

**Pilot models: whatever the pipeline routes to on Claude Code and Codex.**

- Antigravity is left out of the pilot. The owner's `doctor` run on
  2027-01-01 showed its serve check failing on the model name, and the fix
  waits for the list of model names from his machine.
- OpenCode is left out by the run limit: it is metered.

Two gaps follow, neither closed:

- The harness has no setting to switch a CLI slot off for a run. It refuses to
  pass `NEXUS_` names through, by design, so it needs a setting of its own.
- The record does not say which model ids a run used, because the pipeline
  result does not carry them. Until it does, the operator has to note the CLI
  versions and their default models in the batch manifest by hand, and the
  release-date rule rests on that note.

## Ready for a pilot, later on 2027-01-01

This section records what changed after the sections above were written. Where
it differs from them, this section is the later one. **No run has been made
and no model has been called.**

**What the dataset page showed.** The agent read the page of
`nebius/SWE-rebench-leaderboard` on 2027-01-01, after the owner approved
reading it. It has one split per month from `2025_01` to `2026_03`, 860 tasks
in all, under the CC BY 4.0 license; the newest split has 110 tasks. Each row
carries the fix, the tests and the lists of tests that must pass, beside the
problem statement. A review agent later downloaded the newest split through
the Hugging Face rows service: 110 rows, none with a field cut short.

**The release-date rule is relaxed for the pilot only.** The newest split is
March 2026, older than the current models, so the rule above leaves no task.
Asked which way to go, the owner wrote "I approve and you can pick"; the agent
picked relaxing the rule for the pilot only. The models may have seen the
later history of these repositories, and every pilot record has to be read
with that in mind. What the larger run does about it is not decided.

**Where it runs.** The owner wrote that he thought virtual machines already
set up for another project of his "should work for this" and asked the agent
to check. The agent advised against it: those machines were set up for other
work. Asked to choose between them and a new one, he chose "the separate VM":
a virtual machine on a machine of his, to be made for this alone. The agent
reads that as replacing the container of decision 6 below, and reads his
earlier acceptance, that the CLI logins can be read by what runs beside them,
as carrying over to the new machine; he did not say either. The container
recipe exists as an alternative and has never been built.

**What the owner approved.** On 2027-01-01 he approved the pilot, and then
"the extended autonomous run needed to do all the testing". The agent reads
the second as covering the larger run after the pilot, on the subscription
CLIs only, since nothing he wrote lifts the limit on metered use. The agent
committed to run the pilot first and to tell him the sizes of the larger run
before it starts. Both approvals were given in chat on 2027-01-01, for this
pilot and the run after it. They are not a general permission, and this file
is not the approval the harness asks for on a larger batch. No agent may start
a run on the strength of this file.

**What the pilot is**, fixed before the task rows were downloaded: three tasks
from the `2026_03` split, one per repository, picked by the seed
`pilot-2027-01-01` with no filter; the full arm and the minus QA arm; Claude
Code and Codex on subscriptions, with the metered slot and the Antigravity
slot switched off; no acceptance binding.

**What was built since**, all merged in `nexus-eval-swebench` (its pull
requests 66 to 76). Pull requests 67 to 76 each had a QA review and a security
review by review agents, not a `consensus_vote`; 66, a comment fix, records
none. In none was the last round of fixes reviewed again; 68 alone had a
second round.

| Part               | What it does                                                                                                                                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Switched-off slots | A run can switch CLI slots off. It refuses environment names that match a pattern for API keys, tokens, API addresses and cloud logins; the pattern is not a complete list. Closes the first gap above             |
| Command line       | Runs a file of tasks through arms. Without a confirming flag it prints the plan and runs nothing                                                                                                                   |
| Checkout           | Holds only the base commit: no later history, branch or tag                                                                                                                                                        |
| Result files       | Only plain files are read or written. The batch reports a change to the outcomes file during a run, and prints a fingerprint a resume can be held to                                                               |
| Task picker        | Picks tasks in an order fixed by a seed and writes a task file without the fix, the tests or hints                                                                                                                 |
| Local mirror       | Repositories can come from a local copy that holds only each base commit, for a host that cannot reach GitHub                                                                                                      |
| Isolation kinds    | A fourth kind, virtual machine, beside container, dedicated user and accepted exposure. It needs a sign of a hypervisor and a marker file made by whoever set the machine up; the harness cannot check the machine |
| Container recipe   | An image recipe and a run script. Never built                                                                                                                                                                      |
| Runbook            | The steps for the pilot in a virtual machine. Apart from the task download and pick, no command in it has been run                                                                                                 |

**What the pilot cannot show.** Whether a patch is right: the step that runs a
task's tests is not built. Any difference between arms: three tasks cannot
separate them. Which models ran or what they cost: the record has neither.

**Still not built:** the step that scores a patch, and the single-shot, worker
plus verifier and minus decompose arms. The second gap above stands: the
record does not name the models.

## Not checked

- What the research stage's tools call, and how many contrarian calls the
  default voting strategy adds.
- What the scratch checkout needs on the host when a real instance runs.
- Whether the benchmark tests call models, and the single-shot path beyond
  the adapter's one call.

## Decisions for the owner

1. Answered on 2026-12-31: a run limit in place of a dollar ceiling. See the
   Budget table in [STATE.md](./STATE.md).
2. Answered by the work: the agent built the harness parts listed above in
   `nexus-eval-swebench`.
3. What the minus-decompose arm should be, given that a stub cannot name
   write targets.
4. The task set. The agent reads the owner's answer about the models as
   covering the choice of newer set too; see the selection above. The pilot and full sizes above are still his to change. For the pilot's split and the relaxed rule, see "Ready for a pilot" above.
5. Which panel size the vote arms use: 7 or 3.
6. Answered twice on 2027-01-01. Later answer, which stands: a new, separate
   virtual machine on his laptop; see the section above. Earlier answer: a
   container, combined with accepted login exposure, for now. The owner first wrote "container and explicit approval"; the agent
   asked which of two readings he meant, and he answered with this one. So a
   run happens inside a container, and he accepts for now that the CLI logins
   the run needs can be read by what runs in that container. The container
   recipe is written and has never been built.
7. Which models the pilot uses: the owner said on 2027-01-01 that the agent
   would need to research and select them; see the selection above and "Ready
   for a pilot".
