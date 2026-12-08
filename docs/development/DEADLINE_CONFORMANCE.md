---
title: Deadline conformance tests
description: Reproduce and extend deterministic deadline, cancellation, and replay tests
diataxis: how-to
audience: project
tier: 3
keywords: [deadline, timeout, cancellation, replay, fast-check, testing]
related_files:
  - docs/development/CONTRIBUTION_GUIDE.md
  - packages/nexus-agents/src/testing/__tests__/deadline-conformance/fixtures.ts
---

# Deadline conformance tests

Use this suite when changing a timeout resolver, a timer-owning handler, CLI retry or queue admission, or MCP job submission. It exercises production boundaries with virtual time, local transport, and disposable storage.

## Run and replay

Run these commands from the repository root after installing its pinned dependencies.

```bash
pnpm --filter nexus-memory --fail-if-no-match build
pnpm --dir packages/nexus-agents exec vitest run src/testing/__tests__/deadline-conformance --reporter=dot
```

The suite runs in the usual Vitest configuration. Its fast-check properties use seed `20261207` and 32 cases per property. Fast-check prints a seed, a shrink path, and the smallest counterexample it found. Replace the example values below with the reported seed, path, and property name.

```bash
DEADLINE_CONFORMANCE_SEED=42 DEADLINE_CONFORMANCE_PATH='0' \
  pnpm --dir packages/nexus-agents exec vitest run src/testing/__tests__/deadline-conformance \
  -t 'charges each attempt' --reporter=verbose
```

The seed and path variables apply only to the test harness. Use another seed by omitting the path. Quote an empty shrink path as `''`. Keep the seed, path, starting SHA, and exact failing assertion in review evidence. If a fixture requires a location outside Git, set `VITEST_SYSTEM_TMPDIR` to a writable scratch directory with no Git ancestor.

## What prompted these tests

- The stdio review pilot returned the server's 30,000 ms `pr_review` timeout while the panel still used an 890,000 ms cutoff. The early response could beat the structured reviewer error, and sync cancellation could leave reviewer work running through aggregation. [#7792](https://github.com/nexus-substrate/nexus-agents/pull/7792)
- A 20,000 ms proposed panel budget became 150,000 ms, and a 30,000 ms async guard could produce a 150,000 ms inner duration. The shared reserve now fits below the actual guard. The effective request resolver prefers an explicit override, then a security per-tool value, then the runtime class. [#7793](https://github.com/nexus-substrate/nexus-agents/pull/7793)
- On the pinned legacy SDK, progress at 600 ms allowed a response at 1,000 ms to pass an 800 ms total option when the idle timeout was 700 ms. The transport test in `mcp/sdk-facade/request-deadline.test.ts` records that version-specific behavior. The production client uses an independent signal to enforce the remaining total. [#7796](https://github.com/nexus-substrate/nexus-agents/pull/7796)

| Fixture                 | Boundary exercised                                                      | Invariant                                                                                                                                                                                                                                               |
| ----------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `budget.test.ts`        | Shared guard math, registered wrappers, and panel deadline resolver     | The inner duration stays below the hard guard. Zero remaining is valid. An invalid timer dispatches no work. Setup consumes the parent deadline, and a detached job selects its own lifetime.                                                           |
| `queue.test.ts`         | Real same-CLI voter scheduler                                           | A waiting seat uses the original panel cutoff. A seat waiting at or past that cutoff starts nothing. A running seat receives abort and cannot turn its late settlement into a successful vote.                                                          |
| `retry.test.ts`         | Real CLI retry loop and abortable backoff                               | Starts fit in one monotonic budget, including work and backoff. The retry refuses a delay that reaches the cutoff. Caller cancellation during a wait settles before another attempt.                                                                    |
| `mcp-lifecycle.test.ts` | Local SDK transport, review dispatch, job tools, and persisted evidence | Losing the acknowledgement leaves the detached body active. Replaying the same key and input returns the original job. Changed input is rejected. Cancellation writes no successful review evidence, and completion writes one verifiable bound record. |

The lifecycle test pins an 800 ms client deadline and separate 30,000 ms server request and job guards. It counts fake provider starts as a proxy for work that could incur spending. Evidence stays in disposable test storage. The count covers a stable key and normalized input in the shared job store during its retention window. Provider billing, live model identity, and signed governance evidence require their own verification.

## Extend the harness

1. Locate the owning request or job boundary. Record the effective budget, its source and cap, and where setup, queue waits, retries, and fallback first consume it. Use `describeClassGuard` and `validateNexusEnv` for resolver provenance. Keep an unknown caller deadline unknown, including when the caller sends a progress token.
2. Import `withDeadlineClock` from `fixtures.ts`. Use `clock.now()` for wall-clock cutoffs and UTC persistence, `clock.monotonicNow()` for elapsed time, and `await clock.advanceBy(ms)` for virtual time and promise callbacks. Use `clock.shiftWallBy(ms)` to exercise corrections to wall time. Keep scenarios sequential within one Vitest worker.
3. Use the production entry point with a fake at the I/O boundary. Record when work starts and when it settles. Choose before, exactly at, and after deadline cases. Assert the retained result and original error category, and let every owned fake settle on abort. An assertion on elapsed time alone can miss work or writes that continued after the caller received an error.
4. For a costly async retry, drop the acknowledgement after submission and replay the same key with the same normalized input. Count adapter starts and inspect `get_job_result` and disk state. Change an input while keeping the key to exercise collision handling. Exercise both completion and terminal cancellation, including late settlement and audit evidence.
5. Keep a fixed example for a measured regression and add a generated property for adjacent cases. Run the smallest owning suite first, then the conformance suite. Preserve the native single-use permit and its refusal cause when touching native execution. Use the existing attempt and spend limits when selecting fixture cases.

## Current boundaries

The orchestration, review, and consensus changes propagate deadlines through the migrated paths. Panel calls that receive no inherited cutoff still use the legacy declared guard. [#7794](https://github.com/nexus-substrate/nexus-agents/pull/7794) · [#7795](https://github.com/nexus-substrate/nexus-agents/pull/7795)

The linear `run_workflow` seam tests reuse the virtual clock and exercise the registered tool, engine, queue, and real step executor with a fake expert. The request or detached job cutoff includes template loading and every phase. The input `timeoutMs` remains a per-phase limit inside that cutoff. Deadline expiry aborts running experts and prevents late results from recording success. Template loading can finish after expiry because its interface does not accept a signal.

The `run_graph_workflow` seam tests exercise the registered tool and detached jobs with the same virtual clock. Graph preparation and execution share the earlier of the inherited cutoff and the 60-second graph limit. The graph executor stops awaiting context reads and active nodes on cancellation. An interrupted super-step cannot publish completion or save a checkpoint. Context reads and handlers that ignore cancellation may settle later, and the workflow discards those results.

The retry properties use on-time virtual timers. The CLI adapter owns setup admission, rechecks the budget after an overslept backoff, and supplies in-flight cancellation. Keep the existing module-level regression tests alongside these cross-boundary cases. [#7797](https://github.com/nexus-substrate/nexus-agents/pull/7797)

The job claim and its pending record are separate writes. A process crash between them can leave a claimed key whose job result is unavailable. The result is an unresolved job, with automatic stale-claim recovery outside the current implementation. Explicit cancellation is cooperative at adapter and provider boundaries. Fixture tests measure the owned calls and writes they control. The real read-only reviewer prerequisite remains tracked in [#7791](https://github.com/nexus-substrate/nexus-agents/issues/7791).
