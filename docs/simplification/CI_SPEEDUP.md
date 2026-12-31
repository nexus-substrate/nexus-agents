---
title: CI Speed-up Findings
description: Measured breakdown of pull-request CI time and ranked proposals to shorten it, with the items that need an owner decision listed separately
diataxis: explanation
audience: project
tier: 3
keywords: [ci, speed, tests, vitest, accessibility, workflows, simplification]
related_files: [PLAN.md, STATE.md]
---

# CI Speed-up Findings

A pull request waits about 16 minutes for CI, and two jobs account for nearly
all of that wait. This page records where the time goes and proposes changes.
It changes nothing itself and authorizes no change to a workflow, a test or a
schedule. Each proposal needs its own reviewed pull request.

- **Measured:** 2026-12-31, on four pull-request heads and one test log
  (`4e34686`). Three heads were documentation-only (`fbeec07`, `6ae9ea2`,
  `2c07013`); one changed only dependency files (`0ef1230`).
- **Not measured:** runs on `main`, runner CPU count, cache hit rates, and the
  effect of any proposal below. Expected savings are arithmetic from the
  measurements, not results.

## Where the time goes

Each documentation-only head ran 49 jobs, with 6 more skipped, totalling about
60 job-minutes. Wall time was 15.8 to 16.9 minutes across all four heads.

| Job                                                | Mean minutes | Workflow             |
| -------------------------------------------------- | ------------ | -------------------- |
| Test (ubuntu-latest)                               | 13.9         | `ci.yml`             |
| Check Accessibility and Reachability (three heads) | 13.1         | `deploy-website.yml` |
| Script Tests                                       | 4.0          | `ci.yml`             |
| Analyze (javascript-typescript)                    | 3.9          | `codeql.yml`         |
| Lint                                               | 3.5          | `ci.yml`             |
| semgrep-oss/scan                                   | 2.0          | `semgrep.yml`        |
| Documentation Secrets Scan                         | 1.6          | `docs-check.yml`     |
| Every other job                                    | 1.0 or less  |                      |

The two long jobs run side by side, so wall time is the longer of them. Only
`CI Success` and the governor ratification gate are required for merge. The
accessibility job is not required, but anyone waiting for a fully green PR
waits for it.

The test job ran in full on all four heads. The accessibility job ran on the
three documentation-only heads, taking 10.4 to 14.8 minutes, and did not run on
the dependency-only one because its workflow is filtered to `website/**` and
`docs/**`.

### Inside the test job

One step, `pnpm test:coverage`, is nearly all of the job. It took 10.7 minutes
on `fbeec07`, 12.6 on `4e34686` and 15.2 on `0ef1230`, so run-to-run spread is
large.
The vitest summary from `4e34686`:

| Measure                          | Value                      |
| -------------------------------- | -------------------------- |
| Test files                       | 1,665                      |
| Tests                            | 38,003                     |
| Wall duration                    | 717 s                      |
| Import time, summed over workers | 1,310 s                    |
| Test execution, summed           | 701 s                      |
| Setup, summed                    | 33 s                       |
| Pool                             | forks, isolated, 4 workers |

Loading modules costs nearly twice what running the tests costs. Each test
file starts a fresh process and imports its dependencies again, about 0.8
seconds per file on average.

Test execution is concentrated. The ten slowest files take 200 of the 701
seconds, the top 25 take 331, and the top 100 take 530. The slowest is
`cli-server-logging.test.ts` at 38 seconds for 6 tests.

This also answers plan item 0.1: the suite holds 38,003 tests.

### Inside the accessibility job

On `fbeec07` the job took 14.2 minutes, of which one step, "Axe on every
sitemap URL in both themes", took 12.6. Installing Chromium took 0.6.

### A test that fails at random

`pipeline-eval.test.ts` asserts that classification "completes in < 5ms per
task" using wall-clock time. On `4e34686` it measured 5.14 ms and failed the
job; 1,658 other files passed and 6 were skipped. The change under test touched two Markdown
files. A failure like this costs a full re-run.

### Scheduled workflows

| Workflow                    | Last five scheduled runs | Note                                                               |
| --------------------------- | ------------------------ | ------------------------------------------------------------------ |
| SICA Weekly Test Generation | 5 failures               | Cron already disabled pending #4240; last scheduled run 2026-07-06 |
| Ecosystem Smoke             | 4 failures, 1 success    | Weekly                                                             |
| Registry Refresh            | 4 cancelled, 1 success   | About 10 minutes each                                              |

Fourteen workflows have an active schedule. Besides the two unhealthy ones
above, Parameter Capability Drift Check failed its latest scheduled run after
four successes, ten passed their latest, and one was still running when
checked.

### Cancelled runs read as failures

`ci.yml` cancels in-progress runs when a new commit is pushed. `CI Success`
and `Docs Success` then show as failed on the old commit.
Nothing is wrong, but each one produces a failure notice that someone has to
read.

## Proposals

Ranked by expected effect on the wait for merge.

### Can be done as ordinary pull requests

1. **Shard the test job, keeping the coverage gate.** Split the suite across
   three or four parallel runners with vitest's `--shard`. Wall time for the
   test step should fall roughly in proportion to the shard count; that is not
   measured. The catch is coverage: the thresholds in `vitest.config.ts` are
   enforced inside the required `test` job today, and no single shard can meet
   them. They must be enforced on the merged report, in a job `CI Success`
   depends on. If that needs a new required job, it changes
   `governance/required-jobs.json`, a governor path, and becomes an owner
   decision. Sharding must not ship in a form that drops the coverage floor
   from the required gate.
2. **Cut import cost.** Find the modules that dominate the 1,310 seconds,
   starting with tests that import through the large barrel files. Options to
   trial: importing the unit under test directly, and a non-isolated vitest
   project for tests that hold no global state. Isolation and the four-worker
   cap exist to bound memory (#579), and shared state can mask failures, so any
   such project needs an order-shuffled run as evidence first. This needs an
   experiment before a number can be promised.
3. **Fix the ten slowest test files.** 200 seconds sit in ten files. Look for
   real sleeps and timeouts that fake timers could replace.
4. **Replace the wall-clock assertion** in `pipeline-eval.test.ts` with one
   that does not depend on a single wall-clock sample. Moving it to the
   benchmark harness is preferred; a median over many iterations with a stated
   bound is the alternative. The replacement must still be able to fail.
5. **Scope the accessibility scan on pull requests.** Scan every page in both
   themes on `main` and on a schedule. On a pull request, scan only pages built
   from changed files, or all pages when `website/**` changes. A separate proposal will consider moving the site out of this repository.
6. **Repair the two unhealthy scheduled workflows.** Ecosystem Smoke is the
   public-API contract check and Registry Refresh feeds model and pricing
   data. A workflow that fails or is cancelled most weeks is not checking
   anything.

### Need an owner decision

These change what a required gate demands, or touch a governor path, so they
are listed and not proposed for implementation.

- **Skip the test job on documentation-only changes.** It would remove about
  14 minutes from such a pull request. It requires `test` to be an allowed
  skip in `CI Success`, and `governance/required-jobs.json` pins that list.
  Some tests also read files under `docs/`, so "documentation-only" would need
  a precise definition.
- **Retire a workflow instead of repairing it.** That deletes a check. SICA
  Weekly Test Generation is already disabled pending #4240.
- **Report cancelled jobs as cancelled** in the `CI Success` and
  `Docs Success` aggregators. This changes aggregator behavior.

### Not worth doing now

Script Tests, CodeQL, Lint and semgrep take 2 to 4 minutes each. They do not
set the wait while the test job takes 14, and would only matter after
proposals 1 to 3.

## Suggested order

Proposal 4 first, because it is small and removes random re-runs. Then
proposal 1, the largest single reduction, once it is settled whether keeping
the coverage gate needs an owner decision.
Proposals 2 and 3 follow as measured experiments. Proposal 5 waits for the
website decision.
