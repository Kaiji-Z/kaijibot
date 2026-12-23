import { describe, expect, it } from "vitest";
import { METHOD_NOTES } from "../../../ui/src/gateway/method-notes.ts";
import * as protocol from "./index.js";

// The Control UI's console prefills a method's example; one the gateway's own validator refuses
// fails on the first click (checked against the live gateway 2026-12-23: 19 of the 135 did — a
// wrong property name, a missing required one). Every example that has a validator is checked
// with it here, so the two sides cannot drift apart again. The methods without a validator read
// their params in the handler by hand; they are named below (each example there was read against
// its handler), and a change to that list is seen.

type Validator = ((data: unknown) => boolean) & { errors: unknown[] | null };

const pascal = (method: string): string =>
  method
    .split(/[.-]/)
    .filter(Boolean)
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join("");

const NO_VALIDATOR: ReadonlySet<string> = new Set([
  "agent.identity.get",
  "cognitive.status",
  "cognitive.persona.list",
  "cognitive.persona.detail",
  "cognitive.insights.list",
  "cognitive.insights.feedback",
  "cognitive.evolution.list",
  "cognitive.evolution.audit",
  "cognitive.corrections.list",
  "cognitive.corrections.users",
  "dialogues.list",
  "dialogues.get",
  "doctor.memory.status",
  "doctor.memory.dreamDiary",
  "doctor.memory.backfillDreamDiary",
  "doctor.memory.resetDreamDiary",
  "doctor.memory.resetGroundedShortTerm",
  "exec.approval.list",
  "gateway.identity.get",
  "health",
  "last-heartbeat",
  "plugin.approval.list",
  "secrets.reload",
  "sessions.subscribe",
  "sessions.unsubscribe",
  "sessions.get",
  "set-heartbeats",
  "tts.status",
  "tts.providers",
  "tts.enable",
  "tts.disable",
  "tts.convert",
  "tts.setProvider",
  "usage.status",
  "usage.cost",
  "voicewake.get",
  "voicewake.set",
]);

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
      const validator = (protocol as unknown as Record<string, unknown>)[
        `validate${pascal(method)}Params`
      ] as Validator | undefined;
      if (typeof validator !== "function") {
        unchecked.push(method);
        continue;
      }
      if (!validator(JSON.parse(note.exampleParams ?? ""))) {
        refused.push(`${method} ${note.exampleParams} — ${JSON.stringify(validator.errors)}`);
      }
    }
    expect(refused).toEqual([]);
    // A method that lost or gained a validator moves between these two lists on purpose.
    expect(unchecked.toSorted()).toEqual([...NO_VALIDATOR].toSorted());
  });
});
