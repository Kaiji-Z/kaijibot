---
summary: "CLI reference for `kaijibot update` (safe-ish source update + gateway auto-restart)"
read_when:
  - You want to update a source checkout safely
  - You need to understand `--update` shorthand behavior
title: "update"
---

# `kaijibot update`

Safely update KaijiBot and switch between stable/beta/dev channels.

If you installed via **npm/pnpm/bun** (global install, no git metadata),
updates happen via the package-manager flow in [Updating](/install/updating).

## Usage

```bash
kaijibot update
kaijibot update status
kaijibot update wizard
kaijibot update --channel beta
kaijibot update --channel dev
kaijibot update --tag beta
kaijibot update --tag main
kaijibot update --dry-run
kaijibot update --no-restart
kaijibot update --yes
kaijibot update --json
kaijibot --update
```

## Options

- `--no-restart`: skip restarting the Gateway service after a successful update.
- `--channel <stable|beta|dev>`: set the update channel (git + npm; persisted in config).
- `--tag <dist-tag|version|spec>`: override the package target for this update only. For package installs, `main` maps to `github:kaijibot/kaijibot#main`.
- `--dry-run`: preview planned update actions (channel/tag/target/restart flow) without writing config, installing, syncing plugins, or restarting.
- `--json`: print machine-readable `UpdateRunResult` JSON.
- `--timeout <seconds>`: per-step timeout (default is 1200s).
- `--yes`: skip confirmation prompts (for example downgrade confirmation)
- `--force`: reinstall the package even when the installed version is already the latest.

Note: downgrades require confirmation because older versions can break configuration. So does
a target whose version the registry did not name: it may be older too (see below).

For a package install (npm/pnpm/bun), when the registry's version is the one already
installed, `kaijibot update` stops there instead of reinstalling, running doctor and
restarting. Pass `--force` to reinstall anyway (`--force --dry-run` previews that).

## Confirmation for package installs

The target version is looked up in the registry npm itself is configured with (the
`npm_config_registry` environment variable, then the `.npmrc` of the working directory, then
the user's `~/.npmrc`), with up to 10 s for the answer. Two targets are confirmed before
anything is installed:

- a version older than the one installed: a downgrade, which can break configuration;
- a target whose version the registry did not name, because the lookup timed out or the
  registry has no such version. `update` says which of the two it is instead of reporting a
  downgrade.

`--yes` answers yes to both. Where there is no terminal to ask in, both stop with exit code 1.

## An install folder that is in use (Windows)

`npm i -g` replaces the install folder, and its first step is to rename the old one. Windows
refuses that while any program has the folder open as its current directory; npm then ends
with `EBUSY: resource busy or locked, rename '...\node_modules\kaijibot'`. The installed
version is left as it was.

`kaijibot update` moves its own working directory out of the folder before running npm. When
another program holds it, the update still fails and its recovery hints say so: close the
program that has the npm package folder (`%APPDATA%\npm\node_modules\kaijibot` by default)
open — a terminal, an editor or an Explorer window that was started in it — and run
`kaijibot update` again from another folder. Restarting the computer clears it too.

## Environment variables

- `KAIJIBOT_UPDATE_LOOKUP_LEGACY=1`: the version lookup as it was through v2026.12.9, which
  asks the public registry only and gives it 3.5 s.
- `KAIJIBOT_UPDATE_INSTALL_CWD=<absolute folder>`: where npm runs during an update the Gateway
  started (from the Control UI or the agent's `gateway` tool). It is the folder that owns the
  global `node_modules` by default, never the package folder itself.

## `update status`

Show the active update channel + git tag/branch/SHA (for source checkouts), plus update availability.

```bash
kaijibot update status
kaijibot update status --json
kaijibot update status --timeout 10
```

Options:

- `--json`: print machine-readable status JSON.
- `--timeout <seconds>`: timeout for checks (default is 3s).

## `update wizard`

Interactive flow to pick an update channel and confirm whether to restart the Gateway
after updating (default is to restart). If you select `dev` without a git checkout, it
offers to create one.

Options:

- `--timeout <seconds>`: timeout for each update step (default `1200`)

## What it does

When you switch channels explicitly (`--channel ...`), KaijiBot also keeps the
install method aligned:

- `dev` → ensures a git checkout (default: `~/kaijibot`, override with `KAIJIBOT_GIT_DIR`),
  updates it, and installs the global CLI from that checkout.
- `stable` → installs from npm using `latest`.
- `beta` → prefers npm dist-tag `beta`, but falls back to `latest` when beta is
  missing or older than the current stable release.

The Gateway core auto-updater (when enabled via config) reuses this same update path.

## Git checkout flow

Channels:

- `stable`: checkout the latest non-beta tag, then build + doctor.
- `beta`: prefer the latest `-beta` tag, but fall back to the latest stable tag
  when beta is missing or older.
- `dev`: checkout `main`, then fetch + rebase.

High-level:

1. Requires a clean worktree (no uncommitted changes).
2. Switches to the selected channel (tag or branch).
3. Fetches upstream (dev only).
4. Dev only: preflight lint + TypeScript build in a temp worktree; if the tip fails, walks back up to 10 commits to find the newest clean build.
5. Rebases onto the selected commit (dev only).
6. Installs deps with the repo package manager. For pnpm checkouts, the updater bootstraps `pnpm` on demand (via `corepack` first, then a temporary `npm install pnpm@10` fallback) instead of running `npm run build` inside a pnpm workspace.
7. Builds + builds the Control UI.
8. Runs `kaijibot doctor` as the final “safe update” check.
9. Syncs plugins to the active channel (dev uses bundled extensions; stable/beta uses npm) and updates npm-installed plugins.

If pnpm bootstrap still fails, the updater now stops early with a package-manager-specific error instead of trying `npm run build` inside the checkout.

## `--update` shorthand

`kaijibot --update` rewrites to `kaijibot update` (useful for shells and launcher scripts).

## See also

- `kaijibot doctor` (offers to run update first on git checkouts)
- [Development channels](/install/development-channels)
- [Updating](/install/updating)
- [CLI reference](/cli)
