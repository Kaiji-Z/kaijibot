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

type SessionOfModels = {
  models?: { currentModelId?: string | null; availableModels?: Array<{ id: string }> } | null;
  configOptions?: ConfigOption[] | null;
};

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
