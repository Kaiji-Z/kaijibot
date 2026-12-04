import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/compat";
import type { AssistantMessageEvent } from "@earendil-works/pi-ai/compat";
import { describe, expect, it } from "vitest";
import { FAKE_MODEL, fakeAssistantMessage, textResponse } from "./test-helpers/fake-stream.js";
import {
  modelTransportAsStreamFn,
  piAiModelTransport,
  piAiStreamFn,
  type ModelTransport,
} from "./transport.js";
import type { ModelStream } from "./types.js";

type StreamFnArgs = Parameters<typeof piAiStreamFn>;

async function readAll(stream: ModelStream): Promise<AssistantMessageEvent[]> {
  const events: AssistantMessageEvent[] = [];
  for await (const event of stream) {
    events.push(event);
  }
  return events;
}

const requestArgs = (): StreamFnArgs => [
  FAKE_MODEL,
  { systemPrompt: "SYSTEM", messages: [{ role: "user", content: "hi", timestamp: 1 }] },
  { apiKey: "k" },
];

/** A transport that answers each request with the next script. */
function scriptedTransport(scripts: AssistantMessageEvent[][]): ModelTransport & {
  calls: () => number;
} {
  let calls = 0;
  return {
    calls: () => calls,
    stream: () => {
      calls += 1;
      const script = scripts[calls - 1] ?? [];
      const stream = createAssistantMessageEventStream();
      for (const event of script) {
        stream.push(event);
      }
      return stream;
    },
  };
}

describe("model transport", () => {
  it("the pi-ai adapter is streamSimple", () => {
    expect(piAiModelTransport.stream).toBe(piAiStreamFn);
  });

  it("forwards a transport's events and final message through a StreamFn", async () => {
    const streamFn = modelTransportAsStreamFn(scriptedTransport([textResponse("via transport")]));

    const stream = await streamFn(...requestArgs());
    const events = await readAll(stream);
    expect(events.map((event) => event.type)).toEqual([
      "start",
      "text_start",
      "text_delta",
      "text_end",
      "done",
    ]);
    await expect(stream.result()).resolves.toMatchObject({
      role: "assistant",
      stopReason: "stop",
      content: [{ type: "text", text: "via transport" }],
    });
  });

  it("delivers events as they arrive instead of buffering the whole response", async () => {
    const first = fakeAssistantMessage({ content: [] });
    const final = fakeAssistantMessage({ content: [{ type: "text", text: "late" }] });
    const source = createAssistantMessageEventStream();
    const transport: ModelTransport = { stream: () => source };

    const stream = await modelTransportAsStreamFn(transport)(...requestArgs());
    const received = readAll(stream);
    // The consumer is already waiting when the first event shows up much later.
    await new Promise((resolve) => setTimeout(resolve, 20));
    source.push({ type: "start", partial: first });
    await new Promise((resolve) => setTimeout(resolve, 20));
    source.push({ type: "done", reason: "stop", message: final });

    expect((await received).map((event) => event.type)).toEqual(["start", "done"]);
    await expect(stream.result()).resolves.toBe(final);
  });

  it("completes a stream that ends without a terminal event from its result", async () => {
    const partial = fakeAssistantMessage({ content: [{ type: "text", text: "cut" }] });
    const source = createAssistantMessageEventStream();
    source.push({ type: "start", partial });
    source.end(partial);
    const transport: ModelTransport = { stream: () => source };

    const stream = await modelTransportAsStreamFn(transport)(...requestArgs());
    expect(await readAll(stream)).toEqual([{ type: "start", partial }]);
    await expect(stream.result()).resolves.toBe(partial);
  });

  it("turns a transport that throws before streaming into an error assistant message", async () => {
    const transport: ModelTransport = {
      stream: () => {
        throw new Error("socket gone");
      },
    };

    const stream = await modelTransportAsStreamFn(transport)(...requestArgs());
    const events = await readAll(stream);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "error", reason: "error" });
    await expect(stream.result()).resolves.toMatchObject({
      role: "assistant",
      stopReason: "error",
      errorMessage: "socket gone",
      model: FAKE_MODEL.id,
      provider: FAKE_MODEL.provider,
    });
  });

  it("turns a stream that throws mid-flight into an error message too", async () => {
    const partial = fakeAssistantMessage({ content: [] });
    const transport: ModelTransport = {
      stream: () => ({
        async *[Symbol.asyncIterator]() {
          yield { type: "start", partial };
          throw new Error("connection lost");
        },
        result: () => new Promise<never>(() => {}),
      }),
    };

    const stream = await modelTransportAsStreamFn(transport)(...requestArgs());
    expect((await readAll(stream)).map((event) => event.type)).toEqual(["start", "error"]);
    await expect(stream.result()).resolves.toMatchObject({
      stopReason: "error",
      errorMessage: "connection lost",
    });
  });
});
