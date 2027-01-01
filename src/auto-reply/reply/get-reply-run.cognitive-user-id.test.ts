import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// runPreparedReply loads the persona and corrections of the current turn itself. That lookup
// has to use the same key as every write path (resolveCognitiveUserId lowercases the id);
// with the raw SenderId, WeChat ids containing uppercase letters were stored under one file
// and read from another. Pinned on the source because driving runPreparedReply needs a full
// agent harness; src/cognitive/identity-store-key.test.ts shows why the key matters.
//
// Since the ACP turn needs the same context (a bot that runs on a vendor's agent is handed it
// in front of the user's words), the lookup lives in the one builder both paths call —
// cognitive-turn-context.ts — and both callers are held to it here.
const read = (name: string): string =>
  fs.readFileSync(path.join(import.meta.dirname, name), "utf8");

describe("per-turn cognitive lookup", () => {
  it("keys the persona and correction lookup by the resolved user id, in the one builder both paths call", () => {
    const builder = read("cognitive-turn-context.ts");
    expect(builder).toContain("resolveCognitiveUserId(undefined, sessionCtx.SenderId)");
    expect(builder).not.toContain("const userId = sessionCtx.SenderId;");
    for (const caller of ["get-reply-run.ts", "dispatch-acp.ts"]) {
      expect(read(caller), caller).toContain("buildMessageCognitiveContext(");
    }
  });
});
