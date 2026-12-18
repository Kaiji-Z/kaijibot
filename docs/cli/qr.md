---
summary: "CLI reference for `kaijibot qr` (generate mobile pairing QR + setup code)"
read_when:
  - You want to pair a mobile node app with a gateway quickly
  - You need setup-code output for remote/manual sharing
title: "qr"
---

# `kaijibot qr`

Generate a mobile pairing QR and setup code from your current Gateway configuration.

## Usage

```bash
kaijibot qr
kaijibot qr --setup-code-only
kaijibot qr --json
kaijibot qr --remote
kaijibot qr --full-scopes
kaijibot qr --url wss://gateway.example/ws
```

## Options

- `--remote`: prefer `gateway.remote.url`; if it is unset, `gateway.tailscale.mode=serve|funnel` can still provide the remote public URL
- `--url <url>`: override gateway URL used in payload
- `--public-url <url>`: override public URL used in payload
- `--token <token>`: override which gateway token the bootstrap flow authenticates against
- `--password <password>`: override which gateway password the bootstrap flow authenticates against
- `--setup-code-only`: print only setup code
- `--no-ascii`: skip ASCII QR rendering
- `--json`: emit JSON (`setupCode`, `gatewayUrl`, `auth`, `urlSource`, `fullScopes`)
- `--full-scopes`: issue the bootstrap token with the full Control UI scope set, so the Android Launcher's in-app Control UI can pair; approval is still required

## Notes

- `--token` and `--password` are mutually exclusive.
- The setup code itself now carries an opaque short-lived `bootstrapToken`, not the shared gateway token/password.
- In the built-in node/operator bootstrap flow, the primary node token still lands with `scopes: []`.
- If bootstrap handoff also issues an operator token, it stays bounded to the bootstrap allowlist: `operator.approvals`, `operator.read`, `operator.talk.secrets`, `operator.write`. This holds for `--full-scopes` tokens too: the handoff never grants `operator.admin` or `operator.pairing`.
- Bootstrap scope checks are role-prefixed. That operator allowlist only satisfies operator requests; non-operator roles still need scopes under their own role prefix.
- Mobile pairing fails closed for Tailscale/public `ws://` gateway URLs. Private LAN `ws://` remains supported, but Tailscale/public mobile routes should use Tailscale Serve/Funnel or a `wss://` gateway URL.
- With `--remote`, KaijiBot requires either `gateway.remote.url` or
  `gateway.tailscale.mode=serve|funnel`.
- With `--remote`, if effectively active remote credentials are configured as SecretRefs and you do not pass `--token` or `--password`, the command resolves them from the active gateway snapshot. If gateway is unavailable, the command fails fast.
- Without `--remote`, local gateway auth SecretRefs are resolved when no CLI auth override is passed:
  - `gateway.auth.token` resolves when token auth can win (explicit `gateway.auth.mode="token"` or inferred mode where no password source wins).
  - `gateway.auth.password` resolves when password auth can win (explicit `gateway.auth.mode="password"` or inferred mode with no winning token from auth/env).
- If both `gateway.auth.token` and `gateway.auth.password` are configured (including SecretRefs) and `gateway.auth.mode` is unset, setup-code resolution fails until mode is set explicitly.
- Gateway version skew note: this command path requires a gateway that supports `secrets.resolve`; older gateways return an unknown-method error.
- After scanning, approve device pairing with:
  - `kaijibot devices list`
  - `kaijibot devices approve <requestId>`
- Android Launcher pairing: the Launcher's in-app Control UI always requests `operator.admin`, `operator.read`, `operator.write`, `operator.approvals`, and `operator.pairing`. The default QR token does not allow `operator.admin` or `operator.pairing`, so pair the Launcher from a remote gateway with `kaijibot qr --full-scopes` and scan it in the Launcher (Remote > Scan QR code). The Launcher shows the approval command while it waits; run `kaijibot devices approve <requestId>` on the computer once. The QR token is valid for 10 minutes and binds the first device that uses it. Without the flag the QR keeps its default behavior.
