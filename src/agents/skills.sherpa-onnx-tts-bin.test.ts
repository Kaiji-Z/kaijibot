import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const scriptPath = path.resolve(
  process.cwd(),
  "skills",
  "sherpa-onnx-tts",
  "bin",
  "sherpa-onnx-tts",
);

describe("skills/sherpa-onnx-tts bin script", () => {
  // The bin script is not bundled in KaijiBot (only SKILL.md ships; the runtime
  // lives in extensions/sherpa-speech) — run the check only when the file exists.
  it.skipIf(!fs.existsSync(scriptPath))(
    "loads as ESM and falls through to usage output when env is missing",
    () => {
      const result = spawnSync(process.execPath, [scriptPath], {
        encoding: "utf8",
      });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Missing runtime/model directory.");
      expect(result.stderr).toContain("Usage: sherpa-onnx-tts");
      expect(result.stderr).not.toContain("require is not defined in ES module scope");
    },
  );
});
