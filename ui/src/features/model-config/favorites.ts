import type { GatewayRequest } from "../../rpc/agents.ts";
import { fetchConfigSnapshot } from "../../rpc/config.ts";
import { providerOfRef } from "./model-fields.ts";

// The favorites of 系统 › 模型 (operator 2026-12-25) are the keys of `agents.defaults.models` —
// the gateway's model allowlist, which had no page of its own. With no entry the gateway allows
// every model; with one, that model alone (the default model and the fallbacks aside). So the
// rule the page shows is one sentence: the chat's model picker lists the favorites, and with
// none, every model of the providers that hold a key.
//
// An edit is not saved as it is made: `config.patch` is a control-plane write the gateway lets
// through three times a minute, and a row of stars is more toggles than that. The page keeps the
// toggled models and saves them as ONE minimal patch.

/**
 * The unsaved edits: the models whose favorite state is flipped against what is saved. Each is
 * the ref the page shows it by — `provider/model`, or a hand-written entry as it is written.
 */
export type FavoriteDraft = ReadonlySet<string>;

export type FavoriteChange = {
  /** Refs to write, each with an empty entry. */
  add: readonly string[];
  /** Keys to delete, each as it is written on disk. */
  remove: readonly string[];
};

/** The keys of `agents.defaults.models`, sorted. Anything that is not a map is no allowlist:
 *  the gateway lets every model through then, and so does the page. */
export function favoriteRefsOf(resolved: Record<string, unknown> | undefined): string[] {
  return Object.keys(asMap(asMap(asMap(asMap(resolved?.agents)?.defaults)?.models))).toSorted();
}

/** A record that is one (`asRecord` of the RPC layer takes an array for one too). */
function asMap(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** The same model, whatever the case it is written in: the gateway normalizes keys. */
function sameRef(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** The saved entry a page ref stands for. */
function savedKeyOf(saved: readonly string[], ref: string): string | undefined {
  return saved.find((key) => sameRef(key, ref));
}

function isToggled(draft: FavoriteDraft, ref: string): boolean {
  return [...draft].some((toggled) => sameRef(toggled, ref));
}

export function toggleFavorite(draft: FavoriteDraft, ref: string): FavoriteDraft {
  const next = new Set(draft);
  if (!isToggled(next, ref)) {
    next.add(ref);
    return next;
  }
  // Removing the entry the iteration is on is fine for a Set: it goes on with the next one.
  for (const toggled of next) {
    if (sameRef(toggled, ref)) {
      next.delete(toggled);
    }
  }
  return next;
}

export function isFavorite(saved: readonly string[], draft: FavoriteDraft, ref: string): boolean {
  return (savedKeyOf(saved, ref) !== undefined) !== isToggled(draft, ref);
}

/** The favorites as the page shows them with its unsaved edits: the saved entries not toggled
 *  off, in the order they are written, then the ones toggled on. */
export function effectiveFavorites(saved: readonly string[], draft: FavoriteDraft): string[] {
  const kept = saved.filter((ref) => !isToggled(draft, ref));
  const added = [...draft].filter((ref) => savedKeyOf(saved, ref) === undefined);
  return [...kept, ...added.toSorted()];
}

/** What a draft means for the config, or null when it holds nothing to save. */
export function favoriteChangeOf(
  saved: readonly string[],
  draft: FavoriteDraft,
): FavoriteChange | null {
  const add: string[] = [];
  const remove: string[] = [];
  for (const ref of draft) {
    const onDisk = savedKeyOf(saved, ref);
    if (onDisk === undefined) {
      add.push(ref);
    } else {
      remove.push(onDisk);
    }
  }
  if (add.length === 0 && remove.length === 0) {
    return null;
  }
  return { add: add.toSorted(), remove: remove.toSorted() };
}

/**
 * The merge patch of one save, and nothing beside the changed keys. A merge patch keeps what it
 * leaves out, so a removal is the explicit `null`; an addition is the empty entry, which adds
 * nothing to a key that gained an alias by hand in the meantime (the gateway deep-merges it).
 */
export function favoritesPatch(change: FavoriteChange): {
  agents: { defaults: { models: Record<string, unknown> } };
} {
  const entries = new Map<string, unknown>();
  for (const ref of change.add) {
    entries.set(ref, {});
  }
  for (const ref of change.remove) {
    entries.set(ref, null);
  }
  // Built through a Map: a ref spelled like a prototype's member must land as its own property.
  return { agents: { defaults: { models: Object.fromEntries(entries) } } };
}

export async function saveFavorites(
  request: GatewayRequest,
  change: FavoriteChange,
): Promise<void> {
  const snapshot = await fetchConfigSnapshot(request);
  await request("config.patch", {
    raw: JSON.stringify(favoritesPatch(change)),
    // A gateway without a config file yet has no hash to check against.
    ...(snapshot.hash ? { baseHash: snapshot.hash } : {}),
  });
}

/**
 * The providers a model can run on right now: the ones that hold a key (the auth-profile
 * store's own answer), and the config's own providers that carry one (`models.providers.<id>
 * .apiKey` — a custom provider's key lives there, not in the store). With no favorite saved
 * the chat's model picker lists every model of these; the others are unreachable until they are
 * keyed, so they are left out.
 */
export function activatedProvidersOf(
  configured: readonly string[],
  resolved: Record<string, unknown> | undefined,
): ReadonlySet<string> {
  const activated = new Set(configured);
  const providers = asMap(asMap(resolved?.models).providers);
  for (const [id, entry] of Object.entries(providers)) {
    const apiKey = asMap(entry).apiKey;
    if (typeof apiKey === "string" && apiKey.trim() !== "") {
      activated.add(id);
    }
  }
  return activated;
}

/** The providers a page shows first and opens on: the ones this session and its bot run on. */
export function runningProvidersOf(...refs: Array<string | null | undefined>): string[] {
  const running: string[] = [];
  for (const ref of refs) {
    const provider = providerOfRef(ref);
    if (provider !== "" && !running.includes(provider)) {
      running.push(provider);
    }
  }
  return running;
}
