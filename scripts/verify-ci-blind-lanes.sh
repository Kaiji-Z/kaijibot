#!/usr/bin/env bash
# CI-blind lane comparison: run one or more vitest lanes on a git-archive
# baseline snapshot and on the working tree, then diff the failing-file sets.
#
# The lanes under src/agents, src/auto-reply and friends are not covered by
# `pnpm test` shards (see AGENTS.md "Test Infrastructure Status"), so the only
# trustworthy answer to "did my change break the lane?" is this comparison:
# new failing files in the working tree that also fail on the baseline are
# pre-existing; files that fail only in the working tree are regressions.
#
# Usage: scripts/verify-ci-blind-lanes.sh <baseline-ref> <lane-path>...
# Example:
#   scripts/verify-ci-blind-lanes.sh HEAD src/agents src/auto-reply
#
# Exit 0 = no new failing files in the working tree; exit 1 = regressions.

set -uo pipefail

if [ $# -lt 2 ]; then
  echo "usage: $0 <baseline-ref> <lane-path>..." >&2
  exit 2
fi

ref="$1"
shift
root="$(pwd)"

short="$(git rev-parse --short "$ref")" || exit 2
base="${KAIJIBOT_CI_BLIND_DIR:-$HOME/.cache/kaijibot-ci-blind}/$short"
logs="$base/logs"
mkdir -p "$logs"

if [ ! -f "$base/package.json" ]; then
  echo "extracting baseline $short into $base"
  git archive "$ref" | tar -x -C "$base" || exit 2
fi
# Test binaries (vitest) come from the real node_modules; dist is not needed
# for lane tests (they run TypeScript sources).
ln -sfn "$root/node_modules" "$base/node_modules"

failing_files() {
  # vitest prints failing files as "FAIL  <file> > ..." lines (stdout+stderr).
  grep -E '^\s*(FAIL|×)\s+\S+\.(test|e2e)\.ts' "$1" 2>/dev/null \
    | awk '{print $2}' | sed "s|^$2/||" | sort -u
}

declare -a summary=()
regressions=0

for lane in "$@"; do
  for tree in "$base" "$root"; do
    label="$([ "$tree" = "$base" ] && echo baseline || echo worktree)"
    log="$logs/$(basename "$lane").$label.log"
    echo "== $lane [$label] (CI=true pnpm test $lane)"
    (cd "$tree" && CI=true pnpm test "$lane" >"$log" 2>&1)
    failing_files "$log" "$lane" >"$log.files"
    echo "   failing files: $(wc -l <"$log.files") (see $log.files)"
  done
  diff "$logs/$(basename "$lane").baseline.log.files" \
    "$logs/$(basename "$lane").worktree.log.files" >"$logs/$(basename "$lane").diff" || true
  # Lines only in the worktree set ("> ...") are new failures.
  new="$(grep -c '^> ' "$logs/$(basename "$lane").diff" || true)"
  echo "-- $lane: new failing files in worktree = $new"
  if [ "$new" -gt 0 ]; then
    regressions=$((regressions + 1))
    grep '^> ' "$logs/$(basename "$lane").diff"
  fi
  summary+=("$lane: new_failing=$new")
done

echo
printf '%s\n' "${summary[@]}"
if [ "$regressions" -gt 0 ]; then
  echo "REGRESSIONS: $regressions lane(s) with new failing files"
  exit 1
fi
echo "REGRESSIONS: 0"
