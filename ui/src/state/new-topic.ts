import { startNewTopic } from "./chatStore.ts";
import type { AppStores } from "./stores.ts";

/**
 * What the page does once the gateway has started a new topic (`sessions.reset {reason:"new"}`,
 * which keeps the session key and gives it an empty transcript): the conversation's rows go and a
 * 「新话题」 divider stands at the top. The runs of the session that are over are forgotten too —
 * a run kept in memory put its block, and the reply its final stood in for, back under the
 * divider (found 2026-12-27: `/new` 「卡住显示」).
 */
export function newTopicStarted(
  stores: Pick<AppStores, "chat" | "bots">,
  sessionKey: string,
): void {
  stores.bots.getState().forgetRuns(sessionKey);
  stores.chat.setState(startNewTopic);
}
