---
title: Consolidation Method
description: How to investigate a thing that looks vestigial or redundant before deciding to finish, merge, keep or remove it
diataxis: how-to
audience: project
tier: 3
keywords: [simplification, consolidation, provenance, migration, redundancy, refactor]
related_files: [PLAN.md, STATE.md, INVENTORY.md]
---

# Consolidation Method

The owner asked for this on 2026-12-31. The inventory in
[INVENTORY.md](./INVENTORY.md) finds things that look unused or duplicated. It
does not say why they exist. This page sets the rule for what happens between
"this looks redundant" and any change to it.

The rule: nothing is removed, and no two things are merged, until its intent
has been looked up and written down. Consolidation is the first choice.
Removal is the last.

## Why

Two things that look like duplicates here are often not. The inventory already
has examples:

- The legacy dev pipeline and the graph templates run the same stage list. Only
  the legacy one retries.
- `knip` reports 2,227 unused exports. In a sample of 20, 14 were live code
  behind an unused re-export line.
- Six files define a constant named `CHARS_PER_TOKEN`. They are separate
  constants, and one has no user.

A second cause is a migration that stopped part way. The repository has one on
record: `docs/v2/10-migration-plan-v1-to-v2.md` plans six phases from a V1 to
a V2 pipeline, "wrapping before replacing", with a flag per migrated tool.
`pipeline/v2-config.ts` still carries those flags and calls them deprecated.
Where a migration stopped, the old and the new path each hold behavior the
other lacks. Deleting either one loses something.

## The intent record

Before any change to a candidate, write one record. It answers five questions
from evidence, and says so when the evidence is missing.

| Question                                | Where to look                                                                                                                                                                                                        |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What was it for?                        | The commit that added it (`git log --diff-filter=A --follow`), the pull request and issue that commit names, the ADRs in `docs/adr` and `docs/v2/adrs`, `docs/v2`, `docs/archive`, and the file's own header comment |
| Did it get there?                       | The acceptance criteria in that issue or plan, against the code as it is now. Which were met, which were not                                                                                                         |
| What happened after?                    | Later commits to the file, the issue's closing state, any flag that gates it, and whether a successor was started                                                                                                    |
| What does it do that nothing else does? | Read it beside every sibling in its family, and list the behavior only it has                                                                                                                                        |
| Who uses it now?                        | Importers, tests, the tool or command that reaches it, the downstream repositories, and the usage records from item 0.4                                                                                              |

A record cites a commit, an issue, a file and line, or says "not found". "It
looks unused" is not an answer to any of the five.

## Families, not files

A candidate is judged with its siblings. A family is every implementation of
one operation, in the sense the canonical-paths table in `AGENTS.md` uses:
what do I call to do X. The unit of work is one family, with one record per
member, read side by side.

Families the inventory has surfaced so far. Each is a lead, not a finding, and
none has an intent record yet.

| Family                     | Members seen                                                                                                       | What is known                                                                                                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Run a multi-stage pipeline | Legacy `runDevPipeline`; graph templates through `run_pipeline`; the V1 and V2 paths behind the `NEXUS_V2_*` flags | The first two share a stage list; only the legacy one retries. The owner has said the retries can be built on the graph. How the V1 to V2 plan relates to these two is not traced |
| Choose how a goal runs     | The eight strategies of `run`; the six workflow router patterns; `orchestrate`'s own dispatch                      | `run` executes four of eight strategies. Two router patterns are not reachable from `orchestrate`                                                                                 |
| Vote                       | `ConsensusEngine`; `WeightedVoting`; the iterative consensus loop                                                  | `WeightedVoting` has no caller outside tests, and the security document says so                                                                                                   |
| Run a command under policy | `security/sandbox` executor; `cli/sandbox-exec.ts`                                                                 | Two entry points to one allowlist                                                                                                                                                 |
| Count tokens               | `core/token-estimator.ts`; `context/token-counter.ts`; four local constants                                        | Six definitions of one constant name                                                                                                                                              |
| Redact secrets             | `security/output-sanitizer.ts`; `sanitize` in `core/logger.ts`                                                     | Two pattern lists                                                                                                                                                                 |
| Limit request rate         | `mcp/middleware/rate-limiter.ts`; `tool-rate-limiter.ts`                                                           | Not compared                                                                                                                                                                      |
| Coordinate agents          | `agents/coordination`; `agents/collaboration`; `AgentMessageRouter`                                                | `agents/coordination` and `AgentMessageRouter` have no production caller                                                                                                          |
| Island directories         | The six directories in inventory item 0.3                                                                          | No importer outside a re-export file                                                                                                                                              |

## The four outcomes

Each family ends in one written decision. They are listed in the order to
consider them.

1. **Finish.** A migration stopped part way and its goal still holds. Complete
   it: move the behavior the old path still owns to the new path, then retire
   the old one.
2. **Merge.** Several members each do part of the job well. Pick the canonical
   one from the canonical-paths table, or propose one, and bring the others'
   unique behavior into it. The record lists what each member contributes.
3. **Keep.** The members answer different questions. Say which question each
   answers and split the row in the canonical-paths table, as the adapter rows
   there were split.
4. **Remove.** The intent was dropped, superseded or never reached, and no
   unique behavior is left after the first three outcomes were considered. The
   record says which.

A decision to finish or merge names the tests that prove the moved behavior
still works. A behavior is not moved without a test that fails when it is
missing.

## Where this sits in the plan

- Phase 0 leads feed the family list above.
- Phase 2 (Decide) now requires an intent record for every family that
  `DECISIONS.md` touches. A decision without one is not ready for Gate C.
- Phase 3 (Collapse to one engine) is a finish or a merge, not a deletion. It
  starts from the pipeline family's records.
- Phase 5 (Prune) handles only what came out as "remove".

The ablation in Phase 1 answers a different question: which stages earn their
cost. It does not say which implementation of a stage to keep. Both feed
Phase 2.

## What this does not change

The owner-only items in section 4 of [PLAN.md](./PLAN.md) stand. Removing
exported API, touching a governor path and changing architecture still need
the owner. An intent record is evidence for that decision. It is not the
decision.

## First family to trace

The pipeline family, starting from the V1 to V2 plan:

1. Read `docs/v2` and the archived design in `docs/archive/design-v2`.
2. For each of the plan's six phases, find what shipped and what did not.
3. Find what the `NEXUS_V2_*` flags switch today, and what still runs on the
   V1 side.
4. Place the legacy dev pipeline and the graph templates in that history.
5. Write the records and a proposed outcome for the owner.
