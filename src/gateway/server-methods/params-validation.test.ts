import { describe, expect, it, vi } from "vitest";
import { ErrorCodes } from "../protocol/index.js";
import { cognitiveHandlers } from "./cognitive.js";
import { dialoguesHandlers } from "./dialogues.js";
import { doctorHandlers } from "./doctor.js";
import { healthHandlers } from "./health.js";
import { sessionsHandlers } from "./sessions.js";
import { systemHandlers } from "./system.js";
import { ttsHandlers } from "./tts.js";
import type { GatewayRequestHandlerOptions } from "./types.js";
import { usageHandlers } from "./usage.js";
import { voicewakeHandlers } from "./voicewake.js";

vi.mock("../../config/config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../config/config.js")>()),
  loadConfig: vi.fn(() => ({})),
}));

// The handlers below used to read their params by hand, some without a check: a malformed call
// reached the store (an UNAVAILABLE error) or was silently taken as something else. Each now
// refuses it the way every other method does — INVALID_REQUEST, naming the field.
describe("params validation of the methods that had no validator", () => {
  type Answer = { ok: boolean; code?: string; message?: string };

  async function call(
    handlers: Record<string, (opts: GatewayRequestHandlerOptions) => unknown>,
    method: string,
    params: unknown,
  ): Promise<Answer> {
    const respond = vi.fn();
    await handlers[method]?.({
      params,
      client: null,
      isWebchatConnect: () => false,
      respond,
      context: {
        logGateway: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
        getHealthCache: () => null,
        refreshHealthSnapshot: vi.fn(async () => ({ ok: true })),
        logHealth: { error: vi.fn() },
      },
    } as unknown as GatewayRequestHandlerOptions);
    expect(respond).toHaveBeenCalledTimes(1);
    const [ok, , error] = respond.mock.calls[0] as [
      boolean,
      unknown,
      { code?: string; message?: string } | undefined,
    ];
    return { ok, code: error?.code, message: error?.message };
  }

  const refuses: Array<[string, string, unknown]> = [
    ["cognitive.insights.feedback", "cognitive", { agentId: "main", userId: "operator" }],
    [
      "cognitive.insights.feedback",
      "cognitive",
      { agentId: "main", userId: "u", id: "i1", feedback: "great" },
    ],
    ["cognitive.insights.list", "cognitive", { agentId: "main", userId: "operator", limit: "10" }],
    ["cognitive.evolution.audit", "cognitive", { since: "2026" }],
    ["cognitive.persona.detail", "cognitive", { agentId: 42, userId: "operator" }],
    ["dialogues.get", "dialogues", { agentId: "main" }],
    ["sessions.get", "sessions", { key: "agent:main:main", limit: "x" }],
    ["tts.convert", "tts", { text: "hi", includeAudio: "yes" }],
    ["tts.setProvider", "tts", {}],
    ["tts.status", "tts", { provider: "openai" }],
    ["usage.cost", "usage", { days: {} }],
    ["voicewake.set", "voicewake", { triggers: [1] }],
    ["health", "health", { probe: "true" }],
    ["set-heartbeats", "system", { enabled: "yes" }],
    ["sessions.subscribe", "sessions", { key: "agent:main:main" }],
  ];

  const handlerMaps: Record<
    string,
    Record<string, (opts: GatewayRequestHandlerOptions) => unknown>
  > = {
    cognitive: cognitiveHandlers,
    dialogues: dialoguesHandlers,
    doctor: doctorHandlers,
    sessions: sessionsHandlers,
    tts: ttsHandlers,
    usage: usageHandlers,
    voicewake: voicewakeHandlers,
    health: healthHandlers,
    system: systemHandlers,
  };

  it.each(refuses)("refuses %s with %j", async (method, map, params) => {
    const answer = await call(handlerMaps[map] ?? {}, method, params);
    expect(answer.ok).toBe(false);
    expect(answer.code).toBe(ErrorCodes.INVALID_REQUEST);
    expect(answer.message).toContain(`invalid ${method} params`);
  });

  const accepts: Array<[string, string, unknown]> = [
    ["health", "health", {}],
    ["health", "health", { probe: true }],
    ["sessions.subscribe", "sessions", {}],
    ["last-heartbeat", "system", {}],
    ["gateway.identity.get", "system", {}],
    ["doctor.memory.status", "doctor", {}],
    ["cognitive.status", "cognitive", {}],
    ["cognitive.persona.list", "cognitive", {}],
    ["dialogues.list", "dialogues", {}],
    ["tts.status", "tts", {}],
    ["usage.status", "usage", {}],
    ["voicewake.get", "voicewake", {}],
  ];

  it.each(accepts)("still takes %s with %j", async (method, map, params) => {
    const answer = await call(handlerMaps[map] ?? {}, method, params);
    expect(answer.code).not.toBe(ErrorCodes.INVALID_REQUEST);
  });
});
