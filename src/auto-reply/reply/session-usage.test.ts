import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionEntry } from "../../config/sessions.js";

const { updateSessionStoreEntryMock } = vi.hoisted(() => ({
  updateSessionStoreEntryMock: vi.fn(),
}));

vi.mock("../../config/sessions.js", () => ({
  updateSessionStoreEntry: updateSessionStoreEntryMock,
}));
vi.mock("../../config/config.js", () => ({ loadConfig: vi.fn(() => ({})) }));
vi.mock("../../globals.js", () => ({ logVerbose: vi.fn() }));

import { persistSessionUsageUpdate } from "./session-usage.js";

const storedEntry: SessionEntry = {
  sessionId: "session",
  updatedAt: 0,
  modelProvider: "zai",
  model: "glm-5.3-flash",
  contextTokens: 200_000,
};

/** Runs one update against a stored entry and returns the patch it produced. */
async function capturePatch(params: Partial<Parameters<typeof persistSessionUsageUpdate>[0]>) {
  let patch: Partial<SessionEntry> | undefined;
  updateSessionStoreEntryMock.mockImplementationOnce(async (args: unknown) => {
    const { update } = args as { update: (entry: SessionEntry) => Promise<Partial<SessionEntry>> };
    patch = await update({ ...storedEntry });
    return { ...storedEntry, ...patch };
  });

  await persistSessionUsageUpdate({
    storePath: "/tmp/sessions.json",
    sessionKey: "agent:main:main",
    modelUsed: "glm-5.3-flash",
    providerUsed: "zai",
    ...params,
  });
  return patch;
}

describe("persistSessionUsageUpdate", () => {
  beforeEach(() => {
    updateSessionStoreEntryMock.mockReset();
  });

  it("stores the thinking level the last reply was produced at (with usage)", async () => {
    const patch = await capturePatch({
      usage: { input: 10, output: 5 },
      lastCallUsage: { input: 10, output: 5 },
      lastReplyThinking: "xhigh",
    });

    expect(updateSessionStoreEntryMock).toHaveBeenCalledTimes(1);
    expect(patch).toMatchObject({ model: "glm-5.3-flash", lastReplyThinking: "xhigh" });
  });

  it("stores the level even when the run reports no usage", async () => {
    const patch = await capturePatch({ lastReplyThinking: "low" });

    expect(updateSessionStoreEntryMock).toHaveBeenCalledTimes(1);
    expect(patch).toMatchObject({ lastReplyThinking: "low" });
  });

  it("leaves the stored level alone when the run reports none", async () => {
    const patch = await capturePatch({
      usage: { input: 10, output: 5 },
      lastCallUsage: { input: 10, output: 5 },
    });

    expect(patch).toBeDefined();
    expect(patch).not.toHaveProperty("lastReplyThinking");
  });
});
