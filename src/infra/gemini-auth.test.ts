import { describe, expect, it } from "vitest";
import { parseGeminiAuth } from "./gemini-auth.js";

describe("parseGeminiAuth", () => {
  it("sends a pasted OAuth JSON payload as the API key it was given, never as a Bearer token", () => {
    // The Gemini CLI OAuth login that minted this payload is gone (2027-01-02); a token is not
    // turned into a login by the transport.
    const payload = '{"token":"oauth-token","projectId":"demo"}';
    expect(parseGeminiAuth(payload)).toEqual({
      headers: {
        "x-goog-api-key": payload,
        "Content-Type": "application/json",
      },
    });
  });

  it("returns API key auth", () => {
    expect(parseGeminiAuth("AIza-demo")).toEqual({
      headers: {
        "x-goog-api-key": "AIza-demo",
        "Content-Type": "application/json",
      },
    });
  });

  it.each(['{"token":"","projectId":"demo"}', "{not-json", ' {"token":"oauth-token"}'])(
    "falls back to API key auth for %j",
    (value) => {
      expect(parseGeminiAuth(value)).toEqual({
        headers: {
          "x-goog-api-key": value,
          "Content-Type": "application/json",
        },
      });
    },
  );
});
