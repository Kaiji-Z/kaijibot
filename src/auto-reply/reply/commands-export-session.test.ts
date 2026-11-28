import fs from "node:fs";
import path from "node:path";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { SessionManager as PiSessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withTempHome } from "../../../test/helpers/temp-home.js";
import type { KaijiBotConfig } from "../../config/config.js";
import {
  resolveDefaultSessionStorePath,
  resolveSessionFilePath,
} from "../../config/sessions/paths.js";
import type { SessionEntry } from "../../config/sessions/types.js";
import { buildExportSessionReply } from "./commands-export-session.js";
import { buildCommandTestParams } from "./commands.test-harness.js";

vi.mock("./commands-system-prompt.js", () => ({
  resolveCommandsSystemPromptBundle: async () => ({
    systemPrompt: "PARITY-SYSTEM-PROMPT",
    tools: [{ name: "read", description: "Reads a file.", parameters: { type: "object" } }],
  }),
}));

// The vendored marked/highlight bundles are copied into the source tree only at
// build time. The export only embeds them, so a placeholder keeps the test hermetic.
const VENDOR_DIR = `${path.sep}export-html${path.sep}vendor${path.sep}`;
const readFileSync = fs.readFileSync;
let restoreVendorSpy: (() => void) | undefined;

beforeEach(() => {
  const vendorSpy = vi
    .spyOn(fs, "readFileSync")
    .mockImplementation(((filePath, ...rest) =>
      String(filePath).includes(VENDOR_DIR)
        ? "/* vendored library, replaced by the test */"
        : (readFileSync as (...args: unknown[]) => unknown)(
            filePath,
            ...rest,
          )) as typeof fs.readFileSync);
  restoreVendorSpy = () => vendorSpy.mockRestore();
});

afterEach(() => {
  restoreVendorSpy?.();
  restoreVendorSpy = undefined;
});

// /export-session reads the transcript through the engine's session store. pi's
// SessionManager writes the file here, so the export must carry exactly what
// pi reads back from it.

const SESSION_ID = "export-session";
const SESSION_KEY = "agent:main:main";
const SYSTEM_PROMPT = "PARITY-SYSTEM-PROMPT";
const TOOLS = [{ name: "read", description: "Reads a file.", parameters: { type: "object" } }];

const assistantMessage = (text: string): AssistantMessage => ({
  role: "assistant",
  content: [{ type: "text", text }],
  provider: "test-provider",
  api: "openai-completions",
  model: "test-model",
  stopReason: "stop",
  usage: {
    input: 1,
    output: 1,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 2,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  timestamp: 1,
});

const cfg = { commands: { text: true } } as KaijiBotConfig;

describe("buildExportSessionReply", () => {
  it("exports a transcript pi wrote with the entries, header and leaf pi reads", async () => {
    await withTempHome(async (home) => {
      const sessionFile = resolveSessionFilePath(SESSION_ID, undefined, { agentId: "main" });
      const pi = PiSessionManager.open(sessionFile);
      pi.appendMessage({ role: "user", content: "first", timestamp: 1 });
      pi.appendMessage(assistantMessage("reply one"));
      pi.appendMessage({ role: "user", content: "second", timestamp: 2 });
      pi.appendMessage(assistantMessage("reply two"));
      const storePath = resolveDefaultSessionStorePath("main");
      fs.writeFileSync(
        storePath,
        JSON.stringify({ [SESSION_KEY]: { sessionId: SESSION_ID, updatedAt: 1 } }),
        "utf8",
      );
      const workspaceDir = path.join(home, "workspace");
      fs.mkdirSync(workspaceDir, { recursive: true });
      const params = buildCommandTestParams("/export-session", cfg, undefined, {
        workspaceDir,
      });

      const reply = await buildExportSessionReply({
        ...params,
        agentId: "main",
        sessionEntry: { sessionId: SESSION_ID, updatedAt: 1 } as SessionEntry,
      });

      const [exportedFile] = fs.readdirSync(workspaceDir);
      expect(exportedFile).toMatch(/^kaijibot-session-export-s-/u);
      expect(reply.text).toBe(
        [
          "✅ Session exported!",
          "",
          `📄 File: ${exportedFile}`,
          "📊 Entries: 4",
          `👾 System prompt: ${SYSTEM_PROMPT.length.toLocaleString()} chars`,
          "🔧 Tools: 1",
        ].join("\n"),
      );
      const expectedData = {
        header: pi.getHeader(),
        entries: pi.getEntries(),
        leafId: pi.getLeafId(),
        systemPrompt: SYSTEM_PROMPT,
        tools: TOOLS,
      };
      const html = fs.readFileSync(path.join(workspaceDir, exportedFile ?? ""), "utf8");
      expect(html).toContain(Buffer.from(JSON.stringify(expectedData)).toString("base64"));
    });
  });

  it("reports a missing session instead of throwing", async () => {
    await withTempHome(async () => {
      const params = buildCommandTestParams("/export-session", cfg);

      const reply = await buildExportSessionReply({
        ...params,
        agentId: "main",
        sessionEntry: { sessionId: "missing-session", updatedAt: 1 } as SessionEntry,
      });

      expect(reply.text).toBe(`❌ Session not found: ${SESSION_KEY}`);
    });
  });
});
