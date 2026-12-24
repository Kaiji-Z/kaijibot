import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");

type GuidanceCase = {
  file: string;
  required?: string[];
  forbidden?: string[];
};

const CASES: GuidanceCase[] = [
  {
    file: "skills/session-logs/SKILL.md",
    required: ["KAIJIBOT_STATE_DIR"],
    forbidden: [
      "for f in ~/.kaijibot/agents/<agentId>/sessions/*.jsonl",
      'rg -l "phrase" ~/.kaijibot/agents/<agentId>/sessions/*.jsonl',
      "~/.kaijibot/agents/<agentId>/sessions/<id>.jsonl",
    ],
  },
  {
    file: "skills/gh-issues/SKILL.md",
    required: ["KAIJIBOT_CONFIG_PATH"],
    forbidden: ["cat ~/.kaijibot/kaijibot.json"],
  },
  {
    file: "skills/canvas/SKILL.md",
    required: ["KAIJIBOT_CONFIG_PATH"],
    forbidden: ["cat ~/.kaijibot/kaijibot.json"],
  },
  {
    file: "skills/openai-whisper-api/SKILL.md",
    required: ["KAIJIBOT_CONFIG_PATH"],
  },
  {
    file: "skills/sherpa-onnx-tts/SKILL.md",
    required: [
      "KAIJIBOT_STATE_DIR",
      "KAIJIBOT_CONFIG_PATH",
      'STATE_DIR="${KAIJIBOT_STATE_DIR:-$HOME/.kaijibot}"',
    ],
    forbidden: [
      'SHERPA_ONNX_RUNTIME_DIR: "~/.kaijibot/tools/sherpa-onnx-tts/runtime"',
      'SHERPA_ONNX_MODEL_DIR: "~/.kaijibot/tools/sherpa-onnx-tts/models/vits-piper-en_US-lessac-high"',
      "<state-dir>",
    ],
  },
  {
    file: "skills/coding-agent/SKILL.md",
    required: ["KAIJIBOT_STATE_DIR"],
    forbidden: ["NEVER start Codex in ~/.kaijibot/"],
  },
];

describe("bundled skill env-path guidance", () => {
  // Some guidance cases reference upstream-only skills that are not bundled in
  // KaijiBot (e.g. openai-whisper-api); those stay skipped until the file exists.
  const bundledCases = CASES.filter((c) => fs.existsSync(path.join(REPO_ROOT, c.file)));
  const missingCases = CASES.filter((c) => !fs.existsSync(path.join(REPO_ROOT, c.file)));

  const expectGuidance = ({ file, required, forbidden }: GuidanceCase) => {
    const content = fs.readFileSync(path.join(REPO_ROOT, file), "utf8");
    for (const needle of required ?? []) {
      expect(content).toContain(needle);
    }
    for (const needle of forbidden ?? []) {
      expect(content).not.toContain(needle);
    }
  };

  it.each(bundledCases)("keeps $file aligned with KAIJIBOT env overrides", expectGuidance);

  it.skip.each(missingCases)(
    "keeps $file aligned with KAIJIBOT env overrides (skill not bundled)",
    expectGuidance,
  );
});
