import { describe, expect, it, vi } from "vitest";
import { applyDeepLink, parseDeepLink } from "./deep-link.ts";

const parse = (url: string) => {
  const parsed = new URL(url, "http://127.0.0.1:18796/");
  return parseDeepLink({ hash: parsed.hash, search: parsed.search });
};

describe("parseDeepLink", () => {
  it("takes the token out of the hash and keeps everything else", () => {
    const plan = parse("/#token=abc&session=agent%3Amain%3Amain");
    expect(plan.token).toBe("abc");
    expect(plan.nextHash).toBe("session=agent%3Amain%3Amain");
    expect(plan.urlChanged).toBe(true);
    expect(plan.redirect).toBeNull();
  });

  it("an empty hash is what remains when the token was alone, wherever it stood", () => {
    expect(parse("/#token=abc").nextHash).toBe("");
    expect(parse("/#session=s1&token=abc&x=1").nextHash).toBe("session=s1&x=1");
    expect(parse("/bot?id=main#token=%20abc%20").token).toBe("abc");
    expect(parse("/#token=&session=s1").token).toBeNull();
    expect(parse("/#token=&session=s1").urlChanged).toBe(true);
  });

  it("leaves a URL without a token alone", () => {
    const plan = parse("/#session=agent%3Amain%3Amain");
    expect(plan).toMatchObject({
      token: null,
      urlChanged: false,
      nextHash: "session=agent%3Amain%3Amain",
    });
    expect(parse("/bot?id=writer").urlChanged).toBe(false);
  });

  it("the fragment token wins over the legacy query token and both are removed", () => {
    const both = parse("/?token=q1#token=h1");
    expect(both.token).toBe("h1");
    expect(both.tokenFromQuery).toBe(false);
    expect(both.nextSearch).toBe("");
    expect(both.nextHash).toBe("");
    const queryOnly = parse("/?token=q1&tab=2");
    expect(queryOnly.token).toBe("q1");
    expect(queryOnly.tokenFromQuery).toBe(true);
    expect(queryOnly.nextSearch).toBe("tab=2");
  });

  it("attention and inbox open the needs-you page on that item", () => {
    expect(parse("/#token=abc&attention=a1").redirect).toEqual({
      route: "inbox",
      params: { item: "a1" },
    });
    expect(parse("/#token=abc&attention=a1").nextHash).toBe("attention=a1");
    expect(parse("/#inbox=1").redirect).toEqual({ route: "inbox", params: {} });
    expect(parse("/?inbox=1").redirect).toEqual({ route: "inbox", params: {} });
    expect(parse("/?attention=a2").redirect).toEqual({ route: "inbox", params: { item: "a2" } });
    expect(parse("/#inbox=0").redirect).toBeNull();
  });

  it("a valid gatewayUrl is taken out and kept; an invalid one is left where it is", () => {
    const valid = parse("/#gatewayUrl=ws%3A%2F%2F10.0.0.5%3A18999&token=abc");
    expect(valid.gatewayUrl).toBe("ws://10.0.0.5:18999/");
    expect(valid.token).toBe("abc");
    expect(valid.nextHash).toBe("");
    const invalid = parse("/#gatewayUrl=http%3A%2F%2Fx&session=s");
    expect(invalid.gatewayUrl).toBeNull();
    expect(invalid.urlChanged).toBe(false);
    expect(invalid.nextHash).toBe("gatewayUrl=http%3A%2F%2Fx&session=s");
  });
});

describe("applyDeepLink", () => {
  it("saves the token and rewrites the address bar with what remains", () => {
    const deps = { saveToken: vi.fn(), replaceUrl: vi.fn(), warnQueryToken: vi.fn() };
    applyDeepLink(parse("/#token=abc&session=agent%3Amain%3Amain"), deps);
    expect(deps.saveToken).toHaveBeenCalledWith("abc");
    expect(deps.replaceUrl).toHaveBeenCalledWith({
      search: "",
      hash: "#session=agent%3Amain%3Amain",
    });
    expect(deps.warnQueryToken).not.toHaveBeenCalled();
  });

  it("does nothing when there is nothing to take out", () => {
    const deps = { saveToken: vi.fn(), replaceUrl: vi.fn(), warnQueryToken: vi.fn() };
    applyDeepLink(parse("/bot?id=main#session=s"), deps);
    expect(deps.saveToken).not.toHaveBeenCalled();
    expect(deps.replaceUrl).not.toHaveBeenCalled();
  });

  it("warns when the token came in the query string", () => {
    const deps = { saveToken: vi.fn(), replaceUrl: vi.fn(), warnQueryToken: vi.fn() };
    applyDeepLink(parse("/?token=q1"), deps);
    expect(deps.saveToken).toHaveBeenCalledWith("q1");
    expect(deps.warnQueryToken).toHaveBeenCalledTimes(1);
    expect(deps.replaceUrl).toHaveBeenCalledWith({ search: "", hash: "" });
  });
});
