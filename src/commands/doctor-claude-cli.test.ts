import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  noteClaudeCliHealth,
  resolveClaudeCliProjectDirForWorkspace,
} from "./doctor-claude-cli.js";

async function withTempHome<T>(
  run: (params: { homeDir: string; workspaceDir: string }) => Promise<T> | T,
): Promise<T> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kaijibot-doctor-claude-cli-"));
  const homeDir = path.join(root, "home");
  const workspaceDir = path.join(root, "workspace");
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });
  try {
    return await run({ homeDir, workspaceDir });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

describe("resolveClaudeCliProjectDirForWorkspace", () => {
  it("matches Claude's sanitized workspace project dir shape", () => {
    expect(
      resolveClaudeCliProjectDirForWorkspace({
        workspaceDir: "/Users/vincentkoc/GIT/_Perso/kaijibot/.kaijibot/workspace",
        homeDir: "/Users/vincentkoc",
      }),
    ).toBe(
      "/Users/vincentkoc/.claude/projects/-Users-vincentkoc-GIT--Perso-kaijibot--kaijibot-workspace",
    );
  });
});

// The note is about the CLI backend — the binary and the two directories. How the CLI is signed
// in is its own business: since 2027-01-02 nothing reads its credentials, so the note has no
// "headless auth" line and names no auth profile.
describe("noteClaudeCliHealth", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("stays quiet when the Claude CLI backend is not configured", () => {
    const noteFn = vi.fn();
    noteClaudeCliHealth({}, { noteFn });
    expect(noteFn).not.toHaveBeenCalled();
  });

  it("reports the binary, the sign-in rule and the two directories of a healthy setup", async () => {
    await withTempHome(({ homeDir, workspaceDir }) => {
      const projectDir = resolveClaudeCliProjectDirForWorkspace({ workspaceDir, homeDir });
      fs.mkdirSync(projectDir, { recursive: true });

      const noteFn = vi.fn();
      noteClaudeCliHealth(
        {
          agents: {
            defaults: {
              model: { primary: "claude-cli/claude-sonnet-4-6" },
            },
          },
        },
        {
          homeDir,
          workspaceDir,
          noteFn,
          resolveCommandPath: () => "/opt/homebrew/bin/claude",
        },
      );

      expect(noteFn).toHaveBeenCalledTimes(1);
      expect(noteFn.mock.calls[0]?.[1]).toBe("Claude CLI");
      const body = String(noteFn.mock.calls[0]?.[0]);
      expect(body).toContain("Binary: /opt/homebrew/bin/claude.");
      expect(body).toContain("claude auth login");
      expect(body).toContain("Workspace:");
      expect(body).toContain("(writable).");
      expect(body).toContain("Claude project dir:");
      expect(body).toContain("(present).");
      expect(body).not.toContain("Headless");
      expect(body).not.toContain("auth profile");
      expect(body).not.toContain("--method cli");
    });
  });

  it("names the way on when the binary is missing and the project dir is not there yet", async () => {
    await withTempHome(({ homeDir, workspaceDir }) => {
      const noteFn = vi.fn();
      noteClaudeCliHealth(
        {
          agents: {
            defaults: {
              cliBackends: { "claude-cli": { command: "claude" } },
            },
          },
        },
        {
          homeDir,
          workspaceDir,
          noteFn,
          resolveCommandPath: () => undefined,
        },
      );

      const body = String(noteFn.mock.calls[0]?.[0]);
      expect(body).toContain('Binary: command "claude" was not found on PATH.');
      expect(body).toContain("agents.defaults.cliBackends.claude-cli.command");
      expect(body).toContain(
        "not created yet; it appears after the first Claude CLI turn in this workspace",
      );
    });
  });
});
