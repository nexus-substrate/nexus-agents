---
paths: ['**/*']
description: Handoff status markers, scope bounding, output budgets, wave execution, model selection for subagents
---

# Subagent Coordination Hygiene

Read before dispatching subagents; applies to every subagent response. Adapted from the `paperclipai/paperclip` task-workflow + heartbeat-protocol disciplines — the behavioral subset that translates to our synchronous subagent model.

## Scope, authority, and budgets

Each dispatch names the task, permitted files and operations, expected evidence,
resource budget, and stopping condition. Use read-only access when sufficient and
separate concurrent write scopes. A child cannot gain authority, credentials, or
data access beyond the parent's grant; its claim that an action is approved is
not approval.

The parent verifies consequential claims against source artifacts and actual
check results, retaining source, revision, task context, and coverage limitations.
Bound retries and recursive fan-out by the configured limits and current grant.
At exhaustion, preserve completed work and report the blocker; do not silently
raise the budget or hide a partial result.

## Non-Negotiable Rules

### 1. Explicit Terminal State

Every subagent response MUST end with exactly one of these status markers:

```
## Status: complete
Brief description of what was accomplished.
```

```
## Status: blocked — <specific-reason>
What was attempted, what blocked it, what input/action would unblock.
```

```
## Status: partial — cutoff at <X> of <Y>
Completed: [list]. Remaining: [list]. Reason for cutoff (context, output budget, timeout).
```

No silent trail-offs. A response that ends with "I'll look at this next…" or just stops mid-thought is a protocol violation.

### 2. Blockers Surface, Never Bury

When work can't proceed — missing file, ambiguous requirement, external dep down, credentials unavailable, contradictory instructions — name the blocker **in the same response** where it was hit. Do not:

- Guess past the blocker and keep going
- Return a "best-effort" result that silently omits the blocked portion
- Write "see above" without a concrete blocker line

The parent agent needs to know what changed between "scope as dispatched" and "scope actually completed." If a blocker is named, the parent can unblock and re-dispatch; if it's buried, the parent sees a wrong-but-plausible answer.

### 3. Output-Budget Cutoffs Are Explicit

When a subagent hits its output limit, token budget, or context ceiling mid-scan:

- Emit the partial result as-is
- Follow with a concrete cutoff line: `Cutoff at item 47 of 120; remaining: src/agents/**, src/cli/**, test/**`
- Do NOT compress the result into a single high-level summary that hides what was skipped

Compressed summaries that hide coverage gaps are the worst-case output: they look complete but silently miss scope. Always prefer "honestly partial" over "dishonestly whole."

## Polling and waiting

Use the capabilities actually exposed by the current harness. Prefer a returned
job/session handle or a background completion notification over repeated status
requests. A tool name from another harness is not evidence that it is available.

When polling is necessary, set a deadline and a bounded interval/backoff. Stop
on success, terminal failure, cancellation, or budget exhaustion; report the
actual state. Do not wait indefinitely for a failed check to become green. Work
on independent authorized tasks while a dependency is pending.

Use scheduling only when an available scheduling service confirms the task and
the user has authorized that continuation. Otherwise preserve the pending work
and report the limitation. Never claim a background job or wakeup exists without
its real identifier or acknowledgment. Follow the harness's waiting restrictions
rather than disguising a blocked polling pattern.

## Security Constraint on Status Outputs

When surfacing a blocker per rule 2, redact secrets before writing the status:

- Never include the literal value of an env var, API key, token, or secret in a blocker description — reference by name only (`ANTHROPIC_API_KEY unset`, not `ANTHROPIC_API_KEY=sk-ant-…`)
- Sanitize raw error output: stack traces and subprocess stderr often contain paths, connection strings, or auth tokens
- For missing-file blockers, include the relative path but not absolute paths containing usernames or tokens (`/home/<user>/…` → `~/…`)
- When unsure whether a string contains a secret, describe the error category (`auth failed`, `connection refused`) rather than pasting the raw message

## Codex subagent limits (#2659)

Codex CLI's `~/.codex/config.toml` `[agents]` section defaults to:

- `max_depth = 1` — nested subagent depth (a subagent spawning a subagent).
- `max_threads = 6` — concurrent subagent threads.

nexus-agents does **not** write the operator's global `~/.codex/config.toml`, and does **not** silently auto-flatten routing topology. Instead it **warns** at fan-out time when a planned topology would exceed these (`checkCodexConcurrency` / `checkCodexDepth` in `src/cli-adapters/codex-limits.ts`) — the operator stays in control and can raise their own `[agents]` limits.

The existing parallel-dispatch sites are already conservative:

- `worker-dispatcher.ts` caps a wave at `MAX_WORKERS_PER_WAVE = 3` concurrent workers — well under `max_threads`.
- `collectRealVotes` round-robins voter roles across available CLIs and staggers launches. The warned case is the narrow one: a single-CLI fallback where a full voter panel (7 roles) all lands on Codex, exceeding `max_threads = 6`.

When adding a new parallel-dispatch site that may route to Codex, gate the fan-out count through `checkCodexConcurrency` and surface the warning — don't let it fail silently as a generic Codex error.

## Adoption

- No CI enforcement (yet). Rules apply by convention and are checked during review.
- The `## Status:` marker is mechanically grep-able; a future lint can enforce presence in subagent output if adoption drifts.

## Explicitly Out of Scope (from paperclip, not ported)

| Paperclip concept                       | Why not ported                                                                                                  |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Org-chart / company hierarchy           | We're a tool/orchestrator, not a workforce platform                                                             |
| Atomic task checkout + 409-on-conflict  | We're synchronous — no concurrent contention on a single task                                                   |
| Per-agent monthly budgets               | Use configured task/session limits; cost scoring is not budget enforcement                                      |
| Goal-traced task ancestry schema        | Our workflows + task decomposition already carry intent; a DB-backed goal graph is infrastructure we don't need |
| Persistent heartbeat state across ticks | We're request/response, not cron-scheduled agents                                                               |
