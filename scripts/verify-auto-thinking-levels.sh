#!/usr/bin/env bash
# One-command verification for the auto thinking levels goal (docs/ACCEPTANCE.md §9).
#
# Runs every deterministic layer of the DoD:
#   1. typecheck
#   2. the thinking-levels suite (router golden gate ≥85% exact / ≤3% two-off,
#      dialect byte-fixtures, unregistered-plugin red check, escalation behaviors)
#   3. the eval harness tests (task set, A/B comparison gates)
#   4. the flag two-state regression diff (thinkingAuto.enabled on/off with
#      thinkingDefault pinned to auto on both sides — 0 regressions, exit 0)
#
# The live A/B eval (think-a-fixed vs think-b-auto, real model, local-only) is
# NOT run here; when its results exist the script prints where to read them.
set -uo pipefail
cd "$(dirname "$0")/.."

fail() {
  echo "✗ verify-auto-thinking-levels: FAILED at step: $1" >&2
  exit 1
}

echo "── 1/4 typecheck (tsgo)"
pnpm tsgo >/dev/null 2>&1 || fail "typecheck"

echo "── 2/4 thinking-levels suite"
CI=true pnpm test src/agent-engine/thinking-levels >/dev/null 2>&1 || fail "pnpm test src/agent-engine/thinking-levels"

echo "── 3/4 eval harness tests (simple-chat class + A/B gates)"
CI=true pnpm test src/agent-engine/eval >/dev/null 2>&1 || fail "pnpm test src/agent-engine/eval"

echo "── 4/4 flag two-state regression diff (thinkingAuto on/off)"
node scripts/regression-flag-diff.mjs src/agent-engine/thinking-levels \
  --flag agents.defaults.thinkingAuto.enabled \
  --set agents.defaults.thinkingDefault=auto || fail "flag two-state diff"

if [ -f test/eval/results/think-b-auto/comparison.md ]; then
  echo ""
  echo "live A/B results present:"
  echo "  baseline: test/eval/results/think-a-fixed/report.json"
  echo "  auto:     test/eval/results/think-b-auto/comparison.md"
else
  echo ""
  echo "live A/B not run yet (local-only, real model):"
  echo "  node scripts/agent-eval.mjs --k 3 --label think-a-fixed --fresh"
  echo "  node scripts/agent-eval.mjs --k 3 --label think-b-auto --compare think-a-fixed --fresh \\"
  echo "    --set agents.defaults.thinkingDefault=auto --set agents.defaults.thinkingAuto.enabled=true"
fi

echo "✓ verify-auto-thinking-levels: all steps passed"
