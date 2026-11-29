// pi's own classes, for the engine's tests that hold its ports against them
// (src/agent-engine/session-store.test.ts) for as long as pi is installed.
// The engine's tests take pi from here and nowhere else, so the engine's
// directory names neither loop-layer package. This module retires with the
// packages.

export { SessionManager as PiSessionManager } from "@earendil-works/pi-coding-agent";
