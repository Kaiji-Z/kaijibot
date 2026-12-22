import { useEffect, useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { Sheet } from "../../../components/Sheet.tsx";
import type { AttentionItem } from "../../../domain/types.ts";
import {
  clearDeviceIdentity,
  loadOrCreateDeviceIdentity,
} from "../../../gateway/device-identity.ts";
import { clearGatewayToken } from "../../../gateway/token-store.ts";
import { useI18n } from "../../../i18n/index.ts";
import {
  approveDevicePair,
  approveNodePair,
  fetchDevicePairs,
  rejectDevicePair,
  rejectNodePair,
  removeDevicePair,
  type PairedDeviceView,
} from "../../../rpc/devices.ts";
import { useConnectionStore } from "../../../state/connectionStore.ts";
import { useStores } from "../../../state/stores-context.tsx";

// 系统 › 设备 (§5.9.1): pending pairing requests (the same items as “needs you”), the paired
// device list with an unpair action (confirm), this device's id with a copy button and the
// identity reset (confirm), and the pairing deep link for a new device.

function pairingRequests(items: AttentionItem[]): AttentionItem[] {
  return items.filter((item) => item.kind === "pairing" && item.status === "open");
}

function useLocalIdentity(): string | null {
  const [deviceId, setDeviceId] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    loadOrCreateDeviceIdentity().then((identity) => {
      if (alive) {
        setDeviceId(identity.deviceId);
      }
    });
    return () => {
      alive = false;
    };
  }, []);
  return deviceId;
}

export function DevicesSection() {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const stores = useStores();
  const items = stores.attention((state) => state.items);
  const pending = pairingRequests(items);
  const [paired, setPaired] = useState<PairedDeviceView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<{
    kind: "unpair" | "reset";
    deviceId?: string;
  } | null>(null);
  const localDeviceId = useLocalIdentity();

  const loadPaired = () => {
    fetchDevicePairs((method, params) => connection.request(method, params))
      .then((view) => setPaired(view.paired))
      .catch((err: unknown) => setError(String(err).slice(0, 200)));
  };

  // A pairing decision arrives as an attention item; when the pending set changes (approve,
  // reject, or a new request), the paired list refreshes with it.
  const pendingKey = pending.map((item) => item.id).join("|");
  useEffect(() => {
    if (connection.status === "connected") {
      loadPaired();
    }
  }, [connection.status, pendingKey]);

  const act = (fn: () => Promise<void>) => {
    setError(null);
    setBusy(true);
    fn()
      .catch((err: unknown) => setError(String(err).slice(0, 200)))
      .finally(() => {
        setBusy(false);
        loadPaired();
      });
  };

  const decide = (item: AttentionItem, decision: "approve" | "reject") => {
    const requestId = typeof item.detail.requestId === "string" ? item.detail.requestId : item.id;
    const node = item.detail.source === "node";
    act(() =>
      decision === "approve"
        ? node
          ? approveNodePair((method, params) => connection.request(method, params), requestId)
          : approveDevicePair((method, params) => connection.request(method, params), requestId)
        : node
          ? rejectNodePair((method, params) => connection.request(method, params), requestId)
          : rejectDevicePair((method, params) => connection.request(method, params), requestId),
    );
  };

  const confirm = () => {
    if (!confirming) {
      return;
    }
    if (confirming.kind === "unpair" && confirming.deviceId) {
      const deviceId = confirming.deviceId;
      act(() => removeDevicePair((method, params) => connection.request(method, params), deviceId));
    }
    if (confirming.kind === "reset") {
      clearDeviceIdentity();
      clearGatewayToken(useConnectionStore.getState().gatewayUrl);
      // The next connect re-pairs from scratch; the page keeps working until then.
    }
    setConfirming(null);
  };

  // 配对新设备 (spec 5.9.1): the copy button carries the CLI pairing command, not a URL — the
  // gateway URL is ws://, and a hand-built ws:// link never opened anything (review finding);
  // `kaijibot qr` prints the QR plus the setup code the new device types in.
  const pairingCommand = () => {
    const remote = useConnectionStore.getState().gatewayUrl;
    return remote ? `kaijibot qr --remote` : `kaijibot qr`;
  };

  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text).catch(() => {});
  };

  return (
    <div className="system-section-body" data-testid="system-devices">
      {error ? (
        <p className="system-error" role="alert">
          {error}
        </p>
      ) : null}

      <h3 className="system-group-title">{t("system.devices.pending")}</h3>
      {pending.length === 0 ? (
        <p className="system-muted" data-testid="devices-pending-empty">
          {t("system.devices.pendingEmpty")}
        </p>
      ) : (
        <ul className="system-list" data-testid="devices-pending">
          {pending.map((item) => (
            <li key={item.id} className="system-list__row" data-testid="devices-pending-row">
              <span>
                {typeof item.detail.displayName === "string" && item.detail.displayName
                  ? item.detail.displayName
                  : item.id}
              </span>
              <span className="system-row-actions">
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  data-testid="devices-approve"
                  onClick={() => decide(item, "approve")}
                >
                  {t("card.approve")}
                </button>
                <button
                  type="button"
                  className="btn btn--danger"
                  disabled={busy}
                  data-testid="devices-reject"
                  onClick={() => decide(item, "reject")}
                >
                  {t("card.reject")}
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}

      <h3 className="system-group-title">{t("system.devices.paired")}</h3>
      {paired.length === 0 ? (
        <p className="system-muted" data-testid="devices-paired-empty">
          {t("system.devices.pairedEmpty")}
        </p>
      ) : (
        <ul className="system-list" data-testid="devices-paired">
          {paired.map((device) => (
            <li key={device.deviceId} className="system-list__row" data-testid="devices-paired-row">
              <span>
                <strong>{device.displayName ?? device.deviceId}</strong>
                {device.platform ? ` · ${device.platform}` : ""}
                {device.clientMode ? ` · ${device.clientMode}` : ""}
                <br />
                <span className="system-muted">
                  {typeof device.approvedAtMs === "number"
                    ? t("system.devices.pairedAt", {
                        time: new Date(device.approvedAtMs).toLocaleString(),
                      })
                    : ""}
                </span>
              </span>
              <span className="system-row-actions">
                <button
                  type="button"
                  className="btn btn--danger"
                  data-testid="devices-unpair"
                  onClick={() => setConfirming({ kind: "unpair", deviceId: device.deviceId })}
                >
                  {t("system.devices.unpair")}
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}

      <h3 className="system-group-title">{t("system.devices.thisDevice")}</h3>
      <div className="system-kv">
        <span className="system-kv__label">{t("system.devices.deviceId")}</span>
        <span className="system-kv__value system-mono" data-testid="devices-local-id">
          {localDeviceId ?? "…"}
        </span>
        <button
          type="button"
          className="btn"
          data-testid="devices-copy-id"
          onClick={() => localDeviceId && copy(localDeviceId)}
        >
          {t("system.copy")}
        </button>
      </div>
      <div className="system-row-actions">
        <button
          type="button"
          className="btn btn--danger"
          data-testid="devices-reset-identity"
          onClick={() => setConfirming({ kind: "reset" })}
        >
          {t("system.devices.resetIdentity")}
        </button>
      </div>

      <h3 className="system-group-title">{t("system.devices.pairNew")}</h3>
      <p className="system-muted">{t("system.devices.pairNewHint")}</p>
      <div className="system-row-actions">
        <button
          type="button"
          className="btn"
          data-testid="devices-copy-pair-link"
          onClick={() => copy(pairingCommand())}
        >
          {t("system.devices.copyPairLink")}
        </button>
      </div>

      <Sheet
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open) {
            setConfirming(null);
          }
        }}
        title={
          confirming?.kind === "unpair"
            ? t("system.devices.unpairConfirm")
            : t("system.devices.resetConfirm")
        }
      >
        <div className="system-row-actions">
          <button
            type="button"
            className="btn"
            data-testid="devices-confirm-cancel"
            onClick={() => setConfirming(null)}
          >
            {t("action.cancel")}
          </button>
          <button
            type="button"
            className="btn btn--danger"
            data-testid="devices-confirm-ok"
            onClick={confirm}
          >
            {t("action.confirm")}
          </button>
        </div>
      </Sheet>
    </div>
  );
}
