PIPELINE NOTE: Add a required `test-shard` job to `.github/workflows/ci.yml` as the first of two steps to split the package test job.

The job runs the package suite in three parts and uploads each part's results as `test-shard-<n>`. `governance/required-jobs.json` lists it as required and allows `test` to depend on it. Nothing depends on it yet, so the suite runs twice until the second step. The two steps are separate because the ratification gate reads the job policy from `main`. Shards set the coverage threshold to zero, and the `test` job still enforces the real one.

Check the wiring with `pnpm exec vitest run scripts/check-required-jobs.test.ts scripts/ci-required-jobs.test.ts`. See Proposal 1 in `docs/simplification/CI_SPEEDUP.md` for the second step.
