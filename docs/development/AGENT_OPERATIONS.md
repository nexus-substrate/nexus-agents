---
title: Agent Operations
description: Task planning, verification, release, and artifact guidance for repository agents
status: canonical
diataxis: how-to
audience: project
tier: 2
load_priority: on-demand
related_files:
  - AGENTS.md
  - docs/development/AGENT_REFERENCE.md
  - docs/development/CONTRIBUTION_GUIDE.md
  - .rules/governance.md
---

# Agent Operations

Read the relevant section when planning a substantial change, verifying a feature,
preparing an artifact, or operating a release. The root behavioral contract and
applicable rules remain in force. This file is protected by the governor review
boundary because it carries operating policy moved from the root instructions.

## Plan and track work

For non-trivial work, inspect the current implementation and applicable constraints,
research uncertain external behavior, and describe the intended change and checks.
Apply the decision triggers in [governance](../../.rules/governance.md) before
committing to architecture, security, breaking-interface, sprint-planning, or
feature-priority decisions. State
alternatives and uncertainty; do not manufacture a choice solely to hold a vote.

Use the research and orchestration tools when available and useful. Prefer `run`
for a goal-level request; use an explicit pipeline or strategy when the task needs
one. Look up current schemas in [ENTRYPOINTS.md](../ENTRYPOINTS.md).

Split a multi-deliverable effort into independently verifiable increments with
dependencies and completion criteria. An epic is useful when there is an actual
epic; a small authorized change can proceed with a concise plan. Follow
[deferred-work tracking](../../.rules/track-deferred-work.md) for concrete scope
cuts and blocked follow-ups. Validate out-of-scope defects under
[the filing gate](../../.rules/discovered-issues.md), search for duplicates, and
keep security findings private. Do not mistake a speculative possibility for a
confirmed bug or create duplicate tracking records.

## Verification and review

Choose checks from `package.json`, the affected package, and current CI. Run
focused tests first, then broaden when a changed interface, boundary, or observed
failure requires it. All required merge gates still apply. For instruction/rule
changes, regenerate with `pnpm governance:inject`, run `pnpm governance:check`,
and check harness alignment and the affected documentation.

Before declaring implementation complete, verify:

- Changed behavior has meaningful test coverage, including relevant error,
  boundary, authorization, and empty-input cases.
- CLI commands, types, exports, routers, and other dispatch points are wired.
- Dependent assertions and documentation reflect the intended behavior. Do not
  change an assertion merely to preserve a defect or silence a failure.
- The independent reviewer inspected the actual diff and necessary surrounding
  code, and reported omissions and unresolved concrete defects.
- The final record distinguishes passing, failing, blocked, and unrun checks.

A missing vote or unavailable adapter is a blocker for the gate that requires it,
not evidence that the gate passed. Authorized preparation may continue. Follow
[governance](../../.rules/governance.md) for live-vote requirements and owner
ratification; an independent review is not a fabricated consensus result.

Treat a governance instrument that misrepresents evidence, disagreement, or review
coverage as a high-priority correctness defect. Empty evidence must not become
approval through a language default. Reviewers must be able to distinguish absent
evidence from a measured negative or positive result.

## Periodic end-to-end validation

Exercise the actual substrate after a release, weekly, after at least three
behavior-affecting fixes since the last run, or when a claim is in doubt. Follow
`skills/e2e-validation/SKILL.md` rather than treating unit tests as proof that the
live integration works.

The pass covers research, quick and full consensus panels, development and graph
pipelines, memory, and audit-chain verification. Use live adapters for claims
about live behavior. Record `BLOCKED` when they are unavailable; simulated votes
or mocks cannot establish that result. Capture redacted observations and file
validated discrepancies through the filing gate. Run only within the authorized
environment and spending scope.

## Release work

Releases are changesets-driven through `.github/workflows/release.yml`.

- A shippable-source PR carries the changeset required by the Changeset Presence
  gate. Use an empty changeset only when there is genuinely no release impact.
- In an authorized release workflow, prioritize an open Version Packages PR
  before accumulating more unrelated release work. Required review and merge
  gates still apply.
- Publish only from `main` and only under the applicable publishing authorization.
  Preparing or reviewing a release does not itself authorize publication.

Read `skills/release/SKILL.md` before a release, and
[the changeset race runbook](../ops/release-changeset-race.md) when diagnosing
version skew.

## Artifact communication

Give each artifact a distinct purpose. Concision limits the report, not the depth
of investigation, verification, or necessary evidence. Preserve material caveats.

| Artifact  | Include                                                                 |
| --------- | ----------------------------------------------------------------------- |
| Commit    | Why the change exists, for a future reader of the history               |
| PR        | The problem, changed behavior, evidence, risks, and review blockers     |
| Changeset | A standalone description of what a package consumer needs to know       |
| Issue     | The observable problem, evidence, proposed scope, and unblock condition |
| Comment   | The new fact, decision, or unresolved question since the last update    |

Do not independently retell the whole investigation in every artifact. A changeset
must stand alone because it becomes release documentation. Keep branch commit
messages concise; verify the resulting squash message when preparing a merge.
Use fully qualified tracker references when an artifact may be copied across
repositories. Put durable rationale in code, documentation, or an ADR rather than
depending on a bare issue number.

Report observed timing or usage only when measured. Do not invent duration
estimates, clock values, token counts, or performance improvements. Use the user's
requested timezone for user-facing schedules and explicit offsets for recorded
times; preserve reliable timestamps supplied by the execution/audit system.

Artifact-purpose guidance is adapted from the existing
[i-have-adhd](https://github.com/ayghri/i-have-adhd) attribution (MIT). The historical
sample statistics are not a continuing measurement and are not repeated here.

## Instructions, checks, and environment

Keep one source for each rule. Use configuration and executable checks for
mechanical requirements; keep judgment and exception handling in the relevant
rule. Load task-specific material through explicit triggers, and verify actual
harness behavior before claiming it is automatically injected.

Use the runtime versions pinned in `package.json`. Configuration details and the
canonical module map live in [Agent Reference](./AGENT_REFERENCE.md). Sandboxing,
credential scope, egress controls, and authenticated audit collection are runtime
responsibilities; prose describes required behavior but does not enforce those
boundaries. Consult the applicable deployment policy before processing data or
using services whose authorization is unclear.
