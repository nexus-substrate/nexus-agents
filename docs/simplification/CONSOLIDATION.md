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

Paths are under `packages/nexus-agents/src` unless they start with `docs/`.

## Why

Two things that look like duplicates here are often not. The inventory already
has examples:

- The legacy dev pipeline and the graph templates run the same stage list. Only
  the legacy one retries.
- `knip` reports 2,227 unused exports. In a sample of 20, 14 were live code
  behind an unused re-export line.
- Six files define a constant named `CHARS_PER_TOKEN`. They are separate
  constants, and one has no user.

A second cause is a migration whose completion nobody has checked. The
repository has one on record. `docs/v2/10-migration-plan-v1-to-v2.md` plans six
phases from a V1 to a V2 pipeline, "wrapping before replacing", with a flag per
migrated tool. `pipeline/v2-config.ts` says V2 is now the standard and marks
three of those flags deprecated: `NEXUS_V2_MODE`, `NEXUS_V2_DELEGATE` and
`NEXUS_V2_ORCHESTRATE`. The flags gate `delegate_to_model` and `orchestrate`.
The inventory found that `orchestrate` still runs its own dispatcher. Whether
each phase of that plan finished is not verified. Where a migration stopped
short, the old and the new path each hold behavior the other lacks, and
deleting either one loses something.

## Step 1: find the families

A candidate is judged with its siblings. A family is every implementation of
one operation, in the sense the canonical-paths table in `AGENTS.md` uses:
what do I call to do X.

Inventory leads are one source of families. They are not enough, because they
only show what a tool flagged. Sweep by operation as well:

1. Every MCP tool: what does it run, and does another tool run the same thing?
2. Every row of the canonical-paths table: is there a second implementation of
   that operation anywhere in the tree?
3. Symbols and directories that share a name or a suffix, such as two
   `rate-limiter.ts` files or several `*-router.ts` files.
4. Every design document in `docs/v2`, `docs/adr` and `docs/archive`: what did
   it plan to replace, and is the replaced thing still here?

## Step 2: write the intent record

One record per member, written before any change to it. It answers six
questions from evidence, and says "not found" when the evidence is missing.

| Question                                | Where to look                                                                                                                                                                                                                                                          |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What was it for?                        | The commit that added it (`git log --diff-filter=A --follow` for a file; the earliest commit under a directory), the pull request and issue that commit names, the ADRs in `docs/adr` and `docs/v2/adrs`, `docs/v2`, `docs/archive`, and the file's own header comment |
| Did it get there?                       | The acceptance criteria in that issue or plan, against the code as it is now. Which were met, which were not                                                                                                                                                           |
| Where did it stop, and why?             | The last commit or issue that moved it toward its goal, and the reason given there. This is the place the work was sidetracked, if it was                                                                                                                              |
| What happened after?                    | Later commits, the issue's closing state, any flag that gates it, and whether a successor was started                                                                                                                                                                  |
| What does it do that nothing else does? | Read it beside every sibling and list the behavior only it has                                                                                                                                                                                                         |
| Who uses it now?                        | Importers, tests, the tool or command that reaches it, the downstream repositories, and the usage records from item 0.4                                                                                                                                                |

A record cites a commit, an issue, a file and line, or says "not found". "It
looks unused" is not an answer to any of the six.

Records live in `docs/simplification/families/<family>.md`, one file per
family. Size the record to the thing: a one-line constant gets a one-line
record, and an engine gets a page.

## Step 3: compare the members

Each family file ends in a feature matrix: one row per behavior, one column per
member, and a mark for which member has it. The matrix is what makes a merge
concrete. It shows what each member contributes and what would be lost by
dropping it.

## Step 4: propose one outcome

Each family ends in one written proposal. The outcomes are listed in the order
to consider them.

1. **Finish.** A migration stopped short and its goal still holds. Complete
   it: move the behavior the old path still owns to the new path, then retire
   the old one.
2. **Merge.** Several members each do part of the job well. Pick the canonical
   one from the canonical-paths table, or propose one, and bring the others'
   unique rows from the matrix into it.
3. **Keep.** The members answer different questions. Say which question each
   answers. If that means splitting a row in the canonical-paths table, the
   change goes through a panel and owner ratification, because `AGENTS.md` is
   a governor path.
4. **Remove.** The intent was dropped, superseded or never reached, and no
   unique row is left in the matrix after the first three outcomes were
   considered. The record says which.

A proposal to finish or merge names the tests that prove the moved behavior
still works. A behavior is not moved without a test that fails when it is
missing.

## Security-relevant families

- When a family enforces a security control (sandbox, redaction, rate
  limiting, policy, audit), the merged member keeps the stricter behavior of
  every member on each input. A test per member proves that what it refused,
  redacted or limited before is still refused, redacted or limited.
- A weakness found while writing an intent record is reported to the owner
  privately under the repository's security discovery rule. It does not go
  into the record, this page or a public issue.
- A family with any member on a governor path is finished, merged or removed
  only with owner ratification.
- For these families, the comparison of what each member refuses, redacts or
  limits is not posted in a public issue thread or pull request. It goes to
  the owner privately.

## Families seen so far

Each is a lead. None has an intent record yet, and the sweep in step 1 has not
been run.

| Family                                 | Members seen                                                                                                                                                                          | What is known                                                                                                           |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Run a multi-stage pipeline             | Legacy `runDevPipeline`; graph templates through `run_pipeline`; `PipelineRunner`, which `AGENTS.md` names canonical; the step executor behind `run_workflow`                         | The first two share a stage list; only the legacy one retries. The owner has said the retries can be built on the graph |
| Run one delegated or orchestrated task | `delegate_to_model` and `orchestrate`, each with a V2 path behind a `NEXUS_V2_*` flag and whatever ran before it                                                                      | `orchestrate` runs its own dispatcher. What the V2 path replaced and what it left is not traced                         |
| Choose how a goal runs                 | The eight strategies of `run`; the six workflow router patterns                                                                                                                       | `run` executes four of eight strategies. Two router patterns are not reachable from `orchestrate`                       |
| Vote                                   | `ConsensusEngine`; `WeightedVoting`; `VotingProtocol`; the iterative consensus loop                                                                                                   | `docs/architecture/SECURITY.md` says `WeightedVoting` is not on the live vote path                                      |
| Run a command under policy             | `security/sandbox` executor; `cli/sandbox-exec.ts`                                                                                                                                    | Two entry points to one allowlist                                                                                       |
| Count tokens                           | `core/token-estimator.ts`; `context/token-counter.ts` with its constant in `token-counter-types.ts`; an exported constant in `agents/context-manager-types.ts`; three local constants | Six definitions of one constant name                                                                                    |
| Redact secrets                         | `security/output-sanitizer.ts`; `sanitize` in `core/logger.ts`; `adapters/gateway-redaction.ts`                                                                                       | The first two share one credential list and the logger adds patterns of its own. The third is not compared              |
| Limit request rate                     | `mcp/middleware/rate-limiter.ts` with `tool-rate-limiter.ts` layered on it; `adapters/rate-limiter.ts`                                                                                | The adapter one is a separate token bucket. Not compared                                                                |
| Route messages between agents          | `AgentMessageRouter` in `agents/collaboration`; the collaboration event bus                                                                                                           | `AgentMessageRouter` has no production caller                                                                           |

Two leads are not families yet, because the operation they implement is not
known: `agents/coordination`, and the six directories in inventory item 0.3
that have no importer outside a re-export file. Their first step is the
"what was it for" question.

## Where this sits in the plan

- Phase 0 leads feed the list above.
- Phase 2 (Decide) starts with the intent records, as item 2.0. A decision
  without one is not ready for Gate C.
- Phase 3 (Collapse to one engine) is a finish or a merge, not a deletion. It
  starts from the pipeline family's records.
- Phase 5 (Prune) acts on what Gate C decided: it deletes what came out as
  "remove" and wires up what came out as "finish".

The ablation in Phase 1 answers a different question: which stages earn their
cost. It does not say which implementation of a stage to keep. Both feed
Phase 2.

## What this does not change

The sign-off rules and the owner-only items in section 4 of
[PLAN.md](./PLAN.md) stand. An intent record is evidence for a decision. It is
not the decision.

## First family to trace

The pipeline and delegation families, starting from the V1 to V2 plan:

1. Read `docs/v2` and the archived design in `docs/archive/design-v2`.
2. For each of the plan's six phases, find what shipped and what did not.
3. Find what each `NEXUS_V2_*` flag switches today, and what still runs on
   the other side of it.
4. Place the legacy dev pipeline, the graph templates and `PipelineRunner` in
   that history.
5. Write the records, the matrix and a proposed outcome for the owner.
