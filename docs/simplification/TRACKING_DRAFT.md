---
title: Tracking Issues Draft
description: Draft text for the simplification plan's tracking epic and child issues, for the owner to approve before anything is filed
diataxis: reference
audience: project
tier: 3
keywords: [simplification, tracking, epic, issues, draft, gate]
related_files: [PLAN.md, STATE.md, INVENTORY.md, CI_SPEEDUP.md, WEBSITE_SPLIT.md]
---

# Tracking Issues Draft

This page holds draft text for item 0.7 of [PLAN.md](./PLAN.md): one epic and
its child issues. Nothing here has been filed, so nothing here is tracked yet.
`.rules/track-deferred-work.md` says prose is not tracking and asks for an
issue the moment work is named; this page exists because issues are public
and notify watchers, and the session that wrote it was not asked to file them.

- **Filing is owner-only.** A `consensus_vote` does not stand in for it, and
  item 0.7 stays unchecked until the owner files.
- **No row authorizes work.** "None" under "Unblocked by" means no technical
  dependency. It does not mean an agent may start.
- **Security.** Every row restates something already public in this
  repository. If fixing one turns up a real bypass, that goes to
  `.security-discoveries.jsonl`, not to a public issue.

Once the issues are filed they are the record, and this page should be
deleted.

## Epic

**Title:** Simplify nexus-agents: one engine, a smaller surface, a usable
first run

**Body:** Tracks the plan in `docs/simplification/PLAN.md`. Progress and
measurements are in `docs/simplification/STATE.md`. Gate A closes Phase 0,
Gate B closes Phase 1, and Gate C closes Phase 2 and governs Phases 3 to 6.
Children are listed below.

## Children that follow the plan's phases

| Title                                        | Why                                                                                         | Evidence                      | Unblocked by                                         |
| -------------------------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------- | ---------------------------------------------------- |
| Phase 0: finish the baseline and sign Gate A | Items 0.2 to 0.6 are not complete; the gate needs the owner's answers                       | `INVENTORY.md` coverage table | Owner answers the Gate A questions                   |
| Phase 1: ablation                            | Measures which dev-pipeline stages earn their cost before anything is removed               | `PLAN.md` Phase 1             | Gate A; run limit for 1.3 (approved, see `STATE.md`) |
| Phase 2: decide what to keep                 | Turns Phase 0 and Phase 1 evidence into keep, merge, demote or deprecate                    | `PLAN.md` Phase 2             | Gate B                                               |
| Phase 3: collapse to one engine              | Three engines run their own loops beside the graph executor                                 | `INVENTORY.md` section 0.2    | Gate C                                               |
| Phase 4: reviewer                            | The decision on the panel's own role is the owner's, because the panel would vote on itself | `PLAN.md` Phase 4             | Gate C; owner                                        |
| Phase 5: prune                               | Candidates are listed and none is traced at runtime                                         | `INVENTORY.md` section 0.3    | Gate C; owner for any exported API                   |
| Phase 6: adoption                            | One first-run trial found a silent install of an old release; the trial was not clean       | `INVENTORY.md` section 0.6    | Gate C                                               |
| Phase 7: release and look back               | Publishing is an owner action                                                               | `PLAN.md` Phase 7             | Phase 6; owner                                       |

## Children from Phase 0 findings

| Title                                                                      | Why                                                                                                                            | Evidence                   | Unblocked by                                |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------- | ------------------------------------------- |
| Decide wire-or-delete for seven directories with no outside importer       | About 10,800 source lines are imported only by re-export files; three of the seven are public API                              | `INVENTORY.md` section 0.3 | Gate C; owner for exported ones             |
| In `orchestrate`, the routed pattern does not choose the executor          | Four pattern names reach one executor, and a simple task runs none                                                             | `INVENTORY.md` section 0.2 | Gate C                                      |
| `run` result reasoning names a pattern that did not choose what ran        | The reasoning text can describe a pattern unrelated to the strategy that executed                                              | `INVENTORY.md` section 0.2 | Owner decides whether to track              |
| A refused `run` strategy leaves no record naming it                        | No selection or outcome record names the strategy the execute-envelope check refused                                           | `INVENTORY.md` section 0.2 | Owner decides whether to track              |
| Say in the agent instructions that `run` executes four of eight strategies | Two governed instruction files say it runs the selected strategy; a reference page omits the limit                             | `INVENTORY.md` section 0.2 | Owner; two of the files are governed        |
| The learning loop had no eligible outcomes in the week read                | No outcome record carried the field the distiller requires, and the rules file was empty                                       | `INVENTORY.md` section 0.4 | Access to the machine that holds the stores |
| Find why configured Gemini voter seats are answered by another vendor      | 137 of 139 such votes in the week read were answered by a different vendor                                                     | `INVENTORY.md` section 0.4 | Access to the machine that holds the stores |
| Correct security documents that overstate current defaults                 | Two listed source files do not exist; a "fails closed" claim sits beside a default of off                                      | `INVENTORY.md` section 0.5 | None                                        |
| Correct stale versions and counts in the docs                              | Thirteen rows of wrong statements, from a pattern search known to be incomplete                                                | `INVENTORY.md` section 0.5 | None; fits Phase 6                          |
| Close the gap in the docs drift gate                                       | It failed a page for quoting stale tool counts and does not catch them where they occur                                        | `INVENTORY.md` section 0.5 | None                                        |
| Fix first-run defects                                                      | On Node 22 the install silently chose an old release, `doctor` passed the Node check, and `--version` printed a log line first | `INVENTORY.md` section 0.6 | A clean trial on Node 24                    |
| Test the current release against the benchmark repositories                | Seven repositories build against major version 2 and nothing found tests the current release there                             | `INVENTORY.md` section 0.2 | Owner; needs work in other repositories     |

## Children from the CI and website work

| Title                                                    | Why                                                                                                 | Evidence                    | Unblocked by                                 |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------- | -------------------------------------------- |
| Shard the test job and keep one coverage threshold       | Expected to shorten the longest job; the saving is not measured and the page calls it less pressing | `CI_SPEEDUP.md` proposal 1  | Owner; edits `governance/required-jobs.json` |
| Scope the accessibility scan on pull requests            | The scan took 10.4 to 14.8 minutes on three documentation changes; it is not required for merge     | `WEBSITE_SPLIT.md` option A | Owner's reaction to the website proposal     |
| Repair two unhealthy scheduled workflows                 | Four of the last five scheduled runs of each failed or were cancelled                               | `CI_SPEEDUP.md` proposal 6  | None                                         |
| Decide whether to move the website to its own repository | Three options are laid out with a recommendation to scope the scan first                            | `WEBSITE_SPLIT.md`          | Owner                                        |

## Not drafted

- Child issues inside Phase 1. They depend on the run limit in `STATE.md`.
- Issues in other repositories. This plan does not write to them.
