import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai/compat";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThinkingEvidenceStore } from "./evidence.js";
import { classifyProbeFailure, refreshThinkingLevels } from "./refresh.js";

function makeModel(id: string, thinkingLevelMap?: Record<string, string | null>): Model<Api> {
  return {
    id,
    name: id,
    api: "openai-completions",
    provider: "fake",
    baseUrl: "http://127.0.0.1",
    reasoning: true,
    input: ["text"],
    cost: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 },
    contextWindow: 8192,
    maxTokens: 512,
    ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
  } as Model<Api>;
}

const FORCED_THINKING_OFF = {
  off: "low",
  minimal: "low",
  low: "low",
  medium: "high",
  xhigh: "max",
};

describe("thinking-levels refresh (local fake provider, zero external network)", () => {
  let server: Server | undefined;
  let baseUrl = "";
  /** Every request the fake provider saw: bearer and the effort on the wire. */
  let requests: { authorization: string | undefined; reasoningEffort: unknown }[];

  beforeEach(() => {
    baseUrl = "";
    requests = [];
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => {
      if (!server) {
        resolve();
        return;
      }
      server.close(() => resolve());
    });
    server = undefined;
  });

  function startFakeProvider(
    handler?: (body: Record<string, unknown>, index: number) => number,
  ): Promise<void> {
    return new Promise((resolve) => {
      server = createServer((request, response) => {
        let raw = "";
        request.on("data", (chunk: Buffer) => {
          raw += chunk.toString();
        });
        request.on("end", () => {
          let body: Record<string, unknown> = {};
          try {
            body = JSON.parse(raw) as Record<string, unknown>;
          } catch {
            body = {};
          }
          requests.push({
            authorization: request.headers.authorization,
            reasoningEffort: body["reasoning_effort"],
          });
          const status = handler?.(body, requests.length - 1) ?? 200;
          if (status !== 200) {
            response.writeHead(status, { "content-type": "application/json" });
            response.end(
              JSON.stringify({
                error: { message: "reasoning effort not supported by this model", code: "1210" },
              }),
            );
            return;
          }
          if (body["stream"] === true) {
            // SSE shape, as the OpenAI-completions adapter expects.
            response.writeHead(200, {
              "content-type": "text/event-stream",
              "cache-control": "no-cache",
            });
            response.write('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n');
            response.write(
              'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}\n\n',
            );
            response.write("data: [DONE]\n\n");
            response.end();
            return;
          }
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
              usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
            }),
          );
        });
      });
      server.listen(0, "127.0.0.1", () => {
        const address = server?.address();
        baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/v1`;
        resolve();
      });
    });
  }

  const withKey = { resolveApiKey: () => "probe" };

  it("probes declared levels, records acceptances, and writes the evidence table", async () => {
    await startFakeProvider();
    const dir = mkdtempSync(join(tmpdir(), "thinking-refresh-"));
    try {
      const evidence = new ThinkingEvidenceStore({ filePath: join(dir, "evidence.json") });
      // Map nulls mark unsupported levels: off/medium/max are excluded from probing.
      const model = Object.assign(
        makeModel("fake-reasoning", { off: null, medium: null, max: null }),
        { baseUrl },
      );
      const report = await refreshThinkingLevels({ models: [model], evidence, ...withKey });
      expect(report.summary.error).toBe(0);
      expect(report.summary.noKey).toBe(0);
      const probedLevels = report.results.map((r) => r.level);
      expect(probedLevels).toEqual(["minimal", "low", "high", "xhigh"]);
      expect(report.results.every((r) => r.status === "accepted" || r.status === "proven")).toBe(
        true,
      );
      expect(report.evidencePath).toBe(join(dir, "evidence.json"));
      const persisted = JSON.parse(readFileSync(join(dir, "evidence.json"), "utf8")) as {
        entries: Record<string, { acceptances: { level: string }[] }>;
      };
      expect(persisted.entries["fake::fake-reasoning"]).toBeDefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("records a rejection with TTL when the endpoint refuses a level with 400", async () => {
    await startFakeProvider((body) => {
      return (body as { reasoning_effort?: string }).reasoning_effort === "xhigh" ? 400 : 200;
    });
    const dir = mkdtempSync(join(tmpdir(), "thinking-refresh-"));
    try {
      const evidence = new ThinkingEvidenceStore({ filePath: join(dir, "evidence.json") });
      // Declare xhigh so the probe reaches the wire as xhigh (undeclared
      // levels are clamped by pi-ai before the request leaves the process).
      const model = Object.assign(
        makeModel("fake-ladder", { off: null, minimal: null, xhigh: "xhigh" }),
        { baseUrl },
      );
      const report = await refreshThinkingLevels({ models: [model], evidence, ...withKey });
      const rejected = report.results.find((r) => r.level === "xhigh");
      expect(rejected?.status).toBe("rejected");
      expect(rejected?.httpStatus).toBe(400);
      const active = evidence.activeRejections("fake", "fake-ladder");
      expect(active.map((r) => r.level)).toContain("xhigh");
      expect(active.every((r) => r.ttlUntil > Date.now())).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces the probe budget: at most 3 attempts per model×level per 24h window", async () => {
    await startFakeProvider();
    const dir = mkdtempSync(join(tmpdir(), "thinking-refresh-"));
    try {
      const evidence = new ThinkingEvidenceStore({ filePath: join(dir, "evidence.json") });
      const model = Object.assign(
        makeModel("budget-model", { off: null, minimal: null, low: null, xhigh: null, max: null }),
        { baseUrl },
      );
      for (let round = 0; round < 4; round += 1) {
        const report = await refreshThinkingLevels({ models: [model], evidence, ...withKey });
        if (round === 3) {
          expect(report.results.find((r) => r.level === "high")).toMatchObject({
            status: "skipped-budget",
          });
        }
      }
      // Fourth refresh skipped the probe; budget was consumed by the first three.
      expect(evidence.probeBudgetRemaining("fake", "budget-model", "high")).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("sends the resolved key on the wire for every probe", async () => {
    await startFakeProvider();
    const dir = mkdtempSync(join(tmpdir(), "thinking-refresh-"));
    try {
      const evidence = new ThinkingEvidenceStore({ filePath: join(dir, "evidence.json") });
      const model = Object.assign(makeModel("keyed-model", FORCED_THINKING_OFF), { baseUrl });
      const report = await refreshThinkingLevels({
        models: [model],
        evidence,
        resolveApiKey: (probed) => (probed.id === "keyed-model" ? "real-key-for-test" : undefined),
      });
      expect(report.results.every((r) => r.status === "accepted")).toBe(true);
      expect(requests.length).toBe(report.results.length);
      expect(requests.length).toBeGreaterThan(0);
      expect([...new Set(requests.map((r) => r.authorization))]).toEqual([
        "Bearer real-key-for-test",
      ]);
      // Each probe is pinned to its own level: the mapped efforts differ.
      expect(new Set(requests.map((r) => r.reasoningEffort)).size).toBeGreaterThan(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a model without a key is skipped: no request, no budget spent", async () => {
    await startFakeProvider();
    const dir = mkdtempSync(join(tmpdir(), "thinking-refresh-"));
    try {
      const evidence = new ThinkingEvidenceStore({ filePath: join(dir, "evidence.json") });
      const model = Object.assign(makeModel("keyless-model", FORCED_THINKING_OFF), { baseUrl });
      const report = await refreshThinkingLevels({
        models: [model],
        evidence,
        resolveApiKey: () => undefined,
      });
      expect(report.results.length).toBeGreaterThan(0);
      expect(report.results.every((r) => r.status === "skipped-no-key")).toBe(true);
      expect(report.summary.noKey).toBe(report.results.length);
      expect(requests).toEqual([]);
      expect(evidence.probeBudgetRemaining("fake", "keyless-model", "low")).toBe(3);

      // Without a resolver at all a probe still never leaves with a made-up key.
      const noResolver = await refreshThinkingLevels({ models: [model], evidence });
      expect(noResolver.results.every((r) => r.status === "skipped-no-key")).toBe(true);
      expect(requests).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an authentication failure is an error, never a recorded rejection", async () => {
    await startFakeProvider(() => 401);
    const dir = mkdtempSync(join(tmpdir(), "thinking-refresh-"));
    try {
      const evidence = new ThinkingEvidenceStore({ filePath: join(dir, "evidence.json") });
      const model = Object.assign(makeModel("auth-model", FORCED_THINKING_OFF), { baseUrl });
      const report = await refreshThinkingLevels({ models: [model], evidence, ...withKey });
      expect(report.results.length).toBeGreaterThan(0);
      expect(report.results.map((r) => r.status)).toEqual(report.results.map(() => "error"));
      expect(report.results[0]?.httpStatus).toBe(401);
      expect(report.summary.rejected).toBe(0);
      expect(evidence.activeRejections("fake", "auth-model")).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a rate limit is an error, never a recorded rejection", async () => {
    await startFakeProvider(() => 429);
    const dir = mkdtempSync(join(tmpdir(), "thinking-refresh-"));
    try {
      const evidence = new ThinkingEvidenceStore({ filePath: join(dir, "evidence.json") });
      const model = Object.assign(makeModel("limited-model", FORCED_THINKING_OFF), { baseUrl });
      const report = await refreshThinkingLevels({ models: [model], evidence, ...withKey });
      expect(report.results.every((r) => r.status === "error")).toBe(true);
      expect(report.summary.rejected).toBe(0);
      expect(evidence.activeRejections("fake", "limited-model")).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("classifyProbeFailure", () => {
  it("rejects only a parameter refusal that names the thinking parameter", () => {
    expect(classifyProbeFailure("400: reasoning effort medium is not supported")).toMatchObject({
      status: "rejected",
      httpStatus: 400,
    });
    expect(
      classifyProbeFailure('422: {"error":{"message":"Invalid value for reasoning_effort"}}'),
    ).toMatchObject({ status: "rejected", httpStatus: 422 });
    expect(classifyProbeFailure("reasoning effort not supported by this model")).toMatchObject({
      status: "rejected",
    });
    // Chinese refusal wordings name the parameter the same way.
    expect(classifyProbeFailure("400: 参数 reasoning_effort 非法")).toMatchObject({
      status: "rejected",
    });
  });

  it("treats every other failure as an error so a good level is never hidden", () => {
    const errors = [
      '401: {"error":{"message":"Invalid API key"}}',
      "403: forbidden",
      "402: insufficient balance",
      "404: model not found",
      "429: rate limit exceeded, invalid request timing",
      "500: internal error, reasoning backend unavailable",
      "400: max_tokens exceeds the model limit",
      "Request was aborted",
    ];
    for (const message of errors) {
      expect(classifyProbeFailure(message).status, message).toBe("error");
    }
    expect(classifyProbeFailure(undefined)).toMatchObject({ status: "error" });
    expect(classifyProbeFailure("   ")).toMatchObject({ status: "error" });
  });
});

describe("thinking-levels refresh (host declaration)", () => {
  function tempEvidence(): ThinkingEvidenceStore {
    const dir = mkdtempSync(join(tmpdir(), "kb-refresh-decl-"));
    return new ThinkingEvidenceStore({ filePath: join(dir, "evidence.json") });
  }

  it("restricts probes to declared levels and marks declaredSupported", async () => {
    const report = await refreshThinkingLevels({
      models: [makeModel("deepseek/deepseek-v4-pro")],
      resolveDeclaration: () => ({
        supportedEfforts: ["xhigh", "high", "none"],
        defaultEffort: "high",
      }),
      evidence: tempEvidence(),
    });
    expect(report.declarations).toEqual([
      {
        provider: "fake",
        modelId: "deepseek/deepseek-v4-pro",
        supportedEfforts: ["xhigh", "high", "none"],
        defaultEffort: "high",
      },
    ]);
    expect(report.results.map((r) => r.level).toSorted()).toEqual(["high", "xhigh"]);
    for (const result of report.results) {
      expect(result.status).toBe("skipped-no-key");
      expect(result.declaredSupported).toBe(true);
    }
  });

  it("keeps every level probeable when the declaration accepts any effort", async () => {
    const report = await refreshThinkingLevels({
      models: [makeModel("acme/any-effort")],
      resolveDeclaration: () => ({ supportedEfforts: null }),
      evidence: tempEvidence(),
    });
    expect(report.results.map((r) => r.level)).toContain("low");
    expect(report.results.every((r) => r.declaredSupported === undefined)).toBe(true);
    expect(report.declarations).toEqual([
      { provider: "fake", modelId: "acme/any-effort", supportedEfforts: null },
    ]);
  });
});

describe("thinking-levels refresh (default-effort and error-enum probes)", () => {
  function startUsageFake(params: {
    /** Reasoning tokens per wire effort; the empty string is "no effort sent". */
    reasoningByEffort: Record<string, number>;
    rejectWhen?: (effort: string | undefined) => boolean;
    rejectMessage?: string;
  }): Promise<{ baseUrl: string; efforts: (string | undefined)[] }> {
    const efforts: (string | undefined)[] = [];
    return new Promise((resolve) => {
      const server = createServer((request, response) => {
        let raw = "";
        request.on("data", (chunk: Buffer) => {
          raw += chunk.toString();
        });
        request.on("end", () => {
          let body: Record<string, unknown> = {};
          try {
            body = JSON.parse(raw) as Record<string, unknown>;
          } catch {
            body = {};
          }
          const effort =
            typeof body["reasoning_effort"] === "string"
              ? (body["reasoning_effort"] as string)
              : undefined;
          efforts.push(effort);
          if (params.rejectWhen?.(effort)) {
            response.writeHead(400, { "content-type": "application/json" });
            response.end(
              JSON.stringify({
                error: {
                  message: params.rejectMessage ?? "reasoning effort not supported",
                  code: "1210",
                },
              }),
            );
            return;
          }
          const tokens = params.reasoningByEffort[effort ?? ""] ?? 0;
          response.writeHead(200, { "content-type": "text/event-stream" });
          response.write('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n');
          response.write(
            `data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":${tokens + 1},"total_tokens":${tokens + 2},"completion_tokens_details":{"reasoning_tokens":${tokens}}}}\n\n`,
          );
          response.write("data: [DONE]\n\n");
          response.end();
        });
      });
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;
        resolve({ baseUrl: `http://127.0.0.1:${port}/v1`, efforts });
      });
      // The describe's afterEach closes only `server`; close this one via unref.
      server.unref();
    });
  }

  it("runs the default-effort probe and names the closest level", async () => {
    const fake = await startUsageFake({
      reasoningByEffort: { "": 5900, low: 6000, medium: 300, high: 5800 },
    });
    const report = await refreshThinkingLevels({
      models: [Object.assign(makeModel("acme/default-probe"), { baseUrl: fake.baseUrl })],
      resolveApiKey: () => "probe",
      probeDefaultEffort: true,
      probeText: "ping",
    });
    const probe = report.defaultProbes?.[0];
    expect(probe).toBeDefined();
    expect(probe?.defaultReasoningTokens).toBe(5900);
    // No map on the model: every ladder level is sampled.
    expect(probe?.perLevel.map((e) => e.level).toSorted()).toEqual([
      "high",
      "low",
      "max",
      "medium",
      "minimal",
      "xhigh",
    ]);
    expect(probe?.closest).toEqual({ level: "low", deltaRatio: expect.any(Number) });
    expect(probe?.n).toBe(6);
    // The probe without an effort went out with no reasoning_effort on the wire.
    expect(fake.efforts).toContain(undefined);
  });

  it("omits censored samples from the closest computation", async () => {
    const fake = await startUsageFake({
      reasoningByEffort: { "": 100, low: 8192 },
      // The model's map names only low: one per-level sample, censored at the cap.
    });
    const model = Object.assign(
      makeModel("acme/censored", {
        off: null,
        minimal: null,
        low: "low",
        medium: null,
        high: null,
        xhigh: null,
        max: null,
      }),
      { baseUrl: fake.baseUrl },
    );
    const report = await refreshThinkingLevels({
      models: [model],
      resolveApiKey: () => "probe",
      probeDefaultEffort: true,
      defaultProbeMaxTokens: 8192,
      probeText: "ping",
    });
    const probe = report.defaultProbes?.[0];
    expect(probe?.perLevel[0]?.censored).toBe(true);
    expect(probe?.closest).toBeUndefined();
    expect(probe?.n).toBe(0);
  });

  it("enumerates legal efforts from a listing validation error", async () => {
    const fake = await startUsageFake({
      reasoningByEffort: {},
      rejectWhen: (effort) => effort === "__kaijibot_invalid_effort__",
      rejectMessage: "Invalid reasoning effort: must be one of 'low', 'high', 'max'",
    });
    const report = await refreshThinkingLevels({
      models: [Object.assign(makeModel("acme/enum"), { baseUrl: fake.baseUrl })],
      resolveApiKey: () => "probe",
      probeErrorEnum: true,
      probeText: "ping",
    });
    expect(report.errorEnumProbes?.[0]?.status).toBe("enumerated");
    expect(report.errorEnumProbes?.[0]?.values).toEqual(["low", "high", "max"]);
  });

  it("reports accepted-invalid when the endpoint answers 200 for an invalid effort", async () => {
    const fake = await startUsageFake({ reasoningByEffort: {} });
    const report = await refreshThinkingLevels({
      models: [Object.assign(makeModel("acme/lenient"), { baseUrl: fake.baseUrl })],
      resolveApiKey: () => "probe",
      probeErrorEnum: true,
      probeText: "ping",
    });
    expect(report.errorEnumProbes?.[0]?.status).toBe("accepted-invalid");
  });
});
