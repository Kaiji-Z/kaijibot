import { SessionManager } from "@earendil-works/pi-coding-agent";
import type { GuardedSessionManager } from "../session-tool-result-guard-wrapper.js";

/**
 * pi's extensions and its agent session run only on pi's own store class. The
 * native engine never reaches those callers; this fails loudly if it ever does.
 */
export function asPiSessionStore(store: GuardedSessionManager): SessionManager {
  if (!(store instanceof SessionManager)) {
    throw new Error("The pi engine requires pi's SessionManager as its session store.");
  }
  return store;
}
