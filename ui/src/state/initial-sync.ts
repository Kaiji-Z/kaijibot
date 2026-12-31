import { getGatewayConnection } from "../app/gateway-connection.ts";
import { resolveSessionRedirect } from "../domain/deep-link.ts";
import { errorReasonText } from "../domain/error-reason.ts";
import type { AttentionItem } from "../domain/types.ts";
import { asObject } from "../gateway/frames.ts";
import type { GatewayHelloOk } from "../gateway/gateway.ts";
import type { GatewayRequest } from "../rpc/agents.ts";
import { fetchAgents } from "../rpc/agents.ts";
import { mapAttentionItem } from "../rpc/attention.ts";
import { fetchSessions, subscribeSessionChanges } from "../rpc/sessions.ts";
import { applyAttentionList, EMPTY_ATTENTION_STATE } from "./attentionStore.ts";
import { bootingFromHelloSnapshot } from "./bootStore.ts";
import {
  applyCoordinationSnapshot,
  type CoordinationGetPayload,
  type CoordinationState,
} from "./coordinationStore.ts";
import { decideStale, loadRecord, nextRecord, saveRecord } from "./stale-decisions.ts";
import type { AppStores } from "./stores.ts";
import { syncUiUsers } from "./uiUserStore.ts";

// The hello pull (spec 9.7): after every hello — first connect, reconnect, and the seq-gap
// re-pull alike — five queries restore the state, in this order:
//   agents.list → sessions.list {limit:200, includeLastMessage:true} → sessions.subscribe
//   → attention.list {status:"all", limit:200} (when the gateway has it)
//   → coordination.get (when the gateway has it).
// A failing query never breaks the others; the result records what failed.
//
// N4 (.goal/SPEC-needs-you-activity.md §3): the pull tells the attention store what it did —
// a refusal of attention.list stays on the store as one, a gateway without the method is
// 不支持 rather than an empty list — and after a good pull the open decisions last seen are
// compared with the list (stale-decisions.ts).

export type PullResult = {
  pulled: string[];
  failed: { method: string; error: string }[];
};

const EMPTY_COORDINATION: CoordinationState = { rooms: [], loaded: false };
/** How long after a hello whose pull was partly refused the refused queries are asked again. */
export const FAILED_PULL_RETRY_MS = 1_500;

/** When the gateway process started, by hello's `snapshot.uptimeMs`; null when hello did not
 *  say — then a restart cannot be told from a decision made elsewhere. */
export function gatewayStartedAtOf(hello: GatewayHelloOk, now: number): number | null {
  const uptime = (hello.snapshot as { uptimeMs?: unknown } | undefined)?.uptimeMs;
  return typeof uptime === "number" && Number.isFinite(uptime) && uptime >= 0 ? now - uptime : null;
}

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
  const step = async (
    method: string,
    run: () => Promise<void>,
    refused?: (error: unknown) => void,
  ) => {
    if (only && !only.has(method)) {
      return;
    }
    try {
      await run();
      pulled.push(method);
    } catch (error) {
      failed.push({ method, error: String(error).slice(0, 200) });
      refused?.(error);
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
    await step(
      "attention.list",
      async () => {
        const payload = await request("attention.list", { status: "all", limit: 200 });
        stores.attention.setState(() =>
          applyAttentionList(EMPTY_ATTENTION_STATE, itemsFromListPayload(payload)),
        );
      },
      // The refusal stays on the store (N4): the inbox says 没拿到清单 and offers a retry,
      // where it used to load for good once the one later ask had failed too.
      (error) => {
        stores.attention.setState({ error: errorReasonText(error) });
      },
    );
  } else if (!only) {
    // No attention method on this gateway (an older version): the pull is DONE, and what it
    // found is 不支持 — not an empty list, which would read as 「现在没有需要你的事」 (N4).
    stores.attention.setState(() => ({ items: [], loaded: true, unsupported: true }));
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
  stores: Pick<AppStores, "bots" | "attention" | "coordination" | "activity" | "boot" | "uiUser">;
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
    // U3: who is using this Control UI — the user the handshake resolved and the registry list.
    // The entrance is decided from this after the hello; a refused list never blocks the pull.
    await syncUiUsers({ store: deps.stores.uiUser, hello, request });
    const result = await runInitialSync({
      request,
      stores: deps.stores,
      attentionCapable: methods.includes("attention.list"),
      coordinationCapable: methods.includes("coordination.get"),
    });
    // N4: a list that arrived is compared with the decisions last seen open. One that was
    // refused judges nothing — the list is unknown, not empty.
    const reconcileDecisions = () => {
      const now = Date.now();
      const items = deps.stores.attention.getState().items;
      const record = loadRecord();
      const stale = decideStale(record, items, gatewayStartedAtOf(hello, now), now);
      saveRecord({ ...nextRecord(record, items, now), stale });
      deps.stores.attention.setState({ stale });
    };
    if (result.pulled.includes("attention.list")) {
      reconcileDecisions();
    }
    if (result.failed.length > 0) {
      console.warn(
        "[KaijiBot] initial pull incomplete:",
        result.failed.map((entry) => entry.method).join(", "),
      );
      // The refused queries are asked again, once, a moment later — off the hello's own path,
      // which ends here. Nothing else re-pulls while the connection stays up, so one refusal at
      // boot left the inbox on 「loading」 for good (review 2026-12-23). Since N4 the inbox also
      // says a refused list is refused, with a retry of its own.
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
        )
          .then((retry) => {
            if (retry.pulled.includes("attention.list")) {
              reconcileDecisions();
            }
          })
          .catch(() => undefined);
      }, FAILED_PULL_RETRY_MS);
    }
    const redirect = resolveSessionRedirect(deps.hash());
    if (redirect) {
      deps.navigate(redirect.route, redirect.params, { replace: true });
    }
  };
}
