#!/usr/bin/env bash
# Device-side TCP relay for the launcher smoke (run in Git Bash on Windows, with the emulator up).
#
# Why: `adb reverse` resets idle TCP connections after about 11 s on the Android emulator (measured
# 2026-12-18), and the emulator's host alias 10.0.2.2 is not a secure context, so the Control UI
# page cannot create its device identity there. The relay listens on the emulator's own loopback,
# where pages get a secure context, and forwards every connection to the host alias.
#
#   bash scripts/launcher-smoke-relay.sh build   compile the relay (javac + SDK build-tools d8)
#   bash scripts/launcher-smoke-relay.sh up      push and start it detached on the device
#   bash scripts/launcher-smoke-relay.sh down    stop it on the device
#   bash scripts/launcher-smoke-relay.sh status  list its listening ports on the device
#
# `up` exits 2 when the relay is not listening on every port. One way that happens: a reverse
# tunnel left on the device (`adb reverse`) holds the ports (measured 2026-12-24 — EADDRINUSE on
# both).
#
# RELAY_PORTS is a flat list of `<device loopback port> <host port>` pairs, all forwarded to
# RELAY_TARGET_HOST; the defaults serve the isolated gateway (18799) and the forwarder that looks
# like a remote gateway (18798).
set -u
export MSYS_NO_PATHCONV=1

SDK="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-$(cygpath -u "${LOCALAPPDATA:-}" 2>/dev/null)/Android/Sdk}}"
JAVA_HOME="${JAVA_HOME:-/c/Program Files/Java/jdk-17}"
ADB="$SDK/platform-tools/adb.exe"
# Mixed form (C:/…) so both bash and the Windows tools (javac, d8, adb) accept the paths.
WIN_TEMP="${LOCALAPPDATA:-}/Temp"
[ -d "$WIN_TEMP" ] || WIN_TEMP="${TEMP:-/tmp}"
WORK="$(cygpath -m "$WIN_TEMP")/kb-launcher-relay"
DEVICE_JAR=/data/local/tmp/kb-launcher-relay.jar
DEVICE_LOG=/data/local/tmp/kb-launcher-relay.log
TARGET_HOST="${RELAY_TARGET_HOST:-10.0.2.2}"
PORTS=(${RELAY_PORTS:-18799 18799 18798 18798})
MAIN=kb.launcher.relay.Relay
cmd="${1:-}"

relay_args() {
  local out=() i
  for ((i = 0; i < ${#PORTS[@]}; i += 2)); do
    out+=("${PORTS[i]}" "$TARGET_HOST" "${PORTS[i + 1]}")
  done
  echo "${out[@]}"
}

relay_pids() {
  "$ADB" shell ps -A -o PID,ARGS 2>/dev/null | tr -d '\r' | awk -v m="$MAIN" 'index($0, m) && $0 !~ /ps -A/ { print $1 }'
}

relay_log() { "$ADB" shell cat "$DEVICE_LOG" 2>/dev/null | tr -d '\r'; }

# Every listen port has its line in the relay's own log (the log is removed before each start).
relay_ready() {
  local log i
  log=$(relay_log)
  for ((i = 0; i < ${#PORTS[@]}; i += 2)); do
    printf '%s\n' "$log" | grep -q "\[relay\] listening 127.0.0.1:${PORTS[i]} " || return 1
  done
  return 0
}

# Stop the relay and wait until it is gone: a killed JVM holds its ports for a moment longer.
relay_stop() {
  local n=0 pid
  for pid in $(relay_pids); do "$ADB" shell kill "$pid" >/dev/null 2>&1; done
  until [ -z "$(relay_pids)" ] || [ "$n" -ge 20 ]; do
    sleep 1
    n=$((n + 1))
  done
}

case "$cmd" in
  build)
    BT=$(ls -d "$SDK"/build-tools/*/ 2>/dev/null | sort -V | tail -1)
    [ -n "$BT" ] || { echo "no build-tools under $SDK" >&2; exit 2; }
    rm -rf "$WORK"
    mkdir -p "$WORK/src/kb/launcher/relay" "$WORK/out"
    cat > "$WORK/src/kb/launcher/relay/Relay.java" <<'JAVA'
package kb.launcher.relay;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;

/** TCP relay: one listening port on loopback, every connection forwarded to a fixed target. */
public final class Relay {
    private Relay() {}

    public static void main(String[] args) throws IOException {
        if (args.length == 0 || args.length % 3 != 0) {
            System.err.println("usage: Relay <listenPort> <targetHost> <targetPort> [...]");
            System.exit(2);
        }
        for (int i = 0; i < args.length; i += 3) {
            final int listenPort = Integer.parseInt(args[i]);
            final String targetHost = args[i + 1];
            final int targetPort = Integer.parseInt(args[i + 2]);
            new Thread(new Runnable() {
                @Override
                public void run() {
                    serve(listenPort, targetHost, targetPort);
                }
            }, "relay-" + listenPort).start();
        }
    }

    private static void serve(int listenPort, String targetHost, int targetPort) {
        try {
            ServerSocket server = new ServerSocket();
            server.bind(new InetSocketAddress("127.0.0.1", listenPort), 50);
            System.out.println("[relay] listening 127.0.0.1:" + listenPort + " -> " + targetHost + ":" + targetPort);
            while (true) {
                final Socket from = server.accept();
                new Thread(new Runnable() {
                    @Override
                    public void run() {
                        pump(from, targetHost, targetPort);
                    }
                }).start();
            }
        } catch (IOException error) {
            System.err.println("[relay] port " + listenPort + " failed: " + error);
        }
    }

    private static void pump(Socket from, String targetHost, int targetPort) {
        try {
            Socket to = new Socket();
            to.connect(new InetSocketAddress(targetHost, targetPort), 10000);
            tune(from);
            tune(to);
            // Closing one socket when its peer is done makes the other direction's read return.
            Thread up = copy(from, to);
            Thread down = copy(to, from);
            up.start();
            down.start();
        } catch (IOException error) {
            close(from);
        }
    }

    private static Thread copy(final Socket from, final Socket to) {
        return new Thread(new Runnable() {
            @Override
            public void run() {
                byte[] buffer = new byte[65536];
                try {
                    InputStream in = from.getInputStream();
                    OutputStream out = to.getOutputStream();
                    int read;
                    while ((read = in.read(buffer)) > 0) {
                        out.write(buffer, 0, read);
                        out.flush();
                    }
                } catch (IOException ignored) {
                    // the connection is over either way
                } finally {
                    close(from);
                    close(to);
                }
            }
        });
    }

    private static void tune(Socket socket) throws IOException {
        socket.setTcpNoDelay(true);
    }

    private static void close(Socket socket) {
        try {
            socket.close();
        } catch (IOException ignored) {
            // already closed
        }
    }
}
JAVA
    "$JAVA_HOME/bin/javac.exe" -encoding UTF-8 --release 8 -d "$WORK/out/classes" "$WORK/src/kb/launcher/relay/Relay.java" || exit 1
    (cd "$WORK/out/classes" && "$BT/d8.bat" --min-api 26 --output "$WORK/out/kb-launcher-relay.jar" kb/launcher/relay/*.class) || exit 1
    ls -la "$WORK/out/kb-launcher-relay.jar" | awk '{print "built " $5 " bytes: " $9}'
    ;;

  up)
    JAR="$WORK/out/kb-launcher-relay.jar"
    [ -f "$JAR" ] || { echo "not built: run build first" >&2; exit 2; }
    relay_stop
    "$ADB" shell rm -f "$DEVICE_LOG"
    "$ADB" push "$JAR" "$DEVICE_JAR" | tail -1
    ARGS=$(relay_args)
    printf '#!/system/bin/sh\nsetsid nohup env CLASSPATH=%s app_process /system/bin %s %s > %s 2>&1 < /dev/null &\n' \
      "$DEVICE_JAR" "$MAIN" "$ARGS" "$DEVICE_LOG" > "$WORK/start.sh"
    "$ADB" push "$WORK/start.sh" /data/local/tmp/kb-launcher-relay-start.sh | tail -1
    "$ADB" shell sh /data/local/tmp/kb-launcher-relay-start.sh
    # The JVM takes a moment on a short host: wait for every port to listen, or for one to give up.
    n=0
    until relay_ready || relay_log | grep -q '\[relay\] port .* failed' || [ "$n" -ge 20 ]; do
      sleep 1
      n=$((n + 1))
    done
    echo "relay pids: $(relay_pids | tr '\n' ' ')"
    relay_log | head -4
    relay_ready || { echo "RELAY_DOWN (see the relay's lines above; \`adb reverse --list\` shows a tunnel that holds its ports)" >&2; exit 2; }
    ;;

  down)
    relay_stop
    echo "relay pids left: $(relay_pids | tr '\n' ' ')"
    ;;

  status)
    echo "relay pids: $(relay_pids | tr '\n' ' ')"
    "$ADB" shell ss -ltn 2>/dev/null | tr -d '\r' | grep -E ':1879[89]\b' || echo "no relay listeners on 18798/18799"
    ;;

  *)
    echo "usage: bash scripts/launcher-smoke-relay.sh build|up|down|status" >&2
    exit 2
    ;;
esac
