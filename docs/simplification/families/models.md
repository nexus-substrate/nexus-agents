---
title: 'Family: Know Which Models Exist'
description: Intent records, feature matrix and a proposed outcome for the model registry, live discovery and the Gemini adapter that runs Antigravity
diataxis: reference
audience: project
tier: 3
keywords: [simplification, consolidation, models, registry, discovery, antigravity, intent]
related_files: [../CONSOLIDATION.md, ../INVENTORY.md, ../PLAN.md]
---

# Family: Know Which Models Exist

The second family traced under [CONSOLIDATION.md](../CONSOLIDATION.md). Read
from source, git history, and GitHub issue and pull request bodies on
2027-01-01. One item comes from a `doctor --live` run the owner made on his own
machine the same day; it is marked where used. Nothing else was run.

Paths are under `packages/nexus-agents/src`. Dates are UTC.

## Summary

The operation is one question asked in several places: which models can this
install reach, and what is known about each (context window, pricing, the name
its tool accepts). Six pieces answer parts of it. None is dead. The newer ones
were each built to replace hand-kept lists, and each stopped at the same point:
shipped behind a switch that is off by default.

| When              | Piece                                                                                                | Issue                                       | What it aimed at                                                        | State on `main`                                   |
| ----------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------- |
| 2026-04-25        | Generated catalog: `config/model-registry.generated.json`                                            | #2193 (file); #3293 (connected, 2026-06-02) | Breadth for the long tail of model ids                                  | Bundled; lowest-priority tier; weekly refresh PR  |
| 2026-05-10        | Unified registry: `config/model-registry.ts`, in-tree entries                                        | #2540, #2546                                | One source for per-model metadata, with a fixed resolution order        | Canonical. In-tree entries are kept by hand       |
| 2026-05-11        | models.dev snapshot: `config/models-dev-snapshot.json`                                               | #2547                                       | Import metadata so it is not typed in                                   | Bundled; weekly refresh PR                        |
| 2026-06-05        | Live discovery: sources for `config/available-models-cache.ts` (the cache itself is from 2026-05-10) | #3403, #3404                                | "Replace hardcoded model IDs" with what the tools report                | Shipped; off unless `NEXUS_DYNAMIC_MODELS` is set |
| 2026-08-09        | Antigravity name map: `config/agy-model-map.ts`                                                      | #4346, #4393, #7423                         | The names the `agy` CLI accepts, when it could not be asked             | Default for the Gemini adapter                    |
| 2026-12-22 and 23 | Antigravity discovery, Codex discovery and direct models.dev refresh                                 | #7837, #7839, #7843                         | Ask each CLI for its models; refresh metadata per user, not per release | Shipped; each off unless its variable is set      |

## Intent records

### Unified registry and in-tree entries

- **What was it for?** #2540 planned eight pull requests for a "unified
  ModelRegistry": one entry per model, resolved in a fixed order. The order in
  the first pull request is operator manifest, in-tree entries, models.dev
  snapshot, an entry derived from the model's identity, then a universal
  default. An unknown model still gets an entry.
- **Did it get there?** Yes. #2546 moved the callers of the older capability
  file and closed on 2026-05-12. `AGENTS.md` names the registry canonical.
- **Where did it stop, and why?** It did not stop. The in-tree tier is
  described in #2540 as entries "measured/validated by us", so it was meant to
  stay hand-kept.
- **What happened after?** The generated catalog was connected as a fourth
  data tier (#3293), below the others.
- **What does it do that nothing else does?** It holds measured values and
  behavior fields that no catalog publishes, and it is the only piece every
  metadata reader goes through.
- **Who uses it now?** 17 non-test files import `in-tree-data`.

### Generated catalog and models.dev snapshot

- **What were they for?** Breadth without typing. #2547 added a sync script
  and a bundled models.dev snapshot. #3293 kept a catalog of about 1,071
  entries as the lowest tier; its loader records an owner decision to connect
  those entries and not drop them.
- **Did they get there?** Yes, as bundled files. Each is refreshed by a weekly
  pull request from a workflow.
- **Where did they stop, and why?** At release time. A bundled file is as old
  as the installed release. #7843 records the cost: a stale bundled snapshot
  left a discovered model at the 4K fallback.
- **What happened after?** #7843 added a refresh that runs for the user.
- **What do they do that nothing else does?** They work offline and in a
  sandbox.
- **Who uses them now?** 7 non-test files import the snapshot and 4 the
  generated catalog.

### Live discovery

- **What was it for?** Epic #3403 is titled "Dynamic model availability +
  discovery (replace hardcoded model IDs)". It cites a model id that returned
  404 after a rename. Its design was approved by two panel votes, with four
  guardrails: advisory and never an allowlist, fail open to the static
  registry, a probe budget that keeps probes out of the routing path, and
  treating fetched catalogs as untrusted input.
- **Did it get there?** Phases 1, 1b, 1c and 2 shipped: an availability
  pre-filter with a cooldown, an OpenRouter catalog source, each tool listing
  its own models, the `list_available_models` tool and its resource, and alias
  resolution.
- **Where did it stop, and why?** In two places. Phase 3, a reconciler and
  health weighting, is marked deferred in the epic's closing status. And the
  header of `config/register-model-sources.ts` says the switch is off for the
  first release and "flips ON in a follow-up once telemetry + QA confirm it".
  No issue or commit that makes that flip was found.
- **What happened after?** The switch, `NEXUS_DYNAMIC_MODELS`, still defaults
  to off. Sources are registered onto the routing cache in one place,
  `composite-router.ts`. The `list_available_models` tool builds the same
  sources whatever the switch says.
- **What does it do that nothing else does?** It reports what this install can
  reach now, and it is the only piece that notices a rename.
- **Who uses it now?** 8 non-test files import the cache. With the switch off
  the routing cache has no sources.

### Direct models.dev refresh

- **What was it for?** #7843: refresh models.dev metadata in the background
  into the user's data directory, so metadata is not tied to a release.
- **Did it get there?** Yes, for those who turn it on. It is enabled by
  `NEXUS_DYNAMIC_MODELS`, and `NEXUS_MODELS_DEV_REFRESH` overrides that in
  either direction. It is skipped in a detected sandbox. The pull
  request lists a fixed keyless download, a lock between processes, a
  six-hour freshness window and an admitted projection of the fields.
- **Where did it stop, and why?** At opt-in. The pull request gives no reason
  beyond following the discovery switch.
- **What does it do that nothing else does?** It is the only piece that
  updates metadata after install without a new release.
- **Who uses it now?** 2 non-test files import it.

### Antigravity name map and discovery, inside the Gemini adapter

- **What was it for?** The adapter in `cli-adapters/adapters/gemini-adapter.ts`
  runs the Antigravity CLI, `agy`. Its file and its arm name still carry the old name, and
  154 lines in 72 non-test files contain the literal `'gemini'`. #4393
  records why a fixed name list exists: on `agy` 1.1.11 the `models`
  subcommand did not return without a terminal, so the tool could not be
  asked. The list in `config/agy-model-map.ts` dates from 2026-08-09 and was
  measured again by hand on `agy` 1.3.5 on 2026-10-15.
- **Did it get there?** For that version. The hang was retested as fixed on
  `agy` 1.1.21 on 2026-08-27, and #4393 closed on 2026-09-30. Its last comment
  says #5085 built on that fix; #5085 was not read for this page.
- **Where did it stop, and why?** #7837 added discovery through `agy models`,
  chosen with `NEXUS_AGY_DEFAULT_MODEL=auto`, and kept the fixed list as the
  default "when the variable is unset". #7862 then used discovery for
  read-only analysis with no pinned model, after "two reviewers hit a retired
  Antigravity default", and kept the ordinary default as it was.
- **What happened after?** On the owner's machine on 2027-01-01, a
  `doctor --live` run printed "Gemini CLI 1.6.7". It reported the binary
  installed and marked authentication as passed, although its own CLI section
  says no authentication check exists for this tool. The live call rejected
  the model name `gemini-3.8-flash-high`, which is the fixed default. The
  version of `nexus-agents` installed there was not determined by that run.
- **What does it do that nothing else does?** It maps a canonical model id to
  the name and effort tier `agy` accepts, and back.
- **Who uses it now?** 3 non-test files import the map and 1 the discovery
  module.

## Feature matrix

| Behavior                                | In-tree entries                    | Bundled catalogs    | Live discovery      | models.dev refresh    | Antigravity map | Antigravity discovery |
| --------------------------------------- | ---------------------------------- | ------------------- | ------------------- | --------------------- | --------------- | --------------------- |
| On by default                           | yes                                | yes                 | no                  | no                    | yes             | no, with one case on  |
| Works offline                           | yes                                | yes                 | no                  | falls back to bundled | yes             | no                    |
| Changes without a new release           | no                                 | no                  | yes                 | yes                   | no              | yes                   |
| Notices a renamed or retired model      | no                                 | no                  | yes                 | no                    | no              | yes                   |
| Holds measured behavior fields          | yes                                | no                  | no                  | no                    | no              | no                    |
| Holds context window and pricing        | yes                                | yes                 | no                  | yes                   | no              | no                    |
| Holds the name the tool accepts         | yes, `cliModelName`, not for `agy` | no                  | yes                 | no                    | yes             | yes                   |
| Reads input from outside the repository | no                                 | no                  | yes                 | yes                   | no              | yes, a local command  |
| Kept current by                         | hand                               | weekly pull request | the running install | the running install   | hand            | the running install   |

## Outcomes the evidence supports

**Finish (proposed).** The direction was chosen in #3403 and approved by two
panels. What is left is the step its own code comment names:

1. Turn live discovery and the models.dev refresh on by default, keeping the
   four guardrails of #3403. The bundled files stay as the offline and sandbox
   fallback and stop being the normal source.
2. Make `agy` discovery the default for the Antigravity arm, with the fixed
   list as the fallback when the command fails.
3. Shrink the in-tree tier to what only measurement can supply. Context
   window, pricing and tool names come from the other tiers.
4. Rename the adapter for Antigravity.

On 2027-01-01 the owner said he would like to stop vendoring a registry and
have model information generated and refreshed for users, and that the Gemini
adapter should be renamed and reworked for Antigravity. That supports steps
1 and 4. Steps 2 and 3 are this page's inference. It is not a Gate C
sign-off.

**Keep as it is.** Fits only if the switch stayed off for a reason that still
holds. None is recorded. The comment asks for telemetry and QA first, and no
record of either was found.

**Remove discovery.** Does not fit. It is the only piece that notices a rename,
and the changes of December 2026 extend it.

What each step needs before it is a change:

- Step 1 changes a default and adds network reads at startup for every user.
  It is an architecture change and a security-relevant one: a `supermajority`
  panel, and the security rules for families in CONSOLIDATION.md.
- Step 4 renames an adapter and a routing arm. Config, environment variables
  and voter seat pins that say `gemini` are public surface, so this is a
  breaking change unless the old name keeps working as an alias.
- Step 2 runs `agy models` by default, so it is security-relevant and takes
  the same panel as step 1: fixed arguments, no shell, a timeout, and only
  where the Antigravity arm is already in use.
- Step 3 is smaller and can be tested on its own.

Step 1 also needs these conditions written into the change:

- An explicit off value for each switch keeps working.
- An install with no network, in a sandbox or in CI starts with no error and
  no added delay, and uses the bundled files.
- Requests go only to fixed hosts, carry no repository or user data, and send
  a credential only to the vendor that issued it.
- Fetched catalog content and `agy models` output are data. They never supply
  a command, argument, URL, file path or credential, and a model id is checked
  against an admitted pattern before it reaches a subprocess.
- Fetched metadata cannot override an operator manifest or an in-tree entry.

This is an architecture decision for Gate C.

## What is missing for the decision

- The telemetry and QA the June comment waited for. What would count as
  enough was not written down.
- The model names `agy` 1.6.7 reports. The discovery parser keeps only ids
  that begin with `gemini-`; whether 1.6.7's ids do is not known.
- Whether the failure on the owner's machine also explains voter seats that
  another vendor answered (issue #7935). The failover path was not read
  against that error.
- How much of the in-tree tier is measured and how much duplicates a catalog.
- What a user on a release older than 2026-12-22 gets from `agy` today.

## Not checked

- The drift scripts (`scripts/check-agy-model-drift.ts`,
  `scripts/check-model-string-drift.ts`) and `config/model-drift.ts`.
- `config/model-catalog-admission.ts` and `config/model-catalog-ssrf.ts`,
  beyond their names. Their validation is reviewed before step 1, and the
  result goes to the owner privately, as CONSOLIDATION.md requires.
- The operator manifest overlay and `nexus-agents registry refresh`.
- `cli-adapters/adapters/codex-discovery.ts` (#7839), which sits behind the
  same switch as live discovery. It has no intent record here.
- #5085, and the child issues of #3403 other than #3404.
- Every importer count is a search for a file name in non-test source, not a
  trace of what runs.
