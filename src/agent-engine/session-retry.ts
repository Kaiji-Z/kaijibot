/**
 * Which model failures the session retries, how often and how long it waits.
 * The waiting and the continuation itself run in `EngineSession`.
 *
 * Ported from pi-coding-agent 0.79.4 (`dist/core/agent-session.js`, MIT
 * License, Copyright Mario Zechner, https://github.com/earendil-works/pi).
 */

import { isContextOverflow } from "@earendil-works/pi-ai/compat";
import type { AssistantMessage } from "@earendil-works/pi-ai/compat";

export interface RetrySettings {
  enabled: boolean;
  maxRetries: number;
  baseDelayMs: number;
}

/** Retry a transient model failure three times, waiting 2s, 4s, 8s. */
export const DEFAULT_RETRY_SETTINGS: RetrySettings = {
  enabled: true,
  maxRetries: 3,
  baseDelayMs: 2000,
};

const NON_RETRYABLE_PROVIDER_LIMIT_PATTERN =
  /GoUsageLimitError|FreeUsageLimitError|Monthly usage limit reached|available balance|insufficient_quota|out of budget|quota exceeded|billing/iu;

/**
 * Retryable failures: overloaded, rate limit, server errors, network and
 * connection errors, WebSocket closes, fetch failures, premature stream ends,
 * timeouts. Context overflow is not one (compaction handles it).
 */
const RETRYABLE_ERROR_PATTERN =
  /overloaded|provider.?returned.?error|rate.?limit|too many requests|429|500|502|503|504|service.?unavailable|server.?error|internal.?error|network.?error|connection.?error|connection.?refused|connection.?lost|websocket.?closed|websocket.?error|other side closed|fetch failed|upstream.?connect|reset before headers|socket hang up|ended without|stream ended before message_stop|http2 request did not get a response|timed? out|timeout|terminated|retry delay/iu;

/** Whether an error reply is worth requesting again. */
export function isRetryableError(message: AssistantMessage, contextWindow: number): boolean {
  if (message.stopReason !== "error" || !message.errorMessage) {
    return false;
  }
  if (isContextOverflow(message, contextWindow)) {
    return false;
  }
  const error = message.errorMessage;
  if (NON_RETRYABLE_PROVIDER_LIMIT_PATTERN.test(error)) {
    return false;
  }
  return RETRYABLE_ERROR_PATTERN.test(error);
}
