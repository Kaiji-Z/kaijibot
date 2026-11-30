import { promises as fs } from "node:fs";
import path from "node:path";
import ts from "typescript";

/**
 * What the repo still takes from the pi loop-layer packages that the in-house
 * agent loop (`src/agent-engine/`) replaced: nothing since pi's loop was
 * removed, and `scripts/check-loop-layer-usage.mjs` keeps it so. Pure analysis
 * plus a file walker.
 */

/** Both packages, including their subpaths. */
const LOOP_LAYER_SPECIFIER = /^@earendil-works\/pi-(?:coding-agent|agent-core)(?:\/.*)?$/u;
/** Source roots; built output (`dist/`) is not source and is skipped. */
const SCAN_ROOTS = ["src", "extensions", "packages", "ui", "test", "scripts"];
const SOURCE_FILE = /\.(?:ts|tsx|mts|mjs)$/u;
const SKIP_DIRS = new Set(["node_modules", "dist", ".git"]);
/** Test files and the helpers only tests import (`a.test.ts`, `a.test-helpers.ts`, …). */
const TEST_FILE = /\.test\.tsx?$|\.(?:test|e2e)-[a-z-]+\.tsx?$|\/test-helpers\/|\/__tests__\//u;
const MOCK_PATTERN = /vi\.mock\(\s*["']@earendil-works\/pi-(?:coding-agent|agent-core)/u;

const byText = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

function textOf(node) {
  return node && ts.isStringLiteralLike(node) ? node.text : null;
}

function isModuleLoadCall(node) {
  if (node.arguments.length !== 1) {
    return false;
  }
  if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
    return true;
  }
  return ts.isIdentifier(node.expression) && node.expression.text === "require";
}

/** True when `import … from` loads nothing at runtime. */
function importLoadsNothing(declaration) {
  const clause = declaration.importClause;
  // A bare `import "module"` loads the module.
  if (!clause) {
    return false;
  }
  if (clause.isTypeOnly) {
    return true;
  }
  // A default import is a value.
  if (clause.name) {
    return false;
  }
  const bindings = clause.namedBindings;
  if (!bindings) {
    return true;
  }
  if (ts.isNamespaceImport(bindings)) {
    return false;
  }
  return bindings.elements.length > 0 && bindings.elements.every((item) => item.isTypeOnly);
}

/** True when `export … from` re-exports nothing at runtime. */
function exportLoadsNothing(declaration) {
  if (declaration.isTypeOnly) {
    return true;
  }
  if (!declaration.exportClause || ts.isNamespaceExport(declaration.exportClause)) {
    return false;
  }
  const elements = declaration.exportClause.elements;
  return elements.length > 0 && elements.every((item) => item.isTypeOnly);
}

/** Every import of a loop-layer package in one source file. */
function findLoopLayerImports(sourceFile) {
  const imports = [];
  const record = (specifier, node, typeOnly) => {
    if (specifier !== null && LOOP_LAYER_SPECIFIER.test(specifier)) {
      const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      imports.push({ specifier, line: line + 1, typeOnly });
    }
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node)) {
      record(textOf(node.moduleSpecifier), node, importLoadsNothing(node));
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      record(textOf(node.moduleSpecifier), node, exportLoadsNothing(node));
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      record(textOf(node.moduleReference.expression), node, node.isTypeOnly);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      record(textOf(node.argument.literal), node, true);
    } else if (ts.isCallExpression(node) && isModuleLoadCall(node)) {
      record(textOf(node.arguments[0]), node, false);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return imports;
}

/** One source file's dependencies on the loop-layer packages. */
export function analyzeSource(content, fileName) {
  const scriptKind = /\.(?:mjs|cjs|js)$/u.test(fileName) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(
    fileName,
    content,
    ts.ScriptTarget.Latest,
    true,
    scriptKind,
  );
  const imports = findLoopLayerImports(sourceFile);
  return {
    imports,
    valueImport: imports.some((entry) => !entry.typeOnly),
    mocksLoopLayer: MOCK_PATTERN.test(content),
  };
}

async function collectSourceFiles(dir, out) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) {
        await collectSourceFiles(path.join(dir, entry.name), out);
      }
    } else if (SOURCE_FILE.test(entry.name)) {
      out.push(path.join(dir, entry.name));
    }
  }
}

/** Every scanned source file with its analysis, paths relative to the repo root. */
export async function collectUsage(repoRoot) {
  const files = [];
  for (const root of SCAN_ROOTS) {
    await collectSourceFiles(path.join(repoRoot, root), files);
  }
  const entries = [];
  for (const file of files.toSorted(byText)) {
    const content = await fs.readFile(file, "utf8");
    entries.push({
      file: path.relative(repoRoot, file).split(path.sep).join("/"),
      ...analyzeSource(content, file),
    });
  }
  return entries;
}

/**
 * The two gates, each as the list of files it counts. Both have been at 0
 * since pi's loop was removed (2026-11-30), and no file is exempt:
 * - `importingFiles`: any file with any import of either package, type-only
 *   or at runtime.
 * - `mockingTestFiles`: tests that `vi.mock` either package.
 */
export function summarizeUsage(entries) {
  const files = {
    importingFiles: [],
    mockingTestFiles: [],
  };
  for (const entry of entries) {
    const { file } = entry;
    if (entry.imports.length > 0) {
      files.importingFiles.push(file);
    }
    if (TEST_FILE.test(file) && entry.mocksLoopLayer) {
      files.mockingTestFiles.push(file);
    }
  }
  const sorted = Object.fromEntries(
    Object.entries(files).map(([name, list]) => [name, list.toSorted(byText)]),
  );
  const counters = Object.fromEntries(
    Object.entries(sorted).map(([name, list]) => [name, list.length]),
  );
  return { counters, files: sorted };
}
