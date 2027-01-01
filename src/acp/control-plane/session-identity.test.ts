import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { clearAllBootstrapSnapshots } from "../../agents/bootstrap-cache.js";
import { resolveBootstrapContextForRun } from "../../agents/bootstrap-files.js";
import { buildAgentSystemPrompt } from "../../agents/system-prompt.js";
import type { KaijiBotConfig } from "../../config/config.js";
import { buildAcpSessionIdentityPrompt } from "./session-identity.js";

/**
 * A session on a vendor's agent is told who it is when it starts: the identity and the
 * long-term memory the embedded loop's system prompt carries — the same workspace files, in
 * the same order, in the same words — whatever agent answers the conversation.
 */

/**
 * The project-context layer of a prompt: from its marker on a line of its own to whatever
 * section follows it. (The ranking of the layers names the marker in a sentence; that mention
 * is not it.)
 */
function projectContextLayer(prompt: string): string {
  const withLead = `\n${prompt}`;
  const marker = /\n--- context-layer: project-doc ---\n/.exec(withLead);
  expect(marker, "the prompt carries the project-context layer").not.toBeNull();
  const rest = withLead.slice(marker!.index + 1);
  const end = /\n(?:## Silent Replies|<!-- KAIJIBOT_CACHE_BOUNDARY|# Dynamic Project Context)/.exec(
    rest,
  );
  return (end ? rest.slice(0, end.index) : rest).trimEnd();
}

const homes: string[] = [];

async function workspaceWith(files: Record<string, string>): Promise<string> {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "kaijibot-acp-identity-"));
  homes.push(home);
  const workspaceDir = path.join(home, "workspace");
  await fs.mkdir(workspaceDir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    await fs.writeFile(path.join(workspaceDir, name), content, "utf-8");
  }
  return workspaceDir;
}

function cfgFor(workspaceDir: string): KaijiBotConfig {
  return {
    agents: { defaults: { workspace: workspaceDir } },
  } as unknown as KaijiBotConfig;
}

afterEach(async () => {
  clearAllBootstrapSnapshots();
  for (const home of homes.splice(0)) {
    await fs.rm(home, { recursive: true, force: true });
  }
});

describe("the identity a session on a vendor's agent starts with", () => {
  it("is the identity and the long-term memory the embedded loop's prompt carries — the same files, the same words", async () => {
    const workspaceDir = await workspaceWith({
      "AGENTS.md": "# Workspace Rules\n用中文回答。",
      "SOUL.md": "你是 Kaiji，说话简短。",
      "MEMORY.md": "## ⚡ Core Memory\n用户的女儿叫小雨。",
    });
    const cfg = cfgFor(workspaceDir);
    const sessionKey = "agent:main:main";

    // The embedded loop's prompt for the same conversation at this moment.
    const { contextFiles } = await resolveBootstrapContextForRun({
      workspaceDir,
      config: cfg,
      sessionKey,
      agentId: "main",
    });
    const embedded = buildAgentSystemPrompt({
      workspaceDir,
      contextFiles,
      toolNames: [],
      runtimeInfo: { provider: "zai", model: "glm-5.4" },
    });
    // The vendor's agent's session, told who it is.
    const identity = await buildAcpSessionIdentityPrompt({
      cfg,
      agentId: "main",
      workspaceDir,
    });

    expect(projectContextLayer(identity)).toBe(projectContextLayer(embedded));
    expect(identity).toContain("用中文回答。");
    expect(identity).toContain("你是 Kaiji，说话简短。");
    expect(identity).toContain("用户的女儿叫小雨。");
  });

  it("opens with the identity line and the ranking of the layers, and carries the constitution", async () => {
    const workspaceDir = await workspaceWith({ "SOUL.md": "温和。" });
    const identity = await buildAcpSessionIdentityPrompt({
      cfg: cfgFor(workspaceDir),
      agentId: "main",
      workspaceDir,
    });

    expect(identity.startsWith("You are a personal assistant operating inside KaijiBot.")).toBe(
      true,
    );
    expect(identity).toContain("## Context Layer Priority");
    expect(identity).toContain("## Safety");
    expect(identity.indexOf("## Safety")).toBeLessThan(
      identity.indexOf("--- context-layer: project-doc ---"),
    );
  });

  it("leaves out what is the embedded loop's own — its tools, its skills, its CLI, its runtime", async () => {
    const workspaceDir = await workspaceWith({ "AGENTS.md": "规则。" });
    const identity = await buildAcpSessionIdentityPrompt({
      cfg: cfgFor(workspaceDir),
      agentId: "main",
      workspaceDir,
    });

    for (const section of [
      "## Tooling",
      "## Skills (mandatory)",
      "## KaijiBot CLI Quick Reference",
      "## Silent Replies",
      "## Heartbeats",
      "## Runtime",
      "## Workspace Files (injected)",
    ]) {
      expect(identity, section).not.toContain(section);
    }
  });

  it("is read again for every new session: a file changed in between is the new one", async () => {
    const workspaceDir = await workspaceWith({ "SOUL.md": "第一版。" });
    const cfg = cfgFor(workspaceDir);
    const first = await buildAcpSessionIdentityPrompt({
      cfg,
      agentId: "main",
      workspaceDir,
    });

    await fs.writeFile(path.join(workspaceDir, "SOUL.md"), "第二版。", "utf-8");
    const second = await buildAcpSessionIdentityPrompt({
      cfg,
      agentId: "main",
      workspaceDir,
    });

    expect(first).toContain("第一版。");
    expect(second).toContain("第二版。");
    expect(second).not.toContain("第一版。");
  });
});
