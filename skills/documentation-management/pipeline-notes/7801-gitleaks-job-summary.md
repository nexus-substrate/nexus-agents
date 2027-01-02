PIPELINE NOTE (superseded by `7801-betterleaks-history-scan.md`, which replaces this step): Keep the Documentation Secrets Scan from publishing a SARIF job summary when upgrading gitleaks (#7801).

In `.github/workflows/docs-check.yml`, the `gacts/gitleaks` v1.4.0 step sets `generate-summary: 'false'`. This action version enables a SARIF job summary by default. The report can include commit messages and author email addresses even when matched secrets are redacted. The workflow still scans the full checkout using `.gitleaks.toml` and fails when the scanner reports a finding.

Check the PR diff with `GITHUB_BASE_REF=main node --import tsx scripts/check-docops-skill.ts --verbose`. Check the Documentation Secrets Scan job for the updated head on GitHub Actions.
