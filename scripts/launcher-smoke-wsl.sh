#!/usr/bin/env bash
# WSL side of the Android launcher smoke test; scripts/launcher-smoke.sh calls it through wsl.exe.
#
# It brings up and tears down an isolated throwaway gateway, prints a full-scope setup code,
# approves a pairing request, injects assistant messages (no model involved) and asks who is
# connected. Every `up` starts from an EMPTY state directory. Nothing here touches the production
# gateway, the real ~/.kaijibot, or ports 18789 / 18995.
#
#   bash scripts/launcher-smoke-wsl.sh up                         gateway on 18799 + forwarder on 18798
#   bash scripts/launcher-smoke-wsl.sh down
#   bash scripts/launcher-smoke-wsl.sh status
#   bash scripts/launcher-smoke-wsl.sh paired [clientId]           device count, and how many match clientId
#   bash scripts/launcher-smoke-wsl.sh qr                          SETUP_CODE=<code> (full scopes)
#   bash scripts/launcher-smoke-wsl.sh approve <requestId>
#   bash scripts/launcher-smoke-wsl.sh inject <label>              SESSION_KEY=… TEXT=… POST_OK
#   bash scripts/launcher-smoke-wsl.sh presence <deviceIdPrefix>   exits 1 while that device is absent
#   bash scripts/launcher-smoke-wsl.sh homecheck                   real-home-new-files=<n>
#
# The forwarder makes the gateway see a NON-loopback peer, which is what a remote gateway looks
# like to the phone: the Control UI then has to pair instead of being handed the shared token.
# KAIJIBOT_LAUNCHER_SMOKE_FWD_HOST overrides the address the forwarder connects to.
set -u

GATEWAY_PORT=18799
FORWARDER_PORT=18798
TOKEN=smoke-token-0123456789abcdef0123456789
REPO=$(cd "$(dirname "$0")/.." && pwd)
HOME_REAL="${HOME:-/root}"
SCRATCH="${KAIJIBOT_LAUNCHER_SMOKE_DIR:-$HOME_REAL/.cache/kaijibot-launcher-smoke}"
FWD_HOST="${KAIJIBOT_LAUNCHER_SMOKE_FWD_HOST:-10.255.255.254}"
PAIRED="$SCRATCH/state/devices/paired.json"
cmd="${1:-}"
shift || true

isolated_env() {
  export HOME="$SCRATCH/home" KAIJIBOT_HOME="$SCRATCH/home"
  export KAIJIBOT_STATE_DIR="$SCRATCH/state" KAIJIBOT_CONFIG_PATH="$SCRATCH/state/kaijibot.json"
  export SHERPA_ONNX_AUTO_DOWNLOAD=0 KAIJIBOT_SKIP_CRON=1 KAIJIBOT_SKIP_CANVAS_HOST=1
  export NO_PROXY="127.0.0.1,localhost" no_proxy="127.0.0.1,localhost"
}

# pids listening on a port
pids_of_port() {
  ss -ltnp 2>/dev/null | awk -v p=":$1" 'index($4, p) == length($4) - length(p) + 1 { print $NF }' \
    | grep -oE 'pid=[0-9]+' | cut -d= -f2 | sort -u
}

http_code() { curl -s -o /dev/null -m 5 -w '%{http_code}' --noproxy '*' "$1" || true; }

write_config() {
  cat > "$SCRATCH/state/kaijibot.json" <<JSON
{
  "gateway": {
    "mode": "local",
    "bind": "custom",
    "customBindHost": "0.0.0.0",
    "auth": { "mode": "token", "token": "$TOKEN" },
    "controlUi": {
      "enabled": true,
      "root": "$REPO/dist/control-ui-next",
      "allowedOrigins": [
        "http://127.0.0.1:$GATEWAY_PORT",
        "http://127.0.0.1:$FORWARDER_PORT",
        "http://10.0.2.2:$GATEWAY_PORT",
        "http://10.0.2.2:$FORWARDER_PORT"
      ]
    }
  },
  "cognitive": { "enabled": false },
  "cron": { "enabled": false }
}
JSON
}

write_forwarder() {
  # A plain TCP forwarder: 127.0.0.1:<FORWARDER_PORT> -> <FWD_HOST>:<GATEWAY_PORT>.
  cat > "$SCRATCH/launcher-smoke-forwarder.mjs" <<'JS'
import net from "node:net";

const [listenPort, targetHost, targetPort] = process.argv.slice(2);
net
  .createServer((client) => {
    const upstream = net.connect(Number(targetPort), targetHost);
    client.pipe(upstream).pipe(client);
    const drop = () => {
      client.destroy();
      upstream.destroy();
    };
    client.on("error", drop);
    upstream.on("error", drop);
  })
  .listen(Number(listenPort), "127.0.0.1", () => {
    console.log(`forwarder 127.0.0.1:${listenPort} -> ${targetHost}:${targetPort}`);
  });
JS
}

# A one-shot operator client of the isolated gateway. It pairs silently on loopback with the shared
# token, does one job, prints its result and leaves. The same identity file serves every call, so
# repeated calls do not pile up paired devices.
write_client() {
  cat > "$SCRATCH/launcher-smoke-client.mjs" <<'JS'
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(path.resolve(process.argv[2], "package.json"));
const WebSocket = require("ws");
const identityFile = process.argv[3];
const job = process.argv[4];
const arg = process.argv[5] ?? "";

let identity;
try {
  identity = JSON.parse(readFileSync(identityFile, "utf8"));
} catch {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ type: "spki", format: "der" });
  const pkcs8 = privateKey.export({ type: "pkcs8", format: "der" });
  identity = {
    publicKey: spki.subarray(spki.length - 32).toString("base64url"),
    privateKey: pkcs8.subarray(pkcs8.length - 32).toString("base64url"),
  };
}
identity.deviceId = createHash("sha256").update(Buffer.from(identity.publicKey, "base64url")).digest("hex");
writeFileSync(identityFile, JSON.stringify(identity, null, 2));

const token = process.env.LAUNCHER_SMOKE_TOKEN;
const scopes = ["operator.admin", "operator.read", "operator.write"];
const text = `smoke-${arg}-${randomBytes(4).toString("hex")}`;
let sessionKey = "";
let done = false;

function pem(base64url, isPublic) {
  const raw = Buffer.from(base64url, "base64url");
  const prefix = Buffer.from(isPublic ? "302a300506032b6570032100" : "302e020100300506032b657004220420", "hex");
  const der = Buffer.concat([prefix, raw]).toString("base64");
  return `-----BEGIN ${isPublic ? "PUBLIC" : "PRIVATE"} KEY-----\n${der.match(/.{1,64}/g).join("\n")}\n-----END ${isPublic ? "PUBLIC" : "PRIVATE"} KEY-----\n`;
}

function finish(ok, ...lines) {
  if (done) return;
  done = true;
  for (const line of lines) console.log(line);
  clearTimeout(timer);
  ws.close();
  setTimeout(() => process.exit(ok ? 0 : 1), 200);
}

const ws = new WebSocket(process.env.LAUNCHER_SMOKE_WS_URL);
const timer = setTimeout(() => finish(false, "SMOKE_CLIENT_TIMEOUT"), 20000);

ws.on("error", (error) => finish(false, `SMOKE_CLIENT_ERROR ${error.message}`));
ws.on("message", (data) => {
  const frame = JSON.parse(String(data));
  if (frame.type === "event" && frame.event === "connect.challenge") {
    const signedAt = Date.now();
    const nonce = frame.payload?.nonce ?? "";
    const payload = [
      "v3",
      identity.deviceId,
      "kaijibot-android",
      "backend",
      "operator",
      scopes.join(","),
      String(signedAt),
      token,
      nonce,
      "android",
      "android",
    ].join("|");
    ws.send(
      JSON.stringify({
        type: "req",
        id: "c1",
        method: "connect",
        params: {
          minProtocol: 3,
          maxProtocol: 3,
          client: { id: "kaijibot-android", displayName: "launcher-smoke", version: "0.0.0", platform: "android", deviceFamily: "android", mode: "backend" },
          role: "operator",
          scopes,
          device: {
            id: identity.deviceId,
            publicKey: identity.publicKey,
            signature: sign(null, Buffer.from(payload, "utf8"), pem(identity.privateKey, false)).toString("base64url"),
            signedAt,
            nonce,
          },
          auth: { token },
        },
      }),
    );
    return;
  }
  if (frame.type === "res" && frame.id === "c1") {
    if (!frame.ok) {
      finish(false, `SMOKE_CLIENT_REFUSED ${JSON.stringify(frame.error).slice(0, 200)}`);
      return;
    }
    if (job === "inject") {
      ws.send(JSON.stringify({ type: "req", id: "r0", method: "sessions.create", params: { agentId: "main" } }));
    } else {
      ws.send(JSON.stringify({ type: "req", id: "r1", method: "system-presence", params: {} }));
    }
    return;
  }
  if (frame.type === "res" && frame.id === "r0") {
    if (!frame.ok) {
      finish(false, `SMOKE_CLIENT_REFUSED sessions.create ${JSON.stringify(frame.error).slice(0, 200)}`);
      return;
    }
    sessionKey = frame.payload?.key ?? "";
    ws.send(JSON.stringify({ type: "req", id: "r1", method: "chat.inject", params: { sessionKey, message: text } }));
    return;
  }
  if (frame.type === "res" && frame.id === "r1") {
    if (!frame.ok) {
      finish(false, `SMOKE_CLIENT_REFUSED ${job} ${JSON.stringify(frame.error).slice(0, 200)}`);
      return;
    }
    if (job === "inject") {
      // Give the broadcast a moment to reach every listener before leaving.
      setTimeout(() => finish(true, `SESSION_KEY=${sessionKey}`, `TEXT=${text}`, "POST_OK"), 300);
      return;
    }
    const entries = Array.isArray(frame.payload) ? frame.payload : (frame.payload?.presence ?? []);
    console.log(`presence entries: ${entries.length}`);
    for (const entry of entries) {
      const device = String(entry.deviceId ?? "");
      console.log(`  deviceId=${device.slice(0, 12) || "-"} mode=${entry.mode ?? "-"} host=${entry.host ?? "-"}`);
    }
    const hit = entries.find((entry) => String(entry.deviceId ?? "").startsWith(arg));
    if (!arg || hit) {
      finish(true, `PRESENCE_HIT deviceId=${String(hit?.deviceId ?? "").slice(0, 12)} mode=${hit?.mode ?? "-"}`);
    } else {
      finish(false, `PRESENCE_MISSING ${arg}`);
    }
  }
});
JS
}

paired_summary() {
  node -e '
const fs = require("fs");
const filter = process.argv[2];
let devices = {};
try {
  devices = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
} catch (error) {
  console.log("paired devices: unreadable (" + error.message + ")");
  process.exit(0);
}
const ids = Object.keys(devices);
console.log("paired devices: " + ids.length);
let matched = 0;
for (const id of ids) {
  const device = devices[id] || {};
  if (filter && device.clientId === filter) matched += 1;
  console.log("  " + (device.clientId || "?") + " " + id.slice(0, 12) + " scopes=" + ((device.scopes || []).length) + " mode=" + (device.clientMode || "?") + " platform=" + (device.platform || "<none>") + " family=" + (device.deviceFamily || "<none>"));
}
if (filter) console.log("matched " + filter + ": " + matched);
' "$PAIRED" "${1:-}"
}

case "$cmd" in
  up)
    if [ ! -f "$REPO/dist/control-ui-next/index.html" ]; then
      echo "SMOKE_UP_FAILED: $REPO/dist/control-ui-next/index.html is missing - build the new Control UI first (corepack pnpm build)"
      exit 1
    fi
    bash "$0" down > /dev/null 2>&1
    rm -rf "$SCRATCH"
    mkdir -p "$SCRATCH/state" "$SCRATCH/home" "$SCRATCH/exp" "$SCRATCH/logs"
    write_config
    write_forwarder
    write_client
    touch "$SCRATCH/marker"
    cd "$REPO" || exit 99
    isolated_env
    setsid nohup node kaijibot.mjs gateway --port "$GATEWAY_PORT" > "$SCRATCH/logs/gateway.log" 2>&1 < /dev/null &
    setsid nohup node "$SCRATCH/launcher-smoke-forwarder.mjs" "$FORWARDER_PORT" "$FWD_HOST" "$GATEWAY_PORT" > "$SCRATCH/logs/forwarder.log" 2>&1 < /dev/null &
    code=none
    for _ in $(seq 1 40); do
      code=$(http_code "http://127.0.0.1:$GATEWAY_PORT/api/status")
      [ "$code" = "200" ] && break
      sleep 3
    done
    echo "gateway GET /api/status -> $code"
    # 401 through the forwarder: the gateway treats that peer as non-loopback and wants auth.
    fcode=$(http_code "http://127.0.0.1:$FORWARDER_PORT/api/status")
    echo "forwarder GET /api/status -> $fcode"
    if [ "$code" != "200" ]; then
      echo "SMOKE_UP_FAILED: the isolated gateway did not come up (see $SCRATCH/logs/gateway.log)"
      exit 1
    fi
    if [ "$fcode" = "200" ]; then
      echo "SMOKE_UP_FAILED: the forwarder peer looks like loopback; set KAIJIBOT_LAUNCHER_SMOKE_FWD_HOST to a non-loopback address of this machine"
      exit 1
    fi
    echo "scratch: $SCRATCH"
    ;;

  down)
    for port in "$GATEWAY_PORT" "$FORWARDER_PORT"; do
      for pid in $(pids_of_port "$port"); do
        state=$(tr '\0' '\n' < "/proc/$pid/environ" 2>/dev/null | grep -m1 '^KAIJIBOT_STATE_DIR=' | cut -d= -f2-)
        cmdline=$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null)
        if [ "$state" = "$SCRATCH/state" ] || printf '%s' "$cmdline" | grep -q "launcher-smoke-forwarder.mjs"; then
          kill "$pid" 2>/dev/null && echo "port $port: stopped pid $pid"
        else
          echo "port $port: pid $pid is not this smoke test's process - left alone"
        fi
      done
    done
    sleep 1
    ;;

  status)
    for port in "$GATEWAY_PORT" "$FORWARDER_PORT"; do
      echo "port $port GET /api/status -> $(http_code "http://127.0.0.1:$port/api/status")"
    done
    paired_summary
    ;;

  paired) paired_summary "${1:-}" ;;

  qr)
    cd "$REPO" || exit 99
    isolated_env
    mkdir -p "$SCRATCH/exp"
    node kaijibot.mjs qr --url "ws://127.0.0.1:$FORWARDER_PORT" --full-scopes --json > "$SCRATCH/exp/qr.json" 2> "$SCRATCH/exp/qr.err"
    echo "qr rc=$?"
    node -e '
const fs = require("fs");
try {
  const qr = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  console.log("fullScopes=" + qr.fullScopes);
  console.log("SETUP_CODE=" + qr.setupCode);
} catch (error) {
  console.log("QR_UNREADABLE " + error.message);
}' "$SCRATCH/exp/qr.json"
    ;;

  approve)
    request_id="${1:-}"
    [ -n "$request_id" ] || { echo "usage: launcher-smoke-wsl.sh approve <requestId>"; exit 2; }
    cd "$REPO" || exit 99
    isolated_env
    mkdir -p "$SCRATCH/exp"
    node kaijibot.mjs devices approve "$request_id" --json --url "ws://127.0.0.1:$GATEWAY_PORT" --token "$TOKEN" > "$SCRATCH/exp/approve.out" 2>&1
    echo "approve rc=$?"
    ;;

  inject|presence)
    [ -n "$1" ] || { echo "usage: launcher-smoke-wsl.sh $cmd <label|deviceIdPrefix>"; exit 2; }
    mkdir -p "$SCRATCH/exp"
    LAUNCHER_SMOKE_TOKEN="$TOKEN" LAUNCHER_SMOKE_WS_URL="ws://127.0.0.1:$GATEWAY_PORT" \
      node "$SCRATCH/launcher-smoke-client.mjs" "$REPO" "$SCRATCH/exp/smoke-client-identity.json" "$cmd" "$1"
    ;;

  homecheck)
    echo "real-home-new-files=$(find "$HOME_REAL/.kaijibot" -type f -newer "$SCRATCH/marker" 2>/dev/null | wc -l)"
    ;;

  *)
    echo "usage: bash scripts/launcher-smoke-wsl.sh up|down|status|paired [clientId]|qr|approve <requestId>|inject <label>|presence <deviceIdPrefix>|homecheck" >&2
    exit 2
    ;;
esac
