import fs from "node:fs";
import path from "node:path";
import { writeTextAtomic } from "../infra/json-files.js";
import { buildSecretRefCredentialMatrix } from "./credential-matrix.js";

const MATRIX_DOC_PATH = path.join(
  "docs",
  "reference",
  "secretref-user-supplied-credentials-matrix.json",
);
const SURFACE_DOC_PATH = path.join("docs", "reference", "secretref-credential-surface.md");

const SUPPORTED_LIST_START = '[//]: # "secretref-supported-list-start"';
const SUPPORTED_LIST_END = '[//]: # "secretref-supported-list-end"';
const UNSUPPORTED_LIST_START = '[//]: # "secretref-unsupported-list-start"';
const UNSUPPORTED_LIST_END = '[//]: # "secretref-unsupported-list-end"';

function serializeMatrixDocument(): string {
  return `${JSON.stringify(buildSecretRefCredentialMatrix(), null, 2)}\n`;
}

function renderSurfaceListBlocks(matrix: ReturnType<typeof buildSecretRefCredentialMatrix>): {
  supported: string;
  unsupported: string;
} {
  const kaijibotTargets = matrix.entries.filter((entry) => entry.configFile === "kaijibot.json");
  const authProfileTargets = matrix.entries.filter(
    (entry) => entry.configFile === "auth-profiles.json",
  );

  const supportedLines = kaijibotTargets.map((entry) => `- \`${entry.path}\``);
  if (authProfileTargets.length > 0) {
    supportedLines.push("");
    supportedLines.push(
      "### `auth-profiles.json` targets (`secrets configure` + `secrets apply` + `secrets audit`)",
    );
    supportedLines.push("");
    for (const entry of authProfileTargets) {
      const authType = entry.when?.type ?? "api_key";
      supportedLines.push(
        `- \`${entry.refPath}\` (\`type: "${authType}"\`; unsupported when \`auth.profiles.<id>.mode = "oauth"\`)`,
      );
    }
  }

  return {
    supported: supportedLines.join("\n"),
    unsupported: matrix.excludedMutableOrRuntimeManaged
      .map((pattern) => `- \`${pattern}\``)
      .join("\n"),
  };
}

function replaceMarkedList(
  markdown: string,
  startMarker: string,
  endMarker: string,
  list: string,
): string {
  const startIndex = markdown.indexOf(startMarker);
  const endIndex = markdown.indexOf(endMarker);
  if (startIndex < 0 || endIndex <= startIndex + startMarker.length) {
    throw new Error(
      `SecretRef credential surface doc is missing the ${JSON.stringify(startMarker)} marked list`,
    );
  }
  return `${markdown.slice(0, startIndex + startMarker.length)}\n\n${list}\n\n${markdown.slice(endIndex)}`;
}

function renderSurfaceMarkdown(repoRoot: string): string {
  const surfacePath = path.join(repoRoot, SURFACE_DOC_PATH);
  const current = fs.readFileSync(surfacePath, "utf8");
  const blocks = renderSurfaceListBlocks(buildSecretRefCredentialMatrix());
  return replaceMarkedList(
    replaceMarkedList(current, SUPPORTED_LIST_START, SUPPORTED_LIST_END, blocks.supported),
    UNSUPPORTED_LIST_START,
    UNSUPPORTED_LIST_END,
    blocks.unsupported,
  );
}

export async function writeSecretRefCredentialMatrixBaseline(params: {
  repoRoot: string;
  check: boolean;
}): Promise<{
  changed: boolean;
  jsonPath: string;
  surfacePath: string;
}> {
  const jsonPath = path.join(params.repoRoot, MATRIX_DOC_PATH);
  const surfacePath = path.join(params.repoRoot, SURFACE_DOC_PATH);
  const expectedJson = serializeMatrixDocument();
  const expectedSurface = renderSurfaceMarkdown(params.repoRoot);

  const currentJson = fs.readFileSync(jsonPath, "utf8");
  const currentSurface = fs.readFileSync(surfacePath, "utf8");
  const changed = currentJson !== expectedJson || currentSurface !== expectedSurface;

  if (!params.check && changed) {
    await writeTextAtomic(jsonPath, expectedJson);
    await writeTextAtomic(surfacePath, expectedSurface);
  }

  return { changed, jsonPath, surfacePath };
}
