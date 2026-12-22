import { useEffect, useRef, useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { Button } from "../../../components/Button.tsx";
import { useI18n } from "../../../i18n/index.ts";
import {
  decideNodePair,
  describeNode,
  fetchNodes,
  renameNode,
  type NodeEntry,
  type NodePairPending,
} from "../../../rpc/system-data.ts";

// 系统 › 节点 (T5.6, new surface): pending pairing requests (node.pair.list) with
// 批准/拒绝 behind confirms, node cards from node.list (connected dot, caps chips, version),
// rename behind a confirm (node.rename), and an expandable describe panel (node.describe).
// node.invoke and the pending-command queue belong to the console (T5.7) per the card.

export function NodesSection() {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const connected = connection.status === "connected";
  const request = connection.request;
  const [nodes, setNodes] = useState<NodeEntry[]>([]);
  const [pending, setPending] = useState<NodePairPending[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [detail, setDetail] = useState<Record<string, unknown> | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [confirming, setConfirming] = useState<
    { kind: "approve" | "reject"; requestId: string } | { kind: "rename"; nodeId: string } | null
  >(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  /** Only the newest list response may land (a slow refresh must not overwrite a newer one). */
  const loadTokenRef = useRef(0);
  /** Only the describe of the node still expanded may land: a slow one must not fill another
   *  node's panel with these commands (the list above has the same guard). */
  const detailTokenRef = useRef(0);

  const shortError = (cause: unknown) =>
    String(cause)
      .replace(/^Error:\s*/, "")
      .slice(0, 220);

  const load = () => {
    setLoading(true);
    setError(null);
    const token = ++loadTokenRef.current;
    fetchNodes(request)
      .then(({ nodes: nextNodes, pending: nextPending }) => {
        if (loadTokenRef.current !== token) {
          return;
        }
        setNodes(nextNodes);
        setPending(nextPending);
      })
      .catch((cause: unknown) => {
        if (loadTokenRef.current === token) {
          setError(shortError(cause));
        }
      })
      .finally(() => {
        if (loadTokenRef.current === token) {
          setLoading(false);
        }
      });
  };

  useEffect(() => {
    if (connected) {
      load();
    }
  }, [connected, request]);

  const act = () => {
    if (!confirming) {
      return;
    }
    const current = confirming;
    setConfirming(null);
    setError(null);
    const call =
      current.kind === "rename"
        ? renameNode(request, current.nodeId, renameValue.trim())
        : decideNodePair(request, current.requestId, current.kind === "approve");
    call
      .then(() => {
        setResult(
          current.kind === "approve"
            ? t("nodes.approved")
            : current.kind === "reject"
              ? t("nodes.rejected")
              : t("nodes.renamed", { name: renameValue.trim() }),
        );
        setRenaming(null);
        load();
      })
      .catch((cause: unknown) => setError(shortError(cause)));
  };

  const toggleDetail = (nodeId: string) => {
    // Closing is a newer intent too: the describe already out is dropped when it lands.
    const token = ++detailTokenRef.current;
    if (expanded === nodeId) {
      setExpanded(null);
      setDetail(null);
      return;
    }
    setExpanded(nodeId);
    setDetail(null);
    describeNode(request, nodeId)
      .then((next) => {
        if (detailTokenRef.current === token) {
          setDetail(next);
        }
      })
      .catch((cause: unknown) => {
        if (detailTokenRef.current === token) {
          setError(shortError(cause));
        }
      });
  };

  const confirmLabel = (kind: "approve" | "reject" | "rename"): string => {
    if (kind === "approve") {
      return t("nodes.approveConfirm");
    }
    if (kind === "reject") {
      return t("nodes.rejectConfirm");
    }
    return t("nodes.renameConfirm", { name: renameValue.trim() });
  };

  return (
    <div className="ops-section" data-testid="system-nodes">
      {error ? (
        <p className="ops-error" data-testid="nodes-error">
          {error}
        </p>
      ) : null}
      {result ? <p className="ops-result">{result}</p> : null}

      {pending.length > 0 ? (
        <div className="ops-card" data-testid="nodes-pending">
          <p className="ops-card__title">{t("nodes.pendingTitle")}</p>
          {pending.map((request_) => (
            <div key={request_.requestId} className="ops-row">
              <span className="ops-row__name">{request_.displayName ?? request_.nodeId}</span>
              <span className="ops-row__meta">
                {request_.platform ?? ""}{" "}
                {request_.requiredApproveScopes?.length
                  ? `· ${request_.requiredApproveScopes.join(",")}`
                  : ""}
              </span>
              {confirming?.kind === "approve" && confirming.requestId === request_.requestId ? (
                <span className="ops-confirm">
                  {confirmLabel("approve")}
                  <Button
                    size="sm"
                    variant="danger"
                    data-testid={`nodes-approve-yes-${request_.requestId}`}
                    onClick={act}
                  >
                    {t("ops.confirmYes")}
                  </Button>
                  <Button size="sm" onClick={() => setConfirming(null)}>
                    {t("ops.confirmNo")}
                  </Button>
                </span>
              ) : confirming?.kind === "reject" && confirming.requestId === request_.requestId ? (
                <span className="ops-confirm">
                  {confirmLabel("reject")}
                  <Button
                    size="sm"
                    variant="danger"
                    data-testid={`nodes-reject-yes-${request_.requestId}`}
                    onClick={act}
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
                    variant="primary"
                    data-testid={`nodes-approve-${request_.requestId}`}
                    onClick={() =>
                      setConfirming({ kind: "approve", requestId: request_.requestId })
                    }
                  >
                    {t("nodes.approve")}
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    data-testid={`nodes-reject-${request_.requestId}`}
                    onClick={() => setConfirming({ kind: "reject", requestId: request_.requestId })}
                  >
                    {t("nodes.reject")}
                  </Button>
                </span>
              )}
            </div>
          ))}
        </div>
      ) : null}

      <div className="ops-toolbar">
        <Button size="sm" data-testid="nodes-refresh" onClick={load} disabled={loading}>
          {t("system.refresh")}
        </Button>
      </div>

      {nodes.length === 0 && !loading ? (
        <p className="ops-empty" data-testid="nodes-empty">
          {t("nodes.empty")}
        </p>
      ) : null}

      <div className="ops-list">
        {nodes.map((node) => (
          <div key={node.nodeId} className="ops-card" data-testid={`nodes-card-${node.nodeId}`}>
            <div className="ops-card__head">
              <span className="ops-card__title">
                <span
                  className={`ops-dot ${node.connected ? "ops-dot--on" : "ops-dot--off"}`}
                  aria-hidden
                />
                {node.displayName ?? node.nodeId}
              </span>
              {confirming?.kind === "rename" && confirming.nodeId === node.nodeId ? (
                <span className="ops-confirm">
                  {confirmLabel("rename")}
                  <Button
                    size="sm"
                    variant="danger"
                    data-testid={`nodes-rename-yes-${node.nodeId}`}
                    onClick={act}
                  >
                    {t("ops.confirmYes")}
                  </Button>
                  <Button size="sm" onClick={() => setConfirming(null)}>
                    {t("ops.confirmNo")}
                  </Button>
                </span>
              ) : renaming === node.nodeId ? (
                <span className="ops-confirm">
                  <input
                    value={renameValue}
                    data-testid={`nodes-rename-input-${node.nodeId}`}
                    onChange={(event) => setRenameValue(event.target.value)}
                  />
                  <Button
                    size="sm"
                    data-testid={`nodes-rename-go-${node.nodeId}`}
                    disabled={!renameValue.trim()}
                    onClick={() => setConfirming({ kind: "rename", nodeId: node.nodeId })}
                  >
                    {t("ops.save")}
                  </Button>
                  <Button size="sm" onClick={() => setRenaming(null)}>
                    {t("ops.cancel")}
                  </Button>
                </span>
              ) : (
                <span>
                  <Button
                    size="sm"
                    data-testid={`nodes-rename-${node.nodeId}`}
                    onClick={() => {
                      setRenaming(node.nodeId);
                      setRenameValue(node.displayName ?? "");
                    }}
                  >
                    {t("nodes.rename")}
                  </Button>
                  <Button
                    size="sm"
                    data-testid={`nodes-detail-${node.nodeId}`}
                    onClick={() => toggleDetail(node.nodeId)}
                  >
                    {expanded === node.nodeId ? t("ops.collapse") : t("ops.expand")}
                  </Button>
                </span>
              )}
            </div>
            <p className="ops-row__meta">
              {node.platform ?? "—"}
              {node.version ? ` · ${node.version}` : ""}
              {node.clientMode ? ` · ${node.clientMode}` : ""}
            </p>
            {node.caps && node.caps.length > 0 ? (
              <div className="ops-chips">
                {node.caps.map((cap) => (
                  <span key={cap} className="ops-chip">
                    {cap}
                  </span>
                ))}
              </div>
            ) : null}
            {expanded === node.nodeId ? (
              <pre className="ops-json" data-testid={`nodes-detail-panel-${node.nodeId}`}>
                {detail
                  ? JSON.stringify(
                      {
                        commands: detail.commands,
                        permissions: detail.permissions,
                        coreVersion: detail.coreVersion,
                        uiVersion: detail.uiVersion,
                        remoteIp: detail.remoteIp,
                      },
                      null,
                      2,
                    )
                  : t("system.loading")}
              </pre>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}
