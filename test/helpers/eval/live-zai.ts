/**
 * One completion from the z.ai coding endpoint for the live suites, with the retries a shared
 * limit needs.
 *
 * The endpoint answers a burst with HTTP 429 — `{"error":{"code":"1302","message":"Rate limit
 * reached for requests"}}` — in a quarter of a second: two of eight parallel calls on
 * 2026-12-29, none of eight back-to-back ones. A live suite fires its calls back to back and
 * next to whatever else the account is running, so one of them can come back limited. Each
 * suite used to make this call on its own and throw the message as it was, and what happened
 * next was worse than the error: the skill draft generator stood its rule-based draft in
 * without a trace, and the judge scored that draft (0.45) as if the model had written it.
 *
 * So: a limited, failing or empty answer is tried again, a little later each time; an answer
 * that says the request itself is wrong (another 4xx) is not — retrying an unauthorized or
 * malformed request only waits longer for the same refusal.
 */

export const LIVE_ZAI_URL = "https://api.z.ai/api/coding/paas/v4/chat/completions";
export const LIVE_ZAI_MODEL = "glm-5.3-flash";

/** How long to wait before each retry; the list's length is how many retries there are. */
export const RETRY_DELAYS_MS: readonly number[] = [2_000, 4_000, 8_000];

export type LiveZaiOptions = {
  temperature: number;
  /** The cap on the answer; with `thinking` on, the reasoning is not counted against it. */
  maxCompletionTokens: number;
  model?: string;
  /** The fetch to call; the global one unless a test hands in its own. */
  fetchFn?: typeof fetch;
  /** Waits before a retry; the real clock unless a test skips it. */
  wait?: (ms: number) => Promise<void>;
};

const waitForReal = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type ZaiChoice = { finish_reason?: unknown; message?: { content?: unknown } };
type ZaiBody = { error?: { code?: unknown; message?: unknown }; choices?: ZaiChoice[] };

/** A failure another try can help with: a limit, a server fault, a dropped request, no words. */
class RetryableFailure extends Error {}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

function errorText(status: number, body: ZaiBody | null): string {
  const message = body?.error?.message;
  const code = body?.error?.code;
  return `z.ai: HTTP ${status}${code !== undefined ? ` (code ${String(code)})` : ""}${
    typeof message === "string" && message ? `: ${message}` : ""
  }`;
}

/** Whether another try can help: a refusal that names the request cannot be waited out. */
function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

export function createLiveZaiCaller(
  apiKey: string,
  options: LiveZaiOptions,
): (prompt: string) => Promise<string> {
  const fetchFn = options.fetchFn ?? fetch;
  const wait = options.wait ?? waitForReal;

  const once = async (prompt: string): Promise<string> => {
    let res: Response;
    try {
      res = await fetchFn(LIVE_ZAI_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: options.model ?? LIVE_ZAI_MODEL,
          messages: [{ role: "user", content: prompt }],
          temperature: options.temperature,
          max_completion_tokens: options.maxCompletionTokens,
          thinking: { type: "enabled" },
          // The endpoint's models always think and reject `thinking: { type: "disabled" }`
          // (HTTP 400, code 1210), so the request asks for the lowest effort instead.
          reasoning_effort: "low",
        }),
      });
    } catch (error) {
      throw new RetryableFailure(`z.ai: the request did not complete (${reasonOf(error)})`);
    }
    let body: ZaiBody | null = null;
    try {
      body = (await res.json()) as ZaiBody;
    } catch {
      body = null;
    }
    if (!res.ok) {
      const text = errorText(res.status, body);
      if (isRetryableStatus(res.status)) {
        throw new RetryableFailure(text);
      }
      throw new Error(text);
    }
    const content = body?.choices?.[0]?.message?.content;
    if (typeof content === "string" && content.trim()) {
      return content;
    }
    // An answer with no words: the reasoning took the whole cap, or the model had nothing to
    // say this time. A caller reads "" as a model answer; another try is cheaper than a draft
    // built on nothing.
    throw new RetryableFailure(
      `z.ai: HTTP 200 with no content (finish_reason ${String(body?.choices?.[0]?.finish_reason)})`,
    );
  };

  return async (prompt: string): Promise<string> => {
    const tries = RETRY_DELAYS_MS.length + 1;
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await once(prompt);
      } catch (error) {
        const delay = RETRY_DELAYS_MS[attempt - 1];
        if (!(error instanceof RetryableFailure) || attempt >= tries || delay === undefined) {
          throw new Error(
            `${reasonOf(error)} — after ${attempt} ${attempt === 1 ? "try" : "tries"}`,
            { cause: error },
          );
        }
        await wait(delay);
      }
    }
  };
}
