import { useEffect, useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { Sheet } from "../../../components/Sheet.tsx";
import { useI18n } from "../../../i18n/index.ts";
import {
  coordinationSwitchesOf,
  fetchConfigSnapshot,
  patchConfig,
  type ConfigSnapshot,
} from "../../../rpc/config.ts";

// 系统 › 协调 (spec §7.7): the two cross-bot switches. Both are config keys, both default
// OFF — the UI only puts them in plain sight. Every write confirms first, goes out as a merge
// patch against the snapshot hash, then re-reads to confirm the gateway applied it.

export function CoordinationSection() {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const connected = connection.status === "connected";
  const [snapshot, setSnapshot] = useState<ConfigSnapshot | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pending, setPending] = useState<"spawn" | "send" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!connected) {
      return;
    }
    let cancelled = false;
    setLoadError(null);
    fetchConfigSnapshot(connection.request)
      .then((next) => {
        if (!cancelled) {
          setSnapshot(next);
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setLoadError(String(cause).slice(0, 200));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [connected, connection.request]);

  const switches = snapshot ? coordinationSwitchesOf(snapshot) : null;
  // The switch's write sends a whole list: a specific allowlist (writer 等) gets replaced in
  // full, so the confirm names it (review finding — the old write silently destroyed it).
  const pendingList =
    pending === "spawn" ? (switches?.spawnList ?? []) : (switches?.sendList ?? []);
  const replacesSpecificList =
    pending !== null &&
    pendingList.length > 0 &&
    !pendingList.includes("*") &&
    (pending === "spawn" || switches?.crossBotSend !== true);

  const apply = async (turnOn: boolean) => {
    if (!snapshot?.hash || !pending) {
      return;
    }
    setBusy(true);
    setError(null);
    const raw =
      pending === "spawn"
        ? { agents: { defaults: { subagents: { allowAgents: turnOn ? ["*"] : [] } } } }
        : {
            tools: {
              agentToAgent: { enabled: turnOn, ...(turnOn ? { allow: ["*"] } : {}) },
            },
          };
    try {
      await patchConfig(connection.request, { raw, baseHash: snapshot.hash });
      // The gateway hot-reloads; read back to confirm the written state.
      const next = await fetchConfigSnapshot(connection.request);
      setSnapshot(next);
      setPending(null);
    } catch (cause) {
      setError(String(cause).slice(0, 200));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="coordination-section" data-testid="system-coordination">
      <p className="coordination-section__intro">{t("system.coordinationIntro")}</p>
      {loadError ? (
        <p className="composer__error" role="alert">
          {t("system.coordinationLoadFailed", { error: loadError })}
        </p>
      ) : null}
      <div className="coordination-section__row" data-testid="coord-switch-spawn">
        <div className="coordination-section__text">
          <span className="coordination-section__label">{t("system.coordSpawnLabel")}</span>
          <span className="coordination-section__desc">{t("system.coordSpawnDesc")}</span>
        </div>
        <button
          type="button"
          className={`btn${switches?.crossBotSpawn ? " btn--primary" : ""}`}
          data-testid="coord-toggle-spawn"
          disabled={!snapshot || busy}
          aria-pressed={switches?.crossBotSpawn === true}
          onClick={() => setPending("spawn")}
        >
          {switches?.crossBotSpawn ? t("system.coordOn") : t("system.coordOff")}
        </button>
      </div>
      <div className="coordination-section__row" data-testid="coord-switch-send">
        <div className="coordination-section__text">
          <span className="coordination-section__label">{t("system.coordSendLabel")}</span>
          <span className="coordination-section__desc">{t("system.coordSendDesc")}</span>
        </div>
        <button
          type="button"
          className={`btn${switches?.crossBotSend ? " btn--primary" : ""}`}
          data-testid="coord-toggle-send"
          disabled={!snapshot || busy}
          aria-pressed={switches?.crossBotSend === true}
          onClick={() => setPending("send")}
        >
          {switches?.crossBotSend ? t("system.coordOn") : t("system.coordOff")}
        </button>
      </div>
      <div className="coordination-section__notes">
        <p>{t("system.coordNoteSendCap")}</p>
        <p>{t("system.coordNoteSpawnCap")}</p>
      </div>
      <Sheet
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPending(null);
          }
        }}
        title={t(pending === "spawn" ? "system.coordSpawnLabel" : "system.coordSendLabel")}
        description={t(
          pending === "spawn"
            ? switches?.crossBotSpawn
              ? "system.coordSpawnConfirmOff"
              : "system.coordSpawnConfirmOn"
            : switches?.crossBotSend
              ? "system.coordSendConfirmOff"
              : "system.coordSendConfirmOn",
        )}
        footer={
          <>
            {error ? (
              <p className="composer__error" role="alert">
                {t("system.coordWriteFailed", { error })}
              </p>
            ) : null}
            <button
              type="button"
              className="btn"
              data-testid="coord-cancel"
              onClick={() => setPending(null)}
            >
              {t("action.cancel")}
            </button>
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy}
              data-testid="coord-confirm"
              onClick={() =>
                void apply(pending === "spawn" ? !switches?.crossBotSpawn : !switches?.crossBotSend)
              }
            >
              {t("action.confirm")}
            </button>
          </>
        }
      >
        {replacesSpecificList ? (
          <p className="coordination-section__confirm-note" data-testid="coord-list-replaced">
            {t("system.coordListReplaced", { list: pendingList.join("、") })}
          </p>
        ) : null}
        <p className="coordination-section__confirm-note">{t("system.coordConfirmNote")}</p>
      </Sheet>
    </div>
  );
}
