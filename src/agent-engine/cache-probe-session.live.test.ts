/**
 * Does the provider's prompt cache reach across sessions? Live and local only:
 * it calls the provider with the operator's key and is excluded from every
 * normal run (`*.live.test.ts`).
 *
 *   KAIJIBOT_LIVE_TEST=1 pnpm test src/agent-engine/cache-probe-session.live.test.ts
 *
 * A stable system prompt makes every turn of a session share one prefix. The
 * question here is whether a NEW session — the same system prompt and tools,
 * a different first user message — also finds that prefix cached, which is
 * what a second user's first turn, or a `/new`, would need.
 *
 * Sequence, on one synthetic system prompt and tool set (see
 * `cache-probe.live.test.ts` for the shape):
 *
 *   A    session A, first request            (primes the cache)
 *   A'   the same request again              (control: the cache works)
 *   B    session B, first request            (another first user message)
 *   A2   session A, second turn              (continuation, for reference)
 *   C    session C, first request            (a third first user message)
 *   A''  session A's first request once more (still cached after the others)
 *
 * The control is asserted; B and C are measured. Results go to
 * `<out dir>/cache-probe-session-<timestamp>.json` and `.md` (not committed).
 *
 * Environment: ZAI_API_KEY (or Z_AI_API_KEY), KAIJIBOT_CACHE_PROBE_BASE_URL,
 * KAIJIBOT_CACHE_PROBE_MODEL, KAIJIBOT_CACHE_PROBE_OUT_DIR.
 */

import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  type ChatMessage,
  CORE_TARGET_CHARS,
  type ProbeCall,
  TAIL_TARGET_CHARS,
  postChat,
  probeBaseUrl,
  probeModel,
  probeOutDir,
  resolveApiKey,
  sleepUntil,
  syntheticBlock,
  toolSchemas,
} from "./cache-probe.support.js";

const LIVE = process.env.LIVE;
const KAIJIBOT_LIVE_TEST = process.env.KAIJIBOT_LIVE_TEST;
const TEST_TIMEOUT_MS = 5 * 60_000;
const GAP_MS = 10_000;

type Step = { name: string; note: string; call: ProbeCall };

type Report = {
  createdAt: string;
  endpointHost: string;
  model: string;
  systemChars: number;
  toolsCount: number;
  steps: Array<{ name: string; note: string } & ProbeCall>;
  /** Whether session B's first request found the shared prefix cached. */
  reachesAcrossSessions: boolean;
};

const user = (content: string): ChatMessage => ({ role: "user", content });

const FIRST_A = "Session A, question 1. Reply with exactly: OK";
const FIRST_B = "Session B, question 1. What is 17 + 25? Reply with exactly the number.";
const FIRST_C =
  "Session C, question 1. Name three prime numbers below twenty, comma-separated, nothing else.";

const percent = (value: number): string => `${(value * 100).toFixed(1)}%`;

const cell = (call: ProbeCall): string =>
  `${String(call.promptTokens)} / ${String(call.uncachedTokens)} / ${percent(call.hitRatio)}`;

function renderMarkdown(report: Report): string {
  const lines: string[] = [];
  lines.push("# Cache probe — a new session");
  lines.push("");
  lines.push(
    `- Run \`${report.createdAt}\`, model ${report.model}, endpoint \`${report.endpointHost}\``,
  );
  lines.push(
    `- System prompt ${String(report.systemChars)} chars, ${String(report.toolsCount)} tool schemas; one request at a time, ${String(GAP_MS / 1000)} s apart.`,
  );
  lines.push("");
  lines.push("| Step | Request | prompt / uncached / hit | ms |");
  lines.push("| --- | --- | --- | --- |");
  for (const step of report.steps) {
    lines.push(`| ${step.name} | ${step.note} | ${cell(step)} | ${String(step.durationMs)} |`);
  }
  lines.push("");
  lines.push(
    report.reachesAcrossSessions
      ? "A new session's first request finds the system prompt and tools cached: the cache reaches across sessions."
      : "A new session's first request pays the system prompt and tools in full: the cache does not reach across sessions.",
  );
  lines.push("");
  return lines.join("\n");
}

describe("cache probe: a new session", () => {
  describe.skipIf(!/^(1|true)$/i.test(KAIJIBOT_LIVE_TEST ?? LIVE ?? ""))("live", () => {
    it(
      "measures what a new session's first request pays after another session primed the same prefix",
      { timeout: TEST_TIMEOUT_MS },
      async () => {
        const apiKey = resolveApiKey();
        const baseUrl = probeBaseUrl();
        const model = probeModel();
        const system = `${syntheticBlock(21, CORE_TARGET_CHARS)}\n\n${syntheticBlock(22, TAIL_TARGET_CHARS)}`;
        const tools = toolSchemas();
        const request = { apiKey, baseUrl, model, tools };
        const inputA = { system, messages: [user(FIRST_A)] };
        const steps: Step[] = [];
        let nextAt = Date.now();

        const run = async (
          name: string,
          note: string,
          input: { system: string; messages: ChatMessage[] },
        ): Promise<void> => {
          await sleepUntil(nextAt);
          nextAt = Date.now() + GAP_MS;
          const call = await postChat({ ...request, input });
          steps.push({ name, note, call });
        };

        await run("A", "session A, first request", inputA);
        await run("A'", "the same request again", inputA);
        const b = { system, messages: [user(FIRST_B)] };
        await run("B", "session B, first request", b);
        await run("A2", "session A, second turn", {
          system,
          messages: [
            user(FIRST_A),
            { role: "assistant", content: "OK" },
            user("Session A, question 2. Reply with exactly: OK"),
          ],
        });
        await run("C", "session C, first request", {
          system,
          messages: [user(FIRST_C)],
        });
        await run("A''", "session A's first request once more", inputA);

        const byName = (name: string): ProbeCall => {
          const step = steps.find((entry) => entry.name === name);
          if (step === undefined) {
            throw new Error(`step ${name} did not run`);
          }
          return step.call;
        };
        const control = byName("A'");
        expect(
          control.cachedTokens,
          "an identical re-send showed no cache: the measurement below would mean nothing",
        ).toBeGreaterThan(0);

        const sessionB = byName("B");
        const report: Report = {
          createdAt: new Date().toISOString(),
          endpointHost: new URL(baseUrl).host,
          model,
          systemChars: system.length,
          toolsCount: tools.length,
          steps: steps.map((step) => ({ name: step.name, note: step.note, ...step.call })),
          reachesAcrossSessions: sessionB.hitRatio >= 0.5,
        };
        const outDir = probeOutDir();
        await fs.mkdir(outDir, { recursive: true });
        const stamp = report.createdAt.replaceAll(":", "-");
        await fs.writeFile(
          path.join(outDir, `cache-probe-session-${stamp}.json`),
          `${JSON.stringify(report, null, 2)}\n`,
        );
        await fs.writeFile(
          path.join(outDir, `cache-probe-session-${stamp}.md`),
          `${renderMarkdown(report)}\n`,
        );
        process.stdout.write(`${renderMarkdown(report)}\n`);
      },
    );
  });
});
