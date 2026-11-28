// Type augmentations of the pi loop-layer packages. They belong to the pi path
// (`src/agents/pi-embedded-runner/`, `agents.defaults.nativeLoop` off) and
// leave with it; `src/agent-engine/type-compat.ts` proves the engine's own
// types against the same packages.
import "@earendil-works/pi-agent-core";
import "@earendil-works/pi-coding-agent";

declare module "@earendil-works/pi-agent-core" {
  // KaijiBot persists compaction markers alongside normal agent history.
  interface CustomAgentMessages {
    compactionSummary: {
      role: "compactionSummary";
      summary: string;
      tokensBefore: number;
      timestamp: number | string;
      tokensAfter?: number;
      firstKeptEntryId?: string;
      details?: unknown;
    };
  }
}

declare module "@earendil-works/pi-coding-agent" {
  interface Skill {
    // KaijiBot relies on the source identifier returned by pi skill loaders.
    source: string;
  }
}
