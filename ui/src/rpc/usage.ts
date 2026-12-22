// The bot page info panel's usage fetches (T2.7). Shapes pinned against the live gateway on
// 2026-12-20 (kit probe t27-usage-probe.mjs): sessions.usage answers
// {updatedAt, startDate, endDate, sessions: [{key, agentId, model, usage: {totalTokens,
// totalCost, input, output, cacheRead, cacheWrite, dailyBreakdown: [{date, tokens, cost}], …}}]}.

export type SessionDailyUsage = { date: string; tokens: number; cost: number };

export type SessionUsageInfo = {
  totalTokens?: number;
  totalCost?: number;
  /** The tail of the session's dailyBreakdown, at most `days` entries. */
  daily: SessionDailyUsage[];
};

type SessionsUsagePayload = {
  sessions?: Array<{
    key?: string;
    usage?: {
      totalTokens?: number;
      totalCost?: number;
      dailyBreakdown?: SessionDailyUsage[];
    };
  }>;
};

/** One session's tokens and cost; the daily tail is the last `days` entries (defaults to 7).
 * The server's default window (no dates) is used — an explicit startDate/endDate window made
 * today's entries drop out (live check 2026-12-20), so the totals cover the default window and
 * the daily rows show the last `days` days. */
export async function fetchSessionUsage(
  request: <T = unknown>(method: string, params?: unknown) => Promise<T>,
  options: { sessionKey: string; days?: number },
): Promise<SessionUsageInfo | null> {
  const days = options.days ?? 7;
  const payload = await request<SessionsUsagePayload>("sessions.usage", {
    key: options.sessionKey,
    limit: 5,
  });
  const row = payload.sessions?.find((entry) => entry.key === options.sessionKey);
  if (!row?.usage) {
    return null;
  }
  return {
    totalTokens: row.usage.totalTokens,
    totalCost: row.usage.totalCost,
    daily: (row.usage.dailyBreakdown ?? []).slice(-days),
  };
}
