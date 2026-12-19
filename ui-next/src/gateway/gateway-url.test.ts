import { describe, expect, it } from "vitest";
import { normalizeGatewayUrlOverride, resolveGatewayUrl } from "./gateway-url.ts";

const served = { protocol: "http:", host: "127.0.0.1:18796", baseDir: "/", dev: false };

describe("resolveGatewayUrl", () => {
  it("a page served by the gateway connects to its own origin", () => {
    expect(resolveGatewayUrl(served)).toBe("ws://127.0.0.1:18796/");
  });

  it("follows the scheme and the base directory", () => {
    expect(resolveGatewayUrl({ ...served, protocol: "https:", host: "bot.example.com" })).toBe(
      "wss://bot.example.com/",
    );
    expect(resolveGatewayUrl({ ...served, baseDir: "/panel/" })).toBe(
      "ws://127.0.0.1:18796/panel/",
    );
    expect(resolveGatewayUrl({ ...served, baseDir: "/panel" })).toBe("ws://127.0.0.1:18796/panel/");
    expect(resolveGatewayUrl({ ...served, baseDir: "" })).toBe("ws://127.0.0.1:18796/");
  });

  it("a dev-server page uses /ws, which the dev server proxies — never a production port", () => {
    const url = resolveGatewayUrl({ ...served, host: "127.0.0.1:5174", dev: true });
    expect(url).toBe("ws://127.0.0.1:5174/ws");
    expect(url).not.toContain("18789");
    expect(
      resolveGatewayUrl({ ...served, host: "127.0.0.1:5174", dev: true, baseDir: "/x/" }),
    ).toBe("ws://127.0.0.1:5174/ws");
  });

  it("a valid gatewayUrl override wins in both modes", () => {
    expect(resolveGatewayUrl({ ...served, override: "ws://10.0.0.5:18999" })).toBe(
      "ws://10.0.0.5:18999/",
    );
    expect(
      resolveGatewayUrl({
        ...served,
        host: "127.0.0.1:5174",
        dev: true,
        override: "wss://gw.example.com",
      }),
    ).toBe("wss://gw.example.com/");
  });

  it("ignores an override that is not a ws: or wss: URL", () => {
    expect(resolveGatewayUrl({ ...served, override: "http://127.0.0.1:18796" })).toBe(
      "ws://127.0.0.1:18796/",
    );
    expect(resolveGatewayUrl({ ...served, override: "javascript:alert(1)" })).toBe(
      "ws://127.0.0.1:18796/",
    );
    expect(resolveGatewayUrl({ ...served, override: "   " })).toBe("ws://127.0.0.1:18796/");
    expect(resolveGatewayUrl({ ...served, override: 42 })).toBe("ws://127.0.0.1:18796/");
  });
});

describe("normalizeGatewayUrlOverride", () => {
  it("normalizes a ws(s) URL and rejects everything else", () => {
    expect(normalizeGatewayUrlOverride(" ws://127.0.0.1:18796 ")).toBe("ws://127.0.0.1:18796/");
    expect(normalizeGatewayUrlOverride("wss://gw.example.com/panel/")).toBe(
      "wss://gw.example.com/panel/",
    );
    expect(normalizeGatewayUrlOverride("ws://")).toBeNull();
    expect(normalizeGatewayUrlOverride("https://gw.example.com")).toBeNull();
    expect(normalizeGatewayUrlOverride(undefined)).toBeNull();
    expect(normalizeGatewayUrlOverride("")).toBeNull();
  });
});
