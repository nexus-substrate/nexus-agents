---
title: Simplification State
description: Running state for the simplification plan — current phase, gate sign-offs, budget, and a log line per iteration
diataxis: reference
audience: project
tier: 3
keywords: [simplification, state, progress, gates, budget]
related_files: [PLAN.md]
---

# Simplification State

Progress record for [PLAN.md](./PLAN.md). The executing agent updates this file
in every PR.

## Current

| Field         | Value                                                                                                                                                                                                                                                     |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Phase         | 1 — ablation. Gate A approved 2026-12-31                                                                                                                                                                                                                  |
| Next item     | Phase 1 item 1.1: the harness, in a `nexus-eval-*` repository. It waits for the owner to say who builds it. No model run outside the run limit in the Budget table. Left from Phase 0: a first-run trial with a credential, and filing the drafted issues |
| Baseline      | `91d51dc`, `nexus-agents` 15.5.0                                                                                                                                                                                                                          |
| Open plan PRs | #7919 (tracking draft refresh)                                                                                                                                                                                                                            |

## Gates

| Gate | Covers            | Signed by | Vote or approval | Date       |
| ---- | ----------------- | --------- | ---------------- | ---------- |
| A    | Phase 0 inventory | owner     | Approval in chat | 2026-12-31 |
| B    | Phase 1 ablation  | unsigned  |                  |            |
| C    | DECISIONS.md      | unsigned  |                  |            |

## Budget

| Field                         | Value                                                                                           |
| ----------------------------- | ----------------------------------------------------------------------------------------------- |
| Phase 1 run limit             | Subscription CLIs only (Codex, Antigravity, Claude Code). Nothing through OpenRouter            |
| First run                     | A pilot of 3 tasks on 2 arms before anything larger                                             |
| Status                        | Proposed and worded by the agent. Approved by the owner in chat, 2026-12-31. See the note below |
| Metered spend to date         | 0                                                                                               |
| Phase 1 ablation runs to date | None                                                                                            |

The plan first asked for a dollar ceiling. The owner said on 2026-12-31 that
Codex, Antigravity and Claude Code are subscriptions and that OpenCode uses
OpenRouter's API. A dollar ceiling does not describe subscription use, so the
agent proposed the run limit above in its place. The owner's reply was: "I
approve the merges and your recommendations". He did not restate the limit in
his own words; this table is the agent's wording of what it proposed.

How the agent holds itself to the limit. These three rules are the agent's own,
not the owner's words:

- A run starts with `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_AI_API_KEY`
  and `OPENROUTER_API_KEY` unset and with OpenCode out of the arm set, so that
  no call can reach a metered API. A run stops on any metered call.
- Nothing larger than the pilot starts without the owner's written approval
  after he has the pilot's results.
- A change to this table is the owner's to approve.

The owner also said that `nexus-agents` should be able to probe whether a
subscription has allowance left, and that he thinks Codex is out for this
week. That probe has not been tried. It needs a shell on the owner's machine,
which the agent that writes these pages does not have.

## Net source lines

Non-test TypeScript under `packages/*/src`, measured at each merged PR.

| PR    | Item                                          | Net lines |
| ----- | --------------------------------------------- | --------- |
| #7892 | plan                                          | 0         |
| #7894 | 0.1 to 0.6 first pass                         | 0         |
| #7896 | 0.4 partial                                   | 0         |
| #7897 | 0.3 partial                                   | 0         |
| #7898 | CI findings, 0.1                              | 0         |
| #7899 | Website split proposal                        | 0         |
| #7900 | Timing test on a median (CI proposal 4)       | 0         |
| #7901 | Core barrel re-export removed (CI proposal 2) | +1        |
| #7902 | CI results write-up                           | 0         |
| #7903 | 0.5 doc drift list                            | 0         |
| #7904 | 0.2 pattern mapping, 0.3 leads                | 0         |
| #7905 | 0.2 `run` trace                               | 0         |
| #7906 | 0.2 downstream consumers                      | 0         |
| #7907 | 0.7 tracking draft                            | 0         |
| #7908 | 0.6 Node 24 trial                             | 0         |
| #7909 | 0.2 dev pipeline trace                        | 0         |
| #7910 | 0.2 pipeline comparison                       | 0         |
| #7911 | 0.5 security documents                        | 0         |
| #7912 | 0.3 unused-export sample                      | 0         |
| #7913 | Gate A approval and answers                   | 0         |
| #7914 | 1.1 ablation preparation                      | 0         |
| #7917 | consolidation method                          | 0         |

## Log

| Date       | Item               | What happened                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-30 | plan               | Plan and state files added, no code.                                                                                                                                                                                                                                                                                                                                                                                 |
| 2026-12-30 | 0.1                | Baseline metrics recorded in INVENTORY.md, except test count by case.                                                                                                                                                                                                                                                                                                                                                |
| 2026-12-30 | 0.2, 0.3, 0.5, 0.6 | First pass from a cloud checkout; see the coverage table in INVENTORY.md.                                                                                                                                                                                                                                                                                                                                            |
| 2026-12-31 | review             | Independent QA and security review of #7894 by review agents, not a `consensus_vote`. Security clean; nine QA findings fixed in the PR.                                                                                                                                                                                                                                                                              |
| 2026-12-31 | 0.4                | Usage evidence added from four local stores covering eight days. Partial: strategy-run stores not read.                                                                                                                                                                                                                                                                                                              |
| 2026-12-31 | review             | QA and security review of #7896 by review agents, not a `consensus_vote`. No data exposure; findings fixed in the PR.                                                                                                                                                                                                                                                                                                |
| 2026-12-31 | 0.3                | Traced the `agents/coordination` lead: no importer outside its barrels.                                                                                                                                                                                                                                                                                                                                              |
| 2026-12-31 | review             | QA and security review of #7897 by review agents, not a `consensus_vote`. The no-consumer claim survived an attempt to refute it; wording fixed.                                                                                                                                                                                                                                                                     |
| 2026-12-31 | CI                 | CI time measured and proposals written in CI_SPEEDUP.md. Test count for item 0.1: 38,003 tests in 1,665 files.                                                                                                                                                                                                                                                                                                       |
| 2026-12-31 | review             | QA and security review of #7898 by review agents, not a `consensus_vote`. Corrected job totals and the sharding and retirement proposals.                                                                                                                                                                                                                                                                            |
| 2026-12-31 | website            | Website split options written in WEBSITE_SPLIT.md. Recommends scoping the accessibility scan first. No repository, Pages or workflow change made.                                                                                                                                                                                                                                                                    |
| 2026-12-31 | review             | QA and security review of #7899 by review agents, not a `consensus_vote`. Added missed couplings, security costs of each option, and an owner-only note on the migration steps.                                                                                                                                                                                                                                      |
| 2026-12-31 | CI                 | #7900: timing assertion in `pipeline-eval.test.ts` judged on a median of 25 samples (CI proposal 4).                                                                                                                                                                                                                                                                                                                 |
| 2026-12-31 | review             | QA and security review of #7900 by review agents, not a `consensus_vote`. Narrowed the test comment to what the budget can catch.                                                                                                                                                                                                                                                                                    |
| 2026-12-31 | CI                 | #7901 (draft): one value re-export made the core barrel load 247 modules; removing it leaves 72. Architecture change: needs the owner or a recorded `consensus_vote`; not merged.                                                                                                                                                                                                                                    |
| 2026-12-31 | review             | QA and security review of #7901 by review agents, not a `consensus_vote`. Guard test rewritten to assert on the import graph.                                                                                                                                                                                                                                                                                        |
| 2026-12-31 | CI                 | #7901 merged on the owner's approval given in the working session; no `consensus_vote` was run. CI vitest import total 1,309.8 s to 736.8 s and wall time 717.0 s to 524.9 s, one run each.                                                                                                                                                                                                                          |
| 2026-12-31 | CI                 | Results, the slow-file verdicts and the sharding blocker recorded in CI_SPEEDUP.md. Sharding needs an owner decision on `governance/required-jobs.json`.                                                                                                                                                                                                                                                             |
| 2026-12-31 | review             | QA and security review of #7902 by review agents, not a `consensus_vote`. Corrected a before-and-after job time that compared a four-run mean with one run.                                                                                                                                                                                                                                                          |
| 2026-12-31 | 0                  | Item 0.5: doc drift list extended to the whole docs tree. A second CI run after #7901 added to CI_SPEEDUP.md; the wall-time saving is not settled.                                                                                                                                                                                                                                                                   |
| 2026-12-31 | review             | QA and security review of #7903 by review agents, not a `consensus_vote`. Added five missed count and version lines and five security-document findings; 0.5 stays partial.                                                                                                                                                                                                                                          |
| 2026-12-31 | 0                  | Items 0.2 and 0.3: six more directories with no importer outside a re-export file; in `orchestrate`, the routed pattern does not choose the executor. A third CI run after #7901 recorded.                                                                                                                                                                                                                           |
| 2026-12-31 | review             | QA and security review of #7904 by review agents, not a `consensus_vote`. The first draft overstated the routing finding: two patterns are unreachable from `orchestrate` and the outcome record is discarded. Corrected.                                                                                                                                                                                            |
| 2026-12-31 | 0                  | Item 0.2: `run` executes four of the eight strategies and refuses the rest; the pattern reasoning on a `run` result does not describe what executed in the research case.                                                                                                                                                                                                                                            |
| 2026-12-31 | review             | QA and security review of the `run` trace by review agents before publishing, not a `consensus_vote`. It refuted two claims in the draft: refusals happen in the selector, and a result can carry AFlow reasoning. The second was not reproduced here and is recorded as reported.                                                                                                                                   |
| 2026-12-31 | 0                  | Item 0.2: among 17 public repositories in the organization, seven import the package, using fourteen exported names, and build against major version 2.                                                                                                                                                                                                                                                              |
| 2026-12-31 | review             | QA and security review of the downstream section by review agents before publishing, not a `consensus_vote`. Corrected the name count from ten to fourteen, removed a false claim that three repositories call the CLI, and corrected what Ecosystem Smoke covers.                                                                                                                                                   |
| 2026-12-31 | 0                  | Item 0.7 drafted as text in TRACKING_DRAFT.md; nothing filed.                                                                                                                                                                                                                                                                                                                                                        |
| 2026-12-31 | review             | QA and security review of the tracking draft by review agents before publishing, not a `consensus_vote`. Corrected which gate each phase waits on, removed a claim that Phase 0 was finished, added four missing items, and made filing owner-only.                                                                                                                                                                  |
| 2026-12-31 | 0                  | Item 0.6: first-run trial on Node 24 without credentials. The install selects 15.5.0 and the server starts; `doctor` exits with an error; audit logging is off until a configuration file exists.                                                                                                                                                                                                                    |
| 2026-12-31 | review             | QA and security review of the Node 24 trial by review agents before publishing, not a `consensus_vote`. Corrected the log-line count and a line reference, and added the other first-run security defaults.                                                                                                                                                                                                          |
| 2026-12-31 | 0                  | Item 0.2: the dev pipeline traced by reading. It sequences seven stages in its own loop, and `run_pipeline` sequences the same stage list on the graph executor.                                                                                                                                                                                                                                                     |
| 2026-12-31 | review             | QA and security review of the dev pipeline trace by review agents before publishing, not a `consensus_vote`. The draft called it the only engine with these stages; `run_pipeline` has the same list. Corrected, with the loops and the stage table.                                                                                                                                                                 |
| 2026-12-31 | 0                  | Item 0.2: the legacy dev pipeline retries (re-plan, re-vote, re-implement); the graph templates run the same stages in one pass and stop on a failed stage. First Gate A question restated.                                                                                                                                                                                                                          |
| 2026-12-31 | review             | QA and security review of the pipeline comparison by review agents before publishing, not a `consensus_vote`. Corrected the policy and no-quorum cells and the claim that edges alone would carry the retries. One difference between the paths was reported to the owner privately.                                                                                                                                 |
| 2026-12-31 | 0                  | Item 0.5: the four security documents read in full against the code. The older halves of two of them name classes, files, limits and workflows that are not in the repository.                                                                                                                                                                                                                                       |
| 2026-12-31 | review             | QA and security review of the security-documents pass by review agents before publishing, not a `consensus_vote`. Corrected the rate-limit, resource-limit, sandbox-caller, redaction, timeout and RegExp-count rows. One further observation was reported to the owner privately.                                                                                                                                   |
| 2026-12-31 | 0                  | Item 0.3: a sample of 20 of the 2,227 unused exports. For 14 the code is live and only a re-export line is unused; three are reached only by tests and three have no use at runtime. None of the 20 is in the public API list.                                                                                                                                                                                       |
| 2026-12-31 | review             | QA and security review of the unused-export sample by review agents before publishing, not a `consensus_vote`. Corrected two classifications (an alias of a live constant; a schema loaded by name from a script) and the count of re-export lines.                                                                                                                                                                  |
| 2026-12-31 | 0                  | The owner answered the Gate A questions in chat (the retries can be built on the graph; public-surface stability is a goal; weekly tool use left open) and approved Gate A. He also said he approves the budget and agrees with the recommendations; no dollar figure was proposed or stated, so the Phase 1 ceiling stays not set.                                                                                  |
| 2026-12-31 | review             | QA and security review of this record by review agents before publishing, not a `consensus_vote`. Three wordings were changed to stay within the owner's words.                                                                                                                                                                                                                                                      |
| 2026-12-31 | 0                  | Run limit recorded in the Budget table in place of a dollar ceiling: subscription CLIs only, nothing through OpenRouter, a pilot of 3 tasks on 2 arms first. The agent proposed it; the owner replied "I approve the merges and your recommendations". This replaces "the Phase 1 ceiling stays not set" in the row above. No model run has been made.                                                               |
| 2026-12-31 | review             | QA and security review of the run-limit record by review agents before publishing, not a `consensus_vote`. Changed "set by the owner" to approved by the owner and worded by the agent, added the three rules the agent holds itself to, recorded the owner's two remarks about probing allowance, and fixed stale ceiling wording on three other pages. The corrections themselves were not reviewed a second time. |
| 2027-01-01 | 0                  | Tracking draft refreshed before filing (#7919): Gate A approved, intent-record wording, nine consolidation family rows and two rows found while fixing other things. The owner's "5- do it" is recorded as covering the drafts as they stood; the added rows wait for him. Nothing is filed yet.                                                                                                                     |
| 2027-01-01 | review             | QA and security review of the refresh by review agents before publishing, not a `consensus_vote`. Corrected three family descriptions, the filing attribution, the Gate A wording and the security note. One claim about `system-review` was confirmed by reading the code, not by running it. The corrections were not reviewed a second time.                                                                      |
| 2026-12-31 | 1                  | Item 1.1, preparation by reading: there is no stage-skip option and the pipeline-eval files are unit tests. Stages are passed by the caller through public API, but a stub for the implement, review or scan stage is dropped unless the harness also wraps the workspace binding. Cost is sized in dispatches, not dollars.                                                                                         |
| 2026-12-31 | review             | QA and security review of the ablation preparation by review agents before publishing, not a `consensus_vote`. Three arm descriptions were wrong and are corrected, the dispatch counts were redone, and a section on running untrusted input was added.                                                                                                                                                             |
| 2026-12-31 | plan               | The owner asked that anything that looks vestigial or redundant be investigated for its original intent before it is changed, and that consolidation come before removal. Added CONSOLIDATION.md, a guardrail, item 2.0 and new wording for Phases 3 and 5.                                                                                                                                                          |
| 2026-12-31 | review             | QA and security review of the consolidation method by review agents before publishing, not a `consensus_vote`. Seven statements in the family table and the migration paragraph were wrong or too strong and are corrected. Added from the reviews: a sweep to find families, a question on where work stopped, a feature matrix, a home for the records, and rules for security-relevant families.                  |
