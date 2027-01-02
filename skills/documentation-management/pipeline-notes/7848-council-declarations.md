PIPELINE NOTE: Build the council before loading Nexus governance and API declarations (#7848).

The documentation workflow builds the private council package before generating TypeDoc, checking tool references and checking governance registries. Each job has an independent checkout. A build in another job cannot supply the package exports. When changing the workspace layout, verify these jobs from a clean checkout with the frozen lockfile.

Run `pnpm --filter nexus-council --fail-if-no-match build` before `pnpm exec tsx scripts/inject-governance.ts check`. Verify the documentation workflow changes with `GITHUB_BASE_REF=main pnpm exec tsx scripts/check-docops-skill.ts --verbose`.
