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

This page holds the text for item 0.7 of [PLAN.md](./PLAN.md): one epic and
its child issues. Nothing here has been filed. Filing is the owner's call,
because issues are public and notify watchers. Once filed, the issues are the
record and this page should be deleted.

Each child gives what it covers, why it exists, where the evidence is, and
what unblocks it. "Owner" marks an item that a vote or a review cannot settle
under the plan's guardrails.

## Epic

**Title:** Simplify nexus-agents: one engine, a smaller surface, a usable
first run

**Body:** Tracks the plan in `docs/simplification/PLAN.md`. Progress and
measurements are in `docs/simplification/STATE.md`. Phases 1 to 7 each wait on
the gate before them. Children are listed below.

## Children that follow the plan's phases

| Title                                             | Why                                                                          | Evidence                      | Unblocked by                        |
| ------------------------------------------------- | ---------------------------------------------------------------------------- | ----------------------------- | ----------------------------------- |
| Phase 0: finish baseline and sign Gate A          | Items 0.3, 0.4, 0.5 and 0.6 are partial; the gate needs the owner's answers  | `INVENTORY.md` coverage table | Owner answers the Gate A questions  |
| Phase 1: ablation of the reviewer and the engines | Shows which components earn their cost before anything is removed            | `PLAN.md` Phase 1             | Gate A; owner sets a spending limit |
| Phase 2: decide what to keep                      | Turns the Phase 1 numbers into a decision                                    | `PLAN.md` Phase 2             | Phase 1 results                     |
| Phase 3: collapse to one engine                   | Three engines run their own loops beside the graph executor                  | `INVENTORY.md` section 0.2    | Gate B                              |
| Phase 4: reviewer placement and promotion         | The panel's own role is an owner decision                                    | `PLAN.md` Phase 4             | Gate B; owner                       |
| Phase 5: prune                                    | Candidates are listed and none is traced at runtime                          | `INVENTORY.md` section 0.3    | Gate C                              |
| Phase 6: adoption                                 | A first run on a supported Node version installed a release seven majors old | `INVENTORY.md` section 0.6    | Phase 5                             |
| Phase 7: release and look back                    | Publishing is an owner action                                                | `PLAN.md` Phase 7             | Phase 6; owner                      |

## Children from Phase 0 findings

| Title                                                                        | Why                                                                                                 | Evidence                   | Unblocked by                            |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------- | --------------------------------------- |
| Decide wire-or-delete for seven directories nothing imports                  | About 10,800 source lines sit behind re-export files with no other importer                         | `INVENTORY.md` section 0.3 | Gate C; owner for exported ones         |
| `run` result reasoning names a pattern that did not choose what ran          | The reasoning text on a result can describe a pattern unrelated to the strategy that executed       | `INVENTORY.md` section 0.2 | Owner decides whether to track          |
| State in the agent instructions that `run` executes four of eight strategies | Two instruction files and one reference page read as if it runs all of them                         | `INVENTORY.md` section 0.2 | Owner; the files are governed           |
| Correct security documents that describe protections that are not there      | Two listed source files do not exist; a "fails closed" claim sits beside a default of off           | `INVENTORY.md` section 0.5 | None                                    |
| Correct stale versions and counts in the docs                                | Thirteen wrong statements found by a pattern search that is known to be incomplete                  | `INVENTORY.md` section 0.5 | None; fits Phase 6                      |
| Close the gap in the docs drift gate                                         | It failed a page for quoting stale tool counts and does not catch them where they occur             | `INVENTORY.md` section 0.5 | None                                    |
| Test the current release against the benchmark repositories                  | Seven repositories build against a release thirteen majors behind and nothing tests the current one | `INVENTORY.md` section 0.2 | Owner; needs work in other repositories |
| Find why configured Gemini voter seats are answered by another vendor        | 137 of 139 such votes in the week read were answered by a different vendor                          | `INVENTORY.md` section 0.4 | Access to the machine that votes        |

## Children from the CI and website work

| Title                                                    | Why                                                                                 | Evidence                    | Unblocked by                                 |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------- | --------------------------- | -------------------------------------------- |
| Shard the test job and keep one coverage threshold       | The largest remaining reduction; needs a merge job the required-jobs policy forbids | `CI_SPEEDUP.md` proposal 1  | Owner; edits `governance/required-jobs.json` |
| Scope the accessibility scan on pull requests            | The scan takes 10 to 15 minutes on any docs change                                  | `WEBSITE_SPLIT.md` option A | Owner's reaction to the website proposal     |
| Repair two unhealthy scheduled workflows                 | Most recent runs of two scheduled workflows failed or were cancelled                | `CI_SPEEDUP.md` proposal 6  | None                                         |
| Decide whether to move the website to its own repository | Three options are laid out with a recommendation to wait                            | `WEBSITE_SPLIT.md`          | Owner                                        |

## Not drafted

- Anything for Phase 1 beyond its title. Its child issues depend on what the
  owner allows it to spend.
- Issues in other repositories. This plan does not write to them.
