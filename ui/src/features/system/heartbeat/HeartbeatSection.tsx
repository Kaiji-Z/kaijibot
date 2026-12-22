import { useEffect, useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { Button } from "../../../components/Button.tsx";
import { useI18n } from "../../../i18n/index.ts";
import {
  fetchLastHeartbeat,
  sendWake,
  setHeartbeats,
  type HeartbeatEventView,
} from "../../../rpc/system-data.ts";

// 系统 › 心跳 (T5.6, new surface): the last heartbeat event (last-heartbeat), the master
// enable toggle (set-heartbeats, confirm), and the wake form (wake {mode, text}, confirm —
// mode now triggers an agent turn immediately).

export function HeartbeatSection() {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const connected = connection.status === "connected";
  const request = connection.request;
  const [last, setLast] = useState<HeartbeatEventView | null>(null);
  // `null` is both 「not pulled yet」 and the gateway's 「no heartbeat yet」; only a pull that
  // came back may say the second. Until then the card says it is loading, not that the log is
  // empty (review 2026-12-23).
  const [pulled, setPulled] = useState(false);
  const [mode, setMode] = useState<"now" | "next-heartbeat">("now");
  const [text, setText] = useState("");
  const [confirming, setConfirming] = useState<
    { kind: "toggle"; enable: boolean } | { kind: "wake" } | null
  >(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  const shortError = (cause: unknown) =>
    String(cause)
      .replace(/^Error:\s*/, "")
      .slice(0, 220);

  const load = () => {
    setError(null);
    fetchLastHeartbeat(request)
      .then((event) => {
        setLast(event);
        setPulled(true);
      })
      .catch((cause: unknown) => setError(shortError(cause)));
  };

  useEffect(() => {
    if (connected) {
      load();
    }
  }, [connected, request]);

  const run = (action: () => Promise<void>, doneMessage: string) => {
    setConfirming(null);
    setBusy(true);
    setError(null);
    action()
      .then(() => {
        setResult(doneMessage);
        load();
      })
      .catch((cause: unknown) => setError(shortError(cause)))
      .finally(() => setBusy(false));
  };

  return (
    <div className="ops-section" data-testid="system-heartbeat">
      {error ? (
        <p className="ops-error" data-testid="heartbeat-error">
          {error}
        </p>
      ) : null}
      {result ? <p className="ops-result">{result}</p> : null}

      <div className="ops-card" data-testid="heartbeat-last">
        <div className="ops-card__head">
          <span className="ops-card__title">{t("heartbeat.last")}</span>
          <Button size="sm" data-testid="heartbeat-refresh" onClick={load}>
            {t("system.refresh")}
          </Button>
        </div>
        {last === null ? (
          <p className="ops-empty" data-testid="heartbeat-none">
            {pulled ? t("heartbeat.none") : t("system.loading")}
          </p>
        ) : (
          <p className="ops-row__meta" data-testid="heartbeat-line">
            {new Date(last.ts).toLocaleString()}
            {last.status ? ` · ${last.status}` : ""}
            {last.reason ? ` · ${last.reason}` : ""}
            {typeof last.durationMs === "number" ? ` · ${last.durationMs}ms` : ""}
          </p>
        )}
      </div>

      <div className="ops-card" data-testid="heartbeat-toggle-card">
        <div className="ops-card__head">
          <span className="ops-card__title">{t("heartbeat.enableTitle")}</span>
          {/* The gateway serves set-heartbeats but no read of the switch state, so this is two
              explicit actions behind confirms, not a stateful toggle. */}
          {confirming?.kind === "toggle" ? (
            <span className="ops-confirm">
              {t("heartbeat.toggleConfirm", {
                state: t(confirming.enable ? "heartbeat.on" : "heartbeat.off"),
              })}
              <Button
                size="sm"
                variant="danger"
                data-testid="heartbeat-toggle-yes"
                onClick={() =>
                  run(
                    () => setHeartbeats(request, confirming.enable),
                    t("heartbeat.toggleDone", {
                      state: t(confirming.enable ? "heartbeat.on" : "heartbeat.off"),
                    }),
                  )
                }
              >
                {t("ops.confirmYes")}
              </Button>
              <Button size="sm" onClick={() => setConfirming(null)}>
                {t("ops.confirmNo")}
              </Button>
            </span>
          ) : (
            <span>
              <Button
                size="sm"
                data-testid="heartbeat-enable"
                onClick={() => setConfirming({ kind: "toggle", enable: true })}
              >
                {t("heartbeat.turnOn")}
              </Button>
              <Button
                size="sm"
                variant="danger"
                data-testid="heartbeat-disable"
                onClick={() => setConfirming({ kind: "toggle", enable: false })}
              >
                {t("heartbeat.turnOff")}
              </Button>
            </span>
          )}
        </div>
        <p className="ops-row__meta">{t("heartbeat.enableNote")}</p>
      </div>

      <div className="ops-card" data-testid="heartbeat-wake-card">
        <p className="ops-card__title">{t("heartbeat.wakeTitle")}</p>
        <p className="ops-row__meta">{t("heartbeat.wakeNote")}</p>
        <div className="ops-form">
          <label className="cfg-field">
            <span className="cfg-field__label">{t("heartbeat.wakeMode")}</span>
            <select
              value={mode}
              data-testid="heartbeat-wake-mode"
              onChange={(event) => setMode(event.target.value as "now" | "next-heartbeat")}
            >
              <option value="now">{t("heartbeat.modeNow")}</option>
              <option value="next-heartbeat">{t("heartbeat.modeNext")}</option>
            </select>
          </label>
          <label className="cfg-field">
            <span className="cfg-field__label">{t("heartbeat.wakeText")}</span>
            <textarea
              rows={2}
              value={text}
              data-testid="heartbeat-wake-text"
              onChange={(event) => setText(event.target.value)}
            />
          </label>
        </div>
        {confirming?.kind === "wake" ? (
          <span className="ops-confirm" data-testid="heartbeat-wake-confirm">
            {t("heartbeat.wakeConfirm")}
            <Button
              size="sm"
              variant="danger"
              data-testid="heartbeat-wake-yes"
              disabled={busy || !text.trim()}
              onClick={() =>
                run(() => sendWake(request, { mode, text: text.trim() }), t("heartbeat.wakeDone"))
              }
            >
              {t("ops.confirmYes")}
            </Button>
            <Button size="sm" onClick={() => setConfirming(null)}>
              {t("ops.confirmNo")}
            </Button>
          </span>
        ) : (
          <Button
            size="sm"
            variant="primary"
            data-testid="heartbeat-wake-send"
            disabled={!text.trim()}
            onClick={() => setConfirming({ kind: "wake" })}
          >
            {t("heartbeat.wakeSend")}
          </Button>
        )}
      </div>
    </div>
  );
}
