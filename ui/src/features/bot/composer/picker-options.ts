import type { AcpSessionModel } from "../../../rpc/acp.ts";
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
 * A conversation that comes to a vendor's own agent — switched to it, or its bot configured
 * for it — and the account's models as the session's agent states them (C2).
 */
export type PickerVendor = {
  conversation: "switched" | "configured";
  /** The backend's id (`antigravity`); it stands as the provider. */
  backend: string;
  current: string | null;
  models: AcpSessionModel[];
  reason?: string;
};

/** The vendor's group: one of its own, named by the backend — the picker lists it first. */
export function vendorGroup(vendor: PickerVendor): PickerGroup {
  return {
    provider: vendor.backend,
    models: vendor.models.map((model) => ({
      id: model.id,
      ...(model.name ? { name: model.name } : {}),
      provider: vendor.backend,
    })),
    vendor: { current: vendor.current },
  };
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
