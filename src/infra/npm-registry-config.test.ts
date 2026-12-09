import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_NPM_REGISTRY,
  resolveNpmInstallRegistry,
  resolveNpmLookupTimeoutMs,
  resolveNpmRegistry,
} from "./npm-registry-config.js";

// Measured 2026-12-09 on the operator's other Windows computer: registry.npmjs.org answered npm
// in 2-4 s there, the version lookup gave it 3.5 s, and `kaijibot update` read "latest (unknown)".
describe("npm registry lookup settings", () => {
  it("gives the lookup ten seconds unless the caller names a timeout", () => {
    expect(resolveNpmLookupTimeoutMs()).toBe(10_000);
    expect(resolveNpmLookupTimeoutMs(1000)).toBe(1000);
    expect(resolveNpmLookupTimeoutMs(100)).toBe(250);
  });

  it("restores the 3.5 s lookup and the public registry under KAIJIBOT_UPDATE_LOOKUP_LEGACY", () => {
    const env = {
      KAIJIBOT_UPDATE_LOOKUP_LEGACY: "1",
      npm_config_registry: "https://registry.npmmirror.com/",
    };

    expect(resolveNpmLookupTimeoutMs(undefined, env)).toBe(3_500);
    expect(resolveNpmRegistry(env)).toBe("https://registry.npmjs.org");
  });

  it("asks the registry npm is configured with when the environment carries it", () => {
    expect(resolveNpmRegistry({ npm_config_registry: "https://registry.npmmirror.com/" })).toBe(
      "https://registry.npmmirror.com",
    );
    expect(resolveNpmRegistry({ NPM_CONFIG_REGISTRY: "https://npm.example.com" })).toBe(
      "https://npm.example.com",
    );
    expect(resolveNpmRegistry({})).toBe("https://registry.npmjs.org");
  });

  it("falls back to the public registry for anything that is not an http(s) address", () => {
    expect(resolveNpmRegistry({ npm_config_registry: "file:///tmp/registry" })).toBe(
      "https://registry.npmjs.org",
    );
    expect(resolveNpmRegistry({ npm_config_registry: "not a url" })).toBe(
      "https://registry.npmjs.org",
    );
    expect(resolveNpmRegistry({ npm_config_registry: "   " })).toBe("https://registry.npmjs.org");
  });
});

// npm installs from the registry its configuration names — a mirror, usually, where the public
// one is slow — and does not pass it down to the programs it starts. The lookup used to ask the
// public registry regardless.
describe("resolveNpmInstallRegistry", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
    );
  });

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), `kaijibot-npm-registry-${prefix}-`));
    tempDirs.push(dir);
    return dir;
  }

  async function writeNpmrc(dir: string, ...lines: string[]): Promise<void> {
    await fs.writeFile(path.join(dir, ".npmrc"), `${lines.join("\n")}\n`);
  }

  it("is the public registry when no npm configuration names another one", async () => {
    const home = await makeTempDir("home");
    const cwd = await makeTempDir("cwd");

    await expect(resolveNpmInstallRegistry({ cwd, env: {}, home })).resolves.toBe(
      DEFAULT_NPM_REGISTRY,
    );
  });

  it("reads the registry from the user's .npmrc, as `npm config set registry` writes it", async () => {
    const home = await makeTempDir("home");
    await writeNpmrc(
      home,
      "; created by npm for user-level config",
      "registry=https://registry.npmmirror.com/",
    );
    const cwd = await makeTempDir("cwd");

    await expect(resolveNpmInstallRegistry({ cwd, env: {}, home })).resolves.toBe(
      "https://registry.npmmirror.com",
    );
  });

  it("lets the .npmrc of the working directory win over the user's, and the environment over both", async () => {
    const home = await makeTempDir("home");
    await writeNpmrc(home, "registry=https://registry.npmmirror.com/");
    const cwd = await makeTempDir("cwd");
    await writeNpmrc(cwd, "registry=https://registry.company.example/");

    await expect(resolveNpmInstallRegistry({ cwd, env: {}, home })).resolves.toBe(
      "https://registry.company.example",
    );
    await expect(
      resolveNpmInstallRegistry({
        cwd,
        env: { npm_config_registry: "https://registry.npmjs.org/" },
        home,
      }),
    ).resolves.toBe(DEFAULT_NPM_REGISTRY);
  });

  it("reads the user's file where NPM_CONFIG_USERCONFIG says it is", async () => {
    const home = await makeTempDir("home");
    await writeNpmrc(home, "registry=https://registry.npmmirror.com/");
    const elsewhere = await makeTempDir("elsewhere");
    await writeNpmrc(elsewhere, "registry=https://registry.company.example/");
    const cwd = await makeTempDir("cwd");

    await expect(
      resolveNpmInstallRegistry({
        cwd,
        env: { NPM_CONFIG_USERCONFIG: path.join(elsewhere, ".npmrc") },
        home,
      }),
    ).resolves.toBe("https://registry.company.example");
  });

  it("ignores comments, scoped registries and credentials, and accepts the ways npm writes a value", async () => {
    const home = await makeTempDir("home");
    const cwd = await makeTempDir("cwd");
    await writeNpmrc(
      cwd,
      ";updated by `nrm use https://registry.npmmirror.com/`",
      "# registry=https://registry.npmjs.org/",
      "@company:registry=https://registry.company.example/",
      "//registry.company.example/:_authToken=secret-token",
      'fund = "false"',
      "  registry = 'https://registry.npmmirror.com'  ",
    );

    await expect(resolveNpmInstallRegistry({ cwd, env: {}, home })).resolves.toBe(
      "https://registry.npmmirror.com",
    );
  });

  it("takes the last assignment in a file, as npm does", async () => {
    const home = await makeTempDir("home");
    const cwd = await makeTempDir("cwd");
    await writeNpmrc(
      cwd,
      "registry=https://registry.npmjs.org/",
      "registry=https://registry.npmmirror.com/",
    );

    await expect(resolveNpmInstallRegistry({ cwd, env: {}, home })).resolves.toBe(
      "https://registry.npmmirror.com",
    );
  });

  it("passes over a value it cannot use and takes the next file that names a registry", async () => {
    const home = await makeTempDir("home");
    await writeNpmrc(home, "registry=https://registry.npmmirror.com/");
    const cwd = await makeTempDir("cwd");

    // An environment reference left for npm to expand, an empty value, and addresses that are
    // not http(s).
    const unusable = [
      ["registry=${NPM_REGISTRY}"],
      ["registry="],
      ["registry=file:///srv/registry"],
      ["registry = not a url"],
      ["registry=https://registry.npmjs.org/", "registry="],
    ];
    for (const lines of unusable) {
      await writeNpmrc(cwd, ...lines);
      await expect(resolveNpmInstallRegistry({ cwd, env: {}, home })).resolves.toBe(
        "https://registry.npmmirror.com",
      );
    }
  });

  it("keeps the public registry under KAIJIBOT_UPDATE_LOOKUP_LEGACY, whatever the files say", async () => {
    const home = await makeTempDir("home");
    await writeNpmrc(home, "registry=https://registry.npmmirror.com/");
    const cwd = await makeTempDir("cwd");

    await expect(
      resolveNpmInstallRegistry({ cwd, env: { KAIJIBOT_UPDATE_LOOKUP_LEGACY: "1" }, home }),
    ).resolves.toBe(DEFAULT_NPM_REGISTRY);
  });

  it("still reads the user's file when there is no working directory to read one from", async () => {
    const home = await makeTempDir("home");
    await writeNpmrc(home, "registry=https://registry.npmmirror.com/");

    await expect(resolveNpmInstallRegistry({ cwd: null, env: {}, home })).resolves.toBe(
      "https://registry.npmmirror.com",
    );
    await expect(
      resolveNpmInstallRegistry({
        cwd: path.join(home, "gone"),
        env: {},
        home,
      }),
    ).resolves.toBe("https://registry.npmmirror.com");
  });
});
