#!/usr/bin/env bash
# Smoke test for the Android launcher, run in Git Bash ON WINDOWS (needs the Android SDK, a JDK 17
# and WSL). It builds the debug APK from this tree with its JVM unit tests, brings up an isolated
# throwaway gateway in WSL (serving the Control UI, dist/control-ui), and walks the
# twelve smoke steps P1–P12 on an emulator.
#
#   bash scripts/launcher-smoke.sh              build the APK, then run P1–P12
#   bash scripts/launcher-smoke.sh --no-build   run P1–P12 with the APK already in the scratch dir
#
# Test language (spec §11): the app's locale is pinned to zh-CN after every `pm clear`
# (`pin_locale`), so the page's i18n and every text assertion are zh-CN regardless of the
# image's system language. P9 asserts 空闲/在干活 and the bot's name, P10 the composer's
# 给 … 说句话… placeholder.
#
# Environment:
#   ANDROID_SDK_ROOT / ANDROID_HOME   SDK location (default %LOCALAPPDATA%\Android\Sdk)
#   JAVA_HOME                         JDK 17 (default C:\Program Files\Java\jdk-17)
#   LAUNCHER_SMOKE_AVD                AVD to start when no emulator is running (default: the first
#                                     phone or tablet image; TV and watch images are skipped)
#   LAUNCHER_SMOKE_MIN_FREE_MB        Free host memory an emulator start needs, in MB (default 2500);
#                                     0 starts it on a host that is short of memory too
#   LAUNCHER_SMOKE_SHOTS              a directory (Windows path) to save a screenshot in at the
#                                     points marked `shot`; unset saves nothing
#
# P1 and P8 expect an emulator image without Termux (and its plugins) and Tailscale; the script
# removes them if an earlier run left them behind. A running emulator is reused and left running;
# one this script starts is stopped at the end.
#
# Output: one `PASS <id> <name> [taps=<n>]` or `FAIL <id> <name> <reason>` line per step and a final
# `real-home-new-files=<n>`. Exit status 0 only when all twelve pass and n is 0. Nothing here touches
# the production gateway, the real ~/.kaijibot, or ports 18789 / 18995: the isolated gateway listens
# on 18799, the forwarder that looks like a remote gateway on 18798, and both are stopped at the end.
#
# How the phone reaches the gateway: a tiny TCP relay on the emulator's own loopback
# (scripts/launcher-smoke-relay.sh) forwards 18799 and 18798 to the emulator's host alias. `adb
# reverse` is not used: it resets idle connections after about 11 s, and a mapping another tool
# left on the emulator holds the relay's ports (measured 2026-12-24: the relay got EADDRINUSE on
# both and P7 failed), so every mapping is dropped before the relay starts. The host alias itself
# cannot serve the page because it is not a secure context, and the page needs one to make its
# identity.
#
# Only the first screen is exported. Every other screen is reached through the debug route of the
# first screen (`--es debugScreen local|remote|gateway`): the app is stopped first and started with
# `--activity-clear-top`, so a fresh first screen is created and the route runs. The deep link is
# exercised by tapping the real notification.
set -u
export MSYS_NO_PATHCONV=1

PKG=com.kaiji.launcher
GATEWAY_URL=http://127.0.0.1:18799
FORWARDER_URL=http://127.0.0.1:18798
BUILD=1
[ "${1:-}" = "--no-build" ] && BUILD=0

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
REPO_WIN=$(cd "$SCRIPT_DIR/.." && pwd)
SDK="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-$(cygpath -u "${LOCALAPPDATA:-}" 2>/dev/null)/Android/Sdk}}"
JDK="${JAVA_HOME:-/c/Program Files/Java/jdk-17}"
ADB="$SDK/platform-tools/adb.exe"
EMU="$SDK/emulator/emulator.exe"
WIN_TEMP="${LOCALAPPDATA:-}/Temp"
[ -d "$WIN_TEMP" ] || WIN_TEMP="${TEMP:-/tmp}"
# Mixed form (C:/…) so both bash and the Windows tools accept the path.
WORK="$(cygpath -m "$WIN_TEMP")/kb-launcher-smoke"
DST="$WORK/android"
APK="$DST/app/build/outputs/apk/debug/app-debug.apk"

# The gateway side runs in WSL, from the checkout this script lives in (\\wsl.localhost\<distro>\…).
case "$REPO_WIN" in
  //wsl.localhost/*|//wsl\$/*)
    rest="${REPO_WIN#//wsl.localhost/}"
    rest="${rest#//wsl\$/}"
    WSL_DISTRO="${LAUNCHER_SMOKE_WSL_DISTRO:-${rest%%/*}}"
    WSL_REPO="/${rest#*/}"
    ;;
  *)
    echo "run this from the WSL checkout (\\\\wsl.localhost\\<distro>\\…), not: $REPO_WIN" >&2
    exit 2
    ;;
esac

wsl() { MSYS_NO_PATHCONV=1 wsl.exe -d "$WSL_DISTRO" bash "$WSL_REPO/scripts/launcher-smoke-wsl.sh" "$@" 2>&1 | tr -d '\r'; }
# Another repository script in WSL, called by path (no inline `$`: wsl.exe would eat them).
wsl_script() { MSYS_NO_PATHCONV=1 wsl.exe -d "$WSL_DISTRO" bash "$WSL_REPO/$1" "${@:2}" 2>&1 | tr -d '\r'; }
# The DevTools helper resolves the repo's `ws` module from the Windows side.
export LAUNCHER_SMOKE_REPO="$REPO_WIN"

adb() { "$ADB" "$@"; }

# KaijiLauncher lines without the logcat prefix.
lines() { adb logcat -d -s KaijiLauncher:V '*:S' 2>/dev/null | tr -d '\r' | sed -E 's/^[0-9-]+ [0-9:.]+ +[0-9]+ +[0-9]+ [A-Z] KaijiLauncher *: ?//'; }

# waitfor <fixed string> <timeout seconds>: succeed once a collected line contains the string.
waitfor() {
  local deadline=$(( $(date +%s) + $2 ))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    if lines | grep -qF -- "$1"; then return 0; fi
    sleep 1
  done
  echo "  timeout waiting for log line: $1"
  return 1
}

# gateway_pages <expected>: how many GatewayActivity instances are alive. A notification's deep
# link used to start a second one on top of the open page (one more live WebView and connection
# per tap); the CLEAR_TOP intent makes the open page take the link instead. One instance is one
# `* Hist` ActivityRecord in its task (the component shows on several other dumpsys lines).
gateway_pages() {
  local n
  n=$(adb shell dumpsys activity activities 2>/dev/null | tr -d '\r' \
    | grep -cE '^\s*\* Hist +#[0-9]+: ActivityRecord\{[^}]* com\.kaiji\.launcher/\.GatewayActivity ')
  [ "$n" = "$1" ] || { echo "  $n GatewayActivity instances alive (expected $1)"; return 1; }
}

one_gateway_page() { gateway_pages 1; }

# node_with_text <text>: the first node on the window in front carrying exactly this text.
node_with_text() { dumpxml | grep -oE '<node [^>]*>' | grep -F "text=\"$1\""; }

# tap_text <text> [seconds to wait]: tap the centre of the first view with exactly this text
# (a dialog's button); counts the tap.
tap_text() {
  local bounds="" nums x1 y1 x2 y2 deadline=$(( $(date +%s) + ${2:-8} ))
  while :; do
    bounds=$(node_with_text "$1" | grep -oE 'bounds="\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]"' | head -1)
    [ -n "$bounds" ] && break
    [ "$(date +%s)" -lt "$deadline" ] || { echo "  no view with the text \"$1\" on screen; screen shows: $(screen_texts)"; return 1; }
    sleep 1
  done
  nums=${bounds//[^0-9]/ }
  read -r x1 y1 x2 y2 <<< "$nums"
  adb shell input tap $(( (x1 + x2) / 2 )) $(( (y1 + y2) / 2 ))
  TAPS=$((TAPS + 1))
}

# shot <name>: a screenshot of the emulator, only when LAUNCHER_SMOKE_SHOTS names a directory.
shot() {
  local tries=0
  [ -n "${LAUNCHER_SMOKE_SHOTS:-}" ] || return 0
  # dumpxml answers "Wait" should the memory-starved System UI dialog cover the screen.
  while dumpxml | grep -q "System UI isn't responding"; do
    tries=$((tries + 1)); [ "$tries" -lt 4 ] || break
    sleep 3
  done
  sleep 2
  adb exec-out screencap -p > "$LAUNCHER_SMOKE_SHOTS/$1.png"
}

# theme_mode: what the system's dark-mode switch says ("yes" = night, "no" = day).
theme_mode() { adb shell cmd uimode night 2>/dev/null | tr -d '\r' | sed -n 's/^Night mode: //p'; }

# page_mode: what the Control UI page under the forwarder prefix sees in prefers-color-scheme.
page_mode() {
  page 'matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark"' "$FORWARDER_URL" \
    | sed -n 's/^RESULT //p' | tr -d '"\r'
}

# scroll_down: drag the content up by half a screen.
scroll_down() {
  local size w h
  size=$(adb shell wm size 2>/dev/null | tr -d '\r' | sed -n 's/.*: \([0-9]*\)x\([0-9]*\).*/\1 \2/p')
  read -r w h <<< "$size"
  adb shell input swipe $(( w / 2 )) $(( h * 3 / 4 )) $(( w / 2 )) $(( h / 4 )) 300
  sleep 1
}

# scroll_up: drag the content down by half a screen.
scroll_up() {
  local size w h
  size=$(adb shell wm size 2>/dev/null | tr -d '\r' | sed -n 's/.*: \([0-9]*\)x\([0-9]*\).*/\1 \2/p')
  read -r w h <<< "$size"
  adb shell input swipe $(( w / 2 )) $(( h / 4 )) $(( w / 2 )) $(( h * 3 / 4 )) 300
  sleep 1
}

# raw_dump: the view tree of the window in front, or nothing when the dump cannot reach an idle
# screen. It then writes no file, so the previous one is removed first: a stale file would read as
# the current screen.
raw_dump() {
  adb shell rm -f /sdcard/kb-dump.xml
  adb shell uiautomator dump /sdcard/kb-dump.xml >/dev/null 2>&1
  adb shell test -s /sdcard/kb-dump.xml 2>/dev/null || { echo "  uiautomator dump did not reach an idle screen" >&2; return 1; }
  adb exec-out cat /sdcard/kb-dump.xml 2>/dev/null | tr -d '\r'
}

# The first texts on the screen, for a failure message.
screen_texts() { dumpxml | grep -oE 'text="[^"]+"' | grep -v 'text=""' | head -4 | tr '\n' ' '; }

# dumpxml: the view tree of the window in front. On a host that is short of memory the emulator's
# System UI can stop responding right after a cold boot. The app under test keeps working, but the
# dialog is then the only window the dump sees, so answer "Wait" and dump again. Any other "isn't
# responding" dialog is left alone and fails the step.
dumpxml() {
  local xml bounds nums x1 y1 x2 y2
  xml=$(raw_dump)
  case "$xml" in
    *"System UI isn't responding"*)
      bounds=$(printf '%s\n' "$xml" | grep -oE '<node [^>]*>' | grep -F 'text="Wait"' | grep -oE 'bounds="\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]"' | head -1)
      [ -n "$bounds" ] || { printf '%s\n' "$xml"; return 0; }
      nums=${bounds//[^0-9]/ }
      read -r x1 y1 x2 y2 <<< "$nums"
      adb shell input tap $(( (x1 + x2) / 2 )) $(( (y1 + y2) / 2 ))
      echo "  answered Wait on the emulator's \"System UI isn't responding\" dialog (host is short of memory)" >&2
      sleep 2
      xml=$(raw_dump)
      ;;
  esac
  printf '%s\n' "$xml"
}

# The dump is one long line: split it into node elements before looking anything up.
node_with_id() { dumpxml | grep -oE '<node [^>]*>' | grep -F "resource-id=\"$PKG:id/$1\""; }

# id_bounds <view id>: where the view with that resource id lies on the screen, as "x1 y1 x2 y2" of
# the part that is visible (nothing when it is not on screen).
id_bounds() {
  local bounds
  bounds=$(node_with_id "$1" | grep -oE 'bounds="\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]"' | head -1)
  [ -n "$bounds" ] || return 1
  printf '%s\n' "${bounds//[^0-9]/ }"
}

# tapid <view id> [seconds to wait]: tap the centre of the first view with that resource id once it
# is on screen; counts the tap. A view can trail its screen's log line by a moment on a cold
# emulator, so the default wait is 10 seconds.
tapid() {
  local bounds="" nums x1 y1 x2 y2 deadline=$(( $(date +%s) + ${2:-10} ))
  while :; do
    bounds=$(node_with_id "$1" | grep -oE 'bounds="\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]"' | head -1)
    [ -n "$bounds" ] && break
    [ "$(date +%s)" -lt "$deadline" ] || { echo "  view $1 not found on screen; screen shows: $(screen_texts)"; return 1; }
    sleep 1
  done
  nums=${bounds//[^0-9]/ }
  read -r x1 y1 x2 y2 <<< "$nums"
  adb shell input tap $(( (x1 + x2) / 2 )) $(( (y1 + y2) / 2 ))
  TAPS=$((TAPS + 1))
}

# hastext <text> [dumps to take]: the text is on the window in front (one dump by default).
hastext() {
  local tries=${2:-1}
  for _ in $(seq 1 "$tries"); do
    dumpxml | grep -qF -- "$1" && return 0
    [ "$tries" -gt 1 ] && sleep 1
  done
  return 1
}

focus() { adb shell dumpsys window 2>/dev/null | tr -d '\r' | grep -m1 -E 'mCurrentFocus'; }

# pin_locale: the app's locale, and with it the Control UI's language. `pm clear` drops it, so
# every block that clears the app pins it again (spec §11).
pin_locale() {
  adb shell cmd locale set-app-locales "$PKG" --user 0 --locales zh-CN 2>/dev/null | tr -d '\r' | sed 's/^/  /' || true
}

# installer_in_front: the system installer has the install prompt. While it verifies a 100 MB
# package its window is only titled "Preparing app…" (no package in the focus line, and nothing in
# the view tree), so ask which activity is resumed.
installer_in_front() {
  for _ in $(seq 1 20); do
    adb shell dumpsys activity activities 2>/dev/null | tr -d '\r' | grep -E 'topResumedActivity|ResumedActivity:' | grep -q packageinstaller && return 0
    sleep 1
  done
  return 1
}

# NotificationRecord blocks of this package that carry the text (one record may print it twice).
notifcount() {
  adb shell dumpsys notification --noredact 2>/dev/null | tr -d '\r' \
    | awk -v t="$1" -v pkg="$PKG" 'BEGIN { RS = "NotificationRecord\\(" } index($0, "pkg=" pkg) && index($0, t) { n++ } END { print n + 0 }'
}

notifs() {
  adb shell dumpsys notification --noredact 2>/dev/null | tr -d '\r' \
    | awk -v pkg="$PKG" 'BEGIN { RS = "NotificationRecord\\(" } index($0, "pkg=" pkg) {
        ch = $0; if (match(ch, /channel=[a-z_]+/)) { ch = substr(ch, RSTART, RLENGTH) } else { ch = "channel=?" };
        t = $0; if (match(t, /android\.title=String \([^)]*\)/)) { t = substr(t, RSTART, RLENGTH) } else { t = "android.title=?" };
        x = $0; if (match(x, /android\.text=String \([^)]*\)/)) { x = substr(x, RSTART, RLENGTH) } else { x = "android.text=?" };
        print "  notification " ch " " t " " x }'
}

# The notification's real PendingIntent: open the shade and tap the row carrying the text. The
# shade relays out as it opens, so wait until two dumps in a row agree on where the text is.
tapnotif() {
  local prev="" bounds="" nums x1 y1 x2 y2
  adb shell cmd statusbar expand-notifications
  for _ in 1 2 3 4 5 6 7 8; do
    sleep 1
    bounds=$(dumpxml | grep -oE '<node [^>]*>' | grep -F -- "$1" | grep -oE 'bounds="\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]"' | head -1)
    if [ -n "$bounds" ] && [ "$bounds" = "$prev" ]; then break; fi
    prev="$bounds"
  done
  if [ -z "$bounds" ]; then
    echo "  notification carrying \"$1\" not found in the shade"
    adb shell cmd statusbar collapse
    return 1
  fi
  nums=${bounds//[^0-9]/ }
  read -r x1 y1 x2 y2 <<< "$nums"
  adb shell input tap $(( (x1 + x2) / 2 )) $(( (y1 + y2) / 2 ))
  sleep 1
  adb shell cmd statusbar collapse
  TAPS=$((TAPS + 1))
}

# page <js expression> [url prefix]: evaluate in the Control UI page through DevTools (debuggable
# builds only); prints one `RESULT <JSON string>` line per matching page — one page per gateway
# (one_gateway_page), so normally exactly one. The prefix narrows the pages (the remote
# forwarder by default, the local one for P10); callers assert over every line.
page() {
  local pid prefix="${2:-$FORWARDER_URL}"
  pid=$(adb shell pidof "$PKG" 2>/dev/null | tr -d '\r' | awk '{print $1}')
  [ -n "$pid" ] || { echo "NO_PAGE_TARGET"; return 1; }
  adb forward --remove tcp:9222 >/dev/null 2>&1
  adb forward tcp:9222 "localabstract:webview_devtools_remote_$pid" >/dev/null
  node "$WORK/devtools-eval.mjs" "$1" "$prefix" 2>&1 | grep "^RESULT" || true
}

route() {
  # route <debugScreen> [extra am-start arguments…]
  # The route only runs when a fresh first screen is created, so stop the app first: while the
  # first screen exists, `am start` can be handed to the running instance instead.
  adb shell am force-stop "$PKG"
  adb shell am start --activity-clear-top -n "$PKG/.MainActivity" --es debugScreen "$@" | tr -d '\r' | tail -1
}

count_of() { printf '%s\n' "$1" | sed -n "s/^$2//p"; }

STARTED_EMULATOR=0
RELAY_UP=0
WSL_UP=0
cleanup() {
  local rc=$?
  trap - EXIT
  if [ "$RELAY_UP" = "1" ]; then bash "$SCRIPT_DIR/launcher-smoke-relay.sh" down > /dev/null 2>&1; fi
  if [ "$WSL_UP" = "1" ]; then wsl down > /dev/null 2>&1; fi
  adb forward --remove tcp:9222 > /dev/null 2>&1
  if [ "$STARTED_EMULATOR" = "1" ]; then adb emu kill > /dev/null 2>&1; fi
  exit "$rc"
}
trap cleanup EXIT

PASSED=0
TAPS=0
record() {
  # record <id> <name> <rc> [reason]
  if [ "$3" = "0" ]; then
    echo "PASS $1 $2 taps=$TAPS"
    PASSED=$((PASSED + 1))
  else
    echo "FAIL $1 $2 ${4:-see the lines above}"
  fi
  TAPS=0
}

free_mb() { powershell -NoProfile -Command "[math]::Round((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory/1024)" 2>/dev/null | tr -d '\r'; }

# pick_avd: the first AVD that is a phone or tablet image. The steps tap the screen and load the
# Control UI in a WebView, so TV and watch images are skipped even where they are listed first.
pick_avd() {
  local name avd_home
  avd_home="${ANDROID_AVD_HOME:-${ANDROID_USER_HOME:-$HOME/.android}/avd}"
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    case "$(tr -d '\r' < "$avd_home/$name.avd/config.ini" 2>/dev/null | sed -n 's/^tag\.id=//p' | head -1)" in
      *tv*|*wear*|*auto*) continue ;;
    esac
    printf '%s\n' "$name"
    return 0
  done < <("$EMU" -list-avds 2>/dev/null | tr -d '\r')
  return 1
}

# ---------------------------------------------------------------- setup

echo "=== setup ==="
[ -d "$SDK/platform-tools" ] || { echo "Android SDK not found at $SDK (set ANDROID_SDK_ROOT)"; exit 2; }
[ -d "$JDK" ] || { echo "JDK not found at $JDK (set JAVA_HOME)"; exit 2; }
[ -x "$ADB" ] || { echo "adb not found at $ADB"; exit 2; }
mkdir -p "$WORK"

bundles=$(wsl_script scripts/launcher-bundles.sh check)
echo "$bundles" | sed 's/^/  /'
if printf '%s\n' "$bundles" | grep -v '^ok' | grep -q .; then
  echo "bundled APKs missing or wrong: run scripts/launcher-bundles.sh fetch first"
  exit 2
fi

if [ "$BUILD" = "1" ]; then
  rm -rf "$DST"
  mkdir -p "$DST"
  cp -r "$REPO_WIN/android/." "$DST/"
  rm -rf "$DST/.gradle" "$DST/build" "$DST/app/build"
  printf 'sdk.dir=%s\n' "$(cygpath -m "$SDK")" > "$DST/local.properties"
  (cd "$DST" && JAVA_HOME="$(cygpath -w "$JDK")" ./gradlew.bat assembleDebug testDebugUnitTest --no-daemon > "$WORK/build.log" 2>&1)
  build_rc=$?
  tail -3 "$WORK/build.log" | cut -c1-160
  [ "$build_rc" = "0" ] || { echo "BUILD_FAILED (see $WORK/build.log)"; exit 2; }
  echo "unit tests: $(cat "$DST"/app/build/test-results/testDebugUnitTest/*.xml 2>/dev/null | grep -o '<testsuite name="[^"]*" tests="[0-9]*" skipped="[0-9]*" failures="[0-9]*" errors="[0-9]*"' | awk -F'"' '{ t += $4; f += $8; e += $10 } END { print "tests=" t " failures=" f " errors=" e }')"
fi
[ -f "$APK" ] || { echo "APK not found at $APK"; exit 2; }
APK_BYTES=$(stat -c %s "$APK")
echo "apk bytes: $APK_BYTES (limit 170 MB)"
[ "$APK_BYTES" -le 178257920 ] || { echo "APK_OVER_170_MB"; exit 2; }

cat > "$WORK/devtools-eval.mjs" <<'JS'
// Evaluate a JavaScript expression inside the launcher's Control UI page through the DevTools
// protocol, which debuggable builds enable. Expects `adb forward tcp:9222 localabstract:…`.
//   node devtools-eval.mjs <expression> <pageUrlPrefix>
import { createRequire } from "node:module";

const require = createRequire(process.env.LAUNCHER_SMOKE_REPO + "/package.json");
const WebSocket = require("ws");

const [expression, urlPrefix] = process.argv.slice(2);
const targets = (await (await fetch("http://127.0.0.1:9222/json")).json()).filter(
  (target) => target.type === "page" && String(target.url).startsWith(urlPrefix),
);
if (targets.length === 0) {
  console.log("RESULT NO_PAGE_TARGET");
  process.exit(2);
}
// One gateway has one page. A listing that ever holds more than one match is still evaluated on
// every one of them, so a regression shows up as a duplicate RESULT line instead of a silent miss.
let answered = 0;
for (const target of targets) {
  const value = await new Promise((resolve) => {
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    const finish = (result) => {
      clearTimeout(timer);
      socket.close();
      resolve(result);
    };
    const timer = setTimeout(() => finish(undefined), 15000);
    socket.on("open", () => {
      socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
    });
    socket.on("message", (data) => {
      const frame = JSON.parse(String(data));
      if (frame.id !== 1) return;
      finish(frame.result?.result?.value ?? null);
    });
    socket.on("error", () => finish(undefined));
  });
  if (value === undefined) continue;
  answered += 1;
  console.log(`RESULT ${JSON.stringify(value)}`);
}
if (answered === 0) {
  console.log("RESULT NO_ANSWER");
  process.exit(2);
}
JS

# Every step talks to one device, an emulator. With a phone plugged in beside it a bare adb
# command fails with "more than one device" (and the app must never reach that phone), so the
# emulator's serial is pinned here and every adb call in this script follows it.
running_emulator() { adb devices 2>/dev/null | tr -d '\r' | sed -n 's/^\(emulator-[0-9]*\)[[:space:]].*/\1/p' | head -1; }
EMU_SERIAL="$(running_emulator)"
[ -z "$EMU_SERIAL" ] || export ANDROID_SERIAL="$EMU_SERIAL"

if ! adb get-state >/dev/null 2>&1 || [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" != "1" ]; then
  AVD="${LAUNCHER_SMOKE_AVD:-$(pick_avd)}"
  [ -n "$AVD" ] || { echo "no emulator running and no phone or tablet AVD found"; exit 2; }
  free=$(free_mb)
  min_free_mb="${LAUNCHER_SMOKE_MIN_FREE_MB:-2500}"
  echo "free memory: ${free} MB (needs ${min_free_mb} to start an emulator)"
  if [ "$min_free_mb" != "0" ] && { [ -z "$free" ] || [ "$free" -lt "$min_free_mb" ]; }; then
    echo "NOT_ENOUGH_MEMORY to start the emulator (LAUNCHER_SMOKE_MIN_FREE_MB=0 starts it anyway)"
    exit 2
  fi
  echo "starting emulator $AVD"
  STARTED_EMULATOR=1
  nohup "$EMU" -avd "$AVD" -no-window -no-audio -no-boot-anim -no-snapshot -netdelay none -netspeed full > /dev/null 2>&1 &
  # A cold boot without a snapshot can take a few minutes when the host is short of memory.
  for _ in $(seq 1 160); do
    adb get-state >/dev/null 2>&1 && [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ] && break
    sleep 3
  done
fi
if [ -z "$EMU_SERIAL" ]; then
  EMU_SERIAL="$(running_emulator)"
  [ -n "$EMU_SERIAL" ] || { echo "the emulator that was started is not listed"; exit 2; }
  export ANDROID_SERIAL="$EMU_SERIAL"
fi
[ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ] || { echo "emulator did not boot"; exit 2; }
echo "device: $EMU_SERIAL ($(adb shell getprop ro.build.version.release 2>/dev/null | tr -d '\r'))"

# The steps need an image without Termux, its plugins and Tailscale (P1 and P8 expect them
# missing); a previous run may have left them behind. Tailscale is installed between P3 and P4 and
# removed again, Termux at the end of P8.
for package in com.termux com.termux.boot com.termux.api com.tailscale.ipn; do
  if adb shell pm list packages "$package" 2>/dev/null | tr -d '\r' | grep -q "package:$package"; then
    echo "uninstalling $package (left behind by an earlier run)"
    adb shell pm uninstall "$package" | tr -d '\r'
  fi
done

adb install -r -t "$(cygpath -w "$APK")" 2>&1 | tail -1
adb shell pm clear "$PKG" | tr -d '\r'
adb shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS
adb shell appops set "$PKG" REQUEST_INSTALL_PACKAGES allow
pin_locale
for key in window_animation_scale transition_animation_scale animator_duration_scale; do
  adb shell settings put global "$key" 0
done

echo "=== gateway and relay ==="
up_out=$(wsl up)
echo "$up_out" | sed 's/^/  /'
WSL_UP=1
printf '%s\n' "$up_out" | grep -q "gateway GET /api/status -> 200" || { echo "ISOLATED_GATEWAY_DOWN (the WSL side did not report \"gateway GET /api/status -> 200\"; see its lines above — is something else listening on 18798 or 18799?)"; exit 2; }
bash "$SCRIPT_DIR/launcher-smoke-relay.sh" build | tail -1 | sed 's/^/  /'
# A reverse tunnel left on this emulator by another tool holds the relay's ports: drop them all.
adb reverse --remove-all > /dev/null 2>&1
relay_out=$(bash "$SCRIPT_DIR/launcher-smoke-relay.sh" up 2>&1)
relay_rc=$?
printf '%s\n' "$relay_out" | sed 's/^/  /'
[ "$relay_rc" = 0 ] || { echo "RELAY_DOWN (the relay is not listening on 18799 and 18798; see its lines above)"; exit 2; }
RELAY_UP=1

# ---------------------------------------------------------------- P1 first screen

echo "=== P1 first screen ==="
rc=0
adb logcat -c
adb shell am force-stop "$PKG"
adb shell am start -n "$PKG/.MainActivity" | tr -d '\r' | tail -1
waitfor "HOME local=" 25 || rc=1
lines | grep -qF "HOME local=termux_missing remote=tailscale_missing" || { echo "  unexpected HOME line: $(lines | grep -m1 'HOME ')"; rc=1; }
for text in "KaijiBot 安装在哪里" "本机" "远端"; do
  hastext "$text" 5 || { echo "  text missing: $text"; rc=1; }
done
# Both answer cards stand inside the screen with the page's margin beside them. A first-screen
# column wider than the phone still shows every text, so only the bounds tell.
read -r w h <<< "$(adb shell wm size | tr -d '\r' | sed -n 's/.*: \([0-9]*\)x\([0-9]*\).*/\1 \2/p' | head -1)"
density=$(adb shell wm density | tr -d '\r' | sed -n 's/.*: \([0-9]*\).*/\1/p' | head -1)
margin=""
[ -n "$density" ] && margin=$(( 20 * density / 320 )) # half of the page's padding, 20dp
for id in localButton remoteButton; do
  bounds=$(id_bounds "$id") || continue # a card below the fold on a short screen is not judged
  read -r x1 y1 x2 y2 <<< "$bounds"
  { [ -n "$x2" ] && [ -n "$w" ] && [ -n "$margin" ]; } || continue
  if [ "$x1" -lt "$margin" ] || [ "$x2" -gt $(( w - margin )) ]; then
    echo "  $id touches the screen's edge: [$x1,$y1][$x2,$y2] on ${w}x${h}"; rc=1
  fi
done
[ "$rc" = 0 ] || echo "  first screen shows: $(screen_texts)"
record P1 "first screen" "$rc"

# ---------------------------------------------------------------- P2 on-phone guide

echo "=== P2 on-phone guide ==="
rc=0
adb logcat -c
route local --es localUrl "$GATEWAY_URL" --ez skipLocalChecks true > /dev/null
waitfor "LOCAL_STATE state=ready" 25 || rc=1
shot p2-local-ready
tapid actionButton || rc=1
waitfor "LOCAL_ACTION OPEN_KAIJIBOT" 10 || rc=1
waitfor "WEB_LOAD url=$GATEWAY_URL/" 30 || rc=1
waitfor "NATIVE_HELLO" 20 || rc=1
sleep 3
paired=$(wsl paired kaijibot-control-ui)
echo "$paired" | sed 's/^/  /'
[ "$(count_of "$paired" 'matched kaijibot-control-ui: ')" = "1" ] || { echo "  expected exactly one kaijibot-control-ui device"; rc=1; }
record P2 "on-phone guide" "$rc"

# ---------------------------------------------------------------- P3 QR pairing

echo "=== P3 QR pairing ==="
rc=0
setup_code=""
request_id=""
pair_line=""
device_prefix=""
P3_DEVICE=""
# P2 already paired this app identity with the same isolated gateway; start P3 from a clean app.
adb shell pm clear "$PKG" | tr -d '\r'
adb shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS
adb shell appops set "$PKG" REQUEST_INSTALL_PACKAGES allow
pin_locale
adb logcat -c
setup_code=$(wsl qr | sed -n 's/^SETUP_CODE=//p')
if [ -z "$setup_code" ]; then
  echo "  no setup code: $(wsl qr | tr '\n' ' ')"
  record P3 "QR pairing" 1 "no setup code"
  rc=2
else
  route remote --es setupCode "$setup_code" --ez skipTailscaleCheck true > /dev/null
  waitfor "PAIR_WAIT requestId=" 30 || rc=1
  shot p3-pairing-waiting
  request_id=$(lines | grep -m1 "PAIR_WAIT requestId=" | sed -E 's/.*requestId=//' | tr -d '\r')
  [ -n "$request_id" ] || rc=1
  echo "  approval: $(wsl approve "$request_id" | tr '\n' ' ')"
  waitfor "PAIR_OK" 40 || rc=1
  pair_line=$(lines | grep -m1 "PAIR_OK")
  echo "  $pair_line"
  printf '%s' "$pair_line" | grep -qE "PAIR_OK deviceId=[0-9a-f]{12} scopes=5" || { echo "  PAIR_OK does not show five scopes"; rc=1; }
  device_prefix=$(printf '%s' "$pair_line" | sed -E 's/.*deviceId=([0-9a-f]{12}).*/\1/')
  waitfor "WEB_SEEDED" 20 || rc=1
  waitfor "WEB_LOAD url=$FORWARDER_URL/" 30 || rc=1
  # The gateway broadcasts `presence` only when a client leaves, so ask who is connected.
  presence=""
  for _ in $(seq 1 15); do
    presence=$(wsl presence "$device_prefix")
    printf '%s\n' "$presence" | grep -q "PRESENCE_HIT deviceId=$device_prefix mode=webchat" && break
    sleep 2
  done
  echo "$presence" | sed 's/^/  /'
  printf '%s\n' "$presence" | grep -q "PRESENCE_HIT deviceId=$device_prefix mode=webchat" || { echo "  the page did not join with the paired identity"; rc=1; }
fi
[ "$rc" = "2" ] || record P3 "QR pairing" "$rc" "see the lines above"
P3_DEVICE="$device_prefix"

# ---------------------------------------------------------------- P4 reopen

echo "=== P4 reopen the paired gateway ==="
rc=0
# Without Tailscale the remote page only offers "install Tailscale"; the gateway list, and with it
# the row a user taps, shows once Tailscale is in. P3 reached pairing through the debug route.
TAILSCALE_APK="$DST/app/src/main/res/raw/tailscale.apk"
adb install -r -t "$(cygpath -w "$TAILSCALE_APK")" 2>&1 | tail -1 | sed 's/^/  /'
before=$(wsl paired | sed -n 's/^paired devices: //p')
adb logcat -c
adb shell am start --activity-clear-top -n "$PKG/.MainActivity" | tr -d '\r' | tail -1
waitfor "HOME local=" 25 || rc=1
# A saved gateway that answers: the remote answer is ready and carries its open button.
shot p4-home-remote-ready
tapid remoteButton || rc=1
row=""
for _ in $(seq 1 15); do
  sleep 1
  row=$(node_with_id gatewayHost)
  [ -n "$row" ] && break
done
if [ -z "$row" ]; then
  echo "  no gateway row on the remote page: $(screen_texts)"
  rc=1
fi
# Unpairing costs a new QR scan on the computer, so the button asks first; cancel keeps the
# gateway. The confirming tap is exercised in P12, on a gateway nobody has paired.
tapid removeButton || rc=1
hastext "解除配对？" 8 || { echo "  unpair did not ask first: $(screen_texts)"; rc=1; }
shot p4-unpair-dialog
tap_text "取消" 8 || rc=1
sleep 1
node_with_id gatewayHost | grep -q . || { echo "  the gateway row did not survive cancelling the unpair"; rc=1; }
tapid gatewayHost || rc=1
waitfor "WEB_LOAD url=$FORWARDER_URL/" 40 || rc=1
one_gateway_page || rc=1
# Back from a remote page leaves in one press: the seed page it was opened through is history,
# not a page the user saw. Then the page is reopened for the steps that follow.
adb shell input keyevent KEYCODE_BACK
sleep 3
focus | grep -q "com.kaiji.launcher.RemoteActivity" || { echo "  back from the gateway page did not return to the remote screen: $(focus)"; rc=1; }
gateway_pages 0 || rc=1
tapid gatewayHost || rc=1
waitfor "WEB_LOAD url=$FORWARDER_URL/" 40 || rc=1
sleep 3
after=$(wsl paired | sed -n 's/^paired devices: //p')
echo "  paired devices: $before before, $after after"
[ -n "$before" ] && [ "$before" = "$after" ] || rc=1
presence=$(wsl presence "$P3_DEVICE")
echo "$presence" | sed 's/^/  /'
printf '%s\n' "$presence" | grep -q "PRESENCE_HIT deviceId=$P3_DEVICE mode=webchat" || { echo "  the page did not rejoin with the same identity"; rc=1; }
record P4 "reopen the paired gateway" "$rc"

# ---------------------------------------------------------------- P5 no notification in the foreground

echo "=== P5 page in the foreground ==="
rc=0
focus | grep -q "com.kaiji.launcher.GatewayActivity" || { echo "  the gateway page is not in front: $(focus)"; rc=1; }
adb logcat -c
injected=$(wsl inject p5)
echo "$injected" | sed 's/^/  /'
p5_text=$(printf '%s\n' "$injected" | sed -n 's/^TEXT=//p')
printf '%s\n' "$injected" | grep -q '^POST_OK$' || rc=1
waitfor "NOTIFY_SKIP reason=APP_IN_FOREGROUND" 15 || rc=1
[ "$(notifcount "$p5_text")" = "0" ] || { echo "  a notification was posted while the page was in front"; rc=1; }
record P5 "no notification in the foreground" "$rc"

# ---------------------------------------------------------------- P6 notification and deep link

echo "=== P6 notification and deep link ==="
rc=0
adb shell input keyevent KEYCODE_HOME
sleep 2
focus | grep -q "com.kaiji.launcher" && { echo "  the app still has focus after HOME: $(focus)"; rc=1; }
adb logcat -c
injected=$(wsl inject p6)
echo "$injected" | sed 's/^/  /'
p6_text=$(printf '%s\n' "$injected" | sed -n 's/^TEXT=//p')
p6_session=$(printf '%s\n' "$injected" | sed -n 's/^SESSION_KEY=//p')
waitfor "NOTIFY session=$p6_session" 20 || rc=1
[ "$(notifcount "$p6_text")" = "1" ] || { echo "  notification count: $(notifcount "$p6_text") (expected 1)"; rc=1; }
notifs | sed 's/^/  /'
notifs | grep -q "channel=kaiji_messages" || { echo "  no kaijibot_messages notification"; rc=1; }
tapnotif "$p6_text" || rc=1
waitfor "OPEN_DEEPLINK profile=" 30 || rc=1
lines | grep -F "OPEN_DEEPLINK profile=" | grep -qF "session=$p6_session" || { echo "  the deep link does not carry the notified conversation"; rc=1; }
waitfor "WEB_LOAD url=$FORWARDER_URL/" 30 || rc=1
sleep 5
focus | grep -q "com.kaiji.launcher.GatewayActivity" || { echo "  the gateway page is not in front: $(focus)"; rc=1; }
# P4's page is still in the task: the notification's link reloads that one page.
one_gateway_page || rc=1
encoded=$(printf '%s' "$p6_session" | sed 's/:/%3A/g')
href=$(page 'location.href' | sed -n 's/^RESULT //p')
echo "  page href: $href"
printf '%s' "$href" | grep -qF "session=$encoded" || { echo "  the page did not land in the notified conversation"; rc=1; }
[ "$(notifcount "$p6_text")" = "0" ] || { echo "  the notification was not cancelled: $(notifcount "$p6_text")"; rc=1; }
record P6 "notification and deep link" "$rc"

# ---------------------------------------------------------------- P7 catch-up after a reconnect

echo "=== P7 catch-up after a reconnect ==="
rc=0
adb shell input keyevent KEYCODE_HOME
sleep 2
p6_before=$(notifcount "$p6_text")
# Airplane mode does not close the loopback relay on the emulator; stopping the relay does.
bash "$SCRIPT_DIR/launcher-smoke-relay.sh" down > /dev/null 2>&1
RELAY_UP=0
adb logcat -c
waitfor "WS_DOWN" 20 || rc=1
injected=$(wsl inject p7)
echo "$injected" | sed 's/^/  /'
p7_text=$(printf '%s\n' "$injected" | sed -n 's/^TEXT=//p')
p7_session=$(printf '%s\n' "$injected" | sed -n 's/^SESSION_KEY=//p')
relay_out=$(bash "$SCRIPT_DIR/launcher-smoke-relay.sh" up 2>&1)
relay_rc=$?
printf '%s\n' "$relay_out" | sed 's/^/  /'
if [ "$relay_rc" = 0 ]; then RELAY_UP=1; else echo "  the relay did not come back (see its lines above)"; rc=1; fi
waitfor "NATIVE_HELLO" 90 || rc=1
waitfor "CATCHUP count=1" 20 || rc=1
waitfor "NOTIFY session=$p7_session" 20 || rc=1
[ "$(notifcount "$p7_text")" = "1" ] || { echo "  notification count for the p7 text: $(notifcount "$p7_text") (expected 1)"; rc=1; }
p6_after=$(notifcount "$p6_text")
echo "  p6 notifications: $p6_before before P7, $p6_after after (P6's deep link cancelled it)"
[ "$p6_before" = "$p6_after" ] || { echo "  the catch-up re-notified the p6 message"; rc=1; }
record P7 "catch-up after a reconnect" "$rc"

# ---------------------------------------------------------------- P8 install prompts

echo "=== P8 install prompts ==="
rc=0
# Tailscale went in for P4 and comes out here. The "install Tailscale" prompt only shows while no
# saved gateway is reachable (a reachable gateway wins over it), so start from a clean app.
if adb shell pm list packages com.tailscale.ipn 2>/dev/null | tr -d '\r' | grep -q "package:com.tailscale.ipn"; then
  adb shell pm uninstall com.tailscale.ipn | tr -d '\r' | sed 's/^/  /'
fi
adb shell pm clear "$PKG" | tr -d '\r' | sed 's/^/  /'
adb shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS
adb shell appops set "$PKG" REQUEST_INSTALL_PACKAGES allow
pin_locale
adb logcat -c
route remote > /dev/null
waitfor "REMOTE_STATE state=tailscale_missing" 25 || rc=1
tapid primaryButton || rc=1
waitfor "INSTALL_PROMPT package=com.tailscale.ipn" 20 || rc=1
installer_in_front || { echo "  focus: $(focus)"; rc=1; }
adb shell input keyevent KEYCODE_BACK
sleep 2
adb logcat -c
route local --es localUrl http://127.0.0.1:18797 > /dev/null
waitfor "LOCAL_STATE state=termux_missing" 25 || rc=1
tapid actionButton || rc=1
waitfor "INSTALL_PROMPT package=com.termux" 20 || rc=1
installer_in_front || { echo "  focus: $(focus)"; rc=1; }
adb shell input keyevent KEYCODE_BACK
# With Termux in place the guide's next step is the bundled Termux:Boot, and it is the one step
# that can be skipped (operator decisions of 2026-12-27).
adb install -r -t "$(cygpath -w "$DST/app/src/main/res/raw/termux.apk")" 2>&1 | tail -1 | sed 's/^/  /'
route local --es localUrl http://127.0.0.1:18797 > /dev/null
waitfor "LOCAL_STATE state=termux_boot_missing" 25 || rc=1
tapid actionButton || rc=1
waitfor "INSTALL_PROMPT package=com.termux.boot" 20 || rc=1
installer_in_front || { echo "  focus: $(focus)"; rc=1; }
adb shell input keyevent KEYCODE_BACK
route local --es localUrl http://127.0.0.1:18797 > /dev/null
waitfor "LOCAL_STATE state=termux_boot_missing" 25 || rc=1
tapid skipButton || rc=1
waitfor "LOCAL_ACTION SKIP_INSTALL_TERMUX_BOOT" 10 || rc=1
waitfor "LOCAL_STATE state=gateway_down" 25 || rc=1
adb shell pm uninstall com.termux | tr -d '\r' | sed 's/^/  /'
record P8 "install prompts" "$rc"

# ---------------------------------------------------------------- P9 the paired gateway's home

echo "=== P9 the paired gateway's home ==="
rc=0
# P8 cleared the app (and pinned the locale again): pair once more through the QR route, as in P3.
adb shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS
adb shell appops set "$PKG" REQUEST_INSTALL_PACKAGES allow
setup_code=$(wsl qr | sed -n 's/^SETUP_CODE=//p')
if [ -z "$setup_code" ]; then
  echo "  no setup code: $(wsl qr | tr '\n' ' ')"
  record P9 "paired home" 1 "no setup code"
else
  adb logcat -c
  route remote --es setupCode "$setup_code" --ez skipTailscaleCheck true > /dev/null
  waitfor "PAIR_WAIT requestId=" 30 || rc=1
  request_id=$(lines | grep -m1 "PAIR_WAIT requestId=" | sed -E 's/.*requestId=//' | tr -d '\r')
  [ -n "$request_id" ] || rc=1
  echo "  approval: $(wsl approve "$request_id" | tr '\n' ' ')"
  waitfor "PAIR_OK" 40 || rc=1
  waitfor "WEB_LOAD url=$FORWARDER_URL/" 30 || rc=1
  sleep 8
  focus | grep -q "com.kaiji.launcher.GatewayActivity" || { echo "  the gateway page is not in front: $(focus)"; rc=1; }
  # The new UI takes the token out of the address at boot (spec 9.6 step 1).
  href=$(page 'location.href' | sed -n 's/^RESULT //p')
  echo "  page href: $href"
  printf '%s' "$href" | grep -q "token=" && { echo "  the address bar still carries the token"; rc=1; }
  # The home cards: the bot's name and its status word (zh-CN, spec §11).
  hastext "main" 8 || { echo "  the bot's name is not on screen: $(screen_texts)"; rc=1; }
  hastext "空闲" 5 || hastext "在干活" 5 || { echo "  no status word on screen: $(screen_texts)"; rc=1; }
  # The shell follows the system's dark mode, and so must the page inside it (the Control UI
  # defaults to the system mode). Read what the page sees, flip the system switch, read again.
  before_mode=$(theme_mode)
  echo "  system night=$before_mode, the page sees: $(page_mode)"
  adb shell cmd uimode night yes
  sleep 5
  seen=$(page_mode)
  echo "  system night=$(theme_mode), the page sees: $seen"
  shot p9-control-ui-night
  [ "$seen" = "dark" ] || { echo "  the page did not follow the system into dark mode"; rc=1; }
  adb shell cmd uimode night no
  sleep 5
  seen=$(page_mode)
  echo "  system night=$(theme_mode), the page sees: $seen"
  shot p9-control-ui-day
  [ "$seen" = "light" ] || { echo "  the page did not follow the system back into light mode"; rc=1; }
  adb shell cmd uimode night "${before_mode:-no}"
  sleep 3
  record P9 "paired home" "$rc"
fi

# ---------------------------------------------------------------- P10 session deep link

echo "=== P10 session deep link ==="
rc=0
adb logcat -c
injected=$(wsl inject p10)
echo "$injected" | sed 's/^/  /'
p10_session=$(printf '%s\n' "$injected" | sed -n 's/^SESSION_KEY=//p')
# The gateway debug route is the launcher's own deep-link path (OPEN_DEEPLINK → pageFor with
# session=); the local profile needs no paired device.
route gateway --es localUrl "$GATEWAY_URL" --es sessionKey "$p10_session" > /dev/null
waitfor "OPEN_DEEPLINK profile=local session=$p10_session" 20 || rc=1
waitfor "WEB_LOAD url=$GATEWAY_URL/" 30 || rc=1
sleep 8
focus | grep -q "com.kaiji.launcher.GatewayActivity" || { echo "  the gateway page is not in front: $(focus)"; rc=1; }
href=$(page 'location.href' "$GATEWAY_URL" | sed -n 's/^RESULT //p')
echo "  page href: $href"
printf '%s' "$href" | grep -qi "bot" || { echo "  the deep link did not open the bot page"; rc=1; }
one_gateway_page || rc=1
encoded=$(printf '%s' "$p10_session" | sed 's/:/%3A/g')
printf '%s' "$href" | grep -qF "session=$encoded" || { echo "  the address does not carry the session"; rc=1; }
hastext "说句话" 10 || { echo "  the composer placeholder is not on screen: $(screen_texts)"; rc=1; }
record P10 "session deep link" "$rc"

# ---------------------------------------------------------------- P11 background message notification

echo "=== P11 background message notification ==="
rc=0
adb shell input keyevent KEYCODE_HOME
sleep 2
focus | grep -q "com.kaiji.launcher" && { echo "  the app still has focus after HOME: $(focus)"; rc=1; }
adb logcat -c
injected=$(wsl inject p11)
echo "$injected" | sed 's/^/  /'
p11_text=$(printf '%s\n' "$injected" | sed -n 's/^TEXT=//p')
p11_session=$(printf '%s\n' "$injected" | sed -n 's/^SESSION_KEY=//p')
waitfor "NOTIFY session=$p11_session" 20 || rc=1
[ "$(notifcount "$p11_text")" = "1" ] || { echo "  notification count: $(notifcount "$p11_text") (expected 1)"; rc=1; }
tapnotif "$p11_text" || rc=1
# The notification service follows the most recently opened gateway, and P10 opened the local
# one: the deep link has to land on that same page (not on the remote forwarder of P6).
waitfor "WEB_LOAD url=$GATEWAY_URL/" 30 || rc=1
sleep 8
focus | grep -q "com.kaiji.launcher.GatewayActivity" || { echo "  the gateway page is not in front: $(focus)"; rc=1; }
href=$(page 'location.href' "$GATEWAY_URL" | sed -n 's/^RESULT //p')
echo "  page href: $href"
one_gateway_page || rc=1
p11_encoded=$(printf '%s' "$p11_session" | sed 's/:/%3A/g')
printf '%s' "$href" | grep -qF "session=$p11_encoded" || { echo "  the deep link did not land in the notified conversation"; rc=1; }
[ "$(notifcount "$p11_text")" = "0" ] || { echo "  the notification was not cancelled: $(notifcount "$p11_text")"; rc=1; }
record P11 "background message notification" "$rc"

# ---------------------------------------------------------------- P12 an unreachable gateway

echo "=== P12 an unreachable gateway: listed, removable, and the manual form stays open ==="
rc=0
# From a cleared app (P9 paired a gateway again): with the Tailscale check skipped and no
# gateway saved, the remote screen offers the manual entry.
adb shell pm clear "$PKG" | tr -d '\r' > /dev/null
adb shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS
pin_locale
# The address arrives as a debug extra: a Chinese IME turns typed punctuation full-width.
route remote --ez skipTailscaleCheck true --es debugAddress "https://127.0.0.1:18797" > /dev/null
waitfor "REMOTE_STATE state=no_gateway" 25 || rc=1
# The three things to do on the computer opened by themselves: the first time the app has no
# gateway to open.
hastext "收起：远端电脑上要做的三件事" 5 || { echo "  the three steps did not open by themselves: $(screen_texts)"; rc=1; }
tapid manualToggleButton || rc=1
scroll_down
tapid manualConnect || rc=1
# Nothing answers on that port: the page fails, and going back leaves the remote screen with a
# gateway it cannot reach — a state that re-detects every 3 seconds.
waitfor "WEB_FAIL url=https://127.0.0.1:18797" 30 || rc=1
sleep 1
shot p12-page-unreachable
adb shell input keyevent KEYCODE_BACK
waitfor "REMOTE_STATE state=gateway_unreachable" 25 || rc=1
row=""
for _ in $(seq 1 10); do
  sleep 1
  row=$(node_with_id gatewayHost)
  [ -n "$row" ] && break
done
[ -n "$row" ] || { echo "  the unreachable gateway is not listed: $(screen_texts)"; rc=1; }
# A row that does not answer says so: looking like the others would read as connected.
node_with_id gatewaySub | grep -q 'text="连不上"' || { echo "  the unreachable gateway's row does not say so: $(screen_texts)"; rc=1; }
shot p12-unreachable-list
# The form and the three steps stay as the user left them. Both were open when the user left for
# the page; neither the change of state on the way back nor the re-detects every 3 seconds takes
# them back.
tapid manualAddress || rc=1
sleep 9
shot p12-manual-form-still-open
if ! dumpxml | grep -oE '<node [^>]*>' | grep -F "$PKG:id/manualAddress" | grep -q .; then
  echo "  the manual form closed itself while the page kept re-detecting: $(screen_texts)"
  rc=1
fi
hastext "收起：手动输入地址" 5 || { echo "  the manual toggle does not read as expanded"; rc=1; }
scroll_up
hastext "收起：远端电脑上要做的三件事" 5 || { echo "  the change of state closed the three steps: $(screen_texts)"; rc=1; }
# An entry that no longer answers is exactly the one the user must be able to remove. It was
# never paired, so the question is the plain removal.
tapid removeButton || rc=1
hastext "删除这个网关？" 8 || { echo "  remove did not ask first: $(screen_texts)"; rc=1; }
shot p12-remove-dialog
tap_text "删除" 8 || rc=1
sleep 2
if node_with_id gatewayHost | grep -q .; then
  echo "  the gateway is still listed after confirming its removal"
  rc=1
fi
waitfor "REMOTE_STATE state=no_gateway" 20 || rc=1
record P12 "unreachable gateway" "$rc"

# ---------------------------------------------------------------- verdict

home=$(wsl homecheck | sed -n 's/^real-home-new-files=//p')
echo "real-home-new-files=${home:-unknown}"
if [ "$PASSED" = "12" ] && [ "$home" = "0" ]; then exit 0; fi
exit 1
