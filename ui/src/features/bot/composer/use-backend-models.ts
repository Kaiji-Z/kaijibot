import { useCallback, useEffect, useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { fetchAcpBackends, fetchAcpBackendModels } from "../../../rpc/acp.ts";
import type { PickerAgentVendor } from "./picker-options.ts";

// The vendor side of the model picker's agent row (.goal/SPEC-model-picker-vendor.md §3.1–3.2):
// which backends there are, and — 「先读后搬」 — what a vendor's models are for a conversation
// that does not run on it yet. The reading is asked for when the user opens the vendor's agent
// (never on opening the picker: it may start a vendor process), and it moves nothing.

/**
 * The registered backends, asked once per composer the first time the picker opens. Null until
 * the gateway answers; a gateway that will not say (no such method, a refused scope) is none.
 */
export function useAcpBackends(open: boolean): string[] | null {
  const connection = useGatewayConnection();
  const request = connection.request;
  const [backends, setBackends] = useState<string[] | null>(null);

  useEffect(() => {
    if (!open || backends !== null) {
      return;
    }
    let cancelled = false;
    fetchAcpBackends(request)
      .then((answered) => {
        if (!cancelled) {
          setBackends((answered ?? []).map((backend) => backend.id));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBackends([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, backends, request]);

  return backends;
}

/** Where a vendor's reading stands for a conversation; `idle` until the user opens its agent. */
export type BackendModelsState = Exclude<PickerAgentVendor, { state: "live" }>;

/**
 * A vendor's models for this conversation, one reading per backend. `ask` starts (or restarts)
 * a reading; the answer of another conversation never stands in for this one's.
 */
export function useBackendModels(sessionKey: string): {
  states: Readonly<Record<string, BackendModelsState>>;
  ask: (backend: string) => void;
} {
  const connection = useGatewayConnection();
  const request = connection.request;
  const [state, setState] = useState({
    key: sessionKey,
    byBackend: {} as Record<string, BackendModelsState>,
  });

  const ask = useCallback(
    (backend: string) => {
      setState((previous) => ({
        key: sessionKey,
        byBackend: {
          ...(previous.key === sessionKey ? previous.byBackend : {}),
          [backend]: { state: "loading" },
        },
      }));
      const settle = (next: BackendModelsState) =>
        setState((previous) =>
          previous.key === sessionKey
            ? { key: sessionKey, byBackend: { ...previous.byBackend, [backend]: next } }
            : previous,
        );
      fetchAcpBackendModels(request, sessionKey, backend)
        .then((answer) =>
          settle(
            answer.ok
              ? { state: "ready", models: answer.models }
              : {
                  state: "unavailable",
                  reason: answer.reason,
                  message: answer.message,
                  ...(answer.doctor ? { doctor: answer.doctor } : {}),
                },
          ),
        )
        .catch((cause: unknown) =>
          settle({
            state: "unavailable",
            reason: "REQUEST_FAILED",
            message: String(cause).slice(0, 200),
          }),
        );
    },
    [request, sessionKey],
  );

  // Another conversation's reading never stands in for this one's.
  return { states: state.key === sessionKey ? state.byBackend : {}, ask };
}
