// pi's own classes and functions, for the tests that hold the engine's ports
// against them for as long as pi is installed: src/agent-engine's
// session-store.test.ts, auth-storage-reference.test.ts,
// model-registry-reference.test.ts, settings-reference.test.ts and
// tools/pi-reference.test.ts, and src/agents/skills/compact-format.test.ts.
// Those tests take pi from here and nowhere else, so no directory outside the
// pi path names either loop-layer package, and they stay where they are —
// the engine's suite keeps running them in CI until the packages go. This
// module retires with the packages.

export {
  AuthStorage,
  FileAuthStorageBackend,
  ModelRegistry,
  SessionManager,
  SettingsManager,
  createEditTool,
  createReadTool,
  createWriteTool,
  formatSize,
  formatSkillsForPrompt,
  truncateHead,
  truncateLine,
  truncateTail,
} from "@earendil-works/pi-coding-agent";
