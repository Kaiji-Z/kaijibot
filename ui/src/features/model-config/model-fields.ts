import type { ModelCatalogEntry } from "../../rpc/system-data.ts";

// The one model-picking syntax every model-config surface shares (operator 2026-12-22: the
// provider picker, the key field and the model select must read the same everywhere): the
// option value is always "<provider>/<model>", the label is the display name with a
// context-window / reasoning suffix, and a provider with a credential gets the ✓ mark.

export function contextSuffix(model: ModelCatalogEntry): string {
  const hints: string[] = [];
  if (typeof model.contextWindow === "number" && model.contextWindow > 0) {
    hints.push(`${Math.round(model.contextWindow / 1000)}k`);
  }
  if (model.reasoning) {
    hints.push("reasoning");
  }
  return hints.length > 0 ? ` — ${hints.join(", ")}` : "";
}

export function modelRefOf(model: ModelCatalogEntry): string {
  return model.provider ? `${model.provider}/${model.id}` : model.id;
}

export function providerOfRef(ref: string | null | undefined): string {
  const slash = ref?.indexOf("/") ?? -1;
  return slash > 0 ? ref!.slice(0, slash) : "";
}

export function modelsOfProvider(
  models: ModelCatalogEntry[],
  providerId: string,
): ModelCatalogEntry[] {
  const own = models.filter((model) => model.provider === providerId);
  return own.toSorted((a, b) => a.id.localeCompare(b.id));
}

export function providerIdsOf(models: ModelCatalogEntry[]): string[] {
  return [...new Set(models.map((model) => model.provider ?? "").filter(Boolean))].toSorted(
    (a, b) => a.localeCompare(b),
  );
}
