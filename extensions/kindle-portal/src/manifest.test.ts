import fs from "node:fs";
import { describe, expect, it } from "vitest";

type KindlePortalPackageManifest = {
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  kaijibot?: {
    bundle?: {
      stageRuntimeDependencies?: boolean;
    };
  };
};

/** `major.minor` of the first version a range names: "^0.35.5" -> "0.35". */
function minorLine(spec: string | undefined): string | null {
  const match = /(\d+)\.(\d+)\.\d+/.exec(spec ?? "");
  return match?.[1] && match?.[2] ? `${match[1]}.${match[2]}` : null;
}

function readManifest(): KindlePortalPackageManifest {
  return JSON.parse(
    fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as KindlePortalPackageManifest;
}

describe("kindle-portal package manifest", () => {
  it("opts into staging bundled runtime dependencies", () => {
    const packageJson = readManifest();

    expect(packageJson.dependencies?.sharp).toBeDefined();
    expect(packageJson.kaijibot?.bundle?.stageRuntimeDependencies).toBe(true);
  });

  // The staged runtime deps of this extension are what the published package carries for
  // every platform, and the build stages sharp's native binaries for linux-x64 only. In a
  // standard install the staged sharp elsewhere still works: it loads the native binary of the
  // package's own `sharp`, found by walking up (measured on Windows). Where no native binary
  // exists on the machine at all (Termux) it needs sharp's WebAssembly fallback, which an
  // install brings only when something declares it: sharp 0.34 listed `@img/sharp-wasm32` as an
  // optional dependency restricted to `cpu: wasm32` (never installed on a real platform), and
  // 0.35 does not list it at all (sharp's install docs: `npm install sharp
  // @img/sharp-wasm32`). Left to npm, the staged tree got it only by accident: the npm of
  // Node 22 kept it as a leftover of a skipped FreeBSD package, the npm of Node 24, which the
  // release workflow publishes with, did not (v2026.12.7: present in the GitHub tarball, absent
  // from the npm one).
  //
  // It must be a plain dependency. An optional one that npm fails to fetch is skipped without a
  // word, and the build would ship a tree without it again; as a plain one the staging install
  // fails instead.
  it("declares sharp's WebAssembly fallback as a plain dependency on sharp's release line", () => {
    const packageJson = readManifest();
    const sharpSpec = packageJson.dependencies?.sharp;
    const fallbackSpec = packageJson.dependencies?.["@img/sharp-wasm32"];

    expect(fallbackSpec).toBeDefined();
    expect(minorLine(fallbackSpec)).toBe(minorLine(sharpSpec));
    expect(packageJson.optionalDependencies?.["@img/sharp-wasm32"]).toBeUndefined();
  });
});
