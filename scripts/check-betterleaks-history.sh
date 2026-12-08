#!/usr/bin/env bash
set -euo pipefail

scanner="${1:?Pass the path to a verified Betterleaks binary}"
approved_history=d3c1ad24d8d814de1eec44f4609e99f02a6dd451
fingerprint='^([0-9a-f]{40}):[a-zA-Z0-9_./-]+:[a-z0-9-]+:[1-9][0-9]*$'

# CI checks out a full history. Use its Git directory so Betterleaks cannot
# discover ignore files contributed to the scanned working tree.
if [[ ! -d .git || -L .git || "$(git rev-parse --is-shallow-repository)" != false ]]; then
  printf '%s\n' 'Betterleaks requires a full checkout with a Git directory.' >&2
  exit 1
fi
if [[ -e .git/.betterleaksignore || -L .git/.betterleaksignore || -e .git/.gitleaksignore || -L .git/.gitleaksignore ]]; then
  printf '%s\n' 'Unexpected ignore file in scan directory.' >&2
  exit 1
fi
if [[ ! -f .betterleaksignore || -L .betterleaksignore ]]; then
  printf '%s\n' 'Betterleaks requires the reviewed history exception file.' >&2
  exit 1
fi

git merge-base --is-ancestor "$approved_history" HEAD
while IFS= read -r entry || [[ -n "$entry" ]]; do
  [[ -z "$entry" || "$entry" == \#* ]] && continue
  if [[ ! "$entry" =~ $fingerprint ]] || ! git merge-base --is-ancestor "${BASH_REMATCH[1]}" "$approved_history"; then
    printf '%s\n' 'Betterleaks exceptions must identify a commit in the reviewed history.' >&2
    exit 1
  fi
done < .betterleaksignore

if "$scanner" git .git --config .betterleaks.toml --gitleaks-ignore-path .betterleaksignore \
  --ignore-gitleaks-allow --validation=false --redact=100 --no-banner --log-level error --max-archive-depth=0 \
  --timeout 420 --exit-code 9 --log-opts='--full-history --all --diff-filter=tuxdb' >/dev/null 2>&1; then
  printf '%s\n' 'Betterleaks found no unreviewed matches.'
else
  result=$?
  if [[ "$result" -eq 9 ]]; then
    printf '%s\n' 'Betterleaks found a potential secret. Review it locally with redaction enabled.' >&2
  else
    printf 'Betterleaks scan failed with exit code %s.\n' "$result" >&2
  fi
  exit "$result"
fi
