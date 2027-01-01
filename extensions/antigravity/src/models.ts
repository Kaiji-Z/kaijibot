/**
 * Which model an Antigravity session runs, read the way Orca reads it.
 *
 * agy names no `models.currentModelId` when it opens a session (1.6.7, 2027-01-01): the model
 * is the value of the config option of the `model` category, the thought level the value of the
 * `thought_level` option, and the model list names each pair as one id (`gemini-4-neon-high`).
 *
 * Adapted from Orca (https://github.com/stablyai/orca), MIT License,
 * Copyright (c) 2026 Lovecast Inc. — src/main/acp/options/acp-model-menu.ts (acpCurrentModelAndEffort),
 * src/main/acp/options/acp-option-write-resolution.ts (acpConcreteModelId)
 */

type ConfigOption = Record<string, unknown>;

/** A session as the model readers take it: its model list and its config options. */
export type AntigravitySessionOfModels = {
  models?: { currentModelId?: string | null; availableModels?: Array<{ id: string }> } | null;
  configOptions?: ConfigOption[] | null;
};
type SessionOfModels = AntigravitySessionOfModels;

/** The model selector's value and the thought level's, as the session's options state them. */
export type AntigravityModelRef = {
  model: string;
  thoughtLevel: string;
};

/** What the session runs: the concrete id the list names, and the two values it was read from. */
export type AntigravityCurrentModel = AntigravityModelRef & {
  /** `gemini-4-neon-high` when the list has that pair; else the model alone; "" when nothing is said. */
  id: string;
};

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

function selectWhere(
  options: ConfigOption[],
  picks: (option: ConfigOption) => boolean,
): ConfigOption | undefined {
  return options.find((option) => option.type === "select" && picks(option));
}

/** The model selector and the thought level, as the session's options state them. */
export function readAntigravityModelOptions(session: SessionOfModels): AntigravityModelRef {
  const options = session.configOptions ?? [];
  // The model option is found by category, or by its id when the agent leaves the category out.
  const model = selectWhere(
    options,
    (option) => option.category === "model" || option.id === "model",
  );
  const level = selectWhere(options, (option) => option.category === "thought_level");
  return {
    model: text(model?.currentValue) || text(session.models?.currentModelId),
    thoughtLevel: text(level?.currentValue),
  };
}

/** The concrete id of a model with its level, as the list names it; a pair the list lacks is the model alone. */
export function antigravityConcreteModelId(
  ref: AntigravityModelRef,
  listed: readonly string[],
): string {
  if (!ref.model) {
    return "";
  }
  const pair = `${ref.model}-${ref.thoughtLevel}`;
  return ref.thoughtLevel && listed.includes(pair) ? pair : ref.model;
}

export function readAntigravityCurrentModel(session: SessionOfModels): AntigravityCurrentModel {
  const ref = readAntigravityModelOptions(session);
  const listed = (session.models?.availableModels ?? []).map((model) => model.id);
  return { ...ref, id: antigravityConcreteModelId(ref, listed) };
}

/**
 * What a model id stands for on the wire. agy's model selector takes a family
 * (`gemini-4-carbon`) and the thought level is an option of its own, while the account's list
 * names the two as one id (`gemini-4-carbon-low`). So a listed id is two writes — the family,
 * then the level, the whole pair again when only the level changed — and a family alone is one.
 * An id that is neither is handed to the agent as given; its answer says whether it knows it.
 *
 * Adapted from Orca (https://github.com/stablyai/orca), MIT License,
 * Copyright (c) 2026 Lovecast Inc. — src/main/acp/options/acp-option-write-resolution.ts
 */
export function resolveAntigravityModelWrites(
  session: SessionOfModels,
  modelId: string,
): Array<[key: string, value: string]> {
  const options = session.configOptions ?? [];
  const model = selectWhere(
    options,
    (option) => option.category === "model" || option.id === "model",
  );
  const level = selectWhere(options, (option) => option.category === "thought_level");
  const valuesOf = (option: ConfigOption | undefined): string[] =>
    Array.isArray(option?.options)
      ? (option.options as ConfigOption[]).map((entry) => text(entry.value)).filter(Boolean)
      : [];
  const modelKey = text(model?.id) || "model";
  const levelKey = text(level?.id) || "thought_level";
  const id = text(modelId);
  if (!id) {
    return [];
  }
  const families = valuesOf(model);
  const levels = valuesOf(level);
  if (families.includes(id)) {
    return [[modelKey, id]];
  }
  // The longest family first, so that a family whose own name ends in a level's word is the one found.
  const family = families
    .toSorted((a, b) => b.length - a.length)
    .find(
      (candidate) =>
        id.startsWith(`${candidate}-`) && levels.includes(id.slice(candidate.length + 1)),
    );
  if (family) {
    return [
      [modelKey, family],
      [levelKey, id.slice(family.length + 1)],
    ];
  }
  return [[modelKey, id]];
}
