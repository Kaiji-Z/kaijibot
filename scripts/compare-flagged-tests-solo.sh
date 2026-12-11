#!/usr/bin/env bash
# Per-file solo comparison for tests a flag-diff flagged (memory rule: a
# non-isolated lane run adds pollution — judge failing files by solo reruns).
#
# For every test file listed, run it once under the ON config and once under
# the OFF config (the temp configs regression-flag-diff.mjs writes, or any two
# kaijibot.json files), and compare the failing-test name sets:
#   - failing on both sides  = pre-existing / config noise, not the feature;
#   - failing only under ON  = a real candidate regression.
#
# Usage:
#   scripts/compare-flagged-tests-solo.sh <files.txt> [on.json] [off.json] [out-dir]
# files.txt: one repo-relative test file per line (e.g. the unique file paths
# of the flag-diff's "passed → failed" lines).
#
# Exit 0 always; read the per-file "ON-only" lines in the output.

set -u

if [ $# -lt 1 ]; then
  echo "usage: $0 <files.txt> [on.json] [off.json] [out-dir]" >&2
  exit 2
fi

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
files="$1"
on_cfg="${2:-$HOME/.cache/kaijibot-flagdiff/on.json}"
off_cfg="${3:-$HOME/.cache/kaijibot-flagdiff/off.json}"
out_dir="${4:-$HOME/.cache/kaijibot-flagdiff/solo}"

if [ ! -f "$on_cfg" ] || [ ! -f "$off_cfg" ]; then
  echo "missing config: $on_cfg and/or $off_cfg (pass the two temp configs)" >&2
  exit 2
fi
mkdir -p "$out_dir"
cd "$repo_root" || exit 2

total_on_only=0
while IFS= read -r file; do
  [ -z "$file" ] && continue
  base="$(printf '%s' "$file" | tr '/' '_')"
  echo "== $file"
  for side in on off; do
    cfg="$on_cfg"
    [ "$side" = "off" ] && cfg="$off_cfg"
    log="$out_dir/$base.$side.log"
    KAIJIBOT_CONFIG_PATH="$cfg" pnpm test "$file" >"$log" 2>&1
    # Failing test names: indented "× <name>" lines, ANSI stripped.
    sed 's/\x1b\[[0-9;]*m//g' "$log" | grep -E '^\s+×\s' | sed 's/^\s*×\s*//' \
      | sed -E 's/ [0-9]+ms$//' | sort -u >"$log.tests"
    echo "  $side: $(wc -l <"$log.tests") failing tests"
  done
  common="$(comm -12 "$out_dir/$base.on.log.tests" "$out_dir/$base.off.log.tests" | wc -l)"
  on_only="$(comm -23 "$out_dir/$base.on.log.tests" "$out_dir/$base.off.log.tests")"
  on_only_n="$(printf '%s' "$on_only" | grep -c . || true)"
  total_on_only=$((total_on_only + on_only_n))
  echo "  failing on both sides: $common ; ON-only: $on_only_n"
  if [ "$on_only_n" -gt 0 ]; then
    echo "  --- failing only under ON:"
    printf '%s\n' "$on_only" | sed 's/^/      /'
  fi
done <"$files"

echo
echo "ON-only failing tests across all files: $total_on_only (logs: $out_dir)"
