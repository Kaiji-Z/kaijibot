// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeStorage, type InstalledStorage } from "../test-fixtures/fake-storage.ts";
import { bootstrapApp, planBootstrap } from "./bootstrap.ts";
import { configureGatewayConnection, getGatewayConnection } from "./gateway-connection.ts";

const DEV_PAGE = {
  protocol: "http:",
  host: "127.0.0.1:5174",
  pathname: "/",
  search: "",
  hash: "",
  dev: true,
};

let session: InstalledStorage;

beforeEach(() => {
  session = installFakeStorage("sessionStorage");
  // The app-wide connection is created once per test process; the page below resolves to this URL.
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
});

afterEach(() => {
  getGatewayConnection().stop();
  session.restore();
  vi.restoreAllMocks();
});

describe("planBootstrap", () => {
  it("a dev-server page talks to /ws of its own origin, which the dev server proxies", () => {
    const plan = planBootstrap(
      { ...DEV_PAGE, hash: "#token=abc&session=agent%3Amain%3Amain" },
      null,
    );
    expect(plan.gatewayUrl).toBe("ws://127.0.0.1:5174/ws");
    expect(plan.deepLink.token).toBe("abc");
    expect(plan.gatewayUrlToSave).toBeNull();
  });

  it("a page the gateway serves talks to the gateway's own origin, under any base path", () => {
    expect(
      planBootstrap(
        {
          protocol: "http:",
          host: "127.0.0.1:18796",
          pathname: "/bot",
          search: "?id=main",
          hash: "",
          dev: false,
        },
        null,
      ).gatewayUrl,
    ).toBe("ws://127.0.0.1:18796/");
    expect(
      planBootstrap(
        {
          protocol: "https:",
          host: "bot.example.com",
          pathname: "/panel/bot",
          search: "?id=main",
          hash: "",
          dev: false,
        },
        null,
      ).gatewayUrl,
    ).toBe("wss://bot.example.com/panel/");
  });

  it("a gatewayUrl in the address wins and is remembered; a remembered one is used again", () => {
    const plan = planBootstrap(
      { ...DEV_PAGE, dev: false, hash: "#gatewayUrl=ws%3A%2F%2F10.0.0.5%3A18999&token=abc" },
      null,
    );
    expect(plan.gatewayUrl).toBe("ws://10.0.0.5:18999/");
    expect(plan.gatewayUrlToSave).toBe("ws://10.0.0.5:18999/");

    const again = planBootstrap({ ...DEV_PAGE, dev: false }, "ws://10.0.0.5:18999/");
    expect(again.gatewayUrl).toBe("ws://10.0.0.5:18999/");
    expect(again.gatewayUrlToSave).toBeNull();
  });
});

describe("bootstrapApp", () => {
  it("keeps the token for that gateway, cleans the address and configures the connection", () => {
    window.history.replaceState({}, "", "/#token=abc&session=agent%3Amain%3Amain");
    bootstrapApp({ ...DEV_PAGE, hash: "#token=abc&session=agent%3Amain%3Amain" });

    expect(session.storage.getItem("kaijibot.control.token.v1:ws://127.0.0.1:5174/ws")).toBe("abc");
    expect(window.location.hash).toBe("#session=agent%3Amain%3Amain");
    expect(window.location.search).toBe("");
    expect(getGatewayConnection().gatewayUrl).toBe("ws://127.0.0.1:5174/ws");
  });

  it("warns when the token came in the query string", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    window.history.replaceState({}, "", "/?token=abc");
    bootstrapApp({ ...DEV_PAGE, search: "?token=abc" });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe("");
    expect(window.location.hash).toBe("");
  });

  it("remembers a gatewayUrl from the address for the rest of the tab", () => {
    window.history.replaceState({}, "", "/#gatewayUrl=ws%3A%2F%2F10.0.0.5%3A18999");
    bootstrapApp({ ...DEV_PAGE, hash: "#gatewayUrl=ws%3A%2F%2F10.0.0.5%3A18999" });
    expect(session.storage.getItem("kaijibot.control.gateway-url.v1")).toBe("ws://10.0.0.5:18999/");
    expect(window.location.hash).toBe("");
  });
});
