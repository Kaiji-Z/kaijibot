import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createUiUsersStore } from "../ui-users.js";

// U1 (.goal/SPEC-needs-you-activity.md §3): the four `ui.users.*` methods, all under
// `operator.admin` (method-scopes.test.ts pins the scope). With `gateway.controlUi.multiUser`
// off they all answer 不支持 — not supported — and nothing is written; with it on (the default)
// they read and change the registry.

const mocks = vi.hoisted(() => ({
  loadConfig: vi.fn<() => unknown>(() => ({})),
}));

vi.mock("../../config/config.js", () => ({
  loadConfig: mocks.loadConfig,
}));

import { ErrorCodes } from "../protocol/index.js";
import { uiUsersHandlers } from "./ui-users.js";

type RespondCall = [boolean, unknown?, { code: string; message: string }?];

let dir: string;
let filePath: string;
let store: ReturnType<typeof createUiUsersStore>;

beforeEach(() => {
  mocks.loadConfig.mockReset();
  mocks.loadConfig.mockReturnValue({});
  dir = mkdtempSync(path.join(os.tmpdir(), "kaijibot-ui-users-methods-"));
  filePath = path.join(dir, "users.json");
  store = createUiUsersStore({ filePath });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function call(
  method: string,
  params: unknown,
  context: { uiUsers?: ReturnType<typeof createUiUsersStore> } = { uiUsers: store },
): Promise<RespondCall> {
  let result: RespondCall | null = null;
  await uiUsersHandlers[method]!({
    req: { type: "req", id: "req-1", method },
    params: (params ?? {}) as Record<string, unknown>,
    client: null,
    isWebchatConnect: () => false,
    respond: (...args: RespondCall) => {
      result = args;
    },
    context: context as never,
  });
  if (!result) {
    throw new Error(`${method} did not respond`);
  }
  return result;
}

describe("ui.users.* with the switch off", () => {
  beforeEach(() => {
    mocks.loadConfig.mockReturnValue({ gateway: { controlUi: { multiUser: false } } });
  });

  it("every method answers 不支持 and writes nothing", async () => {
    for (const [method, params] of [
      ["ui.users.list", {}],
      ["ui.users.create", { name: "kaiji" }],
      ["ui.users.rename", { id: "operator", name: "kaiji" }],
      ["ui.users.remove", { id: "kaiji" }],
    ] as const) {
      const [ok, payload, error] = await call(method, params);
      expect(ok).toBe(false);
      expect(payload).toBeUndefined();
      expect(error?.code).toBe(ErrorCodes.INVALID_REQUEST);
      expect(error?.message).toContain("not supported");
    }
    expect(existsSync(filePath)).toBe(false);
  });
});

describe("ui.users.* with the switch on", () => {
  it("lists the legacy operator alone before any change, then creates, renames and removes", async () => {
    const [listOk, listPayload] = await call("ui.users.list", {});
    expect(listOk).toBe(true);
    expect(listPayload).toEqual({ users: [{ id: "operator", name: "Operator", legacy: true }] });

    const [createOk, createPayload] = await call("ui.users.create", { name: "Kaiji" });
    expect(createOk).toBe(true);
    expect(createPayload).toEqual({
      user: { id: "kaiji", name: "Kaiji" },
      users: [
        { id: "operator", name: "Operator", legacy: true },
        { id: "kaiji", name: "Kaiji" },
      ],
    });

    const [renameOk, renamePayload] = await call("ui.users.rename", { id: "operator", name: "我" });
    expect(renameOk).toBe(true);
    expect(renamePayload).toMatchObject({ user: { id: "operator", name: "我", legacy: true } });

    const [removeOk, removePayload] = await call("ui.users.remove", { id: "kaiji" });
    expect(removeOk).toBe(true);
    expect(removePayload).toEqual({ users: [{ id: "operator", name: "我", legacy: true }] });
  });

  it("answers a taken name, a missing id and bad params as INVALID_REQUEST", async () => {
    await call("ui.users.create", { name: "Kaiji" });
    const [takenOk, , takenError] = await call("ui.users.create", { name: "kaiji" });
    expect(takenOk).toBe(false);
    expect(takenError?.code).toBe(ErrorCodes.INVALID_REQUEST);
    const [missingOk, , missingError] = await call("ui.users.rename", { id: "nobody", name: "x" });
    expect(missingOk).toBe(false);
    expect(missingError?.code).toBe(ErrorCodes.INVALID_REQUEST);
    const [legacyOk, , legacyError] = await call("ui.users.remove", { id: "operator" });
    expect(legacyOk).toBe(false);
    expect(legacyError?.code).toBe(ErrorCodes.INVALID_REQUEST);
    const [badParamsOk, , badParamsError] = await call("ui.users.create", { name: 42 });
    expect(badParamsOk).toBe(false);
    expect(badParamsError?.code).toBe(ErrorCodes.INVALID_REQUEST);
  });

  it("without a registry on the gateway answers UNAVAILABLE", async () => {
    const [ok, , error] = await call("ui.users.list", {}, {});
    expect(ok).toBe(false);
    expect(error?.code).toBe(ErrorCodes.UNAVAILABLE);
  });
});
