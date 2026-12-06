---
summary: "Windows support: native and WSL2 install paths, daemon, and current caveats"
read_when:
  - Installing KaijiBot on Windows
  - Choosing between native Windows and WSL2
  - Looking for Windows companion app status
title: "Windows"
---

# Windows

KaijiBot supports both **native Windows** and **WSL2**. WSL2 is the more
stable path and recommended for the full experience — the CLI, Gateway, and
tooling run inside Linux with full compatibility. Native Windows works for
core CLI and Gateway use, with some caveats noted below.

Native Windows companion apps are planned.

## WSL2 (recommended)

- [Getting Started](/start/getting-started) (use inside WSL)
- [Install & updates](/install/updating)
- Official WSL2 guide (Microsoft): [https://learn.microsoft.com/windows/wsl/install](https://learn.microsoft.com/windows/wsl/install)

## Native Windows status

Native Windows CLI flows are improving, but WSL2 is still the recommended path.

What works well on native Windows today:

- website installer via `install.ps1`
- local CLI use such as `kaijibot --version`, `kaijibot doctor`, and `kaijibot plugins list --json`
- embedded local-agent/provider smoke such as:

```powershell
kaijibot agent --local --agent main --thinking low -m "Reply with exactly WINDOWS-HATCH-OK."
```

Current caveats:

- `kaijibot onboard --non-interactive` still expects a reachable local gateway unless you pass `--skip-health`
- `kaijibot onboard --non-interactive --install-daemon` and `kaijibot gateway install` try Windows Scheduled Tasks first
- if Scheduled Task creation is denied, KaijiBot falls back to a per-user Startup-folder login item and starts the gateway immediately
- if `schtasks` itself wedges or stops responding, KaijiBot now aborts that path quickly and falls back instead of hanging forever
- Scheduled Tasks are still preferred when available because they provide better supervisor status

If you want the native CLI only, without gateway service install, use one of these:

```powershell
kaijibot onboard --non-interactive --skip-health
kaijibot gateway run
```

If you do want managed startup on native Windows:

```powershell
kaijibot gateway install
kaijibot gateway status --json
```

If Scheduled Task creation is blocked, the fallback service mode still auto-starts after login through the current user's Startup folder.

On native Windows the gateway task is registered through the built-in PowerShell `ScheduledTasks` cmdlets, which also work from a non-elevated terminal. The task runs at the current user's logon, has no execution time limit (a plain `schtasks` task is stopped after 72 hours) and is not stopped on battery power. If that registration fails, KaijiBot retries with `schtasks.exe` and then falls back to the Startup-folder login item, whatever the Windows display language is. `schtasks` output is decoded with the console code page, so `kaijibot gateway status` and `kaijibot update` read the task state on non-English Windows too. `kaijibot gateway stop` and `kaijibot gateway restart` (and the restart `kaijibot update` performs) first ask the running gateway to finish its turns and exit by itself; the task is ended, or the process tree of a gateway started without a service (`kaijibot gateway run`) is terminated, only when nothing answers, the gateway refuses the request, or it is still there when its time is up. A restart whose gateway is still booting when the health wait runs out is reported as "still starting", not as a failed restart. Set `KAIJIBOT_WINDOWS_SERVICE_LEGACY=1` to get the previous behavior back (the hard stop included).

## Gateway

- [Gateway runbook](/gateway)
- [Configuration](/gateway/configuration)

## Gateway service install (CLI)

Inside WSL2:

```
kaijibot onboard --install-daemon
```

Or:

```
kaijibot gateway install
```

Or:

```
kaijibot configure
```

Select **Gateway service** when prompted.

Repair/migrate:

```
kaijibot doctor
```

## Gateway auto-start before Windows login

For headless setups, ensure the full boot chain runs even when no one logs into
Windows.

### 1) Keep user services running without login

Inside WSL:

```bash
sudo loginctl enable-linger "$(whoami)"
```

### 2) Install the KaijiBot gateway user service

Inside WSL:

```bash
kaijibot gateway install
```

### 3) Start WSL automatically at Windows boot

In PowerShell as Administrator:

```powershell
schtasks /create /tn "WSL Boot" /tr "wsl.exe -d Ubuntu --exec /bin/true" /sc onstart /ru SYSTEM
```

Replace `Ubuntu` with your distro name from:

```powershell
wsl --list --verbose
```

### Verify startup chain

After a reboot (before Windows sign-in), check from WSL:

```bash
systemctl --user is-enabled kaijibot-gateway.service
systemctl --user status kaijibot-gateway.service --no-pager
```

## Advanced: expose WSL services over LAN (portproxy)

WSL has its own virtual network. If another machine needs to reach a service
running **inside WSL** (SSH, a local TTS server, or the Gateway), you must
forward a Windows port to the current WSL IP. The WSL IP changes after restarts,
so you may need to refresh the forwarding rule.

Example (PowerShell **as Administrator**):

```powershell
$Distro = "Ubuntu-24.04"
$ListenPort = 2222
$TargetPort = 22

$WslIp = (wsl -d $Distro -- hostname -I).Trim().Split(" ")[0]
if (-not $WslIp) { throw "WSL IP not found." }

netsh interface portproxy add v4tov4 listenaddress=0.0.0.0 listenport=$ListenPort `
  connectaddress=$WslIp connectport=$TargetPort
```

Allow the port through Windows Firewall (one-time):

```powershell
New-NetFirewallRule -DisplayName "WSL SSH $ListenPort" -Direction Inbound `
  -Protocol TCP -LocalPort $ListenPort -Action Allow
```

Refresh the portproxy after WSL restarts:

```powershell
netsh interface portproxy delete v4tov4 listenport=$ListenPort listenaddress=0.0.0.0 | Out-Null
netsh interface portproxy add v4tov4 listenport=$ListenPort listenaddress=0.0.0.0 `
  connectaddress=$WslIp connectport=$TargetPort | Out-Null
```

Notes:

- SSH from another machine targets the **Windows host IP** (example: `ssh user@windows-host -p 2222`).
- Remote nodes must point at a **reachable** Gateway URL (not `127.0.0.1`); use
  `kaijibot status --all` to confirm.
- Use `listenaddress=0.0.0.0` for LAN access; `127.0.0.1` keeps it local only.
- If you want this automatic, register a Scheduled Task to run the refresh
  step at login.

## Step-by-step WSL2 install

### 1) Install WSL2 + Ubuntu

Open PowerShell (Admin):

```powershell
wsl --install
# Or pick a distro explicitly:
wsl --list --online
wsl --install -d Ubuntu-24.04
```

Reboot if Windows asks.

### 2) Enable systemd (required for gateway install)

In your WSL terminal:

```bash
sudo tee /etc/wsl.conf >/dev/null <<'EOF'
[boot]
systemd=true
EOF
```

Then from PowerShell:

```powershell
wsl --shutdown
```

Re-open Ubuntu, then verify:

```bash
systemctl --user status
```

### 3) Install KaijiBot (inside WSL)

Follow the Linux Getting Started flow inside WSL:

```bash
git clone https://github.com/Kaiji-Z/kaijibot.git
cd kaijibot
pnpm install
pnpm ui:build # auto-installs UI deps on first run
pnpm build
kaijibot onboard
```

Full guide: [Getting Started](/start/getting-started)

## Windows companion app

We do not have a Windows companion app yet. Contributions are welcome if you want
contributions to make it happen.
