import { describe, expect, it } from "vitest";
import { METHOD_NOTES } from "../../../ui/src/gateway/method-notes.ts";
import * as protocol from "./index.js";

// The Control UI's console prefills a method's example; one the gateway's own validator refuses
// fails on the first click (checked against the live gateway 2026-12-23: 19 of the 135 did — a
// wrong property name, a missing required one). Every example is checked with the gateway's own
// validator here, so the two sides cannot drift apart again. A method without a validator is
// reported by name: 37 had none until 2026-12-23. 34 got one; the other three had no handler at
// all and left the method list.

type Validator = ((data: unknown) => boolean) & { errors: unknown[] | null };

const pascal = (method: string): string =>
  method
    .split(/[.-]/)
    .filter(Boolean)
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join("");

// One validator is not named after its method: the identity read shares the `AgentIdentity`
// schema of the agent methods, so its validator carries the concept's name.
const VALIDATOR_NAME_OVERRIDES: Readonly<Record<string, string>> = {
  "agent.identity.get": "validateAgentIdentityParams",
};

describe("the Control UI console's example params (ui/src/gateway/method-notes.ts)", () => {
  const examples = Object.entries(METHOD_NOTES).filter(([, note]) => note.exampleParams);

  it("every example is JSON", () => {
    for (const [method, note] of examples) {
      expect(() => JSON.parse(note.exampleParams ?? ""), method).not.toThrow();
    }
  });

  it("every example passes the gateway's own param validator", () => {
    const unchecked: string[] = [];
    const refused: string[] = [];
    for (const [method, note] of examples) {
      const validatorName = VALIDATOR_NAME_OVERRIDES[method] ?? `validate${pascal(method)}Params`;
      const validator = (protocol as unknown as Record<string, unknown>)[validatorName] as
        | Validator
        | undefined;
      if (typeof validator !== "function") {
        unchecked.push(method);
        continue;
      }
      if (!validator(JSON.parse(note.exampleParams ?? ""))) {
        refused.push(`${method} ${note.exampleParams} — ${JSON.stringify(validator.errors)}`);
      }
    }
    expect(refused).toEqual([]);
    // Every method has a validator: a new one without one is named here.
    expect(unchecked).toEqual([]);
  });
});
