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
  effect of any proposal in the Proposals section. Expected savings there are
  arithmetic from the measurements. Measured outcomes are under
  [Results so far](#results-so-far).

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
files. A failure like this costs a full re-run. Fixed in #7900.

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
   from changed files, or all pages when `website/**` changes. [WEBSITE_SPLIT.md](./WEBSITE_SPLIT.md) considers moving the site out of this repository.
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
set the wait while the test job is the longest, and would only matter after
proposals 1 to 3.

## Results so far

Recorded 2026-12-31, after the proposals above were tried.

| Proposal                | Outcome                                                                         |
| ----------------------- | ------------------------------------------------------------------------------- |
| 1. Shard the tests      | Step 1 of 2 proposed; needs the owner and a recorded vote; see below            |
| 2. Cut import cost      | Done in #7901; less import work in every run since; wall-time saving is a range |
| 3. Ten slowest files    | Examined five; no cheap, safe fix found                                         |
| 4. Wall-clock assertion | Done in #7900; the budget is judged on a median of 25 samples                   |
| 5. Scope the a11y scan  | Waiting on the owner's reaction to [WEBSITE_SPLIT.md](./WEBSITE_SPLIT.md)       |
| 6. Scheduled workflows  | Not started                                                                     |

### Proposal 2: one re-export carried most of the import cost

A static count of value imports showed that 1,156 of 1,683 test files loaded
at least 200 modules, and that no module in the package had a closure between
35 and 247. The cluster was entered through the core barrel, `src/core/index.ts`,
which about 760 source files import. One value re-export of `createCompositeRouter`
in `src/core/routing/index.ts` connected the barrel to the adapter and routing
code.

Pull request #7901 removed that re-export. No caller used it, and the package's public API
is unchanged. A test now fails if any `cli-adapters` module becomes reachable
from the barrel through value imports.

| Measure                                | Before | After |
| -------------------------------------- | ------ | ----- |
| Core barrel closure, modules           | 247    | 72    |
| Test files loading 200 or more modules | 1,156  | 326   |
| Median test-file closure, modules      | 250    | 79    |

Three runs after the change, against the one before:

| CI vitest, seconds | Before, `4e34686` | After, `60d149e` | After, `290ecec` | After, `f9f2412` |
| ------------------ | ----------------- | ---------------- | ---------------- | ---------------- |
| import             | 1,309.8           | 736.8            | 987.9            | 640.8            |
| tests              | 701.2             | 621.9            | 787.2            | 566.9            |
| wall time          | 717.0             | 524.9            | 667.2            | 461.3            |
| import over tests  | 1.87              | 1.18             | 1.25             | 1.13             |

Import time relative to test time fell by a third or more in all three runs.
The wall-time saving against the one run before the change was about 190, 50
and 255 seconds, so it is a range and not a number. The `Test` job took 9.6,
12.2 and 8.5 minutes on those heads; four earlier heads took 11.1 to 16.3
minutes. The owner approved the merge; no `consensus_vote` was run.

No second edge of this kind was found. The test files that still load many
modules enter through many different modules, each used by about twenty tests
at most: the CLI entry, the MCP tool index, and the vote and pipeline tools.
The next step of this kind would be replacing barrel imports with direct ones
across those importers, which is a large mechanical change and is not
proposed here.

### Proposal 3: the slowest files are slow for what they prove

| File                                 | CI time | Cause                                                     | Verdict                                                         |
| ------------------------------------ | ------- | --------------------------------------------------------- | --------------------------------------------------------------- |
| `cli-server-logging`                 | 38.3 s  | Starts the CLI from source five times, 6 to 8 s per start | No cache-based fix; see below                                   |
| `process-tree-kill`                  | 21.8 s  | Real process trees                                        | The waits are the behavior under test                           |
| `pipeline-authority-public-contract` | 21.7 s  | Type-checks the whole package root                        | Inherent                                                        |
| `security-scan-probe`                | 20.1 s  | Two tests wait a 10 s timeout fixed in `security-scan.ts` | Would need a new option on shipped, exported code; not proposed |
| `agent-executor-quality-gate-abort`  | 19.5 s  | A grandchild that ignores termination                     | The waits are the behavior under test                           |

Starting the CLI from source loads about 1,500 modules. Cold, warm and
cache-disabled starts all took 6.2 to 7.7 seconds on the measuring machine;
the built CLI took 0.8 seconds. Using the built CLI would prove the bundle and
not the source.
At least four test files start the CLI from source.

The ten slowest files total about 200 seconds of worker time, so removing all
of it would save about 50 seconds of wall time with four workers.

### Proposal 1: sharding needs a governor-path change

`governance/required-jobs.json` pins the jobs `CI Success` needs and allows
one dependency between them, `fitness-audit` on `build`.
`scripts/check-required-jobs.ts` rejects any other. Keeping a single coverage
threshold with shards needs a job that waits for the shards and merges their
reports, so the file has to change.

The ratification gate reads that file from `main`, not from the pull request.
One pull request therefore cannot both allow the dependency and use it. It takes
two:

1. Add a required `test-shard` job, and allow `test` to depend on it. The
   existing `test` job does not change, so the suite runs twice until step 2.
   This step edits a governor path and needs the owner and a recorded vote.
   Once it lands, every open pull request fails the ratification gate until its
   branch is updated from `main`.
2. Make `test` wait for the shards and merge them with
   `vitest run --merge-reports --coverage`. It must check that every shard's report is
   there before merging, because Vitest merges an incomplete set without an
   error. The shards take over the check for files left in the working tree.

A trial on `src/utils` on 2027-01-02 showed that a shard fails the coverage
threshold on its own, and that the merge step applies the threshold to the
combined result. Shards therefore run with the threshold set to zero.

On eight `main` commits up to that date, the test job took 8 to 12 minutes and
every other required job took about 4 minutes or less.

## Suggested order

With proposals 2 and 4 done, the accessibility job is the longest wait on a
documentation change at 10 to 15 minutes, so proposal 5 is next once the owner
has reacted to the website proposal. Proposal 1 is less pressing if the test job stays near 10 minutes, and each of its two steps is a separate pull request. Proposal 6 can be done at any time.
