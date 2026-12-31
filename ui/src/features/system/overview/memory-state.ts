import type { MemoryDoctorStatus } from "../../../rpc/system-data.ts";

// What the memory row of 系统 › 概览 says (2027-01-01, the 系统 page review). The gateway's
// embedding error is written for the log: `No API key found for provider "openai". Auth store:
// … (agentDir: …). Configure auth for this agent (kaijibot agents add`. On a fresh install that
// stood in the overview as a right-aligned block of English down a phone's narrow column. The
// row now names the one case a person can act on — nothing is configured yet — and keeps only
// the first line of any other failure.

export type MemoryState =
  | { kind: "ok"; provider: string }
  | { kind: "unconfigured" }
  | { kind: "failed"; reason: string }
  | { kind: "unknown" };

/** The provider auth layer's wording when no key is set (seen live 2026-12-31). */
const NO_KEY_PATTERN = /No API key found/i;

/** The first line of an error, every path folded to `…`, cut to 120 characters. */
export function memoryFailureReason(error: string): string {
  return (
    error
      .split("\n")[0]
      ?.replace(/\/[\w.-]+(?:\/[\w.-]+)+/g, "…")
      .slice(0, 120) ?? ""
  );
}

export function memoryStateOf(memory: MemoryDoctorStatus | null): MemoryState {
  if (!memory) {
    return { kind: "unknown" };
  }
  if (memory.embeddingOk) {
    return { kind: "ok", provider: memory.provider ?? "—" };
  }
  const error = memory.embeddingError ?? "";
  if (NO_KEY_PATTERN.test(error)) {
    return { kind: "unconfigured" };
  }
  return { kind: "failed", reason: memoryFailureReason(error) };
}
