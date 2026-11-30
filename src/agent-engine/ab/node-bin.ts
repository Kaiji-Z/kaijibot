/**
 * The gateway and the code-task tests are Node programs. When the driver runs
 * under bun, `process.execPath` is bun, so the Node binary is resolved from
 * PATH instead.
 */
export function nodeBinary(): string {
  return typeof process.versions.bun === "string" ? "node" : process.execPath;
}
