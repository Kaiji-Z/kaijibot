import { getGatewayConnection } from "../app/gateway-connection.ts";
import { resolveSessionRedirect } from "../domain/deep-link.ts";
import type { AttentionItem } from "../domain/types.ts";
import { asObject } from "../gateway/frames.ts";
import type { GatewayHelloOk } from "../gateway/gateway.ts";
import type { GatewayRequest } from "../rpc/agents.ts";
import { fetchAgents } from "../rpc/agents.ts";
import { mapAttentionItem } from "../rpc/attention.ts";
import { fetchSessions, subscribeSessionChanges } from "../rpc/sessions.ts";
import { applyAttentionList, type AttentionState } from "./attentionStore.ts";
import { bootingFromHelloSnapshot } from "./bootStore.ts";
import {
  applyCoordinationSnapshot,
  type CoordinationGetPayload,
  type CoordinationState,
} from "./coordinationStore.ts";
import type { AppStores } from "./stores.ts";

// The hello pull (spec 9.7): after every hello — first connect, reconnect, and the seq-gap
// re-pull alike — five queries restore the state, in this order:
//   agents.list → sessions.list {limit:200, includeLastMessage:true} → sessions.subscribe
//   → attention.list {status:"all", limit:200} (when the gateway has it)
//   → coordination.get (when the gateway has it).
// A failing query never breaks the others; the result records what failed.

export type PullResult = {
  pulled: string[];
  failed: { method: string; error: string }[];
};

const EMPTY_ATTENTION: AttentionState = { items: [], loaded: false };
const EMPTY_COORDINATION: CoordinationState = { rooms: [], loaded: false };
/** How long after a hello whose pull was partly refused the refused queries are asked again. */
export const FAILED_PULL_RETRY_MS = 1_500;

function itemsFromListPayload(payload: unknown): AttentionItem[] {
  const items = asObject(payload)?.items;
  if (!Array.isArray(items)) {
    return [];
  }
  return items.map(mapAttentionItem).filter((item): item is AttentionItem => item !== null);
}

export type InitialSyncDeps = {
  request: GatewayRequest;
  stores: Pick<AppStores, "bots" | "attention" | "coordination">;
  /** Whether hello's `features.methods` knows the two methods T3/T4 add. */
  attentionCapable: boolean;
  coordinationCapable: boolean;
};

export async function runInitialSync(
  deps: InitialSyncDeps,
  /** Run only these queries (the ones an earlier pull recorded as failed). */
  only?: ReadonlySet<string>,
): Promise<PullResult> {
  const { request, stores } = deps;
  const pulled: string[] = [];
  const failed: { method: string; error: string }[] = [];
  const step = async (method: string, run: () => Promise<void>) => {
    if (only && !only.has(method)) {
      return;
    }
    try {
      await run();
      pulled.push(method);
    } catch (error) {
      failed.push({ method, error: String(error).slice(0, 200) });
    }
  };

  await step("agents.list", async () => {
    // zustand's bound store carries only getState/setState/subscribe — the actions live in
    // getState(), not as properties of the store itself.
    stores.bots.getState().agentList(await fetchAgents(request));
  });
  await step("sessions.list", async () => {
    stores.bots
      .getState()
      .sessionSnapshot(await fetchSessions(request, { limit: 200, includeLastMessage: true }));
  });
  await step("sessions.subscribe", async () => {
    await subscribeSessionChanges(request);
  });
  if (deps.attentionCapable) {
    await step("attention.list", async () => {
      const payload = await request("attention.list", { status: "all", limit: 200 });
      stores.attention.setState(() =>
        applyAttentionList(EMPTY_ATTENTION, itemsFromListPayload(payload)),
      );
    });
  } else if (!only) {
    // No attention method on this gateway: the pull is DONE (an empty list that is final),
    // so the inbox shows its empty state instead of an eternal loading (review finding).
    stores.attention.setState(() => ({ items: [], loaded: true }));
  }
  if (deps.coordinationCapable) {
    await step("coordination.get", async () => {
      // The shape is pinned against the live gateway at T4.1; until then the pull trusts hello.
      const payload = await request("coordination.get");
      stores.coordination.setState(() =>
        applyCoordinationSnapshot(EMPTY_COORDINATION, payload as CoordinationGetPayload),
      );
    });
  }
  return { pulled, failed };
}

export type OnHello = (hello: GatewayHelloOk) => Promise<void>;

export type OnHelloDeps = {
  stores: Pick<AppStores, "bots" | "attention" | "coordination" | "activity" | "boot">;
  navigate: (
    route: "bot",
    params: { session: string; id?: string },
    options: { replace: true },
  ) => void;
  /** The page's hash, read after the pull (the `session=<key>` of the deep link). */
  hash: () => string;
  /** Overrides the connected singleton (tests); the pull runs while the hello is in the air. */
  request?: GatewayRequest;
};

/**
 * What happens after a hello: the pull, then the `session=<key>` redirect of the deep link
 * (spec 9.6 step 2) — the sessions are known now, so the bot page can open with its bot.
 */
export function createOnHello(deps: OnHelloDeps): OnHello {
  return async (hello) => {
    // The activity buffer's 「从 hh:mm 连接起」 anchor moves to each hello (reconnects included);
    // events collected before it stay in the buffer.
    deps.stores.activity.markConnected();
    // Hello's snapshot carries the cached health, which says whether the gateway is still
    // starting; a queued turn shows it until the `health` events say otherwise.
    deps.stores.boot.setState({ booting: bootingFromHelloSnapshot(hello.snapshot) });
    const methods = hello.features?.methods ?? [];
    const request: GatewayRequest =
      deps.request ??
      ((method, params) => {
        const connection = getGatewayConnection();
        if (!connection.connected) {
          return Promise.reject(new Error("gateway not connected"));
        }
        return connection.request(method, params);
      });
    const result = await runInitialSync({
      request,
      stores: deps.stores,
      attentionCapable: methods.includes("attention.list"),
      coordinationCapable: methods.includes("coordination.get"),
    });
    if (result.failed.length > 0) {
      console.warn(
        "[KaijiBot] initial pull incomplete:",
        result.failed.map((entry) => entry.method).join(", "),
      );
      // The refused queries are asked again, once, a moment later — off the hello's own path,
      // which ends here. Nothing else re-pulls while the connection stays up, so one refusal at
      // boot left the inbox on 「loading」 for good (review 2026-12-23).
      const again = new Set(result.failed.map((entry) => entry.method));
      setTimeout(() => {
        void runInitialSync(
          {
            request,
            stores: deps.stores,
            attentionCapable: methods.includes("attention.list"),
            coordinationCapable: methods.includes("coordination.get"),
          },
          again,
        ).catch(() => undefined);
      }, FAILED_PULL_RETRY_MS);
    }
    const redirect = resolveSessionRedirect(deps.hash());
    if (redirect) {
      deps.navigate(redirect.route, redirect.params, { replace: true });
    }
  };
}
