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

if ! git merge-base --is-ancestor "$approved_history" HEAD; then
  printf '%s\n' 'This checkout does not contain the reviewed history.' >&2
  exit 1
fi
while IFS= read -r entry || [[ -n "$entry" ]]; do
  [[ -z "$entry" || "$entry" == \#* ]] && continue
  if [[ ! "$entry" =~ $fingerprint ]] || ! git merge-base --is-ancestor "${BASH_REMATCH[1]}" "$approved_history"; then
    printf '%s\n' 'Betterleaks exceptions must identify a commit in the reviewed history.' >&2
    exit 1
  fi
done < .betterleaksignore

scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
report="$scratch/report.json"

# The options read every ref, what a merge commit itself adds, type changes, and
# files that Git would otherwise summarize as binary. Do not use -m for merges: it
# repeats reviewed lines under the new merge commit when a branch is behind main.
result=0
"$scanner" git .git --config .betterleaks.toml --gitleaks-ignore-path .betterleaksignore \
  --ignore-gitleaks-allow --validation=false --redact=100 --no-banner --log-level error --max-archive-depth=0 \
  --timeout 420 --exit-code 9 --log-opts='--full-history --all --text --remerge-diff --diff-filter=uxdb' \
  --report-format json --report-path "$report" >/dev/null 2>"$scratch/errors" || result=$?

case "$result" in
  0)
    if ! jq -se 'length == 1 and .[0] == []' "$report" >/dev/null 2>&1; then
      printf '%s\n' 'Betterleaks reported success without an empty report.' >&2
      exit 1
    fi
    printf '%s\n' 'Betterleaks found no unreviewed matches.'
    ;;
  9)
    # Print only commit:path:rule:line. Each is JSON-quoted, so a file name
    # cannot start a log line. The matched line, author and message stay out.
    printf '%s\n' 'Betterleaks found a potential secret (commit:path:rule:line, at most 50 shown):' >&2
    if ! jq -r '"Findings: \(length)", (.[:50][] | .Fingerprint | gsub("##\\["; "## [") | @json)' "$report" >&2 2>/dev/null; then
      printf '%s\n' 'The report could not be read. Run this script locally.' >&2
    fi
    ;;
  *)
    printf 'Betterleaks scan failed with exit code %s.\n' "$result" >&2
    tail -n 20 "$scratch/errors" | sed 's/\x1b\[[0-9;]*m//g' | tr -cd '\n\40-\176' |
      cut -c 1-300 | sed 's/##\[/## [/g; s/^/scanner: /' >&2
    ;;
esac
exit "$result"
