import { useEffect, useMemo } from "react";
import { useConnectionStore, type ConnectionState } from "../state/connectionStore.ts";
import { getGatewayConnection } from "./gateway-connection.ts";

// The React face of the app-wide connection: the store's state plus `request` and `retry`.
// Starting it is idempotent, and it keeps running when the component that started it unmounts.

export type GatewayConnectionView = ConnectionState & {
  request: <T = unknown>(method: string, params?: unknown) => Promise<T>;
  retryNow: () => void;
};

export function useGatewayConnection(): GatewayConnectionView {
  const state = useConnectionStore();

  useEffect(() => {
    getGatewayConnection().start();
  }, []);

  return useMemo<GatewayConnectionView>(
    () => ({
      ...state,
      request: <T>(method: string, params?: unknown) =>
        getGatewayConnection().request<T>(method, params),
      retryNow: () => getGatewayConnection().retryNow(),
    }),
    [state],
  );
}
