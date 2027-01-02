import type { AcpBackendDoctor, AcpSessionModel, AcpSessionVendor } from "../../../rpc/acp.ts";
import type { ModelCatalogEntry } from "../../../rpc/system-data.ts";

// What the chat's model picker lists (operator 2026-12-25). `models.list` without the full
// catalog is what the gateway allows a session to switch to: the favorites
// (`agents.defaults.models`, edited on 系统 › 模型) when there are any, the whole catalog when
// there are none. So the list is taken as it is when favorites exist — the gateway is the one
// that decides — and cut to the providers a model can run on when they do not: a provider
// without a key is unreachable until it is keyed, and 46 providers of them is nobody's picker.
// The result is grouped by provider, the providers in use first: the picker shows one at a time.

/** One provider's models, as the picker shows them behind the provider's chip. */
export type PickerGroup = {
  /** The provider id, as the catalog names it (`""` for a model that names none). */
  provider: string;
  models: ModelCatalogEntry[];
  /** Set when the group is a vendor's own agent: its models are switched on the live session,
   *  not patched onto it (`acp.session.model`, not `sessions.patch`). */
  vendor?: { current: string | null };
};

/**
 * A conversation that comes to a vendor's own agent — switched to it — and the account's
 * models as the session's agent states them (C2).
 */
export type PickerVendor = AcpSessionVendor;

/** The vendor's group: one of its own, named by the backend — the picker lists it first. */
export function vendorGroup(vendor: PickerVendor): PickerGroup {
  return backendGroup(vendor.backend, vendor.models, vendor.current);
}

function backendGroup(
  backend: string,
  models: AcpSessionModel[],
  current: string | null,
): PickerGroup {
  return {
    provider: backend,
    models: models.map((model) => ({
      id: model.id,
      ...(model.name ? { name: model.name } : {}),
      provider: backend,
    })),
    vendor: { current },
  };
}

/** The agent KaijiBot's own models are: its providers are the catalog's. */
export const KAIJIBOT_AGENT_ID = "kaijibot";

/** A backend carries no display name; its id is said with its first letter up. */
export function agentLabel(agentId: string): string {
  return agentId === KAIJIBOT_AGENT_ID
    ? "KaijiBot"
    : agentId.charAt(0).toUpperCase() + agentId.slice(1);
}

/**
 * What a vendor's models are for a conversation that does not run on it yet
 * (use-backend-models.ts). `live` is the conversation's own session on the vendor, handed down
 * by the page; the rest is the reading `acp.backend.models` gave.
 */
export type PickerAgentVendor =
  | { state: "live"; current: string | null; models: AcpSessionModel[] }
  | { state: "idle" }
  | { state: "loading" }
  | { state: "ready"; models: AcpSessionModel[] }
  | {
      state: "unavailable";
      reason: string;
      message: string;
      doctor?: AcpBackendDoctor;
    };

/** One agent of the picker's first row; KaijiBot's providers are many, a vendor's is itself. */
export type PickerAgent = {
  id: string;
  label: string;
  providers: PickerGroup[];
  /** Set for a vendor's agent: where this conversation stands with it. */
  vendor?: PickerAgentVendor;
};

/**
 * The picker's first row (operator 2027-01-02: 智能体 → 提供商 → 模型). KaijiBot comes first
 * with its own providers; each registered backend is an agent after it, the conversation's
 * vendor always among them — even before the gateway said which backends it has. With no
 * backend there is no row to draw: the one agent is the picker it always was.
 */
export function pickerAgents(params: {
  own: PickerGroup[];
  vendor: PickerVendor | null;
  backends: readonly string[] | null;
  backendModels: Readonly<Record<string, PickerAgentVendor>>;
}): PickerAgent[] {
  const kaijibot: PickerAgent = {
    id: KAIJIBOT_AGENT_ID,
    label: agentLabel(KAIJIBOT_AGENT_ID),
    providers: params.own,
  };
  const ids = [
    ...new Set([...(params.backends ?? []), ...(params.vendor ? [params.vendor.backend] : [])]),
  ];
  if (ids.length === 0) {
    return [kaijibot];
  }
  return [
    kaijibot,
    ...ids.map((id): PickerAgent => {
      // The page's answer stands while the conversation runs on the vendor with a live session;
      // after a gateway restart it has none until a message or a `/model` starts it again, and
      // the reading is asked for.
      const live =
        params.vendor &&
        params.vendor.backend === id &&
        params.vendor.reason !== "ACP_SESSION_NOT_FOUND"
          ? params.vendor
          : null;
      const vendor: PickerAgentVendor = live
        ? { state: "live", current: live.current, models: live.models }
        : (params.backendModels[id] ?? { state: "idle" });
      const models =
        vendor.state === "live" ? vendor.models : vendor.state === "ready" ? vendor.models : [];
      return {
        id,
        label: agentLabel(id),
        providers: [backendGroup(id, models, vendor.state === "live" ? vendor.current : null)],
        vendor,
      };
    }),
  ];
}

/**
 * How far the list is cut:
 * - `favorites`: favorites are saved; the gateway already cut the list to them.
 * - `activated`: none are saved; the list is cut to the activated providers and the ones in use.
 * - `unknown`: the config could not be read. The size rule that came before the favorites:
 *   a short catalog is listed whole, a long one is cut.
 */
export type PickerRule =
  | { kind: "favorites"; count: number }
  | { kind: "activated" }
  | { kind: "unknown" };

/**
 * An install without an allowlist gets the gateway's whole catalog (1,727 models over 46
 * providers, measured 2026-12-22), which nobody picks from. Past this size the list is cut.
 */
export const WHOLE_CATALOG_FLOOR = 60;

/** `null` is a config that could not be read: the rule is the one that needs nothing from it. */
export function pickerRule(favorites: number | null): PickerRule {
  if (favorites === null) {
    return { kind: "unknown" };
  }
  return favorites > 0 ? { kind: "favorites", count: favorites } : { kind: "activated" };
}

/**
 * @param catalog what `models.list` (not the full one) answered
 * @param running the providers the session's model and the bot's default model run on, in that
 *  order — they are listed first, and a provider in use is listed whether it holds a key or not
 */
export function pickerGroups(
  catalog: readonly ModelCatalogEntry[],
  rule: PickerRule,
  scope: { activated: readonly string[]; running: readonly string[] },
): PickerGroup[] {
  const keep = new Set([...scope.running, ...scope.activated]);
  const cut =
    rule.kind === "favorites"
      ? catalog
      : rule.kind === "unknown" && catalog.length <= WHOLE_CATALOG_FLOOR
        ? catalog
        : // A model that names no provider cannot be judged; it stays.
          catalog.filter((model) => !model.provider || keep.has(model.provider));
  // A cut that removes everything (the status call failed and nothing is in use) must not
  // empty the picker.
  const list = cut.length > 0 ? cut : catalog;
  // `providerIdsOf` drops a model that names no provider; this one keeps it, as its own group.
  const providersOf = (models: readonly ModelCatalogEntry[]): string[] => [
    ...new Set(models.map((model) => model.provider ?? "")),
  ];
  const inCatalog = new Set(providersOf(list));
  const providers = [
    ...scope.running.filter((provider) => inCatalog.has(provider)),
    ...providersOf(list).filter((provider) => !scope.running.includes(provider)),
  ];
  return providers.map((provider) => ({
    provider,
    models: list.filter((model) => (model.provider ?? "") === provider),
  }));
}
