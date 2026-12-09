PIPELINE NOTE: Compact the root agent contract and validate its governed references (#7787).

`scripts/inject-governance.ts` enforces a 24 KiB UTF-8 budget for root
`AGENTS.md`. Canonical paths, memory scope, and environment guidance now live
in `docs/development/AGENT_REFERENCE.md`. Operational guidance lives in
`docs/development/AGENT_OPERATIONS.md`. Both files are governor-owned.

The check fails closed if the root canonical section lacks its link to the
reference, if the reference or its canonical section is missing, or if that
section yields zero path entries or any unresolved file path.

From the repository root, regenerate the shared guidance, then verify it and
check harness alignment.

```bash
pnpm exec tsx scripts/inject-governance.ts inject
pnpm exec tsx scripts/inject-governance.ts check
pnpm exec tsx scripts/check-harness-alignment.ts
```
