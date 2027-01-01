import { useEffect, useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { fetchAcpSessionModels, type AcpSessionVendor } from "../../../rpc/acp.ts";
import type { PickerVendor } from "./picker-options.ts";

// Where a conversation runs, as the gateway reads it (C2, `.goal/SPEC-antigravity-quota.md`):
// on a vendor's own agent — switched to it, or its bot configured for it — or on KaijiBot's
// own models. The page asks when it opens the conversation and again whenever its row changes
// (a `/model` switch, a pick), and hands the answer to the composer: the model chip says the
// vendor for a bot set on one — `agents.list` names a configured provider's first model as such
// a bot's nominal default, a model the conversation does not run on — and the picker lists the
// account's models as its group.

/** What the gateway answered about the vendor, kept as the picker shows it. */
export function vendorOf(answer: AcpSessionVendor | null): PickerVendor | null {
  if (!answer) {
    return null;
  }
  return {
    conversation: answer.conversation,
    backend: answer.backend,
    current: answer.current,
    models: answer.models,
    ...(answer.reason ? { reason: answer.reason } : {}),
  };
}

/**
 * @param revision the conversation row's `updatedAt`: a changed row means the question is
 *  asked again — the conversation may have moved to another backend, or its session's model.
 */
export function useVendorConversation(
  sessionKey: string,
  revision: number | undefined,
): PickerVendor | null {
  const connection = useGatewayConnection();
  const request = connection.request;
  const [state, setState] = useState<{ key: string; vendor: PickerVendor | null } | null>(null);

  useEffect(() => {
    if (!sessionKey) {
      return;
    }
    let cancelled = false;
    // A conversation that is not on a vendor's agent, a gateway without the method, a refused
    // scope: nothing to say.
    fetchAcpSessionModels(request, sessionKey)
      .then((answer) => {
        if (!cancelled) {
          setState({ key: sessionKey, vendor: vendorOf(answer) });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [request, sessionKey, revision]);

  // Another conversation's answer never stands in for this one's.
  return state?.key === sessionKey ? state.vendor : null;
}
