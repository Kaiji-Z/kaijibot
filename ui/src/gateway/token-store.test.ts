import { afterEach, describe, expect, it } from "vitest";
import { installFakeStorage, type InstalledStorage } from "../test-fixtures/fake-storage.ts";
import { loadGatewayToken, normalizeGatewayTokenScope, saveGatewayToken } from "./token-store.ts";

const KEY = "kaijibot.control.token.v1:ws://127.0.0.1:18796";

let session: InstalledStorage;

function install() {
  session = installFakeStorage("sessionStorage");
}

afterEach(() => {
  session?.restore();
});

describe("gateway token scope", () => {
  it("drops the default port and trailing slashes but keeps the path", () => {
    expect(normalizeGatewayTokenScope("ws://127.0.0.1:18796")).toBe("ws://127.0.0.1:18796");
    expect(normalizeGatewayTokenScope("wss://example.com:443/panel/")).toBe(
      "wss://example.com/panel",
    );
    expect(normalizeGatewayTokenScope("ws://example.com/panel///")).toBe("ws://example.com/panel");
    expect(normalizeGatewayTokenScope("")).toBe("default");
  });

  it("resolves a relative address against the page, as the old UI does, and keeps an unparsable one", () => {
    expect(normalizeGatewayTokenScope("/gw", "http://127.0.0.1:18796/panel/")).toBe(
      "http://127.0.0.1:18796/gw",
    );
    expect(normalizeGatewayTokenScope("http://[", "http://127.0.0.1:18796/")).toBe("http://[");
  });
});

describe("gateway token store", () => {
  it("stores one token per gateway scope in sessionStorage", () => {
    install();
    saveGatewayToken("ws://127.0.0.1:18796", "token-a");
    saveGatewayToken("ws://127.0.0.1:18799/", "token-b");
    expect(session.storage.getItem(KEY)).toBe("token-a");
    expect(session.storage.getItem("kaijibot.control.token.v1:ws://127.0.0.1:18799")).toBe(
      "token-b",
    );
    expect(loadGatewayToken("ws://127.0.0.1:18796/")).toBe("token-a");
    expect(loadGatewayToken("ws://127.0.0.1:18799")).toBe("token-b");
    expect(loadGatewayToken("ws://127.0.0.1:18800")).toBe("");
  });

  it("an empty token removes the entry", () => {
    install();
    saveGatewayToken("ws://127.0.0.1:18796", "token-a");
    saveGatewayToken("ws://127.0.0.1:18796", "   ");
    expect(session.storage.getItem(KEY)).toBeNull();
  });

  it("removes the pre-scoping key of older versions", () => {
    install();
    session.storage.setItem("kaijibot.control.token.v1", "legacy");
    saveGatewayToken("ws://127.0.0.1:18796", "token-a");
    expect(session.storage.getItem("kaijibot.control.token.v1")).toBeNull();
  });
});
