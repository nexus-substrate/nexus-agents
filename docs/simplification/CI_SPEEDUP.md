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
It changes nothing itself.

- **Measured:** 2026-12-31, on four pull-request heads (`fbeec07`, `6ae9ea2`,
  `2c07013`, `0ef1230`) and one test log (`4e34686`).
- **Not measured:** runs on `main`, runner CPU count, cache hit rates, and the
  effect of any proposal below. Expected savings are arithmetic from the
  measurements, not results.

## Where the time goes

Each head ran 49 jobs totalling about 64 job-minutes. Wall time was 15.8 to
16.9 minutes.

| Job                                  | Mean minutes | Workflow             |
| ------------------------------------ | ------------ | -------------------- |
| Test (ubuntu-latest)                 | 13.9         | `ci.yml`             |
| Check Accessibility and Reachability | 13.1         | `deploy-website.yml` |
| Script Tests                         | 4.0          | `ci.yml`             |
| Analyze (javascript-typescript)      | 3.9          | `codeql.yml`         |
| Lint                                 | 3.5          | `ci.yml`             |
| semgrep-oss/scan                     | 2.0          | `semgrep.yml`        |
| Documentation Secrets Scan           | 1.6          | `docs-check.yml`     |
| Every other job                      | 1.0 or less  |                      |

The two long jobs run side by side, so wall time is the longer of them. Only
`CI Success` and the governor ratification gate are required for merge. The
accessibility job is not required, but anyone waiting for a fully green PR
waits for it.

All four heads were documentation-only changes. Both long jobs ran in full on
each.

### Inside the test job

One step, `pnpm test:coverage`, took 10.7 of the job's minutes on `fbeec07`.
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

One step, "Axe on every sitemap URL in both themes", took 12.6 of 13.1
minutes. Installing Chromium took 0.6.

### A test that fails at random

`pipeline-eval.test.ts` asserts that classification "completes in < 5ms per
task" using wall-clock time. On `4e34686` it measured 5.14 ms and failed the
job; the other 1,658 files passed. The change under test touched two Markdown
files. A failure like this costs a full re-run.

### Scheduled workflows

| Workflow                    | Last five scheduled runs | Note                                 |
| --------------------------- | ------------------------ | ------------------------------------ |
| SICA Weekly Test Generation | 5 failures               | Most recent scheduled run 2026-07-06 |
| Ecosystem Smoke             | 4 failures, 1 success    | Weekly                               |
| Registry Refresh            | 4 cancelled, 1 success   | About 10 minutes each                |

Of the other twelve scheduled workflows, eleven passed their most recent
scheduled run. Parameter Capability Drift Check failed its latest after four
successes.

### Cancelled runs read as failures

`ci.yml` cancels in-progress runs when a new commit is pushed. `CI Success`
and `Docs Success` report the cancelled jobs as failures on the old commit.
Nothing is wrong, but each one produces a failure notice that someone has to
read.

## Proposals

Ranked by expected effect on the wait for merge.

### Can be done as ordinary pull requests

1. **Shard the test job.** Split the suite across three or four parallel
   runners with vitest's `--shard`, and merge coverage afterwards. The job id
   and the `CI Success` dependency stay the same. Expect the 12-minute test
   step to fall roughly in proportion to the shard count, plus about a minute
   of setup per shard. Total compute rises slightly.
2. **Cut import cost.** Find the modules that dominate the 1,310 seconds,
   starting with tests that import through the large barrel files. Options to
   trial: importing the unit under test directly, and a non-isolated vitest
   project for tests that hold no global state. This needs an experiment
   before a number can be promised.
3. **Fix the ten slowest test files.** 200 seconds sit in ten files. Look for
   real sleeps and timeouts that fake timers could replace.
4. **Replace the wall-clock assertion** in `pipeline-eval.test.ts` with one
   that cannot fail on a busy runner, such as a median over many iterations
   with a generous bound, or move it to the benchmark harness.
5. **Scope the accessibility scan on pull requests.** Scan every page in both
   themes on `main` and on a schedule. On a pull request, scan only pages built
   from changed files, or all pages when `website/**` changes. A separate proposal will consider moving the site out of this repository.
6. **Retire or repair the three unhealthy scheduled workflows.** A workflow
   that has failed five times running is not checking anything.

### Need an owner decision

These change what a required gate demands, or touch a governor path, so they
are listed and not proposed for implementation.

- **Skip the test job on documentation-only changes.** It would remove about
  14 minutes from such a pull request. It requires `test` to be an allowed
  skip in `CI Success`, and `governance/required-jobs.json` pins that list.
  Some tests also read files under `docs/`, so "documentation-only" would need
  a precise definition.
- **Report cancelled jobs as cancelled** in the `CI Success` and
  `Docs Success` aggregators. This changes aggregator behavior.

### Not worth doing now

Script Tests, CodeQL, Lint and semgrep take 2 to 4 minutes each. They do not
set the wait while the test job takes 14, and would only matter after
proposals 1 to 3.

## Suggested order

Proposal 4 first, because it is small and removes random re-runs. Then
proposal 1, which is the largest single reduction that needs no decision.
Proposals 2 and 3 follow as measured experiments. Proposal 5 waits for the
website decision.
