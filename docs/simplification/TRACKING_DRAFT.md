---
title: Tracking Issues Draft
description: Draft text for the simplification plan's tracking epic and child issues, part approved for filing and part waiting for the owner to see it
diataxis: reference
audience: project
tier: 3
keywords: [simplification, tracking, epic, issues, draft, gate]
related_files: [PLAN.md, STATE.md, INVENTORY.md, CONSOLIDATION.md, CI_SPEEDUP.md, WEBSITE_SPLIT.md]
---

# Tracking Issues Draft

This page holds draft text for item 0.7 of [PLAN.md](./PLAN.md): one epic and
its child issues. Nothing here has been filed yet, so nothing here is tracked
yet. `.rules/track-deferred-work.md` says prose is not tracking.

- **Filing.** On 2026-12-31 the agent listed five items for the owner. The
  fifth bundled housekeeping, including filing these drafts, and the owner
  answered "5- do it". That covers the drafts as they then stood. The rows
  this refresh adds (the consolidation families and the two rows found while
  fixing other things) are not covered until the owner has seen them. This
  line is a record, not an authorization: a session files only when the owner
  tells that session to.
- **No row authorizes work.** "None" under "Unblocked by" means no technical
  dependency. It does not mean an agent may start.
- **Security.** Anything that is a security weakness follows
  `.rules/discovered-issues.md` and is not filed publicly. For the three
  families that are security controls, the comparison of what each member
  refuses stays out of the issue thread.
- **Intent before change.** Rows that once said "wire or delete" now ask for
  an intent record first, per [CONSOLIDATION.md](./CONSOLIDATION.md). The
  outcomes, in order of preference, are finish, merge, keep, remove.

Once the issues are filed they are the record, and this page should be
deleted.

## Epic

**Title:** Simplify nexus-agents: one engine, a smaller surface, a usable
first run

**Body:** Tracks the plan in `docs/simplification/PLAN.md`. Progress and
measurements are in `docs/simplification/STATE.md`. Gate A was approved on
2026-12-31; some Phase 0 items remain open. Gate B closes Phase 1, and Gate C closes Phase 2 and governs Phases 3 to 6.
Children are listed below.

## Children that follow the plan's phases

| Title                              | Why                                                                                                                                                                                                                                                       | Evidence                                       | Unblocked by                                                    |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | --------------------------------------------------------------- |
| Phase 0: what is left after Gate A | Gate A is approved. A first-run trial with a credential was not done, and these issues were not filed                                                                                                                                                     | `STATE.md`, Current table                      | A credential for the trial                                      |
| Phase 1: ablation                  | Measures which dev-pipeline stages earn their cost before anything is changed                                                                                                                                                                             | `PLAN.md` Phase 1; `ABLATION_PREP.md`          | The harness, in another repository; the run limit in `STATE.md` |
| Phase 2: decide per family         | Turns the intent records and the Phase 1 numbers into finish, merge, keep or remove for each family                                                                                                                                                       | `PLAN.md` Phase 2; `CONSOLIDATION.md`          | Gate B                                                          |
| Phase 3: one engine                | Three engines run their own loops beside the graph executor. The owner asked on 2026-12-31 whether the functionality of `run_dev_pipeline` and `run_pipeline` can be combined, and said the aim was a graph workflow whose entry point decides what to do | `INVENTORY.md` section 0.2                     | Gate C                                                          |
| Phase 4: reviewer                  | The decision on the panel's own role is the owner's, because the panel would vote on itself                                                                                                                                                               | `PLAN.md` Phase 4                              | Gate C; owner                                                   |
| Phase 5: consolidate, then prune   | Candidates are listed and none is traced at runtime. Nothing is removed before its intent record exists                                                                                                                                                   | `INVENTORY.md` section 0.3; `CONSOLIDATION.md` | Gate C; owner for any exported API                              |
| Phase 6: adoption                  | One first-run trial found a silent install of an old release; the trial was not clean                                                                                                                                                                     | `INVENTORY.md` section 0.6                     | Gate C                                                          |
| Phase 7: release and look back     | Publishing is an owner action                                                                                                                                                                                                                             | `PLAN.md` Phase 7                              | Phase 6; owner                                                  |

## Children from Phase 0 findings

| Title                                                                      | Why                                                                                                                                                               | Evidence                   | Unblocked by                                |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------- |
| Write intent records for seven directories with no outside importer        | About 10,800 source lines are imported only by re-export files; three of the seven are public API. Each gets an intent record, then finish, merge, keep or remove | `INVENTORY.md` section 0.3 | Gate C; owner for exported ones             |
| In `orchestrate`, the routed pattern does not choose the executor          | Four pattern names reach one executor, and a simple task runs none                                                                                                | `INVENTORY.md` section 0.2 | Gate C                                      |
| `run` result reasoning names a pattern that did not choose what ran        | The reasoning text can describe a pattern unrelated to the strategy that executed                                                                                 | `INVENTORY.md` section 0.2 | Owner decides whether to track              |
| A refused `run` strategy leaves no record naming it                        | No selection or outcome record names the strategy the execute-envelope check refused                                                                              | `INVENTORY.md` section 0.2 | Owner decides whether to track              |
| Say in the agent instructions that `run` executes four of eight strategies | Two governed instruction files say it runs the selected strategy; a reference page omits the limit                                                                | `INVENTORY.md` section 0.2 | Owner; two of the files are governed        |
| The learning loop had no eligible outcomes in the week read                | No outcome record carried the field the distiller requires, and the rules file was empty                                                                          | `INVENTORY.md` section 0.4 | Access to the machine that holds the stores |
| Find why configured Gemini voter seats are answered by another vendor      | 137 of 139 such votes in the week read were answered by a different vendor                                                                                        | `INVENTORY.md` section 0.4 | Access to the machine that holds the stores |
| Correct security documents that overstate current defaults                 | Two listed source files do not exist; a "fails closed" claim sits beside a default of off                                                                         | `INVENTORY.md` section 0.5 | None                                        |
| Correct stale versions and counts in the docs                              | Thirteen rows of wrong statements, from a pattern search known to be incomplete                                                                                   | `INVENTORY.md` section 0.5 | None; fits Phase 6                          |
| Close the gap in the docs drift gate                                       | It failed a page for quoting stale tool counts and does not catch them where they occur                                                                           | `INVENTORY.md` section 0.5 | None                                        |
| Fix first-run defects                                                      | On Node 22 the install silently chose an old release, `doctor` passed the Node check, and `--version` printed a log line first                                    | `INVENTORY.md` section 0.6 | A clean trial on Node 24                    |
| Test the current release against the benchmark repositories                | Seven repositories build against major version 2 and nothing found tests the current release there                                                                | `INVENTORY.md` section 0.2 | Owner; needs work in other repositories     |

## Children from the consolidation method

One issue per family in [CONSOLIDATION.md](./CONSOLIDATION.md). Each asks for
the intent record of every member, the feature comparison, and one proposed
outcome.

| Title                                          | Why                                                                                               | Evidence                           | Unblocked by                                                                                            |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Family: run a multi-stage pipeline             | Four members seen; the first family to trace. The owner asked whether two of them can be combined | `CONSOLIDATION.md`, families table | None for the record; Gate C for any change                                                              |
| Family: run one delegated or orchestrated task | Each of two tools has a newer path behind a flag and an older one                                 | `CONSOLIDATION.md`, families table | None for the record; Gate C for any change                                                              |
| Family: choose how a goal runs                 | Eight strategies of `run` and six workflow router patterns                                        | `CONSOLIDATION.md`, families table | None for the record; Gate C for any change                                                              |
| Family: vote                                   | Four voting implementations                                                                       | `CONSOLIDATION.md`, families table | None for the record; owner for any change, since the panel would vote on itself                         |
| Family: run a command under policy             | Two entry points to one allowlist                                                                 | `CONSOLIDATION.md`, families table | None for the record; a security review for any change. What each member refuses stays out of the thread |
| Family: count tokens                           | Several estimators and constants                                                                  | `CONSOLIDATION.md`, families table | None for the record; Gate C for any change                                                              |
| Family: redact secrets                         | Three redaction sites                                                                             | `CONSOLIDATION.md`, families table | None for the record; a security review for any change. What each member refuses stays out of the thread |
| Family: limit request rate                     | A tool limiter layered on the MCP middleware limiter, and a separate token bucket in the adapters | `CONSOLIDATION.md`, families table | None for the record; a security review for any change. What each member refuses stays out of the thread |
| Family: route messages between agents          | A router and an event bus                                                                         | `CONSOLIDATION.md`, families table | None for the record; Gate C for any change                                                              |

## Children found while fixing other things

Neither row was in the drafts the owner approved for filing. The first was
confirmed by reading the code and not by running it. The second is stated as
a known limit in `.changeset/sandbox-exec-argv.md` and has not been tried on
Windows.

| Title                                               | Why                                                                                                                                                            | Evidence                                                                            | Unblocked by              |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------- |
| `system-review` may always report zero stale issues | Its stale-issue count comes from a `gh` call that does not succeed, and a failed call is counted as zero. The tests replace that call, so they do not catch it | `packages/nexus-agents/src/cli/system-review.ts:139-141`                            | None                      |
| Sandboxed helpers may not start `pnpm` on Windows   | The helpers now start programs without a shell, and `pnpm.cmd` needs one there                                                                                 | `.changeset/sandbox-exec-argv.md`; `packages/nexus-agents/src/cli/system-review.ts` | Re-check on Windows first |

## Children from the CI and website work

| Title                                                    | Why                                                                                                 | Evidence                    | Unblocked by                                                                                                    |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Shard the test job and keep one coverage threshold       | Expected to shorten the longest job; the saving is not measured and the page calls it less pressing | `CI_SPEEDUP.md` proposal 1  | The owner asked for this on 2026-12-31. The pull request edits `governance/required-jobs.json`, so he merges it |
| Scope the accessibility scan on pull requests            | The scan took 10.4 to 14.8 minutes on three documentation changes; it is not required for merge     | `WEBSITE_SPLIT.md` option A | None; the owner asked for this on 2026-12-31                                                                    |
| Repair two unhealthy scheduled workflows                 | Four of the last five scheduled runs of each failed or were cancelled                               | `CI_SPEEDUP.md` proposal 6  | None                                                                                                            |
| Decide whether to move the website to its own repository | Three options are laid out with a recommendation to scope the scan first                            | `WEBSITE_SPLIT.md`          | Owner                                                                                                           |

## Not drafted

- Child issues inside Phase 1. They wait for the harness and for who builds it.
- Issues in other repositories, such as the one for the ablation harness.
