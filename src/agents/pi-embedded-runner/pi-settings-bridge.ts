/**
 * pi's session reads pi's own `SettingsManager` — nearly a hundred methods of
 * it — so the manager it gets is built here, inside the pi path. The settings
 * themselves are prepared outside (`createPreparedEmbeddedPiSettingsManager`):
 * both engines read the same files or the same snapshot.
 */

import { SettingsManager } from "@earendil-works/pi-coding-agent";
import type { KaijiBotConfig } from "../../config/config.js";
import type { EmbeddedPiSettingsSource } from "../pi-project-settings.js";
import { applyPiCompactionSettingsFromConfig } from "../pi-settings.js";

export function createPiSettingsManager(params: {
  source: EmbeddedPiSettingsSource;
  cfg?: KaijiBotConfig;
}): SettingsManager {
  const settingsManager =
    params.source.kind === "files"
      ? SettingsManager.create(params.source.cwd, params.source.agentDir)
      : SettingsManager.inMemory(params.source.settings);
  applyPiCompactionSettingsFromConfig({
    settingsManager,
    cfg: params.cfg,
  });
  return settingsManager;
}
