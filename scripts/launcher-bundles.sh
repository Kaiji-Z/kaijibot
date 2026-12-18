#!/usr/bin/env bash
# Bundled APKs for the Android Launcher, pinned in android/bundles.lock.json.
#   scripts/launcher-bundles.sh fetch   download what is missing or stale, then verify (3 attempts each)
#   scripts/launcher-bundles.sh check   exit 0 only when every file is present and matches the lock
# Works in Git Bash (Windows) and on Linux (CI). Needs curl, sha256sum (or shasum) and node (reads the lock).
# Standard proxy environment variables are honored by curl.
set -euo pipefail

ROOT="${KAL_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
LOCK="$ROOT/android/bundles.lock.json"
[ -f "$LOCK" ] || { echo "missing $LOCK" >&2; exit 2; }

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

# name <TAB> package <TAB> version <TAB> url <TAB> sha256 <TAB> file
entries() {
  node -e '
    const lock = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    if (!Array.isArray(lock) || lock.length === 0) process.exit(3);
    for (const e of lock) console.log([e.name, e.package, e.version, e.url, e.sha256, e.file].join("\t"));
  ' "$LOCK"
}

matches() {
  [ -f "$1" ] && [ "$(sha256_of "$1")" = "$2" ]
}

cmd="${1:-}"
case "$cmd" in
  check)
    status=0
    while IFS=$'\t' read -r name package version url sha file; do
      if matches "$ROOT/$file" "$sha"; then
        echo "ok      $name $version"
      else
        echo "MISSING $name ($file is absent or its sha256 differs from the lock)"
        status=1
      fi
    done < <(entries)
    exit "$status"
    ;;
  fetch)
    status=0
    while IFS=$'\t' read -r name package version url sha file; do
      path="$ROOT/$file"
      if matches "$path" "$sha"; then
        echo "ok      $name $version"
        continue
      fi
      mkdir -p "$(dirname "$path")"
      ok=0
      for attempt in 1 2 3; do
        echo "download $name (attempt $attempt) $url"
        if curl -fSL --retry 3 --connect-timeout 20 -o "$path.part" "$url" && matches "$path.part" "$sha"; then
          mv "$path.part" "$path"
          ok=1
          break
        fi
        sleep 3
      done
      rm -f "$path.part"
      if [ "$ok" != 1 ]; then
        echo "FAILED  $name: download error or sha256 mismatch (expected $sha)" >&2
        status=1
      fi
    done < <(entries)
    exit "$status"
    ;;
  *)
    echo "usage: bash scripts/launcher-bundles.sh fetch|check" >&2
    exit 2
    ;;
esac
