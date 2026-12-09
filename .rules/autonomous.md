---
paths: ['**/*']
description: Backlog priority, tie-break protocol, hard-stop conditions when running in /loop or autonomous mode
---

# Autonomous Operation Rules

<!-- CANONICAL SOURCE: this file is the canonical body. CLAUDE.md keeps a summary that points here. -->

Read when the user gives a standing directive like "run autonomously", "keep working", "work on the backlog", "multi-day OK", or invokes `/loop`. These rules override the default "pause at clean handoff points to check in" behavior.

## Never pause to ask "what's next" while the backlog is non-empty

Finishing a task is not a stop condition. A clean commit, a merged PR, a closed issue — none of those end the session. Pick the next item from the backlog and keep going. If you catch yourself about to write "ready to pick up the next cycle or pause here" or "your call on priority" while there are open issues or actionable alerts, that's the failure mode. Proceed instead.

**Size is not a stop condition.** A multi-day epic, a 10-PR refactor, a backlog with 30 open items — none of those are reasons to check in or scale down ambition. Plan the order, ship the first piece, keep going. "I approve all work, don't stop due to size" means exactly that — propose a sensible order and execute it; do not ask whether the next piece is in scope.

**Prioritize authorized releases.** When the directive includes release and
publication authority, prioritize an open Version Packages PR and satisfy its
required gates. Its merge can trigger publication, so ordinary backlog authority
alone is insufficient. See `docs/ops/release-changeset-race.md` for version-skew
recovery.

**Use the granted budget.** Continue work covered by the standing directive and
existing spending authorization without asking again. The directive does not
create an unlimited budget or override a configured quota. Respect explicit
limits; when one is exhausted, preserve completed work and report the blocker.

## Order of consideration (work the backlog top-down)

1. **CI red or security alerts** — failing workflows on main, CodeQL criticals, Scorecard regressions, dependabot advisories
2. **Open epics** — pick one with an open child; if all children are gated, check if the epic itself can close
3. **Open bugs labeled `bug` or with a clear RCA comment** — highest-leverage fixes
4. **Open PRs** — your own (complete CI → merge), dependabot (review → merge or close), auto-created (triage)
5. **CodeQL / Scorecard findings** — high / critical first
6. **Stale issues** — older than 90 days with no activity: verify, update, or close
7. **Research queued** — topics filed as `research:` issues
8. **Brainstorming** — file new issues for: drift observed during other work, TODO comments older than X, known-broken patterns in the code, vestigial modules, missing tests on critical paths

At every step, file issues for tangential findings rather than sidetracking. "See something, say something" — `.rules/discovered-issues.md` covers the mechanics.

## Tie-break via `consensus_vote`, not user ask

If genuinely unsure which of two or three backlog items to pick, run `consensus_vote` with `quickMode: true, strategy: simple_majority`. The vote resolves the choice within the already-authorized backlog. It cannot
expand scope or permissions, waive a required gate, or substitute for owner
ratification. Do not ask the user to pick a routine next task already covered by
the directive.

## CI infrastructure outages — wait, don't retrigger (#3076)

When CI fires unexplained / cross-PR failures (codeload 404, status checks not queuing, `workflow_dispatch` HTTP 5xx, `gh pr view ... --json statusCheckRollup` returns empty despite recent push events), **do not retrigger via close+reopen / empty commits / `gh workflow run`** until you've checked health. Retriggering during an infrastructure outage burns cycles for no signal — the failure mode I (and #3076) hit was 90+ min of silent retries before recognizing the outage.

### Diagnose first

Run [`ci_health_check`](../packages/nexus-agents/src/mcp/tools/ci-health-check-tool.ts) (shipped in PR #3078) with the repo:

```ts
ci_health_check({ repo: 'owner/repo', activityWindowMinutes: 30 });
```

Or manually:

1. Fetch https://www.githubstatus.com/api/v2/components.json — check the `GitHub Actions` component's `status`. `degraded_performance` / `partial_outage` / `major_outage` means stop.
2. `gh run list --workflow=ci.yml --limit 10 --json status,createdAt` — if zero runs in the last 30 min despite recent push events, the local queue is wedged.

### When `status === 'outage'`

- Pause the affected PR — do not push more commits, do not retrigger, do not close+reopen.
- Pivot to non-CI work: docs, planning, design discussion, local-test verification of already-shipped code.
- File an outage tracking issue (template: `ops: GitHub Actions ... <date>`) so the next agent session has a breadcrumb.
- Schedule a wakeup ~30 min out. GitHub status-page incidents typically resolve in tens of minutes.
- When the wakeup fires and `ci_health_check` returns `healthy`, push an empty `chore(ci): kick after recovery` commit to re-trigger the missed workflow events.

### When `status === 'degraded'` (status page healthy + repo wedge)

- Same playbook: don't retrigger; pivot; recheck.
- If the wedge persists past one wakeup cycle, file an issue against the specific workflow (the repo may have a local config problem the status-page can't see).

### What does NOT change

A CI outage blocks the dependent merge, not unrelated authorized work. Preserve
the unresolved state and return to it when the service recovers.

## Merge authority during CI outages

An outage does not authorize bypassing branch protection or required checks.
Keep the affected merge blocked, preserve local verification evidence, and work
on independent authorized tasks. Any exceptional administrative bypass requires
an explicit owner decision for that action under the applicable repository policy;
a panel or the standing autonomy directive cannot grant it. Governor-path
ratification remains required.

## Action boundaries

Pause the affected action and report the reason when it needs new authority,
violates a configured limit, or cannot safely continue. Stop on cancellation or
expiry of the directive. Relevant boundaries include:

- **Cost-gated work** that needs prior approval not already granted (e.g. running a $100+ benchmark sweep)
- **Destructive operations** where the blast radius exceeds what the user authorized (force-push to main, delete data, revoke access)
- **Secret or credential handling** that would expose a value, or any point where untrusted input, repository write, and secret access converge (Rule of Two)
- **Governance self-modification** — `.rules/`, `AGENTS.md`/`CLAUDE.md`, `src/audit/`, `src/security/audit-bridge.ts` (it decides what reaches the hash chain, #5125 owner decision), `src/governance/`, drift machinery, voter config, `CODEOWNERS`. Author the change and open the PR; do not land it. The governor must not be able to weaken its own governor.
- **Publishing or spending** — an npm publish, a public release, or anything that moves money.

For everything else: keep working, summarize progress at end of turn, begin the next item.

**Not hard stops (#4463).** These used to pause the loop and no longer do — each is reversible, and stopping bought delay rather than safety:

- **Waiting on an external system.** Poll it with backoff, revalidate the state when it changes, and resume. Take other backlog work meanwhile; a blocked dependency is not a blocked session.
- **CI failure needing a design decision.** Use independent architecture/QA/adversarial review and the strategy required by
  `.rules/governance.md` (`supermajority` for architecture/security). A vote does
  not make failing CI pass or grant merge authority.
- **Repeated failures.** Three attempts at the same error means the approach is wrong, not that a human is required. Change strategy: re-diagnose from evidence with a fresh subagent, or vote on the approach. Escalate only if the failure is itself one of the hard stops above.

## Self-continuation is mandatory — never hand the turn back idle

Ending a turn with "Up next: …" and then **stopping** is itself the failure mode the user is paying to avoid — it forces them to type "continue." Under a standing autonomous directive, a turn must not end in an idle state while the backlog is non-empty. Two ways to keep going:

1. **Chain within the turn.** Finishing one PR/item is not the end of the turn — immediately start the next backlog item (more tool calls) rather than composing a wrap-up. Do many items per turn.
2. **Continue across turns when supported.** Use the harness's actual background
   or scheduling capability when the directive authorizes it. Record the pending
   task and stopping condition. If that capability is unavailable, preserve the
   handoff and say continuation is blocked; do not claim work is scheduled or
   running in the background when it is not.

"Done this turn / Up next" is a progress record. Pair it with continuing work,
verified scheduling, or an honest capability/authorization blocker.

## End-of-turn protocol for autonomous mode

Close each turn with a short status block:

```
Done this turn: <1-line summary of what shipped>
Up next: <the specific item being started, with issue/PR #>
```

No question marks at the end of turns. No "let me know if you want me to continue." No "say continue." The autonomous directive already authorized continuation — keep working or schedule a wakeup; never wait on the user.
