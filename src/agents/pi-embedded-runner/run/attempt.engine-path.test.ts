import { afterEach, afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { LoopEngine } from "../../../agent-engine/engine-selection.js";

// The seam that tells the loops apart inside the runner: the native loop
// builds its session here, the pi loop through pi's `createAgentSession`.
const native = vi.hoisted(() => ({
  createEngineSession: vi.fn<(session: unknown) => unknown>(),
}));

vi.mock("../../../agent-engine/session.js", () => ({
  createEngineSession: (session: unknown) => native.createEngineSession(session),
}));

type AttemptHarness = typeof import("./attempt.spawn-workspace.test-support.js");

// One of pi's extension factories as far as the runner is concerned: it only
// counts them and hands them to its resource loader.
const registeredExtension = () => {};

let harness: AttemptHarness;
const tempPaths: string[] = [];

beforeAll(async () => {
  // This file runs the real runner under the harness's mocks, so it needs a
  // module graph of its own. The files of this lane share one module cache
  // (`isolate: false`): reset it on the way in, so nothing the runner imports
  // was evaluated before the mocks were registered ...
  vi.resetModules();
  harness = await import("./attempt.spawn-workspace.test-support.js");
});

afterAll(() => {
  // ... and on the way out, so that a later file's own mocks apply to what it
  // imports.
  vi.resetModules();
});

async function runAttempt(engine: LoopEngine) {
  return await harness.createContextEngineAttemptRunner({
    contextEngine: {
      assemble: async ({ messages }) => ({ messages, estimatedTokens: 1 }),
    },
    attemptOverrides: { engine },
    sessionKey: "agent:main:main",
    tempPaths,
  });
}

function expectRunReachedThePrompt(result: Awaited<ReturnType<typeof runAttempt>>) {
  expect(result.messagesSnapshot.at(-1)).toMatchObject({ role: "assistant", content: "done" });
}

describe("the loop an attempt runs picks the session it builds", () => {
  beforeEach(() => {
    harness.resetEmbeddedAttemptHarness();
    native.createEngineSession
      .mockReset()
      .mockImplementation(() => harness.createDefaultEmbeddedSession());
  });

  afterEach(async () => {
    await harness.cleanupTempPaths(tempPaths);
  });

  it("native: builds the engine session and leaves pi's session alone", async () => {
    const result = await runAttempt("native");
    const hoisted = harness.getHoisted();

    expectRunReachedThePrompt(result);
    expect(native.createEngineSession).toHaveBeenCalledTimes(1);
    expect(hoisted.createAgentSessionMock).not.toHaveBeenCalled();
    expect(hoisted.defaultResourceLoaderConstructorMock).not.toHaveBeenCalled();
  });

  it("native: extension factories registered for pi are not loaded into a resource loader", async () => {
    harness.getHoisted().buildEmbeddedExtensionFactoriesMock.mockReturnValue([registeredExtension]);

    const result = await runAttempt("native");
    const hoisted = harness.getHoisted();

    expectRunReachedThePrompt(result);
    expect(hoisted.buildEmbeddedExtensionFactoriesMock).not.toHaveBeenCalled();
    expect(hoisted.defaultResourceLoaderConstructorMock).not.toHaveBeenCalled();
    expect(native.createEngineSession).toHaveBeenCalledTimes(1);
    expect(hoisted.createAgentSessionMock).not.toHaveBeenCalled();
  });

  it("pi: builds pi's session and leaves the engine session alone", async () => {
    const result = await runAttempt("pi");
    const hoisted = harness.getHoisted();

    expectRunReachedThePrompt(result);
    expect(hoisted.createAgentSessionMock).toHaveBeenCalledTimes(1);
    expect(native.createEngineSession).not.toHaveBeenCalled();
    expect(hoisted.defaultResourceLoaderConstructorMock).not.toHaveBeenCalled();
    expect(hoisted.createAgentSessionMock.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ resourceLoader: undefined }),
    );
  });

  it("pi: loads registered extension factories through a resource loader", async () => {
    harness.getHoisted().buildEmbeddedExtensionFactoriesMock.mockReturnValue([registeredExtension]);

    const result = await runAttempt("pi");
    const hoisted = harness.getHoisted();

    expectRunReachedThePrompt(result);
    expect(hoisted.defaultResourceLoaderConstructorMock).toHaveBeenCalledTimes(1);
    expect(hoisted.defaultResourceLoaderConstructorMock.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ extensionFactories: [registeredExtension] }),
    );
    expect(hoisted.createAgentSessionMock.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ resourceLoader: expect.any(Object) }),
    );
    expect(native.createEngineSession).not.toHaveBeenCalled();
  });
});
