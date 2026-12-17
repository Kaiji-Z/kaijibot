import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AssistantMessage } from "@earendil-works/pi-ai/compat";
import { describe, expect, it, vi } from "vitest";
import { withTempHome } from "../../../test/helpers/temp-home.js";
import { SessionManager } from "../../agent-engine/session-store.js";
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

// /export-session reads the transcript through the engine's session store: the
// export must carry exactly what the store reads back from the file.

const exportHtmlDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "export-html");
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
  it("exports a transcript with its entries, header and leaf", async () => {
    await withTempHome(async (home) => {
      const sessionFile = resolveSessionFilePath(SESSION_ID, undefined, { agentId: "main" });
      const transcript = SessionManager.open(sessionFile);
      transcript.appendMessage({ role: "user", content: "first", timestamp: 1 });
      transcript.appendMessage(assistantMessage("reply one"));
      transcript.appendMessage({ role: "user", content: "second", timestamp: 2 });
      transcript.appendMessage(assistantMessage("reply two"));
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
        header: transcript.getHeader(),
        entries: transcript.getEntries(),
        leafId: transcript.getLeafId(),
        systemPrompt: SYSTEM_PROMPT,
        tools: TOOLS,
      };
      const html = fs.readFileSync(path.join(workspaceDir, exportedFile ?? ""), "utf8");
      expect(html).toContain(Buffer.from(JSON.stringify(expectedData)).toString("base64"));
      // The exported file is self-contained: the app script and the vendored markdown and
      // highlight libraries are inlined byte for byte. The template's script placeholders sit in
      // a formatter's layout and the libraries contain `$&`/`$$`; a plain string replace gets
      // both wrong.
      const readAsset = (fileName: string) =>
        fs.readFileSync(path.join(exportHtmlDir, fileName), "utf8");
      expect(html).toContain(readAsset("template.js"));
      expect(html).toContain(readAsset(path.join("vendor", "marked.min.js")));
      expect(html).toContain(readAsset(path.join("vendor", "highlight.min.js")));
      expect(html).not.toContain("MARKED_JS");
      expect(html).not.toContain("HIGHLIGHT_JS");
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
