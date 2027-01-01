import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KaijiBotConfig } from "../../../config/config.js";
import { resolveAcpInstallCommandHint } from "./install-hints.js";

vi.mock("../../../plugins/bundled-plugin-metadata.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../plugins/bundled-plugin-metadata.js")>()),
  // This fork does not carry the acpx extension. Resolve the workspace-local path as if it
  // did; each test decides whether that path exists.
  resolveBundledPluginWorkspaceSourcePath: ({ rootDir }: { rootDir: string }) =>
    path.join(rootDir, "extensions", "acpx"),
}));

function withAcpConfig(acp: KaijiBotConfig["acp"]): KaijiBotConfig {
  return { acp } as KaijiBotConfig;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ACP install hints", () => {
  it("prefers explicit runtime install command", () => {
    const cfg = withAcpConfig({
      runtime: { installCommand: "pnpm kaijibot plugins install acpx" },
    });
    expect(resolveAcpInstallCommandHint(cfg)).toBe("pnpm kaijibot plugins install acpx");
  });

  it("uses local acpx extension path when present", () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "kaijibot-acpx-workspace-"));
    try {
      const localPath = path.join(workspace, "extensions", "acpx");
      fs.mkdirSync(localPath, { recursive: true });
      vi.spyOn(process, "cwd").mockReturnValue(workspace);

      const cfg = withAcpConfig({ backend: "acpx" });
      expect(resolveAcpInstallCommandHint(cfg)).toBe(`kaijibot plugins install ${localPath}`);
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("falls back to scoped install hint for acpx when local extension is absent", () => {
    vi.spyOn(process, "cwd").mockReturnValue(path.join(process.cwd(), "missing-workspace"));

    const cfg = withAcpConfig({ backend: "acpx" });
    expect(resolveAcpInstallCommandHint(cfg)).toBe("kaijibot plugins install acpx");
  });

  it("names no plugin when no backend is configured", () => {
    const hint = resolveAcpInstallCommandHint(withAcpConfig({ enabled: true }));
    expect(hint).not.toMatch(/acpx/i);
    expect(hint).toMatch(/\/acp doctor/);
  });

  it("returns generic plugin hint for non-acpx backend", () => {
    const cfg = withAcpConfig({ backend: "custom-backend" });
    expect(resolveAcpInstallCommandHint(cfg)).toContain('ACP backend "custom-backend"');
  });
});
